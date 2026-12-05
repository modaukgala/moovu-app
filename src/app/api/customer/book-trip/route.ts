import { NextResponse } from "next/server";
import { calculateFare } from "@/lib/fare/calculateFare";
import {
  MAX_TRIP_STOPS,
  calculateAddStopIncrease,
  calculateFinalJourneyFare,
  calculateStopWaitingFee,
  getRideOption,
  normalizeRideOptionId,
} from "@/lib/domain/fare";
import { getActiveManualSurge } from "@/lib/pricing/manualSurgeServer";
import { dispatchTrip } from "@/lib/dispatch/dispatchTrip";
import { fullCustomerName, normalizePhoneZA } from "@/lib/customer/auth";
import { getAuthenticatedCustomer } from "@/lib/customer/server";
import { notifyAdmins, notifyCustomerForTrip } from "@/lib/push-notify";
import { calculateDrivingRoute } from "@/lib/maps/routeService";
import { createRouteSignature } from "@/lib/maps/mapRequestPolicy";
import { verifyRouteQuote } from "@/lib/maps/routeQuote";
import { callPhase4Rpc } from "@/lib/server/phase4Rpc";
import { calculatePhase5Fare, phase5PolicyActive, phase5ServiceFeeTierBps } from "@/lib/finance/phase5Fare";
import { fareQuoteAcceptable, priceStandardFare, universalFareIncreaseEnabled } from "@/lib/pricing/universalFare";
import { normalizeCustomerPaymentMethod } from "@/lib/payments/customerPaymentMethod";
import { SCHEDULED_RIDES_ENABLED } from "@/lib/release/releaseFlags";
import { activationAt, scheduleTimeProblem } from "@/lib/scheduled/policy";
import { ADMISSION_CLOSED_CODE, ADMISSION_CLOSED_MESSAGE, isAdmissionClosed } from "@/lib/maintenance/admission";

function generateOtp() {
  return Math.floor(1000 + Math.random() * 9000).toString();
}

function asNumber(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function pickFirstString(...values: Array<unknown>) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function parseScheduledDate(value: string | null) {
  if (!value) return null;
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return null;
  return dt;
}

function hasOkFlag(value: unknown): value is { ok?: boolean } {
  return typeof value === "object" && value !== null && "ok" in value;
}

function isMissingOptionalPricingColumn(
  error: { code?: string; message?: string } | null | undefined,
) {
  const message = String(error?.message ?? "").toLowerCase();
  return (
    error?.code === "42703" &&
    (message.includes("surge_label") ||
      message.includes("surge_multiplier") ||
      message.includes("fare_breakdown") ||
      message.includes("stops") ||
      message.includes("original_distance_km") ||
      message.includes("original_duration_min") ||
      message.includes("original_fare") ||
      message.includes("route_distance_km") ||
      message.includes("route_duration_min") ||
      message.includes("extra_stop_distance_km") ||
      message.includes("extra_stop_duration_min") ||
      message.includes("raw_add_stop_increase") ||
      message.includes("add_stop_discount_percent") ||
      message.includes("final_add_stop_increase") ||
      message.includes("stop_waiting_fee") ||
      message.includes("final_fare") ||
      message.includes("estimated_fare") ||
      message.includes("fare_adjustment_amount") ||
      message.includes("fare_adjustment_reason"))
  );
}

type StopPayload = {
  address?: string | null;
  placeId?: string | null;
  place_id?: string | null;
  lat?: number | null;
  lng?: number | null;
};

type BookTripBody = {
  passengerName?: string | null;
  passenger_name?: string | null;
  passengerPhone?: string | null;
  passenger_phone?: string | null;
  pickupAddress?: string | null;
  pickup_address?: string | null;
  pickup?: string | null;
  dropoffAddress?: string | null;
  dropoff_address?: string | null;
  dropoff?: string | null;
  pickupLat?: number | null;
  pickup_lat?: number | null;
  pickupLng?: number | null;
  pickup_lng?: number | null;
  dropoffLat?: number | null;
  dropoff_lat?: number | null;
  dropoffLng?: number | null;
  dropoff_lng?: number | null;
  paymentMethod?: string | null;
  payment_method?: string | null;
  distanceKm?: number | null;
  distance_km?: number | null;
  durationMin?: number | null;
  duration_min?: number | null;
  originalDistanceKm?: number | null;
  original_distance_km?: number | null;
  originalDurationMin?: number | null;
  original_duration_min?: number | null;
  stops?: StopPayload[] | null;
  rideType?: string | null;
  ride_type?: string | null;
  rideOption?: string | null;
  ride_option?: string | null;
  scheduledFor?: string | null;
  scheduled_for?: string | null;
  pickupInstruction?: string | null;
  pickup_instruction?: string | null;
  notes?: string | null;
  routeQuote?: string | null;
  phase5ExpectedTotalCents?: number | null;
  expectedRideFareCents?: number | null;
  expectedPricingVersion?: string | null;
  bookingKey?: string | null;
};

function normalizeStops(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, MAX_TRIP_STOPS)
    .map((stop) => {
      const item = (stop ?? {}) as StopPayload;
      return {
        address: pickFirstString(item.address),
        placeId: pickFirstString(item.placeId, item.place_id),
        lat: asNumber(item.lat),
        lng: asNumber(item.lng),
      };
    })
    .filter((stop) => stop.address && stop.lat != null && stop.lng != null);
}

