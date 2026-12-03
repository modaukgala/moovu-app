import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sendPushSafe } from "@/lib/push-server";
import { mayRemind, rideReminderSlot, RIDE_REMINDER_MIN_FRESH_DRIVERS, sast } from "@/lib/engagement/rideReminderPolicy";
import {
  dueOnboardingReminder, needsOnboardingReminder,
  onboardingReminderCopy, withinFriendlyHours,
} from "@/lib/engagement/engagementRules";

const MAX_DRIVER_REMINDERS_PER_RUN = 30;
const MAX_CUSTOMER_PUSHES_PER_RUN = 400;
const ACTIVE_TRIP = ["requested", "offered", "assigned", "arrived", "ongoing"];

async function sendRideReminders() {
  const now = new Date();
  const slot = rideReminderSlot(now);
  if (!slot) return 0;
  // Drivers seen in the last hour (parked phones only report location when moving).
  const fresh = new Date(now.getTime() - 60 * 60_000).toISOString();
  const { count: onlineDrivers } = await supabaseAdmin.from("drivers").select("id", { count: "exact", head: true })
    .eq("online", true).eq("busy", false).eq("is_deleted", false).gte("last_seen", fresh);
  if ((onlineDrivers ?? 0) < RIDE_REMINDER_MIN_FRESH_DRIVERS) return 0;

  const today = sast(now).date;
  const dayAgo = new Date(now.getTime() - 24 * 3600 * 1000).toISOString();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 3600 * 1000).toISOString();
  const [{ data: tokenRows }, { data: customers }, { data: recentTrips }, { data: activeTrips }, { data: history }] = await Promise.all([
    supabaseAdmin.from("fcm_tokens").select("user_id").eq("role", "customer").eq("is_active", true).limit(5000),
    supabaseAdmin.from("customers").select("id,auth_user_id").eq("ride_reminders", true).not("auth_user_id", "is", null).limit(10000),
    supabaseAdmin.from("trips").select("customer_id").gte("created_at", dayAgo).limit(5000),
    supabaseAdmin.from("trips").select("customer_id").in("status", ACTIVE_TRIP).limit(2000),
    supabaseAdmin.from("app_notifications").select("user_id,event_key,created_at")
      .eq("role", "customer").gte("created_at", weekAgo).like("event_key", "ride-reminder:%").limit(10000),
  ]);
  const withTokens = new Set((tokenRows ?? []).map((t) => String(t.user_id)));
  const skip = new Set([...(recentTrips ?? []), ...(activeTrips ?? [])].map((t) => String(t.customer_id)));
  const sent = new Map<string, { at: number[]; dates: string[] }>();
  for (const row of history ?? []) {
    const entry = sent.get(String(row.user_id)) ?? { at: [], dates: [] };
    entry.at.push(Date.parse(row.created_at));
    entry.dates.push(String(row.event_key).split(":")[1] ?? "");
    sent.set(String(row.user_id), entry);
  }
  const due = (customers ?? []).filter((c) => {
    const userId = String(c.auth_user_id);
    if (skip.has(String(c.id)) || !withTokens.has(userId)) return false;
    const entry = sent.get(userId) ?? { at: [], dates: [] };
    return mayRemind(entry.at, now.getTime(), today, entry.dates);
  }).slice(0, MAX_CUSTOMER_PUSHES_PER_RUN);

  // Small batches so we don't flood Firebase or the database.
  for (let i = 0; i < due.length; i += 10) {
    await Promise.allSettled(due.slice(i, i + 10).map((c) => sendPushSafe({
      userIds: [String(c.auth_user_id)], role: "customer", title: slot.title, body: slot.body,
      url: "/book", data: { type: "ride_reminder", slot: slot.key },
      notificationEventKey: `ride-reminder:${today}:${slot.key}`,
    })));
  }
  console.info("[engagement] ride reminders sent", { slot: slot.key, onlineDrivers, sent: due.length });
  return due.length;
}

async function sentEventKeys(prefix: string) {
  const { data } = await supabaseAdmin.from("app_notifications")
    .select("event_key,created_at").like("event_key", `${prefix}%`).limit(5000);
  return data ?? [];
}

/** Hourly cron: onboarding reminders for drivers, weekly "drivers online" nudge for idle customers. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }
  if (!withinFriendlyHours()) {
    const customerPushes = await sendRideReminders();
    return NextResponse.json({ ok: true, skipped: "driver reminders outside 08:00-19:00 SAST", customerPushes });
  }

  // 1. Driver onboarding reminders (old-system drivers, drafts, corrections).
  const { data: accounts } = await supabaseAdmin.from("driver_accounts").select("user_id,driver_id");
  const { data: drivers } = await supabaseAdmin.from("drivers").select("id,is_deleted,status");
  const { data: apps } = await supabaseAdmin.from("phase6_applications").select("driver_id,status,cycle");
  const latest = new Map<string, { status: string; cycle: number }>();
  for (const a of apps ?? []) {
    const cur = latest.get(a.driver_id);
    if (!cur || a.cycle > cur.cycle) latest.set(a.driver_id, a);
  }
  const live = new Map((drivers ?? []).filter((d) => !d.is_deleted && d.status !== "inactive").map((d) => [d.id, d]));
  const sent = await sentEventKeys("onboarding-reminder:");
  const sentByDriver = new Map<string, number[]>();
  for (const s of sent) {
    const id = String(s.event_key).split(":")[1];
    sentByDriver.set(id, [...(sentByDriver.get(id) ?? []), Date.parse(s.created_at)]);
  }
  let driverReminders = 0;
  for (const acc of accounts ?? []) {
    if (driverReminders >= MAX_DRIVER_REMINDERS_PER_RUN) break;
    if (!live.has(acc.driver_id)) continue;
    const status = latest.get(acc.driver_id)?.status ?? null;
    if (!needsOnboardingReminder(status)) continue;
    const n = dueOnboardingReminder(sentByDriver.get(acc.driver_id) ?? []);
    if (!n) continue;
    const copy = onboardingReminderCopy(status);
    await sendPushSafe({
      userIds: [acc.user_id], role: "driver", title: copy.title, body: copy.body, url: "/driver/onboarding",
      data: { type: "onboarding_reminder" }, notificationEventKey: `onboarding-reminder:${acc.driver_id}:${n}`,
    });
    driverReminders += 1;
  }

  // 2. Customer ride reminders (see rideReminderPolicy): timed messages, only when
  // drivers really are online, max 1/day and 3/week, never to people who turned them off.
  const customerPushes = await sendRideReminders();

  return NextResponse.json({ ok: true, driverReminders, customerPushes });
}
