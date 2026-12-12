import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sendPushSafe } from "@/lib/push-server";
import { STALE_OFFLINE_HOURS, staleReminderDue } from "@/lib/dispatch/staleDriverPolicy";

/** Every 15 min: remind online drivers whose location stopped updating (at 30 min, then 2 h). */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }
  const now = Date.now();
  const offlineSwitched = await setLongSilentDriversOffline(now);
  const { data: drivers, error } = await supabaseAdmin.from("drivers")
    .select("id,last_seen").eq("online", true).eq("busy", false)
    .lt("last_seen", new Date(now - 30 * 60_000).toISOString())
    .gte("last_seen", new Date(now - 140 * 60_000).toISOString());
  if (error) return NextResponse.json({ ok: false, error: "Driver lookup failed." }, { status: 500 });

  const due = (drivers ?? []).map((d) => ({ id: d.id as string, at: staleReminderDue(d.last_seen, now) }))
    .filter((d) => d.at != null);
  if (due.length === 0) return NextResponse.json({ ok: true, reminded: 0, setOffline: offlineSwitched });

  const { data: accounts } = await supabaseAdmin.from("driver_accounts").select("driver_id,user_id")
    .in("driver_id", due.map((d) => d.id));
  const userByDriver = new Map((accounts ?? []).map((a) => [a.driver_id as string, a.user_id as string]));
  const first = due.filter((d) => d.at === 30).map((d) => userByDriver.get(d.id)).filter(Boolean) as string[];
  const last = due.filter((d) => d.at === 120).map((d) => userByDriver.get(d.id)).filter(Boolean) as string[];

  await Promise.allSettled([
    first.length && sendPushSafe({ userIds: first, role: "driver",
      title: "Still online for trips?",
      body: "We haven't had your location for 30 minutes. Open MOOVU so you keep receiving ride offers.",
      url: "/driver" }),
    last.length && sendPushSafe({ userIds: last, role: "driver",
      title: "You may be missing trips",
      body: "Your location hasn't updated in 2 hours. Open MOOVU to keep getting ride offers, or go offline.",
      url: "/driver" }),
  ]);
  console.info("[stale-drivers] reminders sent", { first: first.length, last: last.length });
  return NextResponse.json({ ok: true, reminded: first.length + last.length, setOffline: offlineSwitched });
}

/**
 * Drivers left "online" with no check-in for a day can no longer get offers, so the
 * online list (and admin map) shouldn't show them. Set offline and tell them how to come back.
 */
async function setLongSilentDriversOffline(now: number) {
  const cutoff = new Date(now - STALE_OFFLINE_HOURS * 3_600_000).toISOString();
  const { data, error } = await supabaseAdmin.from("drivers").update({ online: false })
    .eq("online", true).eq("busy", false).lt("last_seen", cutoff).select("id");
  if (error || !data?.length) return 0;
  const { data: accounts } = await supabaseAdmin.from("driver_accounts").select("user_id")
    .in("driver_id", data.map((d) => d.id));
  const userIds = (accounts ?? []).map((a) => a.user_id as string).filter(Boolean);
  if (userIds.length) {
    await sendPushSafe({ userIds, role: "driver",
      title: "You're offline on MOOVU",
      body: "We hadn't heard from your app for a day, so we set you offline. Open MOOVU and go online when you're ready for trips.",
      url: "/driver" }).catch(() => null);
  }
  console.info("[stale-drivers] set offline after a day silent", { count: data.length });
  return data.length;
}
