import { NextResponse } from "next/server";
import { requireAdminUser } from "@/lib/auth/admin";
import { sendPushSafe } from "@/lib/push-server";

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * Push "finish your application" to one driver ({ driverId }) or every driver still
 * applying or with corrections ({ all: true }). At most once a day per driver.
 */
export async function POST(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status, headers: NO_STORE });
  const db = auth.supabaseAdmin;
  const body = (await req.json().catch(() => null)) as { driverId?: string; all?: boolean } | null;

  let q = db.from("phase6_applications").select("driver_id,status").in("status", ["DRAFT", "CORRECTION_REQUESTED"]);
  if (body?.driverId) q = q.eq("driver_id", body.driverId);
  else if (!body?.all) return NextResponse.json({ ok: false, error: "Choose a driver." }, { status: 400, headers: NO_STORE });
  const { data: apps, error } = await q.limit(2000);
  if (error) return NextResponse.json({ ok: false, error: "Could not load applications." }, { status: 503, headers: NO_STORE });
  const statusByDriver = new Map((apps ?? []).map(a => [String(a.driver_id), String(a.status)]));
  if (!statusByDriver.size) return NextResponse.json({ ok: false, error: body?.driverId ? "This driver has nothing left to finish." : "Nobody to remind." }, { status: 409, headers: NO_STORE });

  const { data: accounts } = await db.from("driver_accounts").select("user_id,driver_id").in("driver_id", [...statusByDriver.keys()]);
  const today = new Date().toISOString().slice(0, 10);
  let sent = 0;
  const list = (accounts ?? []).filter(a => a.user_id);
  for (let i = 0; i < list.length; i += 10) {
    const batch = await Promise.allSettled(list.slice(i, i + 10).map(a => {
      const corrections = statusByDriver.get(String(a.driver_id)) === "CORRECTION_REQUESTED";
      return sendPushSafe({
        userIds: [String(a.user_id)], role: "driver",
        title: corrections ? "MOOVU needs a quick fix" : "Finish your MOOVU application",
        body: corrections ? "We asked you to update part of your application. Open MOOVU to fix it and start driving." : "You're almost there. Open MOOVU and finish your application so you can start getting trips.",
        url: "/driver", notificationEventKey: `application-reminder:${today}`,
      });
    }));
    sent += batch.filter(b => b.status === "fulfilled").length;
  }
  console.info("[application-reminder] sent", { drivers: list.length, by: auth.user.id });
  return NextResponse.json({ ok: true, sent, withoutLogin: statusByDriver.size - list.length }, { headers: NO_STORE });
}
