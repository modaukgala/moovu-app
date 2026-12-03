import { NextResponse } from "next/server";
import { riderRating } from "@/lib/ratings/riderRating";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { getUserFromBearer } from "@/app/api/driver/utils";
import { resolveDriverFinanceAuthority } from "@/lib/finance/phase2DriverEligibility";

const TRIP_SELECT =
  "id,driver_id,customer_id,rider_name,status,offer_status,offer_expires_at,pickup_address,dropoff_address,pickup_lat,pickup_lng,dropoff_lat,dropoff_lng,distance_km,duration_min,fare_amount,payment_method";
const TRIP_SELECT_WITH_STOPS =
  `${TRIP_SELECT},ride_option,stops,original_fare,final_add_stop_increase,final_fare,stop_waiting_fee`;

function isMissingStopsColumn(error: { code?: string; message?: string } | null | undefined) {
  const message = String(error?.message ?? "").toLowerCase();
  return error?.code === "42703" && (
    message.includes("stops") ||
    message.includes("original_fare") ||
    message.includes("final_add_stop_increase") ||
    message.includes("final_fare") ||
    message.includes("stop_waiting_fee") ||
    message.includes("ride_option")
  );
}

export async function GET(req: Request) {
  try {
    const user = await getUserFromBearer(req);
    if (!user) {
      return NextResponse.json({ ok: false, error: "Not logged in" }, { status: 401 });
    }

    const { data: mapping, error: mErr } = await supabaseAdmin
      .from("driver_accounts")
      .select("driver_id")
      .eq("user_id", user.id)
      .maybeSingle();

    if (mErr) {
      return NextResponse.json({ ok: false, error: mErr.message }, { status: 500 });
    }

    const driverId = mapping?.driver_id ?? null;
    if (!driverId) {
      return NextResponse.json({
        ok: false,
        code: "NOT_LINKED",
        error: "Your account is not linked to a driver yet.",
      });
    }


    const { data: driver, error: dErr } = await supabaseAdmin
      .from("drivers")
      .select("id,online,busy,status,subscription_status,subscription_expires_at")
      .eq("id", driverId)
      .maybeSingle();

    if (dErr || !driver) {
      return NextResponse.json({ ok: false, error: "Driver record not found" }, { status: 404 });
    }

    if (!driver.online || driver.busy) {
      return NextResponse.json({ ok: true, offer: null, info: "You are offline" });
    }

    const { data: wallet } = await supabaseAdmin.from("driver_wallets").select("balance_due").eq("driver_id", driverId).maybeSingle();
    const finance = await resolveDriverFinanceAuthority(supabaseAdmin, { driverId,
      subscriptionStatus: driver.subscription_status, subscriptionExpiresAt: driver.subscription_expires_at,
      legacyBalanceDue: Number(wallet?.balance_due ?? 0) });
    if (!finance.ok) return NextResponse.json({ ok: false, error: finance.error, code: finance.code }, { status: 503 });
    if (!finance.authority.financiallyEligible) return NextResponse.json({ ok: true, offer: null, info: "Financial eligibility inactive" });

    const { error } = await supabaseAdmin
      .from("driver_trip_offers")
      .select("trip_id")
      .eq("driver_id", driverId)
      .in("status", ["pending", "shown"])
      .limit(10);

    if (error) {
      console.error("[driver-offers] atomic offer table unavailable", { reason: error.message });
      return NextResponse.json(
        { ok: false, error: "Atomic dispatch migration is not active." },
        { status: 503 },
      );
    }

    // The client only reads offers. The protected dispatch worker owns
    // escalation and expiry when the atomic offer table is available.

    const nowIso = new Date().toISOString();
    const { data: offers, error: offerErr } = await supabaseAdmin
      .from("driver_trip_offers")
      .select("id,broadcast_round_id,trip_id,accept_deadline_at,offered_at,trips!inner(status,driver_id)")
      .eq("driver_id", driverId)
      .in("status", ["pending", "shown"])
      .gt("accept_deadline_at", nowIso)
      .in("trips.status", ["requested", "offered"])
      .is("trips.driver_id", null)
      .order("accept_deadline_at", { ascending: true }).order("id")
      .limit(1);

    if (offerErr) {
      return NextResponse.json({ ok: false, error: offerErr.message }, { status: 500 });
    }

    const offerRow = offers?.[0] ?? null;
    if (!offerRow?.trip_id) {
      return NextResponse.json({ ok: true, offer: null });
    }
    if (offerRow.broadcast_round_id) {
      const { error: receiptError } = await supabaseAdmin.rpc("record_driver_offer_receipt", {
        p_offer: offerRow.id, p_user: user.id, p_type: "FETCHED",
      });
      if (receiptError) console.warn("[broadcast] fetch receipt unavailable", { code: receiptError.code });
    }

    const { data: trip, error: tripErr } = await supabaseAdmin
      .from("trips")
      .select(TRIP_SELECT_WITH_STOPS)
      .eq("id", offerRow.trip_id)
      .maybeSingle();

    if (tripErr) {
      if (!isMissingStopsColumn(tripErr)) {
        return NextResponse.json({ ok: false, error: tripErr.message }, { status: 500 });
      }

      const { data: legacyTrip, error: legacyTripErr } = await supabaseAdmin
        .from("trips")
        .select(TRIP_SELECT)
        .eq("id", offerRow.trip_id)
        .maybeSingle();

      if (legacyTripErr) {
        return NextResponse.json({ ok: false, error: legacyTripErr.message }, { status: 500 });
      }

      return NextResponse.json({
        ok: true,
        offer: legacyTrip && !legacyTrip.driver_id && ["requested", "offered"].includes(legacyTrip.status) && Date.parse(offerRow.accept_deadline_at) > Date.now()
          ? { ...legacyTrip, offer_expires_at: offerRow.accept_deadline_at, dispatch_offer_id: offerRow.broadcast_round_id ? offerRow.id : undefined } : null,
      });
    }

    if (!trip || trip.driver_id || !["requested", "offered"].includes(String(trip.status ?? "").toLowerCase()) || !(Date.parse(offerRow.accept_deadline_at) > Date.now())) {
      return NextResponse.json({ ok: true, offer: null });
    }

    return NextResponse.json({
      ok: true,
      offer: { ...trip, rider_first_name: String((trip as { rider_name?: string | null }).rider_name ?? "").trim().split(/\s+/)[0] || null,
        rider_rating: await riderRating(supabaseAdmin, (trip as { customer_id?: string | null }).customer_id),
        offer_expires_at: offerRow.accept_deadline_at, dispatch_offer_id: offerRow.broadcast_round_id ? offerRow.id : undefined },
    });
  } catch (error: unknown) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "Server error" }, { status: 500 });
  }
}
