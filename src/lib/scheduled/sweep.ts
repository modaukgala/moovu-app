import "server-only";

import { supabaseAdmin } from "@/lib/supabase/admin";
import { dispatchVerifiedOnlineTrip } from "@/lib/payments/yoco/dispatch";
import { notifyAdmins, notifyCustomerForTrip } from "@/lib/push-notify";
import { sendPushSafe } from "@/lib/push-server";
import { refundCents, SCHEDULE_ACTIVATE_MIN, SCHEDULE_CHECKIN_MIN, SCHEDULE_NO_DRIVER_GRACE_MIN } from "@/lib/scheduled/policy";

const ACTIVE = ["requested", "offered"];
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" });

async function driverUserId(driverId: string | null | undefined) {
  if (!driverId) return null;
  const { data } = await supabaseAdmin.from("driver_accounts").select("user_id").eq("driver_id", driverId).maybeSingle();
  return data?.user_id ? String(data.user_id) : null;
}

async function paidAttempt(tripId: string) {
  const { data } = await supabaseAdmin.from("online_payment_attempts").select("id,amount_cents")
    .eq("trip_id", tripId).eq("state", "SUCCEEDED").order("created_at", { ascending: true }).limit(1).maybeSingle();
  return data ?? null;
}

/** Creates a refund request for a cancelled scheduled ride at the policy amount (90% or 100%). */
export async function requestScheduledRefund(tripId: string, customerId: string, reason: "customer_cancelled" | "no_driver") {
  const { data, error } = await supabaseAdmin.rpc("moovu_request_customer_refund", {
    p_trip_id: tripId, p_customer_id: customerId,
    p_reason: reason === "no_driver" ? "Scheduled ride: no driver found (full refund)" : "Scheduled ride cancelled by customer (90% refund)",
    p_note: null,
  });
  if (error) { console.error("[scheduled] refund request failed", { tripId, code: error.code }); return null; }
  const row = data as { id?: string; amount_cents?: number; replayed?: boolean } | null;
  if (row?.id && !row.replayed && row.amount_cents != null) {
    const amount = refundCents(Number(row.amount_cents), reason);
    await supabaseAdmin.from("customer_refund_requests").update({ amount_cents: amount }).eq("id", row.id).eq("status", "REQUESTED");
    return { id: row.id, amountCents: amount };
  }
  return row?.id ? { id: row.id, amountCents: Number(row.amount_cents ?? 0) } : null;
}

/**
 * Runs every minute (from the dispatch job):
 *  1. 20 min before pickup: release paid rides to drivers (reserving driver first) and tell them it's time to go.
 *  2. Unpaid scheduled rides at release time are cancelled.
 *  3. 5 min before: ask the assigned driver if they're on their way.
 *  4. 10 min after pickup with no driver: cancel, full refund request, tell customer and admin.
 */
