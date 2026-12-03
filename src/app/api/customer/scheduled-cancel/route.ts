import { NextResponse } from "next/server";
import { getAuthenticatedCustomer } from "@/lib/customer/server";
import { notifyAdmins } from "@/lib/push-notify";
import { sendPushSafe } from "@/lib/push-server";
import { canCustomerCancel, SCHEDULE_CANCEL_REFUND_PERCENT } from "@/lib/scheduled/policy";
import { requestScheduledRefund } from "@/lib/scheduled/sweep";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** Customer cancels a scheduled ride (allowed until 30 min before). A 90% refund request goes to admin. */
export async function POST(req: Request) {
  const auth = await getAuthenticatedCustomer(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const body = (await req.json().catch(() => null)) as { tripId?: string } | null;
  const tripId = String(body?.tripId ?? "");
  const db = auth.supabaseAdmin;
  const { data: trip } = await db.from("trips").select("id,status,scheduled_for,scheduled_driver_id,customer_id")
    .eq("id", tripId).eq("customer_id", auth.customer.id).maybeSingle();
  if (!trip) return NextResponse.json({ ok: false, error: "Ride not found." }, { status: 404, headers: NO_STORE });
  if (trip.status !== "scheduled" || !trip.scheduled_for) {
    return NextResponse.json({ ok: false, error: "This ride can no longer be cancelled here." }, { status: 409, headers: NO_STORE });
  }
  if (!canCustomerCancel(new Date(trip.scheduled_for))) {
    return NextResponse.json({ ok: false, error: "Scheduled rides can only be cancelled up to 30 minutes before pickup." }, { status: 409, headers: NO_STORE });
  }
  const { data: cancelled } = await db.from("trips").update({
    status: "cancelled", schedule_status: "cancelled", cancelled_at: new Date().toISOString(),
    cancelled_by: "customer", cancel_reason: "Customer cancelled scheduled ride",
  }).eq("id", trip.id).eq("status", "scheduled").select("id").maybeSingle();
  if (!cancelled) return NextResponse.json({ ok: false, error: "Could not cancel. Try again." }, { status: 409, headers: NO_STORE });

  await db.from("trip_events").insert({ trip_id: trip.id, event_type: "scheduled_cancelled", message: "Customer cancelled the scheduled ride.", old_status: "scheduled", new_status: "cancelled" }).then(() => null, () => null);
  const refund = await requestScheduledRefund(trip.id, auth.customer.id, "customer_cancelled");
  if (trip.scheduled_driver_id) {
    const { data: acc } = await db.from("driver_accounts").select("user_id").eq("driver_id", trip.scheduled_driver_id).maybeSingle();
    if (acc?.user_id) await sendPushSafe({ userIds: [String(acc.user_id)], role: "driver", title: "Scheduled ride cancelled", body: "The rider cancelled a scheduled ride you reserved.", url: "/driver" }).catch(() => null);
  }
  await notifyAdmins("Scheduled ride cancelled", `A customer cancelled a scheduled ride.${refund ? ` Refund request: R${(refund.amountCents / 100).toFixed(2)} (${SCHEDULE_CANCEL_REFUND_PERCENT}%).` : ""}`, "/admin/payments").catch(() => null);
  return NextResponse.json({ ok: true, refundCents: refund?.amountCents ?? null }, { headers: NO_STORE });
}
