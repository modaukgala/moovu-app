import { NextResponse } from "next/server";
import { driverPhotoUrl } from "@/lib/drivers/driverPhoto";
import { carPictureUrl } from "@/lib/vehicles/carPictures";
import { getAuthenticatedCustomer } from "@/lib/customer/server";

type CustomerTripStatusRow = {
  id: string;
  customer_id: string;
  rider_name: string | null;
  rider_phone: string | null;
  pickup_address: string | null;
  dropoff_address: string | null;
  pickup_lat: number | null;
  pickup_lng: number | null;
  dropoff_lat: number | null;
  dropoff_lng: number | null;
  payment_method: string | null;
  distance_km: number | null;
  duration_min: number | null;
  fare_amount: number | null;
  status: string;
  driver_id: string | null;
  offer_status: string | null;
  offer_expires_at: string | null;
  dispatch_cycle?: number | null;
  start_otp: string | null;
  end_otp: string | null;
  start_otp_verified: boolean | null;
  end_otp_verified: boolean | null;
  created_at: string | null;
  cancel_reason: string | null;
  scheduled_for: string | null;
  scheduled_driver_id?: string | null;
  scheduled_release_at: string | null;
  ride_type: string | null;
  schedule_status: string | null;
  cancellation_fee_amount: number | null;
  stops?: unknown;
  original_fare?: number | null;
  final_add_stop_increase?: number | null;
  final_fare?: number | null;
  stop_waiting_fee?: number | null;
  estimated_fare?: number | null;
  fare_adjustment_amount?: number | null;
  fare_adjustment_reason?: string | null;
  fare_finalized_at?: string | null;
  current_fare?: number | null;
  actual_distance_km?: number | null;
  actual_duration_min?: number | null;
  actual_fare_breakdown?: unknown;
  fare_breakdown?: unknown;
};

type CustomerTripDriverRow = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  lat: number | null;
  lng: number | null;
  last_seen: string | null;
  vehicle_make: string | null;
  vehicle_model: string | null;
  vehicle_year: string | null;
  vehicle_color: string | null;
  vehicle_registration: string | null;
  verification_status?: string | null;
  completed_trips_count?: number;
  average_rating?: number | null;
  photo_url?: string | null;
  car_image_url?: string | null;
};

type TripEventRow = {
  id: string;
  event_type: string;
  message: string | null;
  old_status: string | null;
  new_status: string | null;
  created_at: string;
};

function isMissingStopsColumn(error: { code?: string; message?: string } | null | undefined) {
  const message = String(error?.message ?? "").toLowerCase();
  return error?.code === "42703" && (
    message.includes("stops") ||
    message.includes("original_fare") ||
    message.includes("final_add_stop_increase") ||
    message.includes("final_fare") ||
    message.includes("stop_waiting_fee") ||
    message.includes("estimated_fare") ||
    message.includes("fare_adjustment_amount") ||
    message.includes("fare_adjustment_reason") ||
    message.includes("fare_finalized_at") ||
    message.includes("dispatch_cycle") ||
    message.includes("current_fare") ||
    message.includes("actual_distance_km") ||
    message.includes("actual_duration_min") ||
    message.includes("actual_fare_breakdown") ||
    message.includes("fare_breakdown")
  );
}

function isMissingRevieweeRoleColumn(error: { code?: string; message?: string } | null | undefined) {
  const message = String(error?.message ?? "").toLowerCase();
  return error?.code === "42703" && (message.includes("reviewee_role") || message.includes("reviewer_role"));
}

const DRIVER_VISIBLE_STATUSES = new Set([
  "assigned",
  "arrived",
  "ongoing",
  "completed",
  "cancelled",
]);