export async function sweepScheduledRides(now = new Date()) {
  const result = { released: 0, unpaid: 0, checkins: 0, noDriver: 0 };

  const { data: due } = await supabaseAdmin.from("trips")
    .select("id,customer_id,scheduled_for,scheduled_driver_id,pickup_address,rider_name")
    .eq("status", "scheduled")
    .lte("scheduled_for", new Date(now.getTime() + SCHEDULE_ACTIVATE_MIN * 60_000).toISOString())
    .order("scheduled_for", { ascending: true }).limit(20);

  for (const trip of due ?? []) {
    const attempt = await paidAttempt(trip.id);
    if (!attempt) {
      await supabaseAdmin.from("trips").update({ status: "cancelled", schedule_status: "cancelled", cancelled_at: now.toISOString(), cancel_reason: "Scheduled ride was not paid" })
        .eq("id", trip.id).eq("status", "scheduled");
      await notifyCustomerForTrip(trip.id, "Scheduled ride cancelled", "Your scheduled ride was cancelled because payment wasn't completed.", `/ride/${trip.id}`).catch(() => null);
      result.unpaid += 1;
      continue;
    }
    const { data: released } = await supabaseAdmin.from("trips")
      .update({ status: "requested", ride_type: "now", schedule_status: "released", released_at: now.toISOString(), scheduled_golive_sent_at: now.toISOString() })
      .eq("id", trip.id).eq("status", "scheduled").select("id").maybeSingle();
    if (!released) continue;
    await supabaseAdmin.from("trip_events").insert({ trip_id: trip.id, event_type: "scheduled_trip_released", message: "Scheduled ride released to drivers.", old_status: "scheduled", new_status: "requested" }).then(() => null, () => null);

    const reservedUser = await driverUserId(trip.scheduled_driver_id);
    if (reservedUser) {
      await sendPushSafe({ userIds: [reservedUser], role: "driver", title: "Time to go: scheduled pickup",
        body: `Accept your scheduled ride now and head to ${trip.pickup_address ?? "the pickup"} for ${time(trip.scheduled_for)}.`, url: "/driver" }).catch(() => null);
    }
    try {
      await dispatchVerifiedOnlineTrip(attempt.id, { preferredDriverId: trip.scheduled_driver_id });
    } catch (error) {
      console.error("[scheduled] release dispatch failed", { tripId: trip.id, reason: error instanceof Error ? error.message : "unknown" });
    }
    result.released += 1;
  }

  // 5 minutes before: "are you on your way?"
  const { data: soon } = await supabaseAdmin.from("trips")
    .select("id,scheduled_for,driver_id,rider_name,pickup_address")
    .not("scheduled_for", "is", null).is("scheduled_checkin_sent_at", null).eq("status", "assigned")
    .lte("scheduled_for", new Date(now.getTime() + SCHEDULE_CHECKIN_MIN * 60_000).toISOString())
    .gte("scheduled_for", new Date(now.getTime() - 30 * 60_000).toISOString()).limit(20);
  for (const trip of soon ?? []) {
    const { data: marked } = await supabaseAdmin.from("trips").update({ scheduled_checkin_sent_at: now.toISOString() })
      .eq("id", trip.id).is("scheduled_checkin_sent_at", null).select("id").maybeSingle();
    if (!marked) continue;
    const user = await driverUserId(trip.driver_id);
    if (user) {
      await sendPushSafe({ userIds: [user], role: "driver", title: "Are you on your way?",
        body: `${String(trip.rider_name ?? "Your rider").split(" ")[0]} is expecting you at ${time(trip.scheduled_for)} — ${trip.pickup_address ?? "pickup"}.`, url: "/driver" }).catch(() => null);
    }
    result.checkins += 1;
  }

  // 10 minutes after pickup time and still no driver: cancel with a full refund request.
  const { data: stuck } = await supabaseAdmin.from("trips")
    .select("id,customer_id,scheduled_for")
    .not("scheduled_for", "is", null).in("status", ACTIVE).is("driver_id", null)
    .lte("scheduled_for", new Date(now.getTime() - SCHEDULE_NO_DRIVER_GRACE_MIN * 60_000).toISOString())
    .gte("scheduled_for", new Date(now.getTime() - 24 * 3600_000).toISOString()).limit(20);
  for (const trip of stuck ?? []) {
    const { data: cancelled } = await supabaseAdmin.from("trips")
      .update({ status: "cancelled", schedule_status: "no_driver", cancelled_at: now.toISOString(), cancel_reason: "No driver found for scheduled ride" })
      .eq("id", trip.id).in("status", ACTIVE).is("driver_id", null).select("id").maybeSingle();
    if (!cancelled) continue;
    await supabaseAdmin.from("driver_trip_offers").update({ status: "cancelled", cancelled_at: now.toISOString() })
      .eq("trip_id", trip.id).in("status", ["pending", "shown"]).then(() => null, () => null);
    const refund = trip.customer_id ? await requestScheduledRefund(trip.id, String(trip.customer_id), "no_driver") : null;
    await notifyCustomerForTrip(trip.id, "Sorry, no driver was available",
      `We couldn't find a driver for your scheduled ride. ${refund ? `A full refund of R${(refund.amountCents / 100).toFixed(2)} has been requested for you.` : "MOOVU will refund you in full."}`,
      `/ride/${trip.id}`).catch(() => null);
    await notifyAdmins("Scheduled ride: no driver", `Trip ${trip.id.slice(0, 8)} was cancelled with no driver. Full refund request created.`, "/admin/payments").catch(() => null);
    result.noDriver += 1;
  }

  if (result.released || result.unpaid || result.checkins || result.noDriver) console.info("[scheduled] sweep", result);
  return result;
}
