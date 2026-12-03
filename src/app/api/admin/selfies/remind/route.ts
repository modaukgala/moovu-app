import { NextResponse } from "next/server";
import { requireAdminUser } from "@/lib/auth/admin";
import { sendPushSafe } from "@/lib/push-server";

const NO_STORE = { "Cache-Control": "private, no-store" };

async function driversWithoutSelfie(db: Awaited<ReturnType<typeof requireAdminUser>> extends infer A ? A extends { ok: true; supabaseAdmin: infer D } ? D : never : never) {
  const { data: drivers } = await db.from("drivers").select("id").eq("status", "approved").or("is_deleted.is.null,is_deleted.eq.false");
  const ids = (drivers ?? []).map((d) => String(d.id));
  if (!ids.length) return [];
  const { data: docs } = await db.from("driver_documents").select("driver_id,review_status,status")
    .in("driver_id", ids).or("document_type.eq.profile_photo,doc_type.eq.profile_photo");
  const ok = new Set((docs ?? []).filter((d) => String(d.review_status ?? d.status) !== "rejected").map((d) => String(d.driver_id)));
  return ids.filter((id) => !ok.has(id));
}

/** How many approved drivers have no selfie (or a rejected one). */
export async function GET(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const missing = await driversWithoutSelfie(auth.supabaseAdmin);
  return NextResponse.json({ ok: true, count: missing.length }, { headers: NO_STORE });
}

/** Push "upload your selfie" to approved drivers without one. At most once a day per driver. */
export async function POST(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const db = auth.supabaseAdmin;
  const missing = await driversWithoutSelfie(db);
  if (!missing.length) return NextResponse.json({ ok: true, sent: 0 }, { headers: NO_STORE });
  const { data: accounts } = await db.from("driver_accounts").select("user_id").in("driver_id", missing);
  const userIds = (accounts ?? []).map((a) => String(a.user_id)).filter(Boolean);
  const today = new Date().toISOString().slice(0, 10);
  let sent = 0;
  for (let i = 0; i < userIds.length; i += 10) {
    const batch = await Promise.allSettled(userIds.slice(i, i + 10).map((userId) => sendPushSafe({
      userIds: [userId], role: "driver",
      title: "Upload your selfie",
      body: "Riders now see your photo so they know who's picking them up. Open MOOVU and take a quick face selfie.",
      url: "/driver", notificationEventKey: `selfie-reminder:${today}`,
    })));
    sent += batch.filter((b) => b.status === "fulfilled").length;
  }
  console.info("[selfie-reminder] sent", { drivers: userIds.length, by: auth.user.id });
  return NextResponse.json({ ok: true, sent }, { headers: NO_STORE });
}