function buildTrackingState(params: {
  trip: CustomerTripStatusRow;
  driver: CustomerTripDriverRow | null;
}) {
  const { trip, driver } = params;

  const lastSeen = driver?.last_seen ? new Date(driver.last_seen).getTime() : null;
  const freshnessSeconds =
    lastSeen != null ? Math.max(0, Math.floor((Date.now() - lastSeen) / 1000)) : null;

  let liveState = "waiting";
  if (trip.status === "offered" || trip.status === "assigned") liveState = "driver_on_the_way";
  if (trip.status === "arrived") liveState = "driver_arrived";
  if (trip.status === "ongoing") liveState = "trip_in_progress";
  if (trip.status === "completed") liveState = "trip_completed";
  if (trip.status === "cancelled") liveState = "trip_cancelled";
  if (trip.status === "scheduled") liveState = "scheduled";

  const driverFresh = freshnessSeconds == null ? false : freshnessSeconds <= 90;

  return {
    liveState,
    driverFresh,
    freshnessSeconds,
    driverLastSeen: driver?.last_seen ?? null,
    startOtpVerified: !!trip.start_otp_verified,
    endOtpVerified: !!trip.end_otp_verified,
    scheduledFor: trip.scheduled_for ?? null,
    scheduledReleaseAt: trip.scheduled_release_at ?? null,
  };
}

