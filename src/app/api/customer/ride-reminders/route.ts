import { NextResponse } from "next/server";
import { getAuthenticatedCustomer } from "@/lib/customer/server";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** Customer's "Ride reminders and offers" switch. */
export async function GET(req: Request) {
  const auth = await getAuthenticatedCustomer(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const { data } = await auth.supabaseAdmin.from("customers").select("ride_reminders").eq("id", auth.customer.id).maybeSingle();
  return NextResponse.json({ ok: true, enabled: data?.ride_reminders !== false }, { headers: NO_STORE });
}

export async function POST(req: Request) {
  const auth = await getAuthenticatedCustomer(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const body = (await req.json().catch(() => null)) as { enabled?: boolean } | null;
  const enabled = body?.enabled !== false;
  const { error } = await auth.supabaseAdmin.from("customers").update({ ride_reminders: enabled }).eq("id", auth.customer.id);
  if (error) return NextResponse.json({ ok: false, error: "Could not save. Try again." }, { status: 500, headers: NO_STORE });
  return NextResponse.json({ ok: true, enabled }, { headers: NO_STORE });
}
