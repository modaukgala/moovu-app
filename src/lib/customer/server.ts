import { createClient } from "@supabase/supabase-js";
import { normalizePhoneZA } from "@/lib/customer/auth";
import { isMissingCustomerEmail } from "@/lib/customer/registration";

export function createServiceSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } }
  );
}

export function createUserScopedSupabase(accessToken: string) {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      },
      auth: {
        persistSession: false,
      },
    }
  );
}

export function readBearerToken(req: Request) {
  const authHeader = req.headers.get("authorization") || "";
  return authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
}

async function ensureCustomerProfile(params: {
  supabaseAdmin: ReturnType<typeof createServiceSupabase>;
  user: {
    id: string;
    email?: string | null;
    user_metadata?: Record<string, unknown> | null;
  };
}) {
  const { supabaseAdmin, user } = params;

  const userMeta = user.user_metadata || {};
  const firstName = String(userMeta.first_name ?? "").trim();
  const lastName = String(userMeta.last_name ?? "").trim();
  const customerEmail = String(userMeta.customer_email ?? "").trim().toLowerCase();
  const phoneFromMeta = normalizePhoneZA(
    typeof userMeta.phone === "string" ? userMeta.phone : null
  );
  const phoneFromEmail = user.email
    ? normalizePhoneZA(String(user.email).split("@")[0])
    : null;

  const normalizedPhone = phoneFromMeta || phoneFromEmail;

  if (!firstName || !lastName || !normalizedPhone) {
    return {
      ok: false as const,
      error:
        "Your account is signed in, but setup is incomplete. Please contact MOOVU support to complete your profile.",
    };
  }

  const profilePayload = {
    auth_user_id: user.id,
    first_name: firstName,
    last_name: lastName,
    email: customerEmail || null,
    phone: normalizedPhone,
    normalized_phone: normalizedPhone,
    status: "active",
  };

  const { data: inserted, error: insertError } = await supabaseAdmin
    .from("customers")
    .upsert(
      profilePayload,
      {
        onConflict: "auth_user_id",
      }
    )
    .select("*")
    .single();

  if (insertError && isMissingCustomerEmail(insertError)) {
    const legacyProfilePayload = {
      auth_user_id: profilePayload.auth_user_id,
      first_name: profilePayload.first_name,
      last_name: profilePayload.last_name,
      phone: profilePayload.phone,
      normalized_phone: profilePayload.normalized_phone,
      status: profilePayload.status,
    };
    const { data: legacyInserted, error: legacyInsertError } = await supabaseAdmin
      .from("customers")
      .upsert(
        legacyProfilePayload,
        {
          onConflict: "auth_user_id",
        }
      )
      .select("*")
      .single();

    if (legacyInsertError || !legacyInserted) {
      console.error("[customer-identity] legacy persistence failed", { code: legacyInsertError?.code ?? "unknown" });
      return {
        ok: false as const,
        error: "We couldn't restore your account details. Please try again or contact MOOVU support.",
      };
    }

    return {
      ok: true as const,
      customer: legacyInserted,
    };
  }

  if (insertError?.code === "23505") {
    // The phone (or email) already belongs to another MOOVU account: the person
    // signed up twice. Never link automatically; tell them how to get back in.
    const byEmail = /email/i.test(`${insertError.message ?? ""} ${insertError.details ?? ""}`);
    console.warn("[customer-identity] duplicate account", { field: byEmail ? "email" : "phone" });
    return {
      ok: false as const,
      code: "ACCOUNT_EXISTS" as const,
      error: byEmail
        ? "This email is already on another MOOVU account. Sign out, then sign in with that account (use Forgot password if needed)."
        : `The phone number ${normalizedPhone} already has a MOOVU account. Sign out, then sign in with that phone number (use Forgot password if needed), or message MOOVU on WhatsApp to merge your accounts.`,
    };
  }

  if (insertError || !inserted) {
    console.error("[customer-identity] persistence failed", { code: insertError?.code ?? "unknown" });
    return {
      ok: false as const,
      error: "We couldn't restore your account details. Please try again or contact MOOVU support.",
    };
  }

  return {
    ok: true as const,
    customer: inserted,
  };
}

export async function getAuthenticatedCustomer(req: Request) {
  const accessToken = readBearerToken(req);

  if (!accessToken) {
    return { ok: false as const, status: 401, error: "Missing access token." };
  }

  const userScopedSupabase = createUserScopedSupabase(accessToken);
  const {
    data: { user },
    error: userError,
  } = await userScopedSupabase.auth.getUser();

  if (userError || !user) {
    return { ok: false as const, status: 401, error: "Unauthorized." };
  }

  const supabaseAdmin = createServiceSupabase();

  const { data: existingCustomer, error: customerError } = await supabaseAdmin
    .from("customers")
    .select("*")
    .eq("auth_user_id", user.id)
    .maybeSingle();

  if (customerError) {
    console.error("[customer-identity] lookup failed", customerError);
    return { ok: false as const, status: 500, error: "We couldn't load your account details. Please try again." };
  }

  let customer = existingCustomer;

  if (!customer) {
    const [actor, driver] = await Promise.all([
      supabaseAdmin.from("profiles").select("role").eq("id", user.id).maybeSingle(),
      supabaseAdmin.from("driver_accounts").select("driver_id").eq("user_id", user.id).maybeSingle(),
    ]);
    if (actor.error || driver.error) {
      return { ok: false as const, status: 503, error: "Account setup is temporarily unavailable. Please try again." };
    }
    if (driver.data || (actor.data?.role && actor.data.role !== "customer")) {
      return { ok: false as const, status: 403, error: "Use the portal associated with your existing account." };
    }
    const repaired = await ensureCustomerProfile({
      supabaseAdmin,
      user: {
        id: user.id,
        email: user.email,
        user_metadata: user.user_metadata ?? {},
      },
    });

    if (!repaired.ok) {
      return { ok: false as const, status: 404, error: repaired.error };
    }

    customer = repaired.customer;
  }

  return {
    ok: true as const,
    user,
    customer,
    supabaseAdmin,
  };
}