export async function GET(req: Request) {
  try {
    const auth = await getAuthenticatedCustomer(req);

    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
    }

    const url = new URL(req.url);
    const tripId = String(url.searchParams.get("tripId") ?? "").trim();

    if (!tripId) {
      return NextResponse.json({ ok: false, error: "Missing tripId" }, { status: 400 });
    }

    let tripQuery = await auth.supabaseAdmin
      .from("trips")
      .select(`
        id,
        customer_id,
        rider_name,
        rider_phone,
        pickup_address,
        dropoff_address,
        pickup_lat,
        pickup_lng,
        dropoff_lat,
        dropoff_lng,
        payment_method,
        distance_km,
        duration_min,
        fare_amount,
        status,
        driver_id,
        offer_status,
        offer_expires_at,
        dispatch_cycle,
        start_otp,
        end_otp,
        start_otp_verified,
        end_otp_verified,
        created_at,
        cancel_reason,
        scheduled_for,
        scheduled_driver_id,
        scheduled_release_at,
        ride_type,
        schedule_status,
        cancellation_fee_amount,
        stops,
        original_fare,
        final_add_stop_increase,
        final_fare,
        stop_waiting_fee,
        estimated_fare,
        fare_adjustment_amount,
        fare_adjustment_reason,
        fare_finalized_at,
        current_fare,
        actual_distance_km,
        actual_duration_min,
        actual_fare_breakdown,
        fare_breakdown
      `)
      .eq("id", tripId)
      .eq("customer_id", auth.customer.id)
      .maybeSingle();

    if (isMissingStopsColumn(tripQuery.error)) {
      tripQuery = await auth.supabaseAdmin
        .from("trips")
        .select(`
          id,
          customer_id,
          rider_name,
          rider_phone,
          pickup_address,
          dropoff_address,
          pickup_lat,
          pickup_lng,
          dropoff_lat,
          dropoff_lng,
          payment_method,
          distance_km,
          duration_min,
          fare_amount,
          status,
          driver_id,
          offer_status,
          offer_expires_at,
          start_otp,
          end_otp,
          start_otp_verified,
          end_otp_verified,
          created_at,
          cancel_reason,
          scheduled_for,
          scheduled_driver_id,
          scheduled_release_at,
          ride_type,
          schedule_status,
          cancellation_fee_amount
        `)
        .eq("id", tripId)
        .eq("customer_id", auth.customer.id)
        .maybeSingle();
    }

    const { data: trip, error: tripErr } = tripQuery;

    if (tripErr) {
      return NextResponse.json({ ok: false, error: tripErr.message }, { status: 500 });
    }

    if (!trip) {
      return NextResponse.json({ ok: false, error: "Trip not found." }, { status: 404 });
    }

    const typedTrip = trip as CustomerTripStatusRow;
    let driver: CustomerTripDriverRow | null = null;
    if (trip.driver_id && DRIVER_VISIBLE_STATUSES.has(trip.status)) {
      const { data: driverRow } = await auth.supabaseAdmin
        .from("drivers")
        .select(`
          id,
          first_name,
          last_name,
          phone,
          lat,
          lng,
          last_seen,
          vehicle_make,
          vehicle_model,
          vehicle_year,
          vehicle_color,
          vehicle_registration,
          verification_status
        `)
        .eq("id", trip.driver_id)
        .maybeSingle();

      driver = (driverRow as CustomerTripDriverRow | null) ?? null;

      if (driver?.id) {
        const { count: completedTripsCount } = await auth.supabaseAdmin
          .from("trips")
          .select("id", { count: "exact", head: true })
          .eq("driver_id", driver.id)
          .eq("status", "completed");

        const { data: driverTripsForRating } = await auth.supabaseAdmin
          .from("trips")
          .select("id")
          .eq("driver_id", driver.id)
          .eq("status", "completed")
          .limit(100);

        let averageRating: number | null = null;
        const ratedTripIds = (driverTripsForRating ?? [])
          .map((row) => row.id)
          .filter((id): id is string => typeof id === "string" && id.length > 0);

        if (ratedTripIds.length > 0) {
          let driverRatingsResult = await auth.supabaseAdmin
            .from("trip_ratings")
            .select("rating")
            .in("trip_id", ratedTripIds)
            .eq("reviewee_role", "driver");

          if (isMissingRevieweeRoleColumn(driverRatingsResult.error)) {
            driverRatingsResult = await auth.supabaseAdmin
              .from("trip_ratings")
              .select("rating")
              .in("trip_id", ratedTripIds);
          }

          const ratingValues = (driverRatingsResult.data ?? [])
            .map((row) => Number(row.rating))
            .filter((value) => Number.isFinite(value));

          if (ratingValues.length > 0) {
            averageRating =
              Math.round(
                (ratingValues.reduce((sum, value) => sum + value, 0) / ratingValues.length) * 10
              ) / 10;
          }
        }

        driver = {
          ...driver,
          completed_trips_count: completedTripsCount ?? 0,
          average_rating: averageRating,
          photo_url: await driverPhotoUrl(auth.supabaseAdmin, driver.id),
          car_image_url: await carPictureUrl(auth.supabaseAdmin, { make: driver.vehicle_make, model: driver.vehicle_model, color: driver.vehicle_color, year: driver.vehicle_year }),
        };
      }
    }

    const { data: events } = await auth.supabaseAdmin
      .from("trip_events")
      .select("id,event_type,message,old_status,new_status,created_at")
      .eq("trip_id", tripId)
      .order("created_at", { ascending: false });

    let ratingResult = await auth.supabaseAdmin
      .from("trip_ratings")
      .select("id,rating,comment")
      .eq("trip_id", tripId)
      .eq("reviewer_role", "customer")
      .maybeSingle();

    if (isMissingRevieweeRoleColumn(ratingResult.error)) {
      ratingResult = await auth.supabaseAdmin
        .from("trip_ratings")
        .select("id,rating,comment")
        .eq("trip_id", tripId)
        .maybeSingle();
    }

    const typedEvents = ((events ?? []) as TripEventRow[]);
    const completedEvent = typedEvents.find((event) => event.event_type === "trip_completed");

    return NextResponse.json({
      ok: true,
      trip: {
        ...trip,
        current_fare: typedTrip.final_fare ?? typedTrip.fare_amount,
        completed_at: completedEvent?.created_at ?? null,
      },
      driver,
      events: typedEvents,
      rating: ratingResult.data ?? null,
      tracking: buildTrackingState({ trip: typedTrip, driver }),
      customer: {
        id: auth.customer.id,
        first_name: auth.customer.first_name,
        last_name: auth.customer.last_name,
        phone: auth.customer.phone,
      },
    });
  } catch (e: unknown) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : "Server error." },
      { status: 500 }
    );
  }
}