function samePoint(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
) {
  return Math.abs(a.lat - b.lat) < 0.00008 && Math.abs(a.lng - b.lng) < 0.00008;
}

async function calculateServerRoute(params: {
  pickup: { lat: number; lng: number };
  dropoff: { lat: number; lng: number };
  stops: Array<{ lat: number; lng: number }>;
  actorKey: string;
}) {
  const route = await calculateDrivingRoute({
    origin: params.pickup,
    destination: params.dropoff,
    waypoints: params.stops,
    actorKey: params.actorKey,
  });
  return {
    originalDistanceKm: route.originalDistanceKm,
    originalDurationMin: route.originalDurationMin,
    distanceKm: route.distanceKm,
    durationMin: route.durationMin,
  };
}

export async function POST(req: Request) {
  try {
    const auth = await getAuthenticatedCustomer(req);

    if (!auth.ok) {
      return NextResponse.json(
        { ok: false, error: auth.error },
        { status: auth.status },
      );
    }

    if (auth.customer.status !== "active") {
      return NextResponse.json(
        { ok: false, error: "Your customer account is not active." },
        { status: 403 },
      );
    }

    const body = (await req.json()) as BookTripBody;

    const pickupAddress = pickFirstString(
      body.pickupAddress,
      body.pickup_address,
      body.pickup,
    );
    const dropoffAddress = pickFirstString(
      body.dropoffAddress,
      body.dropoff_address,
      body.dropoff,
    );

    const pickupLat = asNumber(body.pickupLat ?? body.pickup_lat);
    const pickupLng = asNumber(body.pickupLng ?? body.pickup_lng);
    const dropoffLat = asNumber(body.dropoffLat ?? body.dropoff_lat);
    const dropoffLng = asNumber(body.dropoffLng ?? body.dropoff_lng);
    const pickupInstruction = pickFirstString(
      body.pickupInstruction,
      body.pickup_instruction,
    ).slice(0, 240);

    const paymentMethod = normalizeCustomerPaymentMethod(
      pickFirstString(body.paymentMethod, body.payment_method) || "cash",
    );

    if (!paymentMethod) {
      return NextResponse.json(
        { ok: false, error: "Invalid payment method." },
        { status: 400 },
      );
    }

    const requiresOnlinePayment = paymentMethod === "online";

    const debt = await callPhase4Rpc<{
      booking_blocked: boolean;
      open_cents: number;
      remaining_rides: number;
      disputed: boolean;
    }>(
      auth.supabaseAdmin,
      "phase4_customer_debt_state",
      { p_customer_id: auth.customer.id },
      (value) =>
        typeof value.booking_blocked === "boolean" &&
        typeof value.open_cents === "number",
    );
    if (!debt.ok)
      return NextResponse.json(
        {
          ok: false,
          error: "Booking eligibility is unavailable. Please try again.",
        },
        { status: 503 },
      );
    if (debt.result.booking_blocked)
      return NextResponse.json(
        {
          ok: false,
          code: "PHASE4_BOOKING_BLOCKED",
          outstandingAmount: Number(debt.result.open_cents) / 100,
          error:
            "Resolve your outstanding cancellation or no-show fee before booking another ride.",
        },
        { status: 409 },
      );
    let distanceKm = asNumber(body.distanceKm ?? body.distance_km);
    let durationMin = asNumber(body.durationMin ?? body.duration_min);
    let originalDistanceKm =
      asNumber(body.originalDistanceKm ?? body.original_distance_km) ??
      distanceKm;
    let originalDurationMin =
      asNumber(body.originalDurationMin ?? body.original_duration_min) ??
      durationMin;
    const stops = normalizeStops(body.stops);

    const rideTypeRaw = pickFirstString(body.rideType, body.ride_type) || "now";
    const rideType = rideTypeRaw === "scheduled" ? "scheduled" : "now";
    if (rideType === "scheduled" && !SCHEDULED_RIDES_ENABLED) {
      return NextResponse.json(
        { ok: false, code: "SCHEDULED_RIDES_DISABLED", error: "Scheduled rides are temporarily unavailable. Please request a ride now." },
        { status: 409 },
      );
    }
    const rideOptionId = normalizeRideOptionId(
      pickFirstString(body.rideOption, body.ride_option),
    );
    const rideOption = getRideOption(rideOptionId);

    const scheduledForRaw = pickFirstString(
      body.scheduledFor,
      body.scheduled_for,
    );
    const scheduledDate =
      rideType === "scheduled" ? parseScheduledDate(scheduledForRaw) : null;
    const scheduledFor = scheduledDate ? scheduledDate.toISOString() : null;
    if (rideType === "scheduled") {
      const problem = scheduleTimeProblem(scheduledDate);
      if (problem) return NextResponse.json({ ok: false, code: "SCHEDULE_TIME_INVALID", error: problem }, { status: 400 });
      if (paymentMethod !== "online") {
        return NextResponse.json({ ok: false, code: "SCHEDULED_CARD_ONLY", error: "Scheduled rides are paid by card when you book." }, { status: 400 });
      }
    }

    if (!pickupAddress || !dropoffAddress) {
      return NextResponse.json(
        { ok: false, error: "Pickup and destination are required." },
        { status: 400 },
      );
    }

    if (
      pickupLat == null ||
      pickupLng == null ||
      dropoffLat == null ||
      dropoffLng == null
    ) {
      return NextResponse.json(
        {
          ok: false,
          error: "Pickup and destination coordinates are required.",
        },
        { status: 400 },
      );
    }

    if (
      Math.abs(pickupLat - dropoffLat) < 0.0005 &&
      Math.abs(pickupLng - dropoffLng) < 0.0005
    ) {
      return NextResponse.json(
        {
          ok: false,
          code: "SAME_PICKUP_DESTINATION",
          error: "Pickup and destination are the same. Choose where you're going.",
        },
        { status: 400 },
      );
    }

    if (distanceKm == null || durationMin == null) {
      return NextResponse.json(
        { ok: false, error: "Distance and duration are required." },
        { status: 400 },
      );
    }

    if (originalDistanceKm == null || originalDurationMin == null) {
      return NextResponse.json(
        {
          ok: false,
          error: "Original route distance and duration are required.",
        },
        { status: 400 },
      );
    }

    if (Array.isArray(body.stops) && body.stops.length > MAX_TRIP_STOPS) {
      return NextResponse.json(
        { ok: false, error: "A trip can have a maximum of 2 stops." },
        { status: 400 },
      );
    }

    const pickupPoint = { lat: pickupLat, lng: pickupLng };
    const dropoffPoint = { lat: dropoffLat, lng: dropoffLng };
    for (const [index, stop] of stops.entries()) {
      const point = { lat: stop.lat!, lng: stop.lng! };
      if (samePoint(point, pickupPoint)) {
        return NextResponse.json(
          {
            ok: false,
            error: `Stop ${index + 1} cannot be the same as pickup.`,
          },
          { status: 400 },
        );
      }
      if (samePoint(point, dropoffPoint)) {
        return NextResponse.json(
          {
            ok: false,
            error: `Stop ${index + 1} cannot be the same as final destination.`,
          },
          { status: 400 },
        );
      }
      const duplicate = stops.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          other.lat != null &&
          other.lng != null &&
          samePoint(point, { lat: other.lat, lng: other.lng }),
      );
      if (duplicate) {
        return NextResponse.json(
          { ok: false, error: "Duplicate stops are not allowed." },
          { status: 400 },
        );
      }
    }

    // A stop route can come back slightly shorter than the direct route
    // (map rounding / a smarter path). Never block: the fare is priced on the
    // direct route and extra stop distance is floored at zero.

    const stopPoints = stops.map((stop) => ({
      lat: stop.lat!,
      lng: stop.lng!,
    }));
    const expectedRouteSignature = createRouteSignature({
      origin: pickupPoint,
      destination: dropoffPoint,
      waypoints: stopPoints,
      travelMode: "driving",
    });
    const quotedRoute = verifyRouteQuote(
      body.routeQuote,
      expectedRouteSignature,
    );
    const serverRoute =
      quotedRoute ??
      (await calculateServerRoute({
        pickup: pickupPoint,
        dropoff: dropoffPoint,
        stops: stopPoints,
        actorKey: `customer-book-trip:${auth.customer.id}`,
      }).catch((error: unknown) => {
        console.error(
          "[book-trip] server route calculation failed",
          error instanceof Error ? error.message : error,
        );
        return null;
      }));

    if (!serverRoute) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "A verified route is unavailable. Please refresh your route and try again.",
        },
        { status: 503 },
      );
    }

    if (serverRoute) {
      distanceKm = serverRoute.distanceKm;
      durationMin = serverRoute.durationMin;
      originalDistanceKm = serverRoute.originalDistanceKm;
      originalDurationMin = serverRoute.originalDurationMin;
    }

    if (rideType === "scheduled") {
      if (!scheduledDate || !scheduledFor) {
        return NextResponse.json(
          {
            ok: false,
            error: "Please choose a valid scheduled date and time.",
          },
          { status: 400 },
        );
      }

      const now = Date.now();
      const scheduledMs = scheduledDate.getTime();

      if (scheduledMs <= now) {
        return NextResponse.json(
          { ok: false, error: "Scheduled trip time must be in the future." },
          { status: 400 },
        );
      }

    }

    const activeSurge = await getActiveManualSurge();
    const { data: phase5Policy, error: phase5PolicyError } =
      await auth.supabaseAdmin.rpc("phase5_policy_at", {
        p_at: new Date().toISOString(),
      });
    if (phase5PolicyError && phase5PolicyError.code !== "PGRST202") {
      return NextResponse.json(
        { ok: false, error: "Pricing authority is unavailable." },
        { status: 503 },
      );
    }
    const phase5Active = phase5PolicyActive(phase5Policy);
    const phase5StateResult = phase5Active
      ? await auth.supabaseAdmin.rpc("phase5_customer_state", {
          p_customer_id: auth.customer.id,
        })
      : { data: null, error: null };
    if (phase5StateResult.error) {
      return NextResponse.json(
        { ok: false, error: "Customer benefits are unavailable." },
        { status: 503 },
      );
    }
    const fare = calculateFare({
      distanceKm: originalDistanceKm,
      distanceDiscountKm: originalDistanceKm,
      durationMin: originalDurationMin,
      rideOptionId,
      surgeLabel: activeSurge.mode,
      surgeMultiplier: activeSurge.multiplier,
      includeEmbeddedBookingFee: !phase5Active,
    });
    const journeyBaseFare = calculateFare({
      distanceKm: originalDistanceKm,
      distanceDiscountKm: 0,
      durationMin: originalDurationMin,
      rideOptionId,
      surgeLabel: activeSurge.mode,
      surgeMultiplier: activeSurge.multiplier,
      includeEmbeddedBookingFee: !phase5Active,
    });
    const addStop = calculateAddStopIncrease({
      rideOptionId,
      originalDistanceKm,
      originalDurationMin,
      routeDistanceKm: distanceKm,
      routeDurationMin: durationMin,
      stopCount: stops.length,
      surgeMultiplier: activeSurge.multiplier,
    });
    const stopWaiting = calculateStopWaitingFee({
      rideOptionId,
      stopWaitingMinutes: [],
    });
    const journeyFare = calculateFinalJourneyFare({
      baseFare: journeyBaseFare,
      routeDistanceKm: distanceKm,
      addStopIncrease: addStop.finalAddStopIncrease,
      stopWaitingFee: stopWaiting.stopWaitingFee,
    });
    const finalFare = journeyFare.totalFare;
    const fareIncreaseEnabled = universalFareIncreaseEnabled();
    const pricedFare = priceStandardFare(finalFare, fareIncreaseEnabled);
    if ((fareIncreaseEnabled || body.expectedPricingVersion != null) &&
      !fareQuoteAcceptable(pricedFare, body.expectedPricingVersion, body.expectedRideFareCents)) {
      return NextResponse.json({ ok: false, code: "FARE_QUOTE_CHANGED",
        error: "Your fare changed. Review the updated quote before booking." }, { status: 409 });
    }
    // Booking fee rate must match what phase5_create_trip uses, so fail closed if it can't be read.
    const tierResult = phase5Active
      ? await auth.supabaseAdmin.rpc("moovu_service_fee_tier_bps")
      : { data: null, error: null };
    if (tierResult.error) {
      return NextResponse.json({ ok: false, error: "Pricing is temporarily unavailable. Please try again." }, { status: 503 });
    }
    const phase5Pricing = phase5Active
      ? calculatePhase5Fare({
          rideFareCents: pricedFare.rideFareCents,
          rideOptionId,
          activeMember: phase5StateResult.data?.membership_active === true,
          availableCreditCents: Number(
            phase5StateResult.data?.available_credit_cents ?? 0,
          ),
          serviceFeeTierBps: phase5ServiceFeeTierBps(tierResult.data),
        })
      : null;
    if (phase5Pricing) {
      if (
        !Number.isSafeInteger(body.phase5ExpectedTotalCents) ||
        body.phase5ExpectedTotalCents !== phase5Pricing.customerTotalCents
      ) {
        return NextResponse.json(
          {
            ok: false,
            code: "PHASE5_QUOTE_CHANGED",
            error:
              "Your price changed. Review the updated total before booking.",
            quote: phase5Pricing,
          },
          { status: 409 },
        );
      }
      if (!/^[0-9a-f-]{36}$/i.test(String(body.bookingKey ?? ""))) {
        return NextResponse.json(
          { ok: false, error: "A valid booking request ID is required." },
          { status: 400 },
        );
      }
    }

    const startOtp = generateOtp();
    const endOtp = generateOtp();
    const bookerName = fullCustomerName(
      auth.customer.first_name,
      auth.customer.last_name,
    );
    // Booking for someone else: the driver sees and calls the passenger; the account holder pays.
    const passengerNameRaw = pickFirstString(body.passengerName, body.passenger_name).trim().replace(/\s+/g, " ").slice(0, 60);
    const passengerPhoneRaw = pickFirstString(body.passengerPhone, body.passenger_phone);
    const bookedFor = passengerNameRaw || passengerPhoneRaw
      ? { name: passengerNameRaw, phone: normalizePhoneZA(passengerPhoneRaw) }
      : null;
    if (bookedFor && (bookedFor.name.length < 2 || !bookedFor.phone)) {
      return NextResponse.json(
        { ok: false, code: "PASSENGER_INVALID", error: "Enter the passenger's name and a valid South African phone number." },
        { status: 400 },
      );
    }
    const riderName = bookedFor ? bookedFor.name : bookerName;

    const initialStatus = rideType === "scheduled" ? "scheduled" : "requested";
    const scheduleStatus = rideType === "scheduled" ? "scheduled" : "none";
    const scheduledReleaseAt =
      rideType === "scheduled" && scheduledFor
        ? activationAt(new Date(scheduledFor)).toISOString()
        : null;

    const tripPayload: Record<string, unknown> = {
      customer_id: auth.customer.id,
      customer_auth_user_id: auth.user.id,
      rider_name: riderName,
      rider_phone: bookedFor?.phone ?? auth.customer.phone,
      pickup_address: pickupAddress,
      dropoff_address: dropoffAddress,
      pickup_lat: pickupLat,
      pickup_lng: pickupLng,
      dropoff_lat: dropoffLat,
      dropoff_lng: dropoffLng,
      payment_method: paymentMethod,
      distance_km: distanceKm,
      duration_min: durationMin,
      fare_amount: phase5Pricing
        ? phase5Pricing.customerTotalCents / 100
        : pricedFare.rideFareCents / 100,
      ride_option: rideOptionId,
      status: initialStatus,
      ride_type: rideType,
      scheduled_for: scheduledFor,
      scheduled_release_at: scheduledReleaseAt,
      schedule_status: scheduleStatus,
      offer_status: null,
      offer_attempted_driver_ids: [],
      driver_id: null,
      start_otp: startOtp,
      end_otp: endOtp,
      start_otp_verified: false,
      end_otp_verified: false,
      otp_verified: false,
      surge_label: activeSurge.mode,
      surge_multiplier: activeSurge.multiplier,
      fare_breakdown: {
        ...fare,
        routeDistanceKm: distanceKm,
        routeDurationMin: durationMin,
        originalDistanceKm,
        originalDurationMin,
        stops,
        addStop,
        stopWaiting,
        journeyFare,
        pickupInstruction: pickupInstruction || null,
        bookedFor: bookedFor ? { name: bookedFor.name, phone: bookedFor.phone, bookerName } : null,
        finalFare: phase5Pricing
          ? phase5Pricing.customerTotalCents / 100
          : pricedFare.rideFareCents / 100,
        phase5: phase5Pricing,
        pricing: pricedFare,
      },
      stops,
      original_distance_km: originalDistanceKm,
      original_duration_min: originalDurationMin,
      original_fare: priceStandardFare(fare.totalFare, fareIncreaseEnabled).rideFareCents / 100,
      route_distance_km: distanceKm,
      route_duration_min: durationMin,
      extra_stop_distance_km: addStop.extraDistanceKm,
      extra_stop_duration_min: addStop.extraDurationMin,
      raw_add_stop_increase: addStop.rawAddStopIncrease,
      add_stop_discount_percent: addStop.addStopDiscountPercent,
      final_add_stop_increase: addStop.finalAddStopIncrease,
      stop_waiting_fee: stopWaiting.stopWaitingFee,
      final_fare: phase5Pricing
        ? phase5Pricing.customerTotalCents / 100
        : pricedFare.rideFareCents / 100,
      estimated_fare: phase5Pricing
        ? phase5Pricing.customerTotalCents / 100
        : pricedFare.rideFareCents / 100,
      fare_adjustment_amount: 0,
      fare_adjustment_reason: "booking_confirmed",
    };

    const phase5CreateTripRpc =
      paymentMethod === "online"
        ? "phase5_create_online_trip"
        : "phase5_create_trip";

    let insertResult = phase5Pricing
      ? await auth.supabaseAdmin
          .rpc(phase5CreateTripRpc, {
            p_customer_id: auth.customer.id,
            p_actor_id: auth.user.id,
            p_booking_key: body.bookingKey,
            p_trip_payload: tripPayload,
            p_ride_fare_cents: phase5Pricing.rideFareCents,
            p_ride_option: rideOptionId,
            p_expected_customer_total_cents: phase5Pricing.customerTotalCents,
          })
          .then(({ data, error }) => ({ data: data?.trip ?? null, error }))
      : await auth.supabaseAdmin
          .from("trips")
          .insert(tripPayload)
          .select("*")
          .single();

    if (!phase5Pricing && isMissingOptionalPricingColumn(insertResult.error)) {
      const legacyPayload = { ...tripPayload };
      delete legacyPayload.surge_label;
      delete legacyPayload.surge_multiplier;
      delete legacyPayload.fare_breakdown;
      delete legacyPayload.stops;
      delete legacyPayload.original_distance_km;
      delete legacyPayload.original_duration_min;
      delete legacyPayload.original_fare;
      delete legacyPayload.route_distance_km;
      delete legacyPayload.route_duration_min;
      delete legacyPayload.extra_stop_distance_km;
      delete legacyPayload.extra_stop_duration_min;
      delete legacyPayload.raw_add_stop_increase;
      delete legacyPayload.add_stop_discount_percent;
      delete legacyPayload.final_add_stop_increase;
      delete legacyPayload.stop_waiting_fee;
      delete legacyPayload.final_fare;
      delete legacyPayload.estimated_fare;
      delete legacyPayload.fare_adjustment_amount;
      delete legacyPayload.fare_adjustment_reason;

      insertResult = await auth.supabaseAdmin
        .from("trips")
        .insert(legacyPayload)
        .select("*")
        .single();
    }

    const { data: trip, error: tripErr } = insertResult;

    if (tripErr || !trip) {
      console.error("[book-trip] trip creation failed", {
        code: tripErr?.code ?? "NO_TRIP_RETURNED",
        message: tripErr?.message ?? "No trip returned by booking authority",
      });
      if (isAdmissionClosed(tripErr)) {
        return NextResponse.json({ ok: false, code: ADMISSION_CLOSED_CODE,
          error: ADMISSION_CLOSED_MESSAGE }, { status: 503 });
      }
      if (String(tripErr?.message ?? "").includes("PHASE4_BOOKING_BLOCKED")) {
        return NextResponse.json(
          {
            ok: false,
            code: "PHASE4_BOOKING_BLOCKED",
            error:
              "Resolve your outstanding cancellation or no-show fee before booking another ride.",
          },
          { status: 409 },
        );
      }
      if (String(tripErr?.message ?? "").includes("PHASE5_QUOTE_CHANGED")) {
        return NextResponse.json(
          {
            ok: false,
            code: "PHASE5_QUOTE_CHANGED",
            error:
              "Your price changed. Review the updated total before booking.",
          },
          { status: 409 },
        );
      }
      return NextResponse.json(
        { ok: false, error: "We couldn't create your trip. Please try again." },
        { status: 500 },
      );
    }

    try {
      await auth.supabaseAdmin.from("trip_events").insert({
        trip_id: trip.id,
        event_type:
          rideType === "scheduled" ? "scheduled_trip_created" : "trip_created",
        message:
          rideType === "scheduled"
            ? `Scheduled trip created for ${scheduledFor}. Auto release planned for ${scheduledReleaseAt}. Ride option: ${rideOption.name}. Surge: ${activeSurge.label}.`
            : `Trip requested by authenticated customer. Ride option: ${rideOption.name}. Surge: ${activeSurge.label}.`,
        old_status: null,
        new_status: initialStatus,
      });
    } catch {}

    await notifyCustomerForTrip(
      trip.id,
      rideType === "scheduled"
        ? "Scheduled ride created"
        : "Ride request received",
      rideType === "scheduled"
        ? `Your ride has been scheduled from ${pickupAddress} to ${dropoffAddress}.`
        : `We received your ride request from ${pickupAddress} to ${dropoffAddress}.`,
      `/ride/${trip.id}`,
    ).catch((error: unknown) =>
      console.warn("[book-trip] post-commit Customer notification deferred", {
        tripId: trip.id,
        reason: error instanceof Error ? error.message : "notification_failure",
      }),
    );

    await notifyAdmins(
      rideType === "scheduled" ? "New scheduled ride" : "New Ride Request",
      `${riderName} requested a ride from ${pickupAddress} to ${dropoffAddress}.`,
      "/admin/trips",
    ).catch((error: unknown) =>
      console.warn("[book-trip] post-commit Admin notification deferred", {
        tripId: trip.id,
        reason: error instanceof Error ? error.message : "notification_failure",
      }),
    );

    let autoOfferResult: unknown = null;

    /*
     * CASH:
     * Existing behaviour remains unchanged.
     * Immediate rides can enter dispatch after booking.
     *
     * ONLINE:
     * Never dispatch here.
     * The trip must first receive a verified successful payment.
     * Dispatch will happen only from the trusted payment flow.
     */
    if (rideType === "now" && !requiresOnlinePayment) {
      try {
        autoOfferResult = await dispatchTrip({ tripId: trip.id });
      } catch {
        autoOfferResult = null;
      }
    }

    return NextResponse.json({
      ok: true,
      tripId: trip.id,
      trip,
      fareBreakdown: tripPayload.fare_breakdown ?? fare,
      otp: { startOtp: trip.start_otp, endOtp: trip.end_otp },

      payment: requiresOnlinePayment
        ? {
            required: true,
            method: "online",
            status: "pending",
          }
        : {
            required: false,
            method: "cash",
            status: "not_required",
          },

      autoOfferStarted:
        !requiresOnlinePayment &&
        rideType === "now" &&
        hasOkFlag(autoOfferResult)
          ? !!autoOfferResult.ok
          : false,

      autoOfferResult:
        !requiresOnlinePayment &&
        hasOkFlag(autoOfferResult) &&
        !autoOfferResult.ok
          ? {
              ok: false,
              error: "We're still searching for an available driver.",
            }
          : autoOfferResult,
    });
  } catch (e: unknown) {
    console.error(
      "[book-trip] unexpected booking failure",
      e instanceof Error ? e.message : "Unknown error",
    );
    return NextResponse.json(
      { ok: false, error: "We couldn't create your trip. Please try again." },
      { status: 500 },
    );
  }
}
