import { NextResponse } from "next/server";
import { requireAdminUser } from "@/lib/auth/admin";
import { sendPushSafe } from "@/lib/push-server";

const NO_STORE = { "Cache-Control": "private, no-store" };
const LINK = 15 * 60;

type Db = Awaited<ReturnType<typeof requireAdminUser>> extends infer A ? A extends { ok: true; supabaseAdmin: infer D } ? D : never : never;

async function idImage(db: Db, driverId: string): Promise<string | null> {
  // Newer onboarding: ID photo inside the application.
  const { data: app } = await db.from("phase6_applications").select("id,draft").eq("driver_id", driverId)
    .order("cycle", { ascending: false }).limit(1).maybeSingle();
  const uploadId = (app?.draft as { personal?: { evidence?: Record<string, string> } } | null)?.personal?.evidence?.id_document;
  if (uploadId) {
    const { data: up } = await db.from("phase6_uploads").select("object_path").eq("id", uploadId).maybeSingle();
    if (up?.object_path) {
      const { data } = await db.storage.from("phase6-evidence").createSignedUrl(up.object_path, LINK);
      if (data?.signedUrl) return data.signedUrl;
    }
  }
  // Older applications: ID in driver documents.
  const { data: docs } = await db.from("driver_documents").select("file_path,file_url").eq("driver_id", driverId)
    .or("document_type.eq.id_document,doc_type.eq.id_document").order("updated_at", { ascending: false }).limit(1);
  const path = docs?.[0]?.file_path ?? docs?.[0]?.file_url;
  if (!path || /^https?:/i.test(path)) return null;
  const { data } = await db.storage.from("driver-docs").createSignedUrl(path, LINK);
  return data?.signedUrl ?? null;
}

/** Admin: selfies waiting for a check (plus the last 2 weeks of decisions), each with the driver's ID image. */
export async function GET(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const db = auth.supabaseAdmin;
  const since = new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString();
  const base = () => db.from("driver_documents")
    .select("id,driver_id,file_path,file_url,review_status,status,rejection_reason,updated_at")
    .or("document_type.eq.profile_photo,doc_type.eq.profile_photo");
  const [pendingRes, recentRes] = await Promise.all([
    base().eq("review_status", "pending").order("updated_at", { ascending: false }).limit(60),
    base().gte("updated_at", since).order("updated_at", { ascending: false }).limit(60),
  ]);
  const error = pendingRes.error ?? recentRes.error;
  const seen = new Set<string>();
  const rows = [...(pendingRes.data ?? []), ...(recentRes.data ?? [])].filter((r) => !seen.has(r.id) && seen.add(r.id));
  if (error) return NextResponse.json({ ok: false, error: "Could not load selfies." }, { status: 500, headers: NO_STORE });
  const ids = [...new Set(rows.map((r) => String(r.driver_id)))];
  const { data: drivers } = ids.length ? await db.from("drivers").select("id,first_name,last_name,phone,status").in("id", ids) : { data: [] };
  const byId = new Map((drivers ?? []).map((d) => [String(d.id), d]));
  const items = await Promise.all(rows.map(async (r) => {
    const path = r.file_path ?? r.file_url;
    const selfie = path && !/^https?:/i.test(path) ? (await db.storage.from("driver-docs").createSignedUrl(path, LINK)).data?.signedUrl ?? null : null;
    const pending = String(r.review_status ?? r.status) === "pending";
    return { id: r.id, driverId: r.driver_id, driver: byId.get(String(r.driver_id)) ?? null, selfie,
      idImage: pending ? await idImage(db, String(r.driver_id)) : null,
      state: pending ? "pending" : String(r.review_status) === "rejected" ? "rejected" : "approved",
      reason: r.rejection_reason, updatedAt: r.updated_at };
  }));
  items.sort((a, b) => Number(a.state !== "pending") - Number(b.state !== "pending"));
  return NextResponse.json({ ok: true, items, pending: items.filter((i) => i.state === "pending").length }, { headers: NO_STORE });
}

/** Admin approves or rejects a selfie. Rejected drivers get a push to retake. */
export async function POST(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const body = (await req.json().catch(() => null)) as { id?: string; decision?: string; reason?: string } | null;
  const approve = body?.decision === "approve";
  const reason = String(body?.reason ?? "").trim().slice(0, 300);
  if (!body?.id || (!approve && body?.decision !== "reject")) return NextResponse.json({ ok: false, error: "Invalid decision." }, { status: 400 });
  if (!approve && reason.length < 3) return NextResponse.json({ ok: false, error: "Give the driver a reason, e.g. \"Face not clear\"." }, { status: 400 });
  const db = auth.supabaseAdmin;
  const { data: doc, error } = await db.from("driver_documents").update({
    review_status: approve ? "verified" : "rejected", status: approve ? "approved" : "rejected",
    rejection_reason: approve ? null : reason, reviewed_by: auth.user.id, reviewed_at: new Date().toISOString(),
  }).eq("id", body.id).select("driver_id").maybeSingle();
  if (error || !doc) return NextResponse.json({ ok: false, error: "Could not save." }, { status: 500, headers: NO_STORE });
  const { data: account } = await db.from("driver_accounts").select("user_id").eq("driver_id", doc.driver_id).maybeSingle();
  if (account?.user_id) {
    await sendPushSafe({ userIds: [String(account.user_id)], role: "driver",
      title: approve ? "Selfie approved" : "Please retake your selfie",
      body: approve ? "Riders will now see your photo when you pick them up." : `Reason: ${reason}. Open MOOVU to take a new one.`,
      url: "/driver" }).catch(() => null);
  }
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
