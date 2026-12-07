import { NextResponse } from "next/server";
import { carPictureUrl } from "@/lib/vehicles/carPictures";
import { createClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { latestSelfie } from "@/lib/drivers/selfie";
import { notifyAdmins } from "@/lib/push-notify";

const NO_STORE = { "Cache-Control": "private, no-store" };
const BUCKET = "driver-docs";
const MAX_BYTES = 6 * 1024 * 1024;

async function driverFor(req: Request) {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer /, "");
  if (!token) return null;
  const client = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false },
  });
  const { data: { user } } = await client.auth.getUser();
  if (!user) return null;
  const { data } = await supabaseAdmin.from("driver_accounts").select("driver_id").eq("user_id", user.id).maybeSingle();
  return data?.driver_id ? { userId: user.id, driverId: String(data.driver_id) } : null;
}

/** Driver: current selfie state (none / pending / approved / rejected + reason). */
export async function GET(req: Request) {
  const who = await driverFor(req);
  if (!who) return NextResponse.json({ ok: false, error: "Please sign in again." }, { status: 401, headers: NO_STORE });
  const { row, state } = await latestSelfie(supabaseAdmin, who.driverId);
  const reason = state === "rejected" ? row?.rejection_reason ?? null : null;
  if (new URL(req.url).searchParams.get("profile") !== "1") {
    return NextResponse.json({ ok: true, state, reason }, { headers: NO_STORE });
  }
  // Driver menu: their own photo (any review state, it is theirs) and their car picture.
  const [photo, car] = await Promise.all([
    row?.file_path
      ? supabaseAdmin.storage.from("driver-docs").createSignedUrl(String(row.file_path), 3600).then((r) => r.data?.signedUrl ?? null, () => null)
      : Promise.resolve(null),
    supabaseAdmin.from("drivers").select("vehicle_make,vehicle_model,vehicle_color,vehicle_year").eq("id", who.driverId).maybeSingle()
      .then(({ data }) => (data ? carPictureUrl(supabaseAdmin, { make: data.vehicle_make, model: data.vehicle_model, color: data.vehicle_color, year: data.vehicle_year }) : null), () => null),
  ]);
  return NextResponse.json({ ok: true, state, reason, photoUrl: photo, carUrl: car }, { headers: NO_STORE });
}

/** Driver uploads a face selfie. It waits for admin approval before riders see it. */
export async function POST(req: Request) {
  const who = await driverFor(req);
  if (!who) return NextResponse.json({ ok: false, error: "Please sign in again." }, { status: 401, headers: NO_STORE });
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || file.size === 0) return NextResponse.json({ ok: false, error: "Take a selfie first." }, { status: 400, headers: NO_STORE });
  if (file.size > MAX_BYTES) return NextResponse.json({ ok: false, error: "That photo is too big. Try again." }, { status: 400, headers: NO_STORE });
  if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) return NextResponse.json({ ok: false, error: "Use a JPEG or PNG photo." }, { status: 400, headers: NO_STORE });

  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const path = `drivers/${who.driverId}/profile_photo/${Date.now()}.${ext}`;
  const bytes = Buffer.from(await file.arrayBuffer());
  const stored = await supabaseAdmin.storage.from(BUCKET).upload(path, bytes, { contentType: file.type, upsert: false });
  if (stored.error) return NextResponse.json({ ok: false, error: "Upload failed. Try again." }, { status: 502, headers: NO_STORE });

  const now = new Date().toISOString();
  const fields = {
    file_path: path, file_url: path, mime_type: file.type, file_size_bytes: file.size, original_name: "selfie",
    status: "pending", review_status: "pending", rejection_reason: null, reviewed_by: null, reviewed_at: null,
    uploaded_at: now, updated_at: now,
  };
  const { row } = await latestSelfie(supabaseAdmin, who.driverId);
  const saved = row
    ? await supabaseAdmin.from("driver_documents").update(fields).eq("id", row.id)
    : await supabaseAdmin.from("driver_documents").insert({ ...fields, driver_id: who.driverId, document_type: "profile_photo", doc_type: "profile_photo", is_required: true });
  if (saved.error) {
    await supabaseAdmin.storage.from(BUCKET).remove([path]).catch(() => null);
    console.error("[selfie] save failed", { code: saved.error.code });
    return NextResponse.json({ ok: false, error: "Could not save your selfie. Try again." }, { status: 500, headers: NO_STORE });
  }
  const { data: driver } = await supabaseAdmin.from("drivers").select("first_name,last_name").eq("id", who.driverId).maybeSingle();
  await notifyAdmins("New driver selfie to check",
    `${`${driver?.first_name ?? ""} ${driver?.last_name ?? ""}`.trim() || "A driver"} uploaded a selfie. Check it against their ID.`,
    "/admin/selfies").catch(() => null);
  return NextResponse.json({ ok: true, state: "pending" }, { headers: NO_STORE });
}
