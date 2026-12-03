import { NextResponse } from "next/server";
import { getDriverIdForUser, getUserFromBearer } from "@/app/api/driver/utils";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { notifyAdmins, notifyCustomerForTrip } from "@/lib/push-notify";
import { canDriverRelease, SCHEDULE_ACTIVATE_MIN, SCHEDULE_MAX_DAYS } from "@/lib/scheduled/policy";

const NO_STORE = { "Cache-Control": "private, no-store" };

async function paidTripIds(ids: string[]) {
  if (!ids.length) return new Set<string>();
  const { data } = await supabaseAdmin.from("online_payment_attempts").select("trip_id").in("trip_id", ids).eq("state", "SUCCEEDED");
  return new Set((data ?? []).map((r) => String(r.trip_id)));
}

/** Driver: paid scheduled rides in the next 7 days that are free to reserve, or reserved by this driver. */
export async function GET(req: Request) {
  const user = await getUserFromBearer(req);
  if (!user) return NextResponse.json({ ok: false, error: "Please sign in." }, { status: 401, headers: NO_STORE });
  const driverId = await getDriverIdForUser(user.id);
  if (!driverId) return NextResponse.json({ ok: false, error: "Driver account not linked." }, { status: 403, headers: NO_STORE });
  const now = Date.now();
  const { data, error } = await supabaseAdmin.from("trips")
    .select("id,scheduled_for,pickup_address,dropoff_address,distance_km,duration_min,fare_amount,ride_option,scheduled_driver_id,rider_name")
    .eq("status", "scheduled")
    .gte("scheduled_for", new Date(now + SCHEDULE_ACTIVATE_MIN * 60_000).toISOString())
    .lte("scheduled_for", new Date(now + SCHEDULE_MAX_DAYS * 24 * 3600_000).toISOString())
    .or(`scheduled_driver_id.is.null,scheduled_driver_id.eq.${driverId}`)
    .order("scheduled_for", { ascending: true }).limit(30);
  if (error) return NextResponse.json({ ok: false, error: "Could not load scheduled rides." }, { status: 500, headers: NO_STORE });
  const paid = await paidTripIds((data ?? []).map((t) => t.id));
  const rides = (data ?? []).filter((t) => paid.has(t.id)).map((t) => ({
    id: t.id, scheduledFor: t.scheduled_for, pickup: t.pickup_address, dropoff: t.dropoff_address,
    distanceKm: t.distance_km, durationMin: t.duration_min, fare: t.fare_amount, rideOption: t.ride_option,
    riderFirstName: String(t.rider_name ?? "").trim().split(/\s+/)[0] || null,
    mine: t.scheduled_driver_id === driverId,
    canRelease: t.scheduled_driver_id === driverId && canDriverRelease(new Date(t.scheduled_for)),
  }));
  return NextResponse.json({ ok: true, rides }, { headers: NO_STORE });
}

/** Driver reserves ({ action: "reserve" }) or drops ({ action: "release" }) a scheduled ride. */
export async function POST(req: Request) {
  const user = await getUserFromBearer(req);
  if (!user) return NextResponse.json({ ok: false, error: "Please sign in." }, { status: 401, headers: NO_STORE });
  const driverId = await getDriverIdForUser(user.id);
  if (!driverId) return NextResponse.json({ ok: false, error: "Driver account not linked." }, { status: 403, headers: NO_STORE });
  const body = (await req.json().catch(() => null)) as { tripId?: string; action?: string } | null;
  const tripId = String(body?.tripId ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) return NextResponse.json({ ok: false, error: "Unknown ride." }, { status: 400, headers: NO_STORE });

  const { data: driver } = await supabaseAdmin.from("drivers").select("status,first_name").eq("id", driverId).maybeSingle();
  if (driver?.status !== "approved") return NextResponse.json({ ok: false, error: "Only approved drivers can reserve rides." }, { status: 403, headers: NO_STORE });

  if (body?.action === "release") {
    const { data: trip } = await supabaseAdmin.from("trips").select("scheduled_for,scheduled_driver_id").eq("id", tripId).maybeSingle();
    if (!trip || trip.scheduled_driver_id !== driverId) return NextResponse.json({ ok: false, error: "This ride isn't reserved by you." }, { status: 409, headers: NO_STORE });
    if (!canDriverRelease(new Date(trip.scheduled_for))) {
      return NextResponse.json({ ok: false, error: "It's less than an hour to pickup, so you can't drop this ride now. Contact MOOVU on WhatsApp if you can't make it." }, { status: 409, headers: NO_STORE });
    }
    await supabaseAdmin.from("trips").update({ scheduled_driver_id: null, scheduled_claimed_at: null })
      .eq("id", tripId).eq("scheduled_driver_id", driverId).eq("status", "scheduled");
    await notifyAdmins("Scheduled ride dropped", `${driver?.first_name ?? "A driver"} dropped a scheduled ride (${tripId.slice(0, 8)}). It's open again.`, "/admin/trips").catch(() => null);
    return NextResponse.json({ ok: true, reserved: false }, { headers: NO_STORE });
  }

  const paid = await paidTripIds([tripId]);
  if (!paid.has(tripId)) return NextResponse.json({ ok: false, error: "This ride isn't available." }, { status: 409, headers: NO_STORE });
  // Only one driver can win: the update only matches while nobody has reserved it.
  const { data: won } = await supabaseAdmin.from("trips")
    .update({ scheduled_driver_id: driverId, scheduled_claimed_at: new Date().toISOString() })
    .eq("id", tripId).eq("status", "scheduled").is("scheduled_driver_id", null)
    .gte("scheduled_for", new Date(Date.now() + SCHEDULE_ACTIVATE_MIN * 60_000).toISOString())
    .select("id,scheduled_for").maybeSingle();
  if (!won) return NextResponse.json({ ok: false, error: "Another driver already reserved this ride." }, { status: 409, headers: NO_STORE });
  const when = new Date(won.scheduled_for).toLocaleString("en-ZA", { weekday: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" });
  await notifyCustomerForTrip(tripId, "Driver confirmed for your scheduled ride",
    `${driver?.first_name ?? "A MOOVU driver"} will pick you up ${when}. We'll remind you before pickup.`, `/ride/${tripId}`).catch(() => null);
  return NextResponse.json({ ok: true, reserved: true }, { headers: NO_STORE });
}
