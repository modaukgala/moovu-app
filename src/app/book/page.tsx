"use client";
import LinkSignInPrompt from "@/components/auth/LinkSignInPrompt";
import MoovuLoadingScreen, { MoovuInlineLoader } from "@/components/customer/MoovuLoadingScreen";

import {
  type ClipboardEvent,
  type PointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Image from "next/image";
import { Clock3, LocateFixed, MapPin, Store } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import NotificationPermissionReminder from "@/components/NotificationPermissionReminder";
import CustomerDrawer from "@/components/customer/CustomerDrawer";
import SlideToAccept from "@/components/driver/premium/SlideToAccept";
import { Menu as MenuIcon } from "lucide-react";
import CustomerBottomNav from "@/components/app-shell/CustomerBottomNav";
import LocationMapPicker, {
  type ConfirmedMapLocation,
} from "@/components/booking/LocationMapPicker";
import CenteredMessageBox from "@/components/ui/CenteredMessageBox";
import {
  DEFAULT_RIDE_OPTION_ID,
  MAX_TRIP_STOPS,
  RIDE_OPTIONS,
  SURGE_MODES,
  calculateAddStopIncrease,
  calculateFinalJourneyFare,
  calculateTripFare,
  type RideOptionId,
  type SurgeModeConfig,
} from "@/lib/domain/fare";
import {
  bestReverseGeocodeLabel,
  parsePastedLocation,
  type ReverseGeocodeResult,
} from "@/lib/locationPaste";
import { MOOVU_LEGAL_VERSION } from "@/lib/legal";
import { isSuggestionTap } from "@/lib/booking/suggestionGesture";
import {
  carMarkerIcon,
  createOrMoveMarker,
  gpsMarkerIcon,
  stopMarkerIcon,
} from "@/lib/maps/liveMapMarkers";
import { MOOVU_OPERATING_AREA } from "@/lib/maps/moovuPlaces";
import {
  isFreshLiveLocation,
  isValidMapLocation,
  isVerifiedBookingLocation,
  selectMapPickerInitialLocation,
  type MapLocation,
  type SessionMapLocation,
} from "@/lib/location/bookingMapLocation";
import { LIVE_LOCATION_CONFIG } from "@/lib/location/liveLocationConfig";
import {
  getMoovuCurrentPosition,
  watchMoovuPosition,
} from "@/lib/native-permissions";
import { supabaseClient } from "@/lib/supabase/client";
import { formatFareRands } from "@/lib/pricing/fareDisplay";
import { openHostedPaymentCheckout } from "@/lib/payments/checkoutNavigation";
import { SCHEDULED_RIDES_ENABLED } from "@/lib/release/releaseFlags";
import { scheduleTimeProblem, scheduleWindow } from "@/lib/scheduled/policy";
import BookForSomeone, { type Passenger } from "@/components/customer/BookForSomeone";

/** "YYYY-MM-DDTHH:mm" in the phone's own time, for datetime-local inputs. */
function localInputValue(date: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
import { usePageVisibility } from "@/hooks/usePageVisibility";

type CustomerMe = {
  ok: boolean;
  customer?: {
    id: string;
    first_name: string;
    last_name: string;
    phone: string;
  };
  legalAcceptance?: { accepted: boolean };
  error?: string;
};

type Prediction = { description: string; place_id: string };
type LocationKind = "pickup" | "dropoff";
type PasteTarget = LocationKind | "stop";
type ResolvedLocation = {
  address: string;
  placeId: string;
  lat: number;
  lng: number;
};
type PendingPastedLocation = {
  target: PasteTarget;
  stopIndex?: number;
  source: string;
  resolved: ResolvedLocation;
};
type NearbyDriverMarker = {
  markerId: string;
  lat: number;
  lng: number;
  updatedAt: string | null;
};
type Phase5Quote = {
  rideFareCents: number;
  grossServiceFeeCents: number;
  membershipWaiverCents: number;
  promotionalCreditCents: number;
  customerTotalCents: number;
  driverFareBasisCents: number;
};
type StandardPricingQuote = {
  version: string;
  rideFareCents: number;
  customerTotalCents: number;
};
type StopInput = Omit<ResolvedLocation, "lat" | "lng"> & {
  lat: number | null;
  lng: number | null;
  predictions: Prediction[];
  loading: boolean;
  resolving: boolean;
  open: boolean;
  error: string | null;
};

const DEFAULT_CENTER = {
  lat: MOOVU_OPERATING_AREA.latitude,
  lng: MOOVU_OPERATING_AREA.longitude,
};
const FAVORITE_PLACE_SHORTCUTS = [
  { label: "Home", detail: "Save your usual pickup" },
  { label: "Work", detail: "Fast weekday trips" },
  { label: "School", detail: "Daily local routes" },
  { label: "Add Favourite", detail: "Coming soon" },
] as const;

// Bottom-sheet snap positions (% of viewport height the sheet top sits at)
const SNAP_COLLAPSED = 66;
const SNAP_EXPANDED = 48;

function money(v: number | null | undefined) {
  return v == null ? "R--" : formatFareRands(Number(v));
}
function fmtDist(v: number | null) {
  return v == null ? "--" : `${v} km`;
}
function fmtDur(v: number | null) {
  return v == null ? "--" : `${v} min`;
}

function blankStop(): StopInput {
  return {
    address: "",
    placeId: "",
    lat: null,
    lng: null,
    predictions: [],
    loading: false,
    resolving: false,
    open: false,
    error: null,
  };
}

function selectedPlaceLabel(description: string, detailName?: unknown) {
  const name = typeof detailName === "string" ? detailName.trim() : "";
  if (name && !/^south africa$/i.test(name)) return name;
  const [firstPart] = description.split(",");
  return firstPart?.trim() || description;
}

function isResolvedStop(
  stop: StopInput,
): stop is StopInput & { address: string; lat: number; lng: number } {
  return (
    isVerifiedBookingLocation(stop.address, stop.lat == null || stop.lng == null ? null : { lat: stop.lat, lng: stop.lng })
  );
}

export default function RiderBookingPage() {
  const router = useRouter();

  const [customer, setCustomer] = useState<CustomerMe["customer"] | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);
  const [legalAcceptanceRequired, setLegalAcceptanceRequired] = useState(false);
  const [legalAccepting, setLegalAccepting] = useState(false);

  const [pickupAddress, setPickupAddress] = useState("");
  const [dropoffAddress, setDropoffAddress] = useState("");
  const [pickupPlaceId, setPickupPlaceId] = useState("");
  const [dropoffPlaceId, setDropoffPlaceId] = useState("");
  const [pickupLat, setPickupLat] = useState<number | null>(null);
  const [pickupLng, setPickupLng] = useState<number | null>(null);
  const [dropoffLat, setDropoffLat] = useState<number | null>(null);
  const [dropoffLng, setDropoffLng] = useState<number | null>(null);

  const [pickupPredictions, setPickupPredictions] = useState<Prediction[]>([]);
  const [dropoffPredictions, setDropoffPredictions] = useState<Prediction[]>(
    [],
  );
  const [pickupLoading, setPickupLoading] = useState(false);
  const [dropoffLoading, setDropoffLoading] = useState(false);
  const [showPickupDropdown, setShowPickupDropdown] = useState(false);
  const [showDropoffDropdown, setShowDropoffDropdown] = useState(false);

  const [pickupError, setPickupError] = useState<string | null>(null);
  const [dropoffError, setDropoffError] = useState<string | null>(null);

  const [paymentMethod, setPaymentMethod] = useState("cash");
  const [rideType, setRideType] = useState<"now" | "scheduled">("now");
  const [scheduledFor, setScheduledFor] = useState("");
  const [passenger, setPassenger] = useState<Passenger | null>(null);
  useEffect(() => {
    if (rideType === "scheduled" && paymentMethod !== "online") setPaymentMethod("online");
  }, [rideType, paymentMethod]);
  const [selectedRideOption, setSelectedRideOption] = useState<RideOptionId>(
    DEFAULT_RIDE_OPTION_ID,
  );
  const [activeSurge, setActiveSurge] = useState<SurgeModeConfig>(
    SURGE_MODES.normal,
  );

  const [busy, setBusy] = useState(false);
  const [bookingConfirmationOpen, setBookingConfirmationOpen] = useState(false);
  const [locationLoading, setLocationLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [distanceKm, setDistanceKm] = useState<number | null>(null);
  const [durationMin, setDurationMin] = useState<number | null>(null);
  const [originalDistanceKm, setOriginalDistanceKm] = useState<number | null>(
    null,
  );
  const [routeQuote, setRouteQuote] = useState<string | null>(null);
  const [phase5Quote, setPhase5Quote] = useState<Phase5Quote | null>(null);
  const [standardPricingQuote, setStandardPricingQuote] = useState<StandardPricingQuote | null>(null);
  const [quoteRefreshNonce, setQuoteRefreshNonce] = useState(0);
  const [phase5QuoteLoading, setPhase5QuoteLoading] = useState(false);
  const [phase5QuoteError, setPhase5QuoteError] = useState<string | null>(null);
  const [originalDurationMin, setOriginalDurationMin] = useState<number | null>(
    null,
  );
  const [baseFare, setBaseFare] = useState<number | null>(null);
  const [addStopIncrease, setAddStopIncrease] = useState(0);
  const [stops, setStops] = useState<StopInput[]>([]);
  const [stopsOpen, setStopsOpen] = useState(false);
  const [routeCalculating, setRouteCalculating] = useState(false);
  const [routeCalculationError, setRouteCalculationError] = useState<
    string | null
  >(null);
  const [mapReady, setMapReady] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [routeVisible, setRouteVisible] = useState(false);
  const [pendingPastedLocation, setPendingPastedLocation] =
    useState<PendingPastedLocation | null>(null);
  const [pasteResolving, setPasteResolving] = useState(false);
  const [mapPickerKind, setMapPickerKind] = useState<LocationKind | null>(null);
  const [mapPickerInitialLocation, setMapPickerInitialLocation] =
    useState<MapLocation | null>(null);
  const [mapPickerAllowsLateGps, setMapPickerAllowsLateGps] = useState(false);
  const [pickupPinned, setPickupPinned] = useState(false);
  const [pickupInstruction, setPickupInstruction] = useState("");
  const [currentLocation, setCurrentLocation] =
    useState<SessionMapLocation | null>(null);
  const [nearbyDrivers, setNearbyDrivers] = useState<NearbyDriverMarker[]>([]);

  // ── Bottom sheet drag state ──────────────────────────────────────
  const [sheetSnap, setSheetSnap] = useState<"collapsed" | "expanded">(
    "expanded",
  );
  const [showBookingNav, setShowBookingNav] = useState(false);
  const [editingLocation, setEditingLocation] = useState(false);
  const lastSheetScrollTopRef = useRef(0);
  const [dragY, setDragY] = useState<number | null>(null); // live drag offset in px
  const dragStartYRef = useRef<number>(0);
  const dragStartSnapRef = useRef<"collapsed" | "expanded">("collapsed");
  const isDraggingRef = useRef(false);
  const sheetRef = useRef<HTMLDivElement | null>(null);

  const pickupBoxRef = useRef<HTMLDivElement | null>(null);
  const dropoffBoxRef = useRef<HTMLDivElement | null>(null);
  const pickupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dropoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopTimerRefs = useRef<Array<ReturnType<typeof setTimeout> | null>>([]);
  const pickupAutocompleteAbortRef = useRef<AbortController | null>(null);
  const dropoffAutocompleteAbortRef = useRef<AbortController | null>(null);
  const stopAutocompleteAbortRefs = useRef<Array<AbortController | null>>([]);
  const surgeFetchInFlightRef = useRef(false);
  const suggestionPointerYRef = useRef<number | null>(null);
  const skipLocationBlurRef = useRef(false);
  const lastCalculatedKeyRef = useRef("");
  const calculatingKeyRef = useRef("");
  const mapRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<google.maps.Map | null>(null);
  const [satelliteView, setSatelliteView] = useState(false);
  // Premium home state: "Where to?" screen before a destination is chosen.
  const [homeOpen, setHomeOpen] = useState(true);
  const [recentPlaces, setRecentPlaces] = useState<string[]>([]);
  // True while pickup is the phone's GPS position; shows "Your location".
  const [pickupFromGps, setPickupFromGps] = useState(false);
  // Three popular Siyabuswa places, shuffled once per visit so they rotate.
  const [popularPlaces] = useState(() =>
    [...POPULAR_SIYABUSWA_PLACES].sort(() => Math.random() - 0.5).slice(0, 3),
  );
  const autoPickupTriedRef = useRef(false);
  const pickupEditedRef = useRef(false);
  const currentLocationMarkerRef = useRef<google.maps.Marker | null>(null);
  const nearbyDriverMarkerRefs = useRef<Map<string, google.maps.Marker>>(
    new Map(),
  );
  const autoLocationAttemptedRef = useRef(false);
  const bookingKeyRef = useRef(crypto.randomUUID());
  const bookingSubmissionRef = useRef(false);
  const bookingConfirmationRef = useRef<HTMLDialogElement | null>(null);
  const pickupMarkerRef = useRef<google.maps.Marker | null>(null);
  const dropoffMarkerRef = useRef<google.maps.Marker | null>(null);
  const stopMarkerRefs = useRef<google.maps.Marker[]>([]);
  const directionsRendererRef = useRef<google.maps.DirectionsRenderer | null>(
    null,
  );
  const currentLocationRef = useRef<SessionMapLocation | null>(null);
  const lastRenderedRouteKeyRef = useRef("");
  const nearbyDriversRequestInFlightRef = useRef(false);
  const lastNearbyDriversQueryRef = useRef("");
  const isPageVisible = usePageVisibility();

  useEffect(() => {
    const dialog = bookingConfirmationRef.current;
    if (bookingConfirmationOpen && dialog && !dialog.open) {
      dialog.showModal();
      dialog.focus({ preventScroll: true });
      dialog.querySelector<HTMLElement>(".customer-confirm-scroll")?.scrollTo(0, 0);
    }
  }, [bookingConfirmationOpen]);

  const bothLocationsSet =
    pickupLat != null &&
    pickupLng != null &&
    dropoffLat != null &&
    dropoffLng != null;
  const resolvedStops = useMemo(() => stops.filter(isResolvedStop), [stops]);
  const stopCount = resolvedStops.length;
  const addStopBreakdown = useMemo(() => {
    if (
      stopCount === 0 ||
      originalDistanceKm == null ||
      originalDurationMin == null ||
      distanceKm == null ||
      durationMin == null
    ) {
      return null;
    }

    return calculateAddStopIncrease({
      rideOptionId: selectedRideOption,
      originalDistanceKm,
      originalDurationMin,
      routeDistanceKm: distanceKm,
      routeDurationMin: durationMin,
      stopCount,
      surgeMultiplier: activeSurge.multiplier,
    });
  }, [
    activeSurge.multiplier,
    distanceKm,
    durationMin,
    originalDistanceKm,
    originalDurationMin,
    selectedRideOption,
    stopCount,
  ]);

  const originalFareBreakdown = useMemo(() => {
    if (originalDistanceKm == null || originalDurationMin == null) return null;
    return calculateTripFare({
      distanceKm: originalDistanceKm,
      distanceDiscountKm: originalDistanceKm,
      durationMin: originalDurationMin,
      rideOptionId: selectedRideOption,
      surgeLabel: activeSurge.mode,
      surgeMultiplier: activeSurge.multiplier,
    });
  }, [
    activeSurge.mode,
    activeSurge.multiplier,
    originalDistanceKm,
    originalDurationMin,
    selectedRideOption,
  ]);

  const journeyBaseFare = useMemo(() => {
    if (originalDistanceKm == null || originalDurationMin == null) return null;
    return calculateTripFare({
      distanceKm: originalDistanceKm,
      distanceDiscountKm: 0,
      durationMin: originalDurationMin,
      rideOptionId: selectedRideOption,
      surgeLabel: activeSurge.mode,
      surgeMultiplier: activeSurge.multiplier,
    });
  }, [
    activeSurge.mode,
    activeSurge.multiplier,
    originalDistanceKm,
    originalDurationMin,
    selectedRideOption,
  ]);

  const originalFare = originalFareBreakdown?.totalFare ?? null;

  const fare = useMemo(() => {
    if (!journeyBaseFare || distanceKm == null) return null;
    return calculateFinalJourneyFare({
      baseFare: journeyBaseFare,
      routeDistanceKm: distanceKm,
      addStopIncrease: addStopBreakdown?.finalAddStopIncrease ?? 0,
    }).totalFare;
  }, [addStopBreakdown?.finalAddStopIncrease, distanceKm, journeyBaseFare]);
  const displayFare = standardPricingQuote
    ? standardPricingQuote.customerTotalCents / 100
    : null;

  useEffect(() => {
    if (
      !routeQuote ||
      pickupLat == null ||
      pickupLng == null ||
      dropoffLat == null ||
      dropoffLng == null
    ) {
      setPhase5Quote(null);
      setStandardPricingQuote(null);
      setPhase5QuoteError(null);
      return;
    }
    let cancelled = false;
    setStandardPricingQuote(null);
    setPhase5Quote(null);
    setPhase5QuoteLoading(true);
    setPhase5QuoteError(null);
    void supabaseClient.auth
      .getSession()
      .then(async ({ data }) => {
        if (!data.session) return;
        const response = await fetch("/api/customer/phase5-quote", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${data.session.access_token}`,
          },
          body: JSON.stringify({
            pickup: { lat: pickupLat, lng: pickupLng },
            dropoff: { lat: dropoffLat, lng: dropoffLng },
            stops: resolvedStops.map((stop) => ({
              lat: stop.lat,
              lng: stop.lng,
            })),
            routeQuote,
            rideOption: selectedRideOption,
          }),
        });
        const json = await response.json().catch(() => null);
        if (cancelled) return;
        if (!response.ok) {
          setPhase5Quote(null);
          setStandardPricingQuote(null);
          setPhase5QuoteError(
            json?.error || "Authoritative price unavailable.",
          );
        } else {
          setPhase5Quote(json?.authority === "PHASE5" ? json.quote : null);
          setStandardPricingQuote(json?.pricing ?? null);
          bookingKeyRef.current = crypto.randomUUID();
        }
      })
      .catch(() => {
        if (!cancelled) setPhase5QuoteError("Authoritative price unavailable.");
      })
      .finally(() => {
        if (!cancelled) setPhase5QuoteLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    dropoffLat,
    dropoffLng,
    pickupLat,
    pickupLng,
    resolvedStops,
    routeQuote,
    quoteRefreshNonce,
    selectedRideOption,
  ]);

  const canCalculate = useMemo(
    () =>
      !!pickupAddress.trim() &&
      !!dropoffAddress.trim() &&
      pickupLat != null &&
      pickupLng != null &&
      dropoffLat != null &&
      dropoffLng != null,
    [
      pickupAddress,
      dropoffAddress,
      pickupLat,
      pickupLng,
      dropoffLat,
      dropoffLng,
    ],
  );

  const routeKey = useMemo(() => {
    if (!canCalculate) return "";
    const stopKey = resolvedStops
      .map((stop) =>
        [stop.address.trim(), stop.placeId, stop.lat, stop.lng].join(":"),
      )
      .join("|");
    return [
      pickupAddress.trim(),
      dropoffAddress.trim(),
      pickupLat,
      pickupLng,
      dropoffLat,
      dropoffLng,
      stopKey,
    ].join("|");
  }, [
    canCalculate,
    dropoffAddress,
    dropoffLat,
    dropoffLng,
    pickupAddress,
    pickupLat,
    pickupLng,
    resolvedStops,
  ]);

  const canSubmit = useMemo(
    () =>
      !!customer &&
      canCalculate &&
      distanceKm != null &&
      durationMin != null &&
      displayFare != null &&
      standardPricingQuote != null &&
      !legalAcceptanceRequired &&
      !phase5QuoteLoading &&
      !phase5QuoteError &&
      !(rideType === "scheduled" && !scheduledFor),
    [
      customer,
      canCalculate,
      distanceKm,
      durationMin,
      displayFare,
      standardPricingQuote,
      legalAcceptanceRequired,
      phase5QuoteError,
      phase5QuoteLoading,
      rideType,
      scheduledFor,
    ],
  );

  const loyaltyTitle = useMemo(() => {
    const name = customer?.first_name?.trim();
    return name
      ? `${name}, your MOOVU profile is ready`
      : "Your MOOVU profile is ready";
  }, [customer?.first_name]);

  const progressText = useMemo(() => {
    if (!pickupAddress.trim()) return "Set your pickup point";
    if (!dropoffAddress.trim()) return "Add your destination";
    if (!canCalculate) return "Resolving your locations...";
    if (routeCalculating) return "Calculating route...";
    if (routeCalculationError) return "Could not calculate route";
    if (displayFare == null) return "Choose pickup and destination";
    return routeVisible
      ? "Route ready - choose your ride"
      : "Trip details ready";
  }, [
    canCalculate,
    displayFare,
    dropoffAddress,
    pickupAddress,
    routeCalculationError,
    routeCalculating,
    routeVisible,
  ]);

  const bookingStep = useMemo(() => {
    if (!pickupAddress.trim()) return 1;
    if (!dropoffAddress.trim() || !canCalculate) return 2;
    if (displayFare == null) return 3;
    return 4;
  }, [canCalculate, displayFare, dropoffAddress, pickupAddress]);

  const bookingSteps = useMemo(
    () => [
      { label: "Pickup", active: bookingStep >= 1 },
      { label: "Destination", active: bookingStep >= 2 },
      { label: "Ride type", active: bookingStep >= 3 },
      { label: "Confirm", active: bookingStep >= 4 },
      { label: "Track", active: false },
    ],
    [bookingStep],
  );

  // ── Sheet snap position in % of window height ───────────────────
  const sheetTopPct =
    sheetSnap === "collapsed" ? SNAP_COLLAPSED : SNAP_EXPANDED;

  // Live top px while dragging
  const sheetTopPx = useMemo(() => {
    if (typeof window === "undefined") return `${sheetTopPct}dvh`;
    const viewportHeight = window.visualViewport?.height || window.innerHeight;
    const basePx = (sheetTopPct / 100) * viewportHeight;
    return dragY != null ? `${basePx + dragY}px` : `${basePx}px`;
  }, [sheetTopPct, dragY]);

  // ── Drag handlers ────────────────────────────────────────────────
  function onDragStart(clientY: number) {
    if (editingLocation) return;
    isDraggingRef.current = true;
    dragStartYRef.current = clientY;
    dragStartSnapRef.current = sheetSnap;
    setDragY(0);
  }

  function onDragMove(clientY: number) {
    if (!isDraggingRef.current) return;
    setDragY(clientY - dragStartYRef.current);
  }

  function onDragEnd(clientY: number) {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    const delta = clientY - dragStartYRef.current;
    setDragY(null);

    // Swipe up (negative delta) → expand; swipe down → collapse
    if (delta < -40) {
      setSheetSnap("expanded");
    } else if (delta > 40) {
      setSheetSnap("collapsed");
    }
    // else snap back to current
  }

  function focusLocation(input: HTMLInputElement) {
    setEditingLocation(true);
    setSheetSnap("expanded");
    window.setTimeout(() => {
      if (document.activeElement === input)
        input.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }, 180);
  }

  function onSuggestionPointerDown(event: PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    suggestionPointerYRef.current = event.clientY;
  }

  function onSuggestionPointerUp(event: PointerEvent<HTMLButtonElement>, select: () => void) {
    const startY = suggestionPointerYRef.current;
    suggestionPointerYRef.current = null;
    if (isSuggestionTap(startY, event.clientY)) select();
  }

  // Auto-expand when both locations set and fare calculated
  useEffect(() => {
    if (bothLocationsSet && displayFare != null) {
      setSheetSnap("expanded");
    }
  }, [bothLocationsSet, displayFare]);

  // ── Auth ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!customer) return;
    let cancelled = false;
    void (async () => {
      try {
        const token = await getAccessToken();
        if (!token) return;
        const res = await fetch("/api/customer/trips", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const json = await res.json().catch(() => null);
        const trips: Array<{ dropoff_address?: string | null }> = json?.ok ? json.trips ?? [] : [];
        const seen = new Set<string>();
        const places: string[] = [];
        for (const trip of trips) {
          const address = trip.dropoff_address?.trim();
          if (!address || seen.has(address.toLowerCase())) continue;
          seen.add(address.toLowerCase());
          places.push(address);
          if (places.length >= 3) break;
        }
        if (!cancelled) setRecentPlaces(places);
      } catch {
        /* Recent places are optional; booking works without them. */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id]);

  async function getAccessToken() {
    const {
      data: { session },
    } = await supabaseClient.auth.getSession();
    return session?.access_token || "";
  }

  async function loadCustomer() {
    setAuthLoading(true);
    const {
      data: { session },
    } = await supabaseClient.auth.getSession();
    if (!session) {
      router.replace("/customer/auth?next=/book");
      return;
    }

    const res = await fetch("/api/customer/me", {
      cache: "no-store",
      headers: { Authorization: `Bearer ${session.access_token}` },
    });
    const json = (await res.json()) as CustomerMe;
    if (!json?.ok || !json.customer) {
      // New Google/Apple customers add name + cellphone once before booking.
      const provider = String(session.user?.app_metadata?.provider ?? "");
      if (provider === "google" || provider === "apple") {
        router.replace("/customer/complete-profile");
        return;
      }
      router.replace("/customer/auth?next=/book");
      return;
    }

    setCustomer(json.customer);
    setLegalAcceptanceRequired(!json.legalAcceptance?.accepted);
    setAuthLoading(false);
  }

  async function loadActiveSurge() {
    if (surgeFetchInFlightRef.current) return;
    surgeFetchInFlightRef.current = true;
    try {
      const res = await fetch(`/api/pricing/surge?ts=${Date.now()}`, {
        cache: "no-store",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        surge?: SurgeModeConfig;
      } | null;

      if (json?.ok && json.surge) {
        setActiveSurge(json.surge);
      }
    } finally {
      surgeFetchInFlightRef.current = false;
    }
  }

  async function acceptLegalTerms() {
    setLegalAccepting(true);
    setMsg(null);

    try {
      const accessToken = await getAccessToken();
      if (!accessToken) {
        router.replace("/customer/auth?next=/book");
        return;
      }

      const res = await fetch("/api/customer/legal-acceptance", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          acceptedTerms: true,
          acceptedPrivacy: true,
          termsVersion: MOOVU_LEGAL_VERSION,
          privacyVersion: MOOVU_LEGAL_VERSION,
        }),
      });
      const json = await res.json().catch(() => null);

      if (!json?.ok) {
        setMsg(json?.error || "Could not save legal acceptance.");
        return;
      }

      setLegalAcceptanceRequired(false);
    } catch (error: unknown) {
      setMsg(
        error instanceof Error
          ? error.message
          : "Could not save legal acceptance.",
      );
    } finally {
      setLegalAccepting(false);
    }
  }

  // ── Location helpers ─────────────────────────────────────────────
  function resetRouteState() {
    setDistanceKm(null);
    setDurationMin(null);
    setOriginalDistanceKm(null);
    setOriginalDurationMin(null);
    setRouteQuote(null);
    setBaseFare(null);
    setAddStopIncrease(0);
    setRouteCalculationError(null);
    setRouteCalculating(false);
    setRouteVisible(false);
    lastCalculatedKeyRef.current = "";
    calculatingKeyRef.current = "";
  }

  function clearPickupSelection() {
    setPickupPlaceId("");
    setPickupLat(null);
    setPickupLng(null);
    setPickupPinned(false);
    setPickupInstruction("");
    setPickupError(null);
    resetRouteState();
  }

  function clearDropoffSelection() {
    setDropoffPlaceId("");
    setDropoffLat(null);
    setDropoffLng(null);
    setDropoffError(null);
    resetRouteState();
  }

  async function reverseGeocode(
    lat: number,
    lng: number,
  ): Promise<ReverseGeocodeResult | null> {
    const res = await fetch("/api/maps/reverse-geocode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lat, lng }),
    });
    return res.json().catch(() => null);
  }

  function getLocationErrorMessage(error: GeolocationPositionError) {
    if (error.code === error.PERMISSION_DENIED)
      return "Location permission is blocked. Allow location access for MOOVU in your browser or app settings.";
    if (error.code === error.POSITION_UNAVAILABLE)
      return "MOOVU could not detect your GPS position. Enable location services or type your pickup.";
    if (error.code === error.TIMEOUT)
      return "Location detection timed out. Try again or type your pickup address.";
    return "MOOVU could not detect your location. Type your pickup or try again.";
  }

  function isGeolocationPositionError(
    e: unknown,
  ): e is GeolocationPositionError {
    return (
      typeof e === "object" &&
      e !== null &&
      "code" in e &&
      typeof (e as { code?: unknown }).code === "number"
    );
  }


  async function detectCurrentLocation(auto = false) {
    if (!auto) setMsg(null);
    setPickupError(null);
    if (typeof window === "undefined") {
      setMsg("This device does not support location.");
      return;
    }
    setLocationLoading(true);

    try {
      const pos = await getMoovuCurrentPosition({
        enableHighAccuracy: true,
        timeout: 20000,
        maximumAge: 60000,
      });

      const lat = pos.coords.latitude;
      const lng = pos.coords.longitude;
      setCurrentLocation({ lat, lng, capturedAt: Date.now() });
      // Automatic pickup never overwrites a pickup the customer already chose.
      if (auto && pickupEditedRef.current) return;
      setPickupLat(lat);
      setPickupLng(lng);
      setPickupPlaceId("");
      setPickupPinned(false);
      setPickupInstruction("");
      setPickupPredictions([]);
      setShowPickupDropdown(false);
      setPickupError(null);
      resetRouteState();

      const json = await reverseGeocode(lat, lng).catch(() => null);
      setPickupAddress(
        json?.ok
          ? bestReverseGeocodeLabel(json, "Current pickup location")
          : "Current pickup location",
      );
      setPickupFromGps(true);
    } catch (e) {
      const msg = isGeolocationPositionError(e)
        ? getLocationErrorMessage(e)
        : "Could not detect location.";
      setPickupError(auto ? "Couldn't find your location. Type your pickup address or turn on location." : msg);
      if (!auto) setMsg(msg);
    } finally {
      setLocationLoading(false);
    }
  }

  // Restore a booking in progress after the app was in the background.
  // sessionStorage lives only while the app is open, so a full close starts fresh.
  const draftRestoredRef = useRef(false);
  useEffect(() => {
    if (draftRestoredRef.current) return;
    draftRestoredRef.current = true;
    const draft = readBookingDraft();
    if (!draft) return;
    if (draft.pickupLat != null && draft.pickupAddress) {
      autoPickupTriedRef.current = true;
      pickupEditedRef.current = !draft.pickupFromGps;
      setPickupAddress(draft.pickupAddress);
      setPickupPlaceId(draft.pickupPlaceId ?? "");
      setPickupLat(draft.pickupLat);
      setPickupLng(draft.pickupLng ?? null);
      setPickupPinned(Boolean(draft.pickupPinned));
      setPickupInstruction(draft.pickupInstruction ?? "");
      setPickupFromGps(Boolean(draft.pickupFromGps));
    }
    if (draft.dropoffAddress) setDropoffAddress(draft.dropoffAddress);
    if (draft.dropoffLat != null) {
      setDropoffPlaceId(draft.dropoffPlaceId ?? "");
      setDropoffLat(draft.dropoffLat);
      setDropoffLng(draft.dropoffLng ?? null);
    }
    if (Array.isArray(draft.stops) && draft.stops.length) {
      setStops(draft.stops as StopInput[]);
      setStopsOpen(true);
    }
    if (draft.paymentMethod) setPaymentMethod(draft.paymentMethod);
    if (draft.selectedRideOption) setSelectedRideOption(draft.selectedRideOption as RideOptionId);
    if (draft.homeOpen === false) setHomeOpen(false);
  }, []);

  useEffect(() => {
    if (!draftRestoredRef.current) return;
    writeBookingDraft({
      pickupAddress, pickupPlaceId, pickupLat, pickupLng, pickupPinned, pickupInstruction, pickupFromGps,
      dropoffAddress, dropoffPlaceId, dropoffLat, dropoffLng,
      stops, paymentMethod, selectedRideOption, homeOpen,
    });
  }, [pickupAddress, pickupPlaceId, pickupLat, pickupLng, pickupPinned, pickupInstruction, pickupFromGps,
      dropoffAddress, dropoffPlaceId, dropoffLat, dropoffLng, stops, paymentMethod, selectedRideOption, homeOpen]);

  useEffect(() => {
    if (autoPickupTriedRef.current || pickupAddress.trim() || pickupLat != null) return;
    autoPickupTriedRef.current = true;
    const timer = setTimeout(() => { void detectCurrentLocation(true); }, 0);
    return () => clearTimeout(timer);
    // Run once on open; detectCurrentLocation reads the latest state itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function openMapPicker(kind: LocationKind) {
    setMsg(null);
    setShowPickupDropdown(false);
    setShowDropoffDropdown(false);
    const initial = selectMapPickerInitialLocation({
      kind,
      pickup:
        pickupLat != null && pickupLng != null
          ? { lat: pickupLat, lng: pickupLng }
          : null,
      destination:
        dropoffLat != null && dropoffLng != null
          ? { lat: dropoffLat, lng: dropoffLng }
          : null,
      sessionLocation: currentLocation,
    });
    setMapPickerInitialLocation(initial.location);
    setMapPickerAllowsLateGps(initial.source === "operating_area");
    setMapPickerKind(kind);
  }

  function confirmMapLocation(
    location: ConfirmedMapLocation,
    instruction: string,
  ) {
    if (mapPickerKind === "pickup") {
      pickupEditedRef.current = true;
      setPickupFromGps(false);
    setPickupAddress(location.address);
      setPickupPlaceId(location.placeId);
      setPickupLat(location.lat);
      setPickupLng(location.lng);
      setPickupPinned(true);
      setPickupInstruction(instruction);
      setPickupPredictions([]);
      setShowPickupDropdown(false);
      setPickupError(null);
    } else if (mapPickerKind === "dropoff") {
      setDropoffAddress(location.address);
      setDropoffPlaceId(location.placeId);
      setDropoffLat(location.lat);
      setDropoffLng(location.lng);
      setDropoffPredictions([]);
      setShowDropoffDropdown(false);
      setDropoffError(null);
    }
    setMapPickerKind(null);
    resetRouteState();
  }

  async function fetchPredictions(kind: "pickup" | "dropoff", input: string) {
    if (input.trim().length < 3) {
      if (kind === "pickup") {
        setPickupPredictions([]);
        setShowPickupDropdown(false);
        setPickupLoading(false);
      } else {
        setDropoffPredictions([]);
        setShowDropoffDropdown(false);
        setDropoffLoading(false);
      }
      return;
    }
    if (kind === "pickup") setPickupLoading(true);
    if (kind === "dropoff") setDropoffLoading(true);

    const abortRef =
      kind === "pickup"
        ? pickupAutocompleteAbortRef
        : dropoffAutocompleteAbortRef;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/maps/autocomplete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input }),
        signal: controller.signal,
      });
      const json = await res.json().catch(() => null);
      if (abortRef.current !== controller || controller.signal.aborted) return;
      if (!json?.ok) {
        const errorMessage = "Location search is unavailable. Retry your search or choose a map pin.";
        if (kind === "pickup") {
          setPickupPredictions([]);
          setShowPickupDropdown(false);
          setPickupError(errorMessage);
        } else {
          setDropoffPredictions([]);
          setShowDropoffDropdown(false);
          setDropoffError(errorMessage);
        }
        return;
      }
      const predictions = (json.predictions ?? []) as Prediction[];
      if (kind === "pickup") {
        setPickupPredictions(predictions);
        setShowPickupDropdown(predictions.length > 0);
        setPickupError(predictions.length === 0 ? "No places found. Try a nearby landmark." : null);
      } else {
        setDropoffPredictions(predictions);
        setShowDropoffDropdown(predictions.length > 0);
        setDropoffError(predictions.length === 0 ? "No places found. Try a nearby landmark." : null);
      }
    } catch (error: unknown) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        if (kind === "pickup") setPickupError("Suggestions are unavailable. Retry your search or choose on map.");
        else setDropoffError("Suggestions are unavailable. Retry your search or choose on map.");
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        if (kind === "pickup") setPickupLoading(false);
        if (kind === "dropoff") setDropoffLoading(false);
      }
    }
  }

  function onPickupInputChange(value: string) {
    pickupEditedRef.current = true;
    setPickupFromGps(false);
    setPickupAddress(value);
    clearPickupSelection();
    pickupAutocompleteAbortRef.current?.abort();
    setPickupPredictions([]);
    setShowPickupDropdown(false);
    if (pickupTimerRef.current) clearTimeout(pickupTimerRef.current);
    pickupTimerRef.current = setTimeout(() => {
      void fetchPredictions("pickup", value);
    }, 500);
  }

  function onDropoffInputChange(value: string) {
    setDropoffAddress(value);
    clearDropoffSelection();
    dropoffAutocompleteAbortRef.current?.abort();
    setDropoffPredictions([]);
    setShowDropoffDropdown(false);
    if (dropoffTimerRef.current) clearTimeout(dropoffTimerRef.current);
    dropoffTimerRef.current = setTimeout(() => {
      void fetchPredictions("dropoff", value);
    }, 500);
  }

  function addStopField() {
    if (stops.length >= MAX_TRIP_STOPS) {
      setMsg("You can add up to 2 stops per trip.");
      return;
    }
    setStopsOpen(true);
    setStops((current) => [...current, blankStop()]);
    resetRouteState();
  }

  function removeStop(index: number) {
    stopTimerRefs.current.forEach((timer) => { if (timer) clearTimeout(timer); });
    stopAutocompleteAbortRefs.current.forEach((controller) => controller?.abort());
    stopTimerRefs.current = [];
    stopAutocompleteAbortRefs.current = [];
    setStops((current) => {
      const nextStops = current.filter((_, i) => i !== index);
      if (nextStops.length === 0) setStopsOpen(false);
      return nextStops;
    });
    resetRouteState();
  }

  function updateStop(index: number, patch: Partial<StopInput>) {
    setStops((current) =>
      current.map((stop, i) => (i === index ? { ...stop, ...patch } : stop)),
    );
  }

  async function fetchStopPredictions(index: number, input: string) {
    if (input.trim().length < 3) {
      updateStop(index, { predictions: [], open: false, loading: false });
      return;
    }

    stopAutocompleteAbortRefs.current[index]?.abort();
    const controller = new AbortController();
    stopAutocompleteAbortRefs.current[index] = controller;
    updateStop(index, { loading: true });
    try {
      const res = await fetch("/api/maps/autocomplete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input }),
        signal: controller.signal,
      });
      const json = await res.json().catch(() => null);
      if (stopAutocompleteAbortRefs.current[index] !== controller || controller.signal.aborted) return;
      const predictions = json?.ok
        ? ((json.predictions ?? []) as Prediction[])
        : [];
      updateStop(index, {
        predictions,
        open: predictions.length > 0,
        error: predictions.length === 0
          ? (json?.ok ? "No places found. Try a nearby landmark." : "Stop search is unavailable. Retry or remove this stop.")
          : null,
      });
    } catch (error: unknown) {
      if (!(error instanceof DOMException && error.name === "AbortError"))
        updateStop(index, { error: "Stop search is unavailable. Retry or remove this stop." });
    } finally {
      if (stopAutocompleteAbortRefs.current[index] === controller) {
        stopAutocompleteAbortRefs.current[index] = null;
        updateStop(index, { loading: false });
      }
    }
  }

  function onStopInputChange(index: number, value: string) {
    stopAutocompleteAbortRefs.current[index]?.abort();
    updateStop(index, {
      address: value,
      placeId: "",
      lat: null,
      lng: null,
      error: null,
      predictions: [],
      open: false,
    });
    resetRouteState();

    if (stopTimerRefs.current[index])
      clearTimeout(stopTimerRefs.current[index]!);
    stopTimerRefs.current[index] = setTimeout(() => {
      void fetchStopPredictions(index, value);
    }, 500);
  }

  function samePoint(
    a: { lat: number; lng: number },
    b: { lat: number; lng: number },
  ) {
    return (
      Math.abs(a.lat - b.lat) < 0.00008 && Math.abs(a.lng - b.lng) < 0.00008
    );
  }

  function validateStopLocation(index: number, location: ResolvedLocation) {
    if (
      pickupLat != null &&
      pickupLng != null &&
      samePoint(location, { lat: pickupLat, lng: pickupLng })
    ) {
      return "Stop cannot be the same as pickup.";
    }
    if (
      dropoffLat != null &&
      dropoffLng != null &&
      samePoint(location, { lat: dropoffLat, lng: dropoffLng })
    ) {
      return "Stop cannot be the same as final destination.";
    }
    const duplicate = stops.some(
      (stop, i) =>
        i !== index &&
        typeof stop.lat === "number" &&
        typeof stop.lng === "number" &&
        samePoint(location, { lat: stop.lat, lng: stop.lng }),
    );
    if (duplicate) return "Duplicate stops are not allowed.";
    return null;
  }


  async function chooseStopPlace(
    index: number,
    placeId: string,
    description: string,
  ) {
    if (stopTimerRefs.current[index]) clearTimeout(stopTimerRefs.current[index]!);
    stopAutocompleteAbortRefs.current[index]?.abort();
    let res: Response;
    try {
      res = await fetch("/api/maps/place-details", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ place_id: placeId }),
      });
    } catch {
      updateStop(index, { error: "Could not load this stop. Please try again." });
      return;
    }
    const json = await res.json().catch(() => null);
    if (!json?.ok || !isValidMapLocation({ lat: json.lat, lng: json.lng })) {
      updateStop(index, {
        error: json?.error || "Failed to load stop details.",
      });
      return;
    }

    const resolved = {
      address: selectedPlaceLabel(description, json.name),
      placeId: json.place_id || placeId,
      lat: json.lat,
      lng: json.lng,
    };
    const validationError = validateStopLocation(index, resolved);
    if (validationError) {
      updateStop(index, { error: validationError, open: false });
      return;
    }

    updateStop(index, {
      ...resolved,
      predictions: [],
      open: false,
      error: null,
    });
    if (document.activeElement instanceof HTMLInputElement && document.activeElement.id === `stop-input-${index}`) {
      skipLocationBlurRef.current = true;
      document.activeElement.blur();
    }
    setEditingLocation(false);
    resetRouteState();
  }

  function onLocationBlur(kind: LocationKind) {
    setEditingLocation(false);
    if (skipLocationBlurRef.current) { skipLocationBlurRef.current = false; return; }
    // Touch focus may leave the input before the suggestion's pointer-up event.
    window.setTimeout(() => {
      if (kind === "pickup") setShowPickupDropdown(false);
      else setShowDropoffDropdown(false);
    }, 180);
  }

  async function choosePlace(
    kind: "pickup" | "dropoff",
    placeId: string,
    description: string,
  ) {
    setMsg(null);
    const timerRef = kind === "pickup" ? pickupTimerRef : dropoffTimerRef;
    if (timerRef.current) clearTimeout(timerRef.current);
    (kind === "pickup" ? pickupAutocompleteAbortRef : dropoffAutocompleteAbortRef).current?.abort();
    let res: Response;
    try {
      res = await fetch("/api/maps/place-details", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ place_id: placeId }),
      });
    } catch {
      setMsg("Could not load this location. Please try again.");
      return;
    }
    const json = await res.json().catch(() => null);
    if (!json?.ok || !isValidMapLocation({ lat: json.lat, lng: json.lng })) {
      const message = json?.error || "Could not verify this location. Please choose another result or try again.";
      if (kind === "pickup") setPickupError(message);
      else setDropoffError(message);
      return;
    }

    if (kind === "pickup") {
      pickupEditedRef.current = true;
      setPickupAddress(selectedPlaceLabel(description, json.name));
      setPickupPlaceId(json.place_id || placeId);
      setPickupLat(json.lat);
      setPickupLng(json.lng);
      setPickupPinned(false);
      setPickupInstruction("");
      setPickupPredictions([]);
      setShowPickupDropdown(false);
      setPickupError(null);
    } else {
      setDropoffAddress(selectedPlaceLabel(description, json.name));
      setDropoffPlaceId(json.place_id || placeId);
      setDropoffLat(json.lat);
      setDropoffLng(json.lng);
      setDropoffPredictions([]);
      setShowDropoffDropdown(false);
      setDropoffError(null);
    }
    if (document.activeElement instanceof HTMLInputElement && document.activeElement.id === `${kind === "pickup" ? "pickup" : "dropoff"}-input`) {
      skipLocationBlurRef.current = true;
      document.activeElement.blur();
    }
    setEditingLocation(false);
    resetRouteState();
  }

  async function resolvePastedLocation(
    target: PasteTarget,
    rawValue: string,
    stopIndex?: number,
  ) {
    const source = rawValue.trim();
    if (!source) return;

    setMsg(null);
    setPasteResolving(true);

    try {
      const serverRes = await fetch("/api/resolve-map-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: source }),
      }).catch(() => null);
      const serverJson = (await serverRes?.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        location?: {
          label?: string;
          lat?: number;
          lng?: number;
          placeId?: string;
        };
      } | null;

      if (
        serverJson?.ok &&
        typeof serverJson.location?.lat === "number" &&
        typeof serverJson.location?.lng === "number"
      ) {
        const fallback =
          target === "pickup"
            ? "Pinned pickup location"
            : target === "dropoff"
              ? "Pinned destination"
              : "Pinned stop";
        setPendingPastedLocation({
          target,
          stopIndex,
          source,
          resolved: {
            address: serverJson.location.label || fallback,
            placeId: serverJson.location.placeId || "",
            lat: serverJson.location.lat,
            lng: serverJson.location.lng,
          },
        });
        return;
      }

      const parsed = parsePastedLocation(source);

      if (parsed.kind === "coordinates") {
        const json = await reverseGeocode(parsed.lat, parsed.lng).catch(
          () => null,
        );
        const fallback =
          target === "pickup"
            ? "Pinned pickup location"
            : target === "dropoff"
              ? "Pinned destination"
              : "Pinned stop";
        const resolved = {
          address: json?.ok
            ? bestReverseGeocodeLabel(json, fallback)
            : fallback,
          placeId: json?.placeId || "",
          lat: parsed.lat,
          lng: parsed.lng,
        };
        setPendingPastedLocation({ target, stopIndex, source, resolved });
        return;
      }

      if (parsed.kind === "place_id") {
        const detailRes = await fetch("/api/maps/place-details", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ place_id: parsed.placeId }),
        });
        const detail = await detailRes.json().catch(() => null);
        if (
          detail?.ok &&
          typeof detail.lat === "number" &&
          typeof detail.lng === "number"
        ) {
          setPendingPastedLocation({
            target,
            stopIndex,
            source,
            resolved: {
              address: selectedPlaceLabel(
                parsed.label || detail.formatted_address || source,
                detail.name,
              ),
              placeId: detail.place_id || parsed.placeId,
              lat: detail.lat,
              lng: detail.lng,
            },
          });
          return;
        }
      }

      if (parsed.kind === "plus_code") {
        const geoRes = await fetch("/api/maps/geocode", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ place: parsed.plusCode }),
        });
        const geo = await geoRes.json().catch(() => null);
        if (
          geo?.ok &&
          typeof geo.lat === "number" &&
          typeof geo.lng === "number"
        ) {
          const reverse = await reverseGeocode(geo.lat, geo.lng).catch(
            () => null,
          );
          setPendingPastedLocation({
            target,
            stopIndex,
            source,
            resolved: {
              address: reverse?.ok
                ? bestReverseGeocodeLabel(reverse, parsed.plusCode)
                : geo.address || parsed.plusCode,
              placeId: reverse?.placeId || "",
              lat: geo.lat,
              lng: geo.lng,
            },
          });
          return;
        }
      }

      const candidate = parsed.kind === "text" ? parsed.query : source;

      const acRes = await fetch("/api/maps/autocomplete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ input: candidate }),
      });
      const acJson = await acRes.json().catch(() => null);
      const first =
        acJson?.ok && acJson.predictions?.length > 0
          ? (acJson.predictions[0] as Prediction)
          : null;

      if (first?.place_id) {
        const detailRes = await fetch("/api/maps/place-details", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ place_id: first.place_id }),
        });
        const detail = await detailRes.json().catch(() => null);
        if (
          detail?.ok &&
          typeof detail.lat === "number" &&
          typeof detail.lng === "number"
        ) {
          setPendingPastedLocation({
            target,
            stopIndex,
            source,
            resolved: {
              address: selectedPlaceLabel(first.description, detail.name),
              placeId: detail.place_id || first.place_id,
              lat: detail.lat,
              lng: detail.lng,
            },
          });
          return;
        }
      }

      const geoRes = await fetch("/api/maps/geocode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ place: candidate }),
      });
      const geo = await geoRes.json().catch(() => null);

      if (
        geo?.ok &&
        typeof geo.lat === "number" &&
        typeof geo.lng === "number"
      ) {
        setPendingPastedLocation({
          target,
          stopIndex,
          source,
          resolved: {
            address: selectedPlaceLabel(geo.address || candidate, geo.name),
            placeId: "",
            lat: geo.lat,
            lng: geo.lng,
          },
        });
        return;
      }

      setMsg(
        serverJson?.error ||
          "We couldn't identify that location. Try pasting coordinates, a full Google Maps link, or a Plus Code.",
      );
    } finally {
      setPasteResolving(false);
    }
  }

  function handleLocationPaste(
    event: ClipboardEvent<HTMLInputElement>,
    target: PasteTarget,
    stopIndex?: number,
  ) {
    const text = event.clipboardData.getData("text");
    if (!text.trim()) return;
    event.preventDefault();
    void resolvePastedLocation(target, text, stopIndex);
  }

  function applyPastedLocation() {
    if (!pendingPastedLocation) return;
    const { target, stopIndex, resolved } = pendingPastedLocation;

    if (target === "pickup") {
      pickupEditedRef.current = true;
      setPickupAddress(resolved.address);
      setPickupPlaceId(resolved.placeId);
      setPickupLat(resolved.lat);
      setPickupLng(resolved.lng);
      setPickupPinned(false);
      setPickupInstruction("");
      setPickupPredictions([]);
      setShowPickupDropdown(false);
      setPickupError(null);
    } else if (target === "dropoff") {
      setDropoffAddress(resolved.address);
      setDropoffPlaceId(resolved.placeId);
      setDropoffLat(resolved.lat);
      setDropoffLng(resolved.lng);
      setDropoffPredictions([]);
      setShowDropoffDropdown(false);
      setDropoffError(null);
    } else if (typeof stopIndex === "number") {
      const validationError = validateStopLocation(stopIndex, resolved);
      if (validationError) {
        updateStop(stopIndex, { error: validationError });
        setPendingPastedLocation(null);
        return;
      }
      updateStop(stopIndex, {
        ...resolved,
        predictions: [],
        open: false,
        error: null,
      });
    }

    setPendingPastedLocation(null);
    resetRouteState();
  }

  function currentResolvedLocation(
    kind: LocationKind,
  ): ResolvedLocation | null {
    if (kind === "pickup") {
      if (pickupLat == null || pickupLng == null || !isVerifiedBookingLocation(pickupAddress, { lat: pickupLat, lng: pickupLng })) return null;
      return {
        address: pickupAddress.trim(),
        placeId: pickupPlaceId,
        lat: pickupLat,
        lng: pickupLng,
      };
    }
    if (dropoffLat == null || dropoffLng == null || !isVerifiedBookingLocation(dropoffAddress, { lat: dropoffLat, lng: dropoffLng })) return null;
    return {
      address: dropoffAddress.trim(),
      placeId: dropoffPlaceId,
      lat: dropoffLat,
      lng: dropoffLng,
    };
  }

  async function ensureResolvedRoute() {
    const pickup = currentResolvedLocation("pickup");
    const dropoff = currentResolvedLocation("dropoff");
    if (!pickup) {
      setPickupError("Choose a pickup suggestion, use current location, or select a map pin.");
      return null;
    }
    if (!dropoff) {
      setDropoffError("Choose a destination suggestion or select a map pin.");
      return null;
    }

    const routeStops: ResolvedLocation[] = [];
    for (let i = 0; i < stops.length; i += 1) {
      const stop = stops[i];
      if (!stop.address.trim()) continue;
      const resolvedStop = isResolvedStop(stop)
        ? {
            address: stop.address.trim(),
            placeId: stop.placeId,
            lat: stop.lat,
            lng: stop.lng,
          }
        : null;
      if (!resolvedStop) {
        updateStop(i, {
          error: stop.error || "Choose a stop suggestion or remove this stop.",
        });
        return null;
      }
      const validationError = validateStopLocation(i, resolvedStop);
      if (validationError) {
        updateStop(i, { error: validationError });
        return null;
      }
      routeStops.push(resolvedStop);
    }

    if (routeStops.length > MAX_TRIP_STOPS) {
      setMsg("You can add up to 2 stops per trip.");
      return null;
    }

    return { pickup, dropoff, stops: routeStops };
  }

  async function calculateTrip(options?: { silent?: boolean }) {
    const silent = options?.silent ?? false;
    if (!silent) setMsg(null);
    setRouteCalculationError(null);
    if (!pickupAddress.trim() || !dropoffAddress.trim()) {
      if (!silent) setMsg("Pickup and destination are required.");
      return null;
    }

    const route = await ensureResolvedRoute();
    if (!route) {
      if (!silent)
        setMsg("Please choose valid pickup and destination locations.");
      return null;
    }

    if (
      Math.abs(route.pickup.lat - route.dropoff.lat) < 0.0005 &&
      Math.abs(route.pickup.lng - route.dropoff.lng) < 0.0005
    ) {
      setMsg("Pickup and destination are the same. Choose where you're going.");
      return null;
    }

    const waypoints = route.stops.map((stop) => ({
      lat: stop.lat,
      lng: stop.lng,
    }));
    const payload = {
      origin_lat: route.pickup.lat,
      origin_lng: route.pickup.lng,
      destination_lat: route.dropoff.lat,
      destination_lng: route.dropoff.lng,
      waypoints,
    };

    const requestKey =
      routeKey ||
      [
        route.pickup.address,
        route.dropoff.address,
        ...route.stops.map((stop) => stop.address),
      ].join("|");
    calculatingKeyRef.current = requestKey;
    setRouteCalculating(true);

    try {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 12000);
      const res = await fetch("/api/maps/distance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      window.clearTimeout(timeout);
      const json = await res.json().catch(() => null);
      if (!json?.ok) {
        const message =
          json?.error ||
          "We could not calculate this route. Please check your pickup and destination.";
        setRouteCalculationError(message);
        lastCalculatedKeyRef.current = "";
        if (!silent) setMsg(message);
        return null;
      }

      const km = Number(json.distanceKm ?? 0);
      const mins = Number(json.durationMin ?? 0);
      const originalKm = Number(json.originalDistanceKm ?? km);
      const originalMins = Number(json.originalDurationMin ?? mins);
      if (
        ![km, mins, originalKm, originalMins].every(Number.isFinite) ||
        km <= 0 ||
        mins <= 0
      ) {
        const message =
          "We could not calculate this route. Please check your pickup and destination.";
        setRouteCalculationError(message);
        lastCalculatedKeyRef.current = "";
        if (!silent) setMsg(message);
        return null;
      }
      const est = calculateTripFare({
        distanceKm: originalKm,
        distanceDiscountKm: 0,
        durationMin: originalMins,
        rideOptionId: selectedRideOption,
        surgeLabel: activeSurge.mode,
        surgeMultiplier: activeSurge.multiplier,
      });
      const stopBreakdown = calculateAddStopIncrease({
        rideOptionId: selectedRideOption,
        originalDistanceKm: originalKm,
        originalDurationMin: originalMins,
        routeDistanceKm: km,
        routeDurationMin: mins,
        stopCount: route.stops.length,
        surgeMultiplier: activeSurge.multiplier,
      });
      const journeyEstimate = calculateFinalJourneyFare({
        baseFare: est,
        routeDistanceKm: km,
        addStopIncrease: stopBreakdown.finalAddStopIncrease,
      });
      const roundedKm = Number(km.toFixed(2));
      const roundedMins = Math.ceil(mins);
      const roundedOriginalKm = Number(originalKm.toFixed(2));
      const roundedOriginalMins = Math.ceil(originalMins);
      setDistanceKm(roundedKm);
      setDurationMin(roundedMins);
      setOriginalDistanceKm(roundedOriginalKm);
      setOriginalDurationMin(roundedOriginalMins);
      setRouteQuote(
        typeof json.routeQuote === "string" ? json.routeQuote : null,
      );
      setBaseFare(journeyEstimate.totalFare);
      setAddStopIncrease(0);
      setRouteCalculationError(null);
      lastCalculatedKeyRef.current = requestKey;
      return {
        distanceKm: roundedKm,
        durationMin: roundedMins,
        originalDistanceKm: roundedOriginalKm,
        originalDurationMin: roundedOriginalMins,
        addStopIncrease: stopBreakdown.finalAddStopIncrease,
        routeQuote:
          typeof json.routeQuote === "string" ? json.routeQuote : null,
      };
    } catch {
      const message =
        "We could not calculate this route. Please check your pickup and destination.";
      setRouteCalculationError(message);
      lastCalculatedKeyRef.current = "";
      if (!silent) setMsg(message);
      return null;
    } finally {
      if (calculatingKeyRef.current === requestKey) {
        calculatingKeyRef.current = "";
        setRouteCalculating(false);
      }
    }
  }

  function openBookingConfirmation() {
    if (busy || !canSubmit) return;
    setMsg(null);
    setBookingConfirmationOpen(true);
  }

  async function bookNow() {
    if (busy || !canSubmit || bookingSubmissionRef.current) return;
    if (rideType === "scheduled") { openBookingConfirmation(); return; }
    setMsg(null);
    bookingSubmissionRef.current = true;
    try {
      await submitBooking();
    } finally {
      bookingSubmissionRef.current = false;
    }
  }

  async function confirmBooking() {
    if (!bookingConfirmationOpen || !canSubmit || bookingSubmissionRef.current) return;
    bookingSubmissionRef.current = true;
    try {
      await submitBooking();
    } finally {
      bookingSubmissionRef.current = false;
    }
  }

  async function submitBooking() {
    setMsg(null);
    if (!customer) {
      setMsg(
        "Something went wrong while loading your account. Please sign in again.",
      );
      return;
    }
    if (!pickupAddress.trim() || !dropoffAddress.trim()) {
      setMsg("Pickup and destination are required.");
      return;
    }

    const route = await ensureResolvedRoute();
    if (!route) {
      setMsg(
        "We could not prepare this trip yet. Please check your pickup and destination.",
      );
      return;
    }

    let bDistKm = distanceKm;
    let bDurMin = durationMin;
    let bOriginalDistKm = originalDistanceKm;
    let bOriginalDurMin = originalDurationMin;
    let bookingRouteQuote = routeQuote;
    if (
      distanceKm == null ||
      durationMin == null ||
      originalDistanceKm == null ||
      originalDurationMin == null
    ) {
      const calc = await calculateTrip({ silent: true });
      if (!calc) {
        setMsg("Your trip is being prepared. Please try again in a moment.");
        return;
      }
      bDistKm = calc.distanceKm;
      bDurMin = calc.durationMin;
      bOriginalDistKm = calc.originalDistanceKm;
      bOriginalDurMin = calc.originalDurationMin;
      bookingRouteQuote = calc.routeQuote;
    }

    if (rideType === "scheduled" && scheduledFor) {
      const problem = scheduleTimeProblem(new Date(scheduledFor));
      if (problem) { setMsg(problem); return; }
    }
    if (rideType === "scheduled" && !scheduledFor) {
      setMsg("Please choose the scheduled pickup date and time.");
      return;
    }
    setBusy(true);

    try {
      const accessToken = await getAccessToken();
      if (!accessToken) {
        router.replace("/customer/auth?next=/book");
        return;
      }

      const stopBreakdown =
        bDistKm != null &&
        bDurMin != null &&
        bOriginalDistKm != null &&
        bOriginalDurMin != null
          ? calculateAddStopIncrease({
              rideOptionId: selectedRideOption,
              originalDistanceKm: bOriginalDistKm,
              originalDurationMin: bOriginalDurMin,
              routeDistanceKm: bDistKm,
              routeDurationMin: bDurMin,
              stopCount: route.stops.length,
              surgeMultiplier: activeSurge.multiplier,
            })
          : null;
      const finalFare =
        bOriginalDistKm != null && bOriginalDurMin != null && bDistKm != null
          ? calculateFinalJourneyFare({
              baseFare: calculateTripFare({
                distanceKm: bOriginalDistKm,
                distanceDiscountKm: 0,
                durationMin: bOriginalDurMin,
                rideOptionId: selectedRideOption,
                surgeLabel: activeSurge.mode,
                surgeMultiplier: activeSurge.multiplier,
              }),
              routeDistanceKm: bDistKm,
              addStopIncrease: stopBreakdown?.finalAddStopIncrease ?? 0,
            }).totalFare
          : (fare ?? baseFare ?? 0);
      const rideOptionLabel =
        RIDE_OPTIONS.find((o) => o.id === selectedRideOption)?.name ??
        "MOOVU Go";

      const res = await fetch("/api/customer/book-trip", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          pickupAddress: route.pickup.address || pickupAddress,
          dropoffAddress: route.dropoff.address || dropoffAddress,
          pickupLat: route.pickup.lat,
          pickupLng: route.pickup.lng,
          dropoffLat: route.dropoff.lat,
          dropoffLng: route.dropoff.lng,
          stops: route.stops,
          paymentMethod,
          distanceKm: bDistKm,
          durationMin: bDurMin,
          originalDistanceKm: bOriginalDistKm,
          originalDurationMin: bOriginalDurMin,
          routeQuote: bookingRouteQuote,
          rideType,
          rideOption: selectedRideOption,
          // datetime-local has no timezone: send the exact moment the customer picked.
          scheduledFor: rideType === "scheduled" && scheduledFor ? new Date(scheduledFor).toISOString() : null,
          passengerName: passenger?.name ?? null,
          passengerPhone: passenger?.phone ?? null,
          pickupInstruction: pickupInstruction.trim() || null,
          phase5ExpectedTotalCents: phase5Quote?.customerTotalCents ?? null,
          expectedRideFareCents: standardPricingQuote?.rideFareCents ?? null,
          expectedPricingVersion: standardPricingQuote?.version ?? null,
          bookingKey: bookingKeyRef.current,
          fare_amount: finalFare,
          notes: `Ride option: ${rideOptionLabel}`,
        }),
      });

      const json = await res.json().catch(() => null);
      if (!json?.ok) {
        if (json?.code === "PHASE5_QUOTE_CHANGED" && json?.quote) {
          setPhase5Quote(json.quote as Phase5Quote);
          bookingKeyRef.current = crypto.randomUUID();
        }
        if (json?.code === "FARE_QUOTE_CHANGED") {
          setBookingConfirmationOpen(false);
          setStandardPricingQuote(null);
          setQuoteRefreshNonce((current) => current + 1);
        }
        setMsg(json?.error || "Could not create trip.");
        setBusy(false);
        return;
      }
      const tripId = json?.tripId ?? json?.trip?.id;
      if (tripId) clearBookingDraft();

      if (tripId && paymentMethod === "online") {
        const checkoutRes = await fetch("/api/payments/yoco/checkout", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ tripId }),
        });

        const checkoutJson = await checkoutRes.json().catch(() => null);

        if (
          !checkoutRes.ok ||
          !checkoutJson?.ok ||
          !checkoutJson?.redirectUrl
        ) {
          setMsg(
            checkoutJson?.error ||
              "Your ride was created, but we couldn't start the online payment.",
          );
          setBusy(false);
          return;
        }

        await openHostedPaymentCheckout(checkoutJson.redirectUrl, {
          returnPath: `/payment/success?tripId=${encodeURIComponent(tripId)}`,
        });
        return;
      }

      if (tripId) {
        window.location.href = `/ride/${tripId}`;
        return;
      }
      setMsg(
        rideType === "scheduled"
          ? `Ride scheduled. Fare: ${money(finalFare)}`
          : `Trip booked. Fare: ${money(finalFare)}`,
      );
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : "Could not create trip.");
    }
    setBusy(false);
  }

  // ── Map ──────────────────────────────────────────────────────────
  function clearMapVisuals() {
    directionsRendererRef.current?.setMap(null);
    directionsRendererRef.current = null;
    if (pickupMarkerRef.current) {
      pickupMarkerRef.current.setMap(null);
      pickupMarkerRef.current = null;
    }
    if (dropoffMarkerRef.current) {
      dropoffMarkerRef.current.setMap(null);
      dropoffMarkerRef.current = null;
    }
    stopMarkerRefs.current.forEach((marker) => marker.setMap(null));
    stopMarkerRefs.current = [];
    lastRenderedRouteKeyRef.current = "";
  }

  function ensureMap() {
    if (!mapRef.current || !window.google?.maps) return false;
    if (!mapInstanceRef.current) {
      mapInstanceRef.current = new window.google.maps.Map(mapRef.current, {
        center: DEFAULT_CENTER,
        zoom: MOOVU_OPERATING_AREA.defaultZoom,
        streetViewControl: false,
        mapTypeControl: false,
        fullscreenControl: false,
        zoomControl: false,
        gestureHandling: "greedy",
      });
    }
    return true;
  }

  function centerOnCurrentLocation() {
    if (!currentLocation || !ensureMap()) return;
    mapInstanceRef.current?.panTo(currentLocation);
    mapInstanceRef.current?.setZoom(15);
  }

  function renderPickupOnlyMap() {
    if (!ensureMap() || pickupLat == null || pickupLng == null) return;
    const map = mapInstanceRef.current!;
    clearMapVisuals();
    setRouteVisible(false);
    const pickup = { lat: pickupLat, lng: pickupLng };
    pickupMarkerRef.current = new window.google.maps.Marker({
      map,
      position: pickup,
      title: "Your current pickup location",
      icon: gpsMarkerIcon(),
    });
    map.setCenter(pickup);
    map.setZoom(15);
  }

  function renderRouteMap() {
    if (
      !ensureMap() ||
      pickupLat == null ||
      pickupLng == null ||
      dropoffLat == null ||
      dropoffLng == null
    )
      return;
    const map = mapInstanceRef.current!;
    clearMapVisuals();
    pickupMarkerRef.current = new window.google.maps.Marker({
      map,
      position: { lat: pickupLat, lng: pickupLng },
      title: "Pickup",
      icon: stopMarkerIcon("P"),
    });
    dropoffMarkerRef.current = new window.google.maps.Marker({
      map,
      position: { lat: dropoffLat, lng: dropoffLng },
      title: "Destination",
      icon: stopMarkerIcon("D"),
    });
    resolvedStops.forEach((stop, index) => {
      stopMarkerRefs.current.push(
        new window.google.maps.Marker({
          map,
          position: { lat: stop.lat, lng: stop.lng },
          title: `Stop ${index + 1}`,
          icon: stopMarkerIcon(index === 0 ? "1" : "2"),
        }),
      );
    });

    const svc = new window.google.maps.DirectionsService();
    const renderer = new window.google.maps.DirectionsRenderer({
      suppressMarkers: true,
      polylineOptions: {
        strokeColor: "#1F74C9",
        strokeOpacity: 0.95,
        strokeWeight: 6,
      },
    });
    renderer.setMap(map);
    directionsRendererRef.current = renderer;

    svc.route(
      {
        origin: { lat: pickupLat, lng: pickupLng },
        destination: { lat: dropoffLat, lng: dropoffLng },
        waypoints: resolvedStops.map((stop) => ({
          location: { lat: stop.lat, lng: stop.lng },
          stopover: true,
        })),
        optimizeWaypoints: false,
        travelMode: window.google.maps.TravelMode.DRIVING,
      },
      (result, status) => {
        if (status === window.google.maps.DirectionsStatus.OK && result) {
          renderer.setDirections(result);
          setRouteVisible(true);
          return;
        }
        lastRenderedRouteKeyRef.current = "";
        const bounds = new window.google.maps.LatLngBounds();
        bounds.extend({ lat: pickupLat, lng: pickupLng });
        resolvedStops.forEach((stop) =>
          bounds.extend({ lat: stop.lat, lng: stop.lng }),
        );
        bounds.extend({ lat: dropoffLat, lng: dropoffLng });
        map.fitBounds(bounds);
        setRouteVisible(false);
      },
    );
  }

  // ── Effects ──────────────────────────────────────────────────────
  useEffect(() => {
    loadCustomer();
    void loadActiveSurge().catch(() => {
      setActiveSurge(SURGE_MODES.normal);
    });
    const surgeTimer = window.setInterval(() => {
      if (!document.hidden) void loadActiveSurge().catch(() => undefined);
    }, 15000);
    const handleFocus = () => {
      if (!document.hidden) void loadActiveSurge().catch(() => undefined);
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleFocus);

    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (pickupBoxRef.current && !pickupBoxRef.current.contains(target))
        setShowPickupDropdown(false);
      if (dropoffBoxRef.current && !dropoffBoxRef.current.contains(target))
        setShowDropoffDropdown(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    const stopTimers = stopTimerRefs.current;
    const pickupAbortRef = pickupAutocompleteAbortRef;
    const dropoffAbortRef = dropoffAutocompleteAbortRef;
    const stopAbortRefs = stopAutocompleteAbortRefs;
    return () => {
      window.clearInterval(surgeTimer);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleFocus);
      document.removeEventListener("mousedown", handleClickOutside);
      if (pickupTimerRef.current) clearTimeout(pickupTimerRef.current);
      if (dropoffTimerRef.current) clearTimeout(dropoffTimerRef.current);
      pickupAbortRef.current?.abort();
      dropoffAbortRef.current?.abort();
      stopAbortRefs.current.forEach((controller) => controller?.abort());
      stopTimers.forEach((timer) => {
        if (timer) clearTimeout(timer);
      });
    };
    // Keep this as a mount/auth setup effect; adding helpers here restarts auth and dropdown listeners.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;

    const updateKeyboardInset = () => {
      const viewport = window.visualViewport;
      if (!viewport) return;
      const keyboardInset = Math.max(
        0,
        window.innerHeight - viewport.height - viewport.offsetTop,
      );
      document.documentElement.style.setProperty(
        "--moovu-keyboard-inset",
        `${Math.round(keyboardInset)}px`,
      );
    };

    updateKeyboardInset();
    window.visualViewport.addEventListener("resize", updateKeyboardInset);
    window.visualViewport.addEventListener("scroll", updateKeyboardInset);

    return () => {
      window.visualViewport?.removeEventListener("resize", updateKeyboardInset);
      window.visualViewport?.removeEventListener("scroll", updateKeyboardInset);
      document.documentElement.style.removeProperty("--moovu-keyboard-inset");
    };
  }, []);

  useEffect(() => {
    const apiKey =
      process.env.NEXT_PUBLIC_GOOGLE_MAPS_BROWSER_API_KEY ||
      process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;
    if (!apiKey) {
      setMapError("Map unavailable right now. You can still search for an address.");
      return;
    }
    if (window.google?.maps) {
      setMapReady(true);
      setMapError(null);
      return;
    }

    const existing = document.getElementById(
      "google-maps-script-booking",
    ) as HTMLScriptElement | null;
    const onLoad = () => {
      setMapReady(true);
      setMapError(null);
    };
    const onErr = () => {
      setMapError("Map unavailable right now. You can still search for an address.");
    };

    if (existing) {
      existing.addEventListener("load", onLoad);
      existing.addEventListener("error", onErr);
      return () => {
        existing.removeEventListener("load", onLoad);
        existing.removeEventListener("error", onErr);
      };
    }

    const script = document.createElement("script");
    script.id = "google-maps-script-booking";
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places&loading=async`;
    script.async = true;
    script.defer = true;
    script.addEventListener("load", onLoad);
    script.addEventListener("error", onErr);
    document.head.appendChild(script);
    return () => {
      script.removeEventListener("load", onLoad);
      script.removeEventListener("error", onErr);
    };
  }, []);

  useEffect(() => {
    if (!mapReady) return;
    if (!ensureMap()) return;
    if (
      pickupLat != null &&
      pickupLng != null &&
      dropoffLat != null &&
      dropoffLng != null
    ) {
      if (
        routeKey &&
        (lastRenderedRouteKeyRef.current !== routeKey ||
          !directionsRendererRef.current)
      ) {
        lastRenderedRouteKeyRef.current = routeKey;
        renderRouteMap();
      }
      return;
    }
    if (pickupLat != null && pickupLng != null) {
      renderPickupOnlyMap();
      return;
    }
    clearMapVisuals();
    setRouteVisible(false);
    if (mapInstanceRef.current) {
      mapInstanceRef.current.setCenter(currentLocation ?? DEFAULT_CENTER);
      mapInstanceRef.current.setZoom(
        currentLocation ? 15 : MOOVU_OPERATING_AREA.defaultZoom,
      );
    }
    // Map render helpers read refs and latest coordinates; listing them recreates this effect unnecessarily.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mapReady,
    pickupLat,
    pickupLng,
    dropoffLat,
    dropoffLng,
    resolvedStops,
    routeKey,
  ]);

  useEffect(() => {
    if (!mapReady || autoLocationAttemptedRef.current) return;
    autoLocationAttemptedRef.current = true;
    let watcher: Awaited<ReturnType<typeof watchMoovuPosition>> | null = null;
    let cancelled = false;
    const updateLocation = (position: {
      coords: { latitude: number; longitude: number };
    }) => {
      if (cancelled) return;
      setCurrentLocation({
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        capturedAt: Date.now(),
      });
    };
    void getMoovuCurrentPosition({
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 60000,
    })
      .then(updateLocation)
      .catch(() => undefined)
      .finally(() => {
        if (cancelled) return;
        void watchMoovuPosition({
          options: {
            enableHighAccuracy: true,
            timeout: 15000,
            maximumAge: 5000,
          },
          onPosition: updateLocation,
        })
          .then((activeWatcher) => {
            if (cancelled) {
              void activeWatcher.stop();
              return;
            }
            watcher = activeWatcher;
          })
          .catch(() => {
            // Typed pickup and the map picker remain available without GPS.
          });
      });
    return () => {
      cancelled = true;
      if (watcher) void watcher.stop();
    };
  }, [mapReady]);

  useEffect(() => {
    currentLocationRef.current = currentLocation;
  }, [currentLocation]);

  useEffect(() => {
    if (!mapReady || !currentLocation || !ensureMap()) return;
    const map = mapInstanceRef.current!;
    currentLocationMarkerRef.current = createOrMoveMarker({
      map,
      marker: currentLocationMarkerRef.current,
      position: currentLocation,
      title: "Your current location",
      icon: gpsMarkerIcon(),
    });
    if (pickupLat == null && pickupLng == null) {
      map.panTo(currentLocation);
      map.setZoom(15);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentLocation, mapReady]);

  useEffect(() => {
    if (!customer) return;
    let cancelled = false;

    async function loadNearbyDrivers(force = false) {
      const location = currentLocationRef.current;
      if (!location) return;
      const queryKey = `${location.lat.toFixed(4)}:${location.lng.toFixed(4)}:${selectedRideOption}`;
      if (
        !force &&
        nearbyDriversRequestInFlightRef.current &&
        lastNearbyDriversQueryRef.current === queryKey
      ) {
        return;
      }

      const {
        data: { session },
      } = await supabaseClient.auth.getSession();
      if (!session || cancelled) return;
      nearbyDriversRequestInFlightRef.current = true;
      lastNearbyDriversQueryRef.current = queryKey;
      const query = new URLSearchParams({
        lat: String(location.lat),
        lng: String(location.lng),
        rideOption: selectedRideOption,
      });
      const response = await fetch(`/api/customer/nearby-drivers?${query}`, {
        cache: "no-store",
        headers: { Authorization: `Bearer ${session.access_token}` },
      });
      const json = await response.json().catch(() => null);
      nearbyDriversRequestInFlightRef.current = false;
      if (!cancelled && response.ok && json?.ok) {
        setNearbyDrivers(Array.isArray(json.drivers) ? json.drivers : []);
      }
    }

    void loadNearbyDrivers(true);
    const timer = window.setInterval(
      () => void loadNearbyDrivers(),
      isPageVisible
        ? LIVE_LOCATION_CONFIG.customerNearbyRefreshMs
        : LIVE_LOCATION_CONFIG.customerNearbyHiddenRefreshMs,
    );
    return () => {
      cancelled = true;
      nearbyDriversRequestInFlightRef.current = false;
      window.clearInterval(timer);
    };
  }, [customer, isPageVisible, selectedRideOption]);

  useEffect(() => {
    if (!mapReady || !ensureMap()) return;
    const map = mapInstanceRef.current!;
    const activeIds = new Set(nearbyDrivers.map((driver) => driver.markerId));
    for (const [markerId, marker] of nearbyDriverMarkerRefs.current) {
      if (!activeIds.has(markerId)) {
        marker.setMap(null);
        nearbyDriverMarkerRefs.current.delete(markerId);
      }
    }
    for (const driver of nearbyDrivers) {
      const marker = createOrMoveMarker({
        map,
        marker: nearbyDriverMarkerRefs.current.get(driver.markerId) ?? null,
        position: { lat: driver.lat, lng: driver.lng },
        title: "Nearby MOOVU driver",
        icon: carMarkerIcon(),
      });
      nearbyDriverMarkerRefs.current.set(driver.markerId, marker);
    }
  }, [mapReady, nearbyDrivers]);

  useEffect(() => {
    if (!canCalculate || !routeKey) return;
    if (lastCalculatedKeyRef.current === routeKey) return;
    if (calculatingKeyRef.current === routeKey) return;
    void calculateTrip({ silent: true });
    // routeKey already captures the coordinates and addresses that should trigger fare recalculation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canCalculate, routeKey]);

  // ── Loading screen ───────────────────────────────────────────────
  if (authLoading) {
    return <MoovuLoadingScreen message="Preparing your ride..." />;
  }

  const selectedRide =
    RIDE_OPTIONS.find((option) => option.id === selectedRideOption) ??
    RIDE_OPTIONS[0];

  const homeMode = homeOpen && dropoffLat == null && !editingLocation;

  function leaveHome(prefill?: string) {
    setHomeOpen(false);
    if (prefill) onDropoffInputChange(prefill);
    window.setTimeout(() => {
      document.getElementById("dropoff-input")?.focus();
    }, 60);
  }

  // ── Expanded-only section (hidden when collapsed) ────────────────
  const expandedDetails = (
    <>
      <div className="moovu-booking-state-card hidden">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-xs font-black uppercase tracking-[0.14em] text-[var(--moovu-primary)]">
              Guided booking
            </div>
            <div className="mt-1 text-sm font-black text-slate-950">
              {displayFare == null
                ? "Your trip is being prepared..."
                : "Choose your ride and confirm when ready."}
            </div>
            <p className="mt-1 text-xs font-semibold leading-5 text-slate-600">
              MOOVU connects you with verified local drivers and keeps you
              updated after booking.
            </p>
          </div>
          <span
            className={
              displayFare == null
                ? "moovu-status-pill"
                : "moovu-status-pill-ready"
            }
          >
            {displayFare == null ? "Preparing" : "Ready"}
          </span>
        </div>
        <div className="moovu-booking-steps hidden" aria-label="Booking progress">
          {bookingSteps.map((step, index) => (
            <span
              key={step.label}
              className={`moovu-booking-step${step.active ? " active" : ""}${index < bookingStep ? " complete" : ""}`}
            >
              <b>{index + 1}</b>
              <small>{step.label}</small>
            </span>
          ))}
        </div>
      </div>
      {/* Ride options — only shown after fare calculated */}
      <div className="customer-loyalty-strip mt-3 hidden">
        <div>
          <span>MOOVU Local Member</span>
          <strong>{loyaltyTitle}</strong>
        </div>
        <div>
          <span>Rewards</span>
          <strong>Future rewards coming soon</strong>
        </div>
      </div>

      {(routeCalculating ||
        routeCalculationError ||
        (canCalculate && distanceKm == null)) && (
        <div className="moovu-booking-route-state">
          <div>
            <div className="text-sm font-black text-slate-950">
              {routeCalculationError
                ? "Could not calculate route"
                : routeCalculating
                  ? "Calculating route..."
                  : "Preparing route..."}
            </div>
            <p className="mt-1 text-xs font-semibold leading-5 text-slate-600">
              {routeCalculationError ||
                "Checking distance, time, and fare for MOOVU Go and MOOVU Go XL."}
            </p>
          </div>
          {routeCalculationError && (
            <button
              type="button"
              className="moovu-route-retry-button"
              onClick={() => void calculateTrip({ silent: false })}
            >
              Try again
            </button>
          )}
        </div>
      )}

      {distanceKm != null && durationMin != null && (
        <div className="mbk-ride-options">
          <div className="flex items-center justify-between gap-3 mb-3">
            <div>
              <div className="moovu-field-label">Choose ride type</div>
              <div className="mt-1 text-xs font-semibold text-slate-500">
                Select the vehicle that fits your trip.
              </div>
            </div>
            <div className="text-xs font-semibold text-slate-500">
              {fmtDist(distanceKm)} · {fmtDur(durationMin)}
            </div>
          </div>
          <div className="customer-ride-option-list">
            {RIDE_OPTIONS.map((opt) => {
              const active = selectedRideOption === opt.id;
              const optionBaseFare = calculateTripFare({
                distanceKm: originalDistanceKm ?? distanceKm,
                distanceDiscountKm: 0,
                durationMin: originalDurationMin ?? durationMin,
                rideOptionId: opt.id,
                surgeLabel: activeSurge.mode,
                surgeMultiplier: activeSurge.multiplier,
              });
              const optionStopIncrease =
                stopCount > 0
                  ? calculateAddStopIncrease({
                      rideOptionId: opt.id,
                      originalDistanceKm: originalDistanceKm ?? distanceKm,
                      originalDurationMin: originalDurationMin ?? durationMin,
                      routeDistanceKm: distanceKm,
                      routeDurationMin: durationMin,
                      stopCount,
                      surgeMultiplier: activeSurge.multiplier,
                    }).finalAddStopIncrease
                  : 0;
              const optionFare = calculateFinalJourneyFare({
                baseFare: optionBaseFare,
                routeDistanceKm: distanceKm,
                addStopIncrease: optionStopIncrease,
              }).totalFare;
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`moovu-ride-option-card text-left${active ? " active" : ""}`}
                  onClick={() => setSelectedRideOption(opt.id)}
                  aria-pressed={active}
                >
                  {active && (
                    <span className="moovu-selected-check" aria-hidden="true">
                      ✓
                    </span>
                  )}
                  <div className="moovu-ride-row-main">
                    <Image
                      src={
                        opt.id === "group"
                          ? "/icons/moovu-go-xl-clean.png"
                          : "/icons/moovu-go-clean.png"
                      }
                      alt={opt.name}
                      width={150}
                      height={150}
                      className="moovu-ride-vehicle-art"
                    />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-black text-slate-950">
                        {opt.name}
                      </div>
                      <div className="mt-1 text-xs font-black text-slate-700">
                        {opt.capacity}
                      </div>
                    </div>
                    <div className="moovu-ride-price">
                      {money(optionFare)}
                      <span className={`mbk-ride-radio${active ? " is-on" : ""}`} aria-hidden="true" />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
          {activeSurge.mode !== "normal" && (
            <div className="mt-3 rounded-2xl bg-sky-50 px-3 py-2 text-xs font-bold text-sky-800">
              {activeSurge.message}
            </div>
          )}
        </div>
      )}

      {stopCount > 0 && (
        <div className="moovu-booking-addstop-card mt-4">
          <div className="text-sm font-black text-emerald-900">
            Add stop applied
          </div>
          <div className="mt-1 text-xs font-semibold text-emerald-800">
            Extra route cost discounted by 40%. First 3 minutes waiting at each
            stop are free.
          </div>
          {standardPricingQuote && standardPricingQuote.rideFareCents !== Math.round((fare ?? 0) * 100) && (
            <div className="mt-1 text-xs font-semibold text-emerald-800">
              The final quoted trip fare includes updated standard pricing.
            </div>
          )}
          <div className="mt-3 grid grid-cols-3 gap-2">
            <div className="moovu-fare-mini-card">
              <div className="text-[10px] font-black uppercase tracking-[0.12em] text-emerald-700">
                Original fare
              </div>
              <div className="mt-1 text-sm font-black text-slate-950">
                {money(originalFare)}
              </div>
            </div>
            <div className="moovu-fare-mini-card">
              <div className="text-[10px] font-black uppercase tracking-[0.12em] text-emerald-700">
                Add stop
              </div>
              <div className="mt-1 text-sm font-black text-slate-950">
                +
                {money(
                  addStopBreakdown?.finalAddStopIncrease ?? addStopIncrease,
                )}
              </div>
            </div>
            <div className="moovu-fare-mini-card is-total">
              <div className="text-[10px] font-black uppercase tracking-[0.12em] text-emerald-700">
                Total
              </div>
              <div className="mt-1 text-sm font-black text-[var(--moovu-primary)]">
                {money(displayFare)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* When */}
      <div className="mt-4">
        <div className="moovu-control-card hidden">
          <div className="moovu-field-label">When</div>
          <div className="moovu-segmented mt-2">
            <button
              type="button"
              className={rideType === "now" ? "moovu-segmented-active" : ""}
              onClick={() => setRideType("now")}
            >
              Ride now
            </button>
            <button
              type="button"
              disabled={!SCHEDULED_RIDES_ENABLED}
              className={
                rideType === "scheduled" ? "moovu-segmented-active" : ""
              }
              onClick={() => SCHEDULED_RIDES_ENABLED && setRideType("scheduled")}
            >
              Schedule {SCHEDULED_RIDES_ENABLED ? "" : "(temporarily unavailable)"}
            </button>
          </div>
        </div>
      </div>

      {rideType === "scheduled" && (
        <div className="customer-schedule-card mt-3">
          <label className="moovu-field-label" htmlFor="scheduled-for">
            Scheduled pickup
          </label>
          <input
            id="scheduled-for"
            type="datetime-local"
            className="moovu-input mt-2"
            value={scheduledFor}
            min={localInputValue(scheduleWindow().earliest)}
            max={localInputValue(scheduleWindow().latest)}
            onChange={(e) => setScheduledFor(e.target.value)}
          />
          <p className="mt-2 text-xs font-semibold leading-5 text-slate-600">
            Book at least 1 hour and up to 7 days ahead. A driver reserves your ride in advance, and you&apos;ll be notified when they&apos;re on the way.
          </p>
        </div>
      )}

      {distanceKm != null && durationMin != null && (
        <div className="mt-4 hidden grid-cols-3 gap-2">
          <div className="moovu-trip-metric">
            <span>Distance</span>
            <strong>{fmtDist(distanceKm)}</strong>
          </div>
          <div className="moovu-trip-metric">
            <span>Time</span>
            <strong>{fmtDur(durationMin)}</strong>
          </div>
          <div className="moovu-trip-metric moovu-trip-metric-primary">
            <span>Fare</span>
            <strong>{money(displayFare)}</strong>
          </div>
        </div>
      )}

      {/* Trip summary */}
      <div className="moovu-booking-summary-card mt-3 hidden">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-bold uppercase tracking-[0.14em] text-slate-500">
              Trip summary
            </div>
            <div className="mt-1 text-sm font-semibold text-slate-950">
              {pickupAddress || "Set pickup"} to{" "}
              {stopCount > 0
                ? `${stopCount} stop${stopCount > 1 ? "s" : ""}, then `
                : ""}
              {dropoffAddress || "set destination"}
            </div>
          </div>
          <div
            className={
              routeVisible ? "moovu-status-pill-ready" : "moovu-status-pill"
            }
          >
            {routeVisible ? "Route ready" : "Planning"}
          </div>
        </div>
        <div className="mt-2 text-xs text-slate-500">
          Final fare is confirmed before booking.
        </div>
        {routeCalculationError && (
          <div className="mt-2 rounded-2xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">
            {routeCalculationError}
          </div>
        )}
      </div>
    </>
  );
  return (
    <main className="mbk-page booking-v3">
      {msg && !bookingConfirmationOpen && <CenteredMessageBox message={msg} onClose={() => setMsg(null)} />}
      {bookingConfirmationOpen && (
        <dialog
          ref={bookingConfirmationRef}
          tabIndex={-1}
          aria-labelledby="booking-confirmation-title"
          aria-describedby="booking-confirmation-description"
          onClose={() => setBookingConfirmationOpen(false)}
          onCancel={(event) => {
            if (busy) event.preventDefault();
            else setBookingConfirmationOpen(false);
          }}
          className="customer-booking-confirmation fixed inset-0 z-[10000] m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-hidden rounded-3xl border border-slate-200 bg-white p-0 text-slate-950 shadow-2xl backdrop:bg-slate-950/60"
        >
          <div className="customer-confirm-scroll p-5 sm:p-7">
            <div className="text-xs font-black uppercase tracking-[0.16em] text-[var(--moovu-primary)]">MOOVU Rides</div>
            <h2 id="booking-confirmation-title" className="mt-2 text-2xl font-black">Confirm your booking</h2>
            <p id="booking-confirmation-description" className="mt-1 text-sm leading-5 text-slate-600">
              Check the route, payment and fare before you book.
            </p>
            <dl className="mt-3 space-y-2 rounded-2xl bg-slate-50 p-3 text-sm">
              <div><dt className="font-bold text-slate-500">Pickup</dt><dd className="mt-0.5 font-semibold break-words">{pickupAddress}</dd></div>
              {resolvedStops.map((stop, index) => (
                <div key={`${stop.placeId || stop.address}-${index}`}>
                  <dt className="font-bold text-slate-500">Stop {index + 1}</dt>
                  <dd className="mt-0.5 font-semibold break-words">{stop.address}</dd>
                </div>
              ))}
              <div><dt className="font-bold text-slate-500">Destination</dt><dd className="mt-0.5 font-semibold break-words">{dropoffAddress}</dd></div>
              <div><dt className="font-bold text-slate-500">Ride</dt><dd className="mt-0.5 font-semibold">{selectedRide.name}{rideType === "scheduled" ? " · Scheduled" : ""}</dd></div>
              <div><dt className="font-bold text-slate-500">Payment</dt><dd className="mt-0.5 font-semibold">{paymentMethod === "online" ? "Card" : "Cash"}</dd></div>
              {phase5Quote && (
                <div><dt className="font-bold text-slate-500">Booking fee</dt><dd className="mt-0.5 font-semibold">R{(phase5Quote.grossServiceFeeCents / 100).toFixed(2)}{phase5Quote.membershipWaiverCents || phase5Quote.promotionalCreditCents ? " before eligible waivers and credits" : ""}</dd></div>
              )}
              <div className="border-t border-slate-200 pt-3"><dt className="font-bold text-slate-500">Quoted total</dt><dd className="mt-0.5 text-xl font-black">{money(displayFare)}</dd></div>
            </dl>
            <p className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm leading-5 text-amber-950">
              <strong>Only book when ready.</strong> Cancellation or no-show fees may apply after a Driver accepts. Outstanding eligible fees may need to be resolved before another booking.
            </p>
            {msg && <p role="alert" className="mt-3 text-sm font-semibold text-red-700">{msg}</p>}
          </div>
          <div className="customer-confirm-actions flex flex-col-reverse gap-3 sm:flex-row">
            <button type="button" disabled={busy} onClick={() => setBookingConfirmationOpen(false)} className="moovu-btn moovu-btn-secondary sm:flex-1">Go Back</button>
            <div className="sm:flex-[2]">
              <SlideToAccept label="slide to book ride" busyLabel="Booking your ride…" busy={busy} disabled={busy || !canSubmit} onAccept={() => void confirmBooking()} />
            </div>
          </div>
        </dialog>
      )}
      {mapPickerKind && (
        <LocationMapPicker
          kind={mapPickerKind}
          mapsReady={mapReady}
          initialLocation={mapPickerInitialLocation}
          liveLocation={
            isFreshLiveLocation(currentLocation) ? currentLocation : null
          }
          defaultCenter={DEFAULT_CENTER}
          defaultZoom={MOOVU_OPERATING_AREA.defaultZoom}
          allowLateLiveRecenter={mapPickerAllowsLateGps}
          initialPickupInstruction={pickupInstruction}
          onClose={() => setMapPickerKind(null)}
          onConfirm={confirmMapLocation}
        />
      )}
      {pendingPastedLocation && (
        <div
          className="customer-detail-overlay"
          onClick={() => setPendingPastedLocation(null)}
        >
          <section
            className="customer-detail-sheet max-w-md"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="customer-detail-handle" />
            <div className="moovu-section-title">Location Found</div>
            <h2 className="mt-2 text-2xl font-black text-slate-950">
              Use this{" "}
              {pendingPastedLocation.target === "dropoff"
                ? "destination"
                : pendingPastedLocation.target}
              ?
            </h2>
            <div className="mt-4 rounded-2xl bg-blue-50 p-4 text-sm font-semibold leading-6 text-blue-800">
              {pendingPastedLocation.resolved.address}
            </div>
            <div className="mt-2 text-xs font-semibold text-slate-500">
              {pendingPastedLocation.resolved.lat.toFixed(5)},{" "}
              {pendingPastedLocation.resolved.lng.toFixed(5)}
            </div>
            <div className="mt-1 text-xs font-black uppercase tracking-[0.14em] text-[var(--moovu-primary)]">
              Detected from pasted location
            </div>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                className="moovu-btn moovu-btn-primary"
                onClick={applyPastedLocation}
              >
                Use This Location
              </button>
              <button
                type="button"
                className="moovu-btn moovu-btn-secondary"
                onClick={() => setPendingPastedLocation(null)}
              >
                Cancel
              </button>
            </div>
          </section>
        </div>
      )}
      {pasteResolving && (
        <div className="fixed left-1/2 top-5 z-[10000] -translate-x-1/2 rounded-full bg-white px-4 py-2 text-sm font-black text-[var(--moovu-primary)] shadow-xl">
          Resolving pasted location...
        </div>
      )}
      {legalAcceptanceRequired && (
        <div
          className="legal-booking-gate"
          role="dialog"
          aria-modal="true"
          aria-label="MOOVU legal acceptance"
        >
          <div className="legal-booking-card">
            <div className="moovu-kicker">Before booking</div>
            <h2>Accept MOOVU terms</h2>
            <p>
              Please accept the MOOVU Terms of Service and Privacy Policy once
              before continuing with ride booking.
            </p>
            <div className="legal-booking-links">
              <Link href="/terms" target="_blank" rel="noopener noreferrer">
                Terms of Service
              </Link>
              <Link
                href="/privacy-policy"
                target="_blank"
                rel="noopener noreferrer"
              >
                Privacy Policy
              </Link>
              <Link href="/contact" target="_blank" rel="noopener noreferrer">
                Contact
              </Link>
            </div>
            <button
              type="button"
              className="moovu-btn moovu-btn-primary w-full"
              disabled={legalAccepting}
              onClick={() => void acceptLegalTerms()}
            >
              {legalAccepting ? "Saving..." : "I agree and want to book"}
            </button>
          </div>
        </div>
      )}

      {/* Full-screen map behind everything */}
      <div className="mbk-map-layer">
        {mapError ? (
          <div className="mbk-map-error">{mapError}</div>
        ) : (
          <div ref={mapRef} className="mbk-map" />
        )}
        {!mapError ? (
          <button
            type="button"
            className="mbk-map-satellite"
            aria-pressed={satelliteView}
            onClick={() => {
              const next = !satelliteView;
              setSatelliteView(next);
              mapInstanceRef.current?.setMapTypeId(next ? "hybrid" : "roadmap");
            }}
          >
            {satelliteView ? "Map" : "Satellite"}
          </button>
        ) : null}
        {currentLocation ? (
          <button
            type="button"
            className="mbk-map-recenter"
            onClick={centerOnCurrentLocation}
            aria-label="Center map on my location"
            title="My location"
          >
            <span aria-hidden="true">◎</span>
          </button>
        ) : null}
      </div>

      {/* Menu: customer profile, trips, account, support. */}
      {!editingLocation && (
        <button type="button" className="mbk-menu-btn" onClick={() => setMenuOpen(true)} aria-label="Open menu">
          <MenuIcon aria-hidden="true" />
        </button>
      )}
      <CustomerDrawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        loggedIn={Boolean(customer)}
        name={[customer?.first_name, customer?.last_name].filter(Boolean).join(" ").trim() || undefined}
        contact={customer?.phone || undefined}
        onLogout={async () => { await supabaseClient.auth.signOut(); window.location.href = "/customer/auth?next=/book"; }}
      />

      {/* Keep the map header quiet so the booking task remains primary. */}
      <header className="mbk-header mbk-customer-question">
        <span>MOOVU Rider</span>
        <strong>Where to, {customer?.first_name?.trim() || "Rider"}?</strong>
      </header>

      {/* ── Bottom sheet ── */}
      <div
        ref={sheetRef}
        className={`mbk-sheet${sheetSnap === "expanded" ? " mbk-sheet-expanded" : ""}${editingLocation ? " mbk-sheet-editing" : ""}${homeMode ? " mbk-sheet-home" : ""}${!homeMode && dropoffLat == null ? " mbk-sheet-route" : ""}`}
        style={{
          top: homeMode ? "65dvh" : dropoffLat == null && !editingLocation ? "34dvh" : sheetTopPx,
          transition:
            dragY != null ? "none" : "top 0.38s cubic-bezier(0.32,0.72,0,1)",
        }}
        aria-label="Ride booking"
      >
        {/* Drag handle */}
        <div
          className="mbk-handle-wrap"
          onMouseDown={(e) => onDragStart(e.clientY)}
          onTouchStart={(e) => onDragStart(e.touches[0].clientY)}
          onMouseMove={(e) => {
            if (isDraggingRef.current) onDragMove(e.clientY);
          }}
          onTouchMove={(e) => {
            if (isDraggingRef.current) onDragMove(e.touches[0].clientY);
          }}
          onMouseUp={(e) => onDragEnd(e.clientY)}
          onTouchEnd={(e) => onDragEnd(e.changedTouches[0].clientY)}
        >
          <div className="mbk-handle" />
        </div>

        {/* Scrollable inner content */}
        <div
          className="mbk-sheet-scroll"
          onScroll={(event) => {
            const nextScrollTop = event.currentTarget.scrollTop;
            const delta = nextScrollTop - lastSheetScrollTopRef.current;

            if (nextScrollTop <= 4) setShowBookingNav(false);
            else if (delta > 5) setShowBookingNav(true);
            else if (delta < -5) setShowBookingNav(false);

            lastSheetScrollTopRef.current = nextScrollTop;
          }}
        >
          {/* Title row */}
          <div className="mbk-home-keep flex items-center justify-between gap-3 px-4 pb-2">
            <div className="flex min-w-0 items-start gap-2">
              {!homeMode && dropoffLat == null ? (
                <button
                  type="button"
                  className="mbk-back-btn"
                  aria-label="Back"
                  onClick={() => setHomeOpen(true)}
                >
                  ←
                </button>
              ) : null}
              <div className="min-w-0">
              <h1 className="mbk-greeting">
                {homeMode
                  ? `${greetingForHour(new Date().getHours())}${customer?.first_name?.trim() ? `, ${customer.first_name.trim()}` : ""}`
                  : dropoffLat != null
                    ? "Choose your ride"
                    : "Where to?"}
              </h1>
              <p className="mt-0.5 text-xs text-slate-500" aria-live="polite">
                {homeMode ? "Where would you like to go today?" : progressText}
              </p>
              </div>
            </div>
            <div className="moovu-account-pill">
              <span className="moovu-account-dot" />
              <span>{customer?.first_name || "Rider"}</span>
            </div>
          </div>


          <ol className="mx-4 mb-3 hidden grid-cols-3 gap-2" aria-label="Booking steps">
            {["Where", "Ride", "Confirm"].map((label, index) => {
              const currentStep = bookingStep <= 2 ? 1 : bookingStep === 3 ? 2 : 3;
              return (
                <li
                  key={label}
                  aria-current={currentStep === index + 1 ? "step" : undefined}
                  className={`rounded-xl px-2 py-2 text-center text-xs font-bold ${currentStep === index + 1 ? "bg-slate-950 text-white" : "bg-slate-100 text-slate-600"}`}
                >
                  {index + 1}. {label}
                </li>
              );
            })}
          </ol>

          {homeMode ? (
            <div className="mbk-home-keep mbk-home px-4">
              <div className="mbk-when">
                <button
                  type="button"
                  className="mbk-book-btn"
                  onClick={() => {
                    setRideType("now");
                    leaveHome();
                  }}
                >
                  Book ride
                </button>
                <button
                  type="button"
                  className="mbk-schedule-btn"
                  disabled={!SCHEDULED_RIDES_ENABLED}
                  onClick={() => {
                    if (!SCHEDULED_RIDES_ENABLED) return;
                    setRideType("scheduled");
                    leaveHome();
                  }}
                >
                  🗓 {SCHEDULED_RIDES_ENABLED ? "Schedule" : "Schedule · soon"}
                </button>
              </div>
              <div className="mbk-recent" aria-label="Areas around Siyabuswa">
                {SIYABUSWA_AREAS.map((area) => (
                  <button
                    key={area}
                    type="button"
                    className="mbk-recent-chip"
                    onClick={() => leaveHome(area)}
                  >
                    <MapPin aria-hidden="true" />
                    {area}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* Route inputs box */}
          <div className="customer-floating-route-card customer-ehail-route-card mx-4">
            {/* PICKUP */}
            <div
              className="moovu-route-field customer-ehail-route-row is-pickup"
              ref={pickupBoxRef}
            >
              <div className="moovu-route-marker-wrap">
                <span className="moovu-route-dot moovu-route-dot-pickup" />
                <span className="moovu-route-line" />
              </div>
              <div className="min-w-0 flex-1">
                <label className="moovu-field-label" htmlFor="pickup-input">
                  Pickup
                </label>
                {pickupFromGps && pickupLat != null ? (
                  <button
                    type="button"
                    className="mbk-your-location"
                    onClick={() => {
                      onPickupInputChange("");
                      window.setTimeout(() => document.getElementById("pickup-input")?.focus(), 30);
                    }}
                    aria-label="Your location. Tap to change pickup"
                  >
                    <strong>Your location</strong>
                    <small>{pickupAddress}</small>
                    <span className="mbk-your-location-x" aria-hidden="true">✕</span>
                  </button>
                ) : null}
                <input
                  id="pickup-input"
                  hidden={pickupFromGps && pickupLat != null}
                  className="moovu-route-input"
                  placeholder="Search pickup location..."
                  value={pickupAddress}
                  onChange={(e) => onPickupInputChange(e.target.value)}
                  onPaste={(e) => handleLocationPaste(e, "pickup")}
                  onBlur={() => onLocationBlur("pickup")}
                  onFocus={(event) => {
                    focusLocation(event.currentTarget);
                    if (pickupPredictions.length > 0)
                      setShowPickupDropdown(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const first = pickupPredictions[0];
                      if (first) void choosePlace("pickup", first.place_id, first.description);
                      else if (pickupAddress.trim()) setPickupError("Choose a suggestion or select a map pin to verify pickup.");
                    }
                  }}
                />
                {showPickupDropdown && pickupPredictions.length > 0 && (
                  <div className="moovu-place-menu">
                    {pickupPredictions.map((item) => (
                      <button key={item.place_id} type="button" className="moovu-place-option"
                        onPointerDown={onSuggestionPointerDown}
                        onPointerUp={(event) => onSuggestionPointerUp(event, () => void choosePlace("pickup", item.place_id, item.description))}
                        onPointerCancel={() => { suggestionPointerYRef.current = null; }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            void choosePlace("pickup", item.place_id, item.description);
                          }
                        }}>
                        {item.description}
                      </button>
                    ))}
                  </div>
                )}
                <div className="mbk-line-actions">
                  {!pickupFromGps ? (
                    <button
                      type="button"
                      className="mbk-icon-btn"
                      onClick={() => void detectCurrentLocation()}
                      disabled={busy || locationLoading}
                      aria-label="Use my current location"
                      title="Use my current location"
                    >
                      {locationLoading ? <MoovuInlineLoader message="" /> : <LocateFixed aria-hidden="true" />}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="mbk-icon-btn"
                    onClick={() => openMapPicker("pickup")}
                    aria-label="Choose pickup on map"
                    title="Choose on map"
                  >
                    <MapPin aria-hidden="true" />
                  </button>
                </div>
                {pickupPinned && (
                  <details className="moovu-pickup-help">
                    <summary>
                      Help your driver find you <span>Optional</span>
                    </summary>
                    <input
                      value={pickupInstruction}
                      maxLength={240}
                      onChange={(event) =>
                        setPickupInstruction(event.target.value)
                      }
                      placeholder="Gate colour, stand number or nearby landmark"
                    />
                  </details>
                )}
                {pickupLoading && (
                  <div className="moovu-field-hint">Searching…</div>
                )}
                {pickupError && (
                  <div className="moovu-field-error">{pickupError}</div>
                )}
              </div>
            </div>

            <div className="customer-ehail-add-stop-row">
              <button
                type="button"
                disabled={stops.length >= MAX_TRIP_STOPS && !stopsOpen}
                onClick={() => {
                  if (stops.length === 0) addStopField();
                  else setStopsOpen((value) => !value);
                }}
              >
                <span
                  className="customer-ehail-add-stop-icon"
                  aria-hidden="true"
                >
                  +
                </span>
                <span>
                  {stops.length > 0
                    ? `${stops.length} stop${stops.length > 1 ? "s" : ""}`
                    : "Add stop"}
                </span>
                <small>
                  {stops.length >= MAX_TRIP_STOPS
                    ? "Maximum reached"
                    : "Optional"}
                </small>
              </button>
            </div>

            {stopsOpen &&
              stops.map((stop, index) => (
                <div
                  className="moovu-route-field customer-ehail-route-row is-stop"
                  key={`stop-${index}`}
                >
                  <div className="moovu-route-marker-wrap">
                    <span className="moovu-route-dot bg-[var(--moovu-primary)] text-white">
                      {index + 1}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        className="moovu-field-label"
                        htmlFor={`stop-input-${index}`}
                      >
                        Stop {index + 1}
                      </label>
                      <button
                        type="button"
                        className="text-xs font-black text-red-600"
                        onClick={() => removeStop(index)}
                      >
                        Remove
                      </button>
                    </div>
                    <input
                      id={`stop-input-${index}`}
                      className="moovu-route-input"
                      placeholder="Add a stop"
                      value={stop.address}
                      onChange={(e) => onStopInputChange(index, e.target.value)}
                      onPaste={(e) => handleLocationPaste(e, "stop", index)}
                      onBlur={() => {
                        setEditingLocation(false);
                        if (skipLocationBlurRef.current) { skipLocationBlurRef.current = false; return; }
                        window.setTimeout(() => updateStop(index, { open: false }), 180);
                      }}
                      onFocus={(event) => {
                        focusLocation(event.currentTarget);
                        if (stop.predictions.length > 0)
                          updateStop(index, { open: true });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          const first = stop.predictions[0];
                          if (first) void chooseStopPlace(index, first.place_id, first.description);
                          else if (stop.address.trim()) updateStop(index, { error: "Choose a stop suggestion to verify it." });
                        }
                      }}
                    />
                    {stop.open && stop.predictions.length > 0 && (
                      <div className="moovu-place-menu">
                        {stop.predictions.map((item) => (
                          <button key={item.place_id} type="button" className="moovu-place-option"
                            onPointerDown={onSuggestionPointerDown}
                            onPointerUp={(event) => onSuggestionPointerUp(event, () => void chooseStopPlace(index, item.place_id, item.description))}
                            onPointerCancel={() => { suggestionPointerYRef.current = null; }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                void chooseStopPlace(index, item.place_id, item.description);
                              }
                            }}>
                            {item.description}
                          </button>
                        ))}
                      </div>
                    )}
                    {stop.loading && (
                      <div className="moovu-field-hint">Searching...</div>
                    )}
                    {stop.resolving && (
                      <div className="moovu-field-hint">Resolving...</div>
                    )}
                    {stop.error && (
                      <div className="moovu-field-error">{stop.error}</div>
                    )}
                  </div>
                </div>
              ))}

            {/* DESTINATION */}
            <div
              className="moovu-route-field customer-ehail-route-row is-destination"
              ref={dropoffBoxRef}
            >
              <div className="moovu-route-marker-wrap">
                <span className="moovu-route-dot moovu-route-dot-dropoff" />
              </div>
              <div className="min-w-0 flex-1">
                <label className="moovu-field-label" htmlFor="dropoff-input">
                  Destination
                </label>
                <div className="mbk-line-actions">
                  <button
                    type="button"
                    className="mbk-icon-btn"
                    onClick={() => openMapPicker("dropoff")}
                    aria-label={dropoffLat != null ? "Adjust destination pin" : "Choose destination on map"}
                    title="Choose on map"
                  >
                    <MapPin aria-hidden="true" />
                  </button>
                </div>
                <input
                  id="dropoff-input"
                  className="moovu-route-input"
                  placeholder="Where to?"
                  value={dropoffAddress}
                  onChange={(e) => onDropoffInputChange(e.target.value)}
                  onPaste={(e) => handleLocationPaste(e, "dropoff")}
                  onBlur={() => onLocationBlur("dropoff")}
                  onFocus={(event) => {
                    focusLocation(event.currentTarget);
                    if (dropoffPredictions.length > 0)
                      setShowDropoffDropdown(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const first = dropoffPredictions[0];
                      if (first) void choosePlace("dropoff", first.place_id, first.description);
                      else if (dropoffAddress.trim()) setDropoffError("Choose a suggestion or select a map pin to verify destination.");
                    }
                  }}
                />
                {showDropoffDropdown && dropoffPredictions.length > 0 && (
                  <div className="moovu-place-menu">
                    {dropoffPredictions.map((item) => (
                      <button key={item.place_id} type="button" className="moovu-place-option"
                        onPointerDown={onSuggestionPointerDown}
                        onPointerUp={(event) => onSuggestionPointerUp(event, () => void choosePlace("dropoff", item.place_id, item.description))}
                        onPointerCancel={() => { suggestionPointerYRef.current = null; }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            void choosePlace("dropoff", item.place_id, item.description);
                          }
                        }}>
                        {item.description}
                      </button>
                    ))}
                  </div>
                )}
                {dropoffLoading && (
                  <div className="moovu-field-hint">Searching…</div>
                )}
                {dropoffError && (
                  <div className="moovu-field-error">{dropoffError}</div>
                )}
                <div className="customer-destination-help">
                  Can&apos;t find the exact place? Use a nearby landmark.
                </div>
              </div>
            </div>
          </div>

          {!homeMode && dropoffLat == null && !showDropoffDropdown && !showPickupDropdown ? (
            <div className="mbk-popular mx-4">
              <p className="mbk-popular-title">Popular around Siyabuswa</p>
              {[...recentPlaces.slice(0, 1).map((name) => ({ name, recent: true })), ...popularPlaces.map((name) => ({ name, recent: false }))]
                .slice(0, 3)
                .map((place) => (
                  <button
                    key={place.name}
                    type="button"
                    className="mbk-popular-row"
                    onClick={() => leaveHome(place.name)}
                  >
                    <span className="mbk-popular-icon" aria-hidden="true">
                      {place.recent ? <Clock3 /> : <Store />}
                    </span>
                    <span className="min-w-0 flex-1 text-left">
                      <strong>{place.name.split(",")[0]}</strong>
                      <small>{place.recent ? "Your last trip" : "Popular place"}</small>
                    </span>
                  </button>
                ))}
            </div>
          ) : null}

          <div className="mbk-details px-4 pb-2">{expandedDetails}</div>

          <div className="customer-booking-payment mx-4 mt-3">
            <div className="moovu-field-label">How will you pay?</div>
            <div className="customer-booking-payment-options" role="group" aria-label="Payment method">
              {rideType !== "scheduled" && <button type="button" aria-pressed={paymentMethod === "cash"} className={paymentMethod === "cash" ? "is-selected" : ""} onClick={() => setPaymentMethod("cash")}>Cash</button>}
              <button type="button" aria-pressed={paymentMethod === "online"} className={paymentMethod === "online" ? "is-selected" : ""} onClick={() => setPaymentMethod("online")}>Card</button>
            </div>
            {rideType === "scheduled" ? (
              <p className="customer-booking-payment-note">
                Scheduled rides are paid by card in full when you book. You can cancel until 30 minutes before pickup;
                you then get 90% back (10% covers payment fees) once MOOVU processes your refund. If we can&apos;t find a driver, you get 100% back.
              </p>
            ) : (
              <>
                {paymentMethod === "online" && <p className="customer-booking-payment-note">You pay by card first, then we find your driver.</p>}
                <p className="customer-booking-payment-note">Free to cancel until a driver accepts. After that, a cancellation fee may apply.</p>
              </>
            )}
          </div>

          <details className="mx-4 mt-3 hidden customer-booking-favorites customer-booking-favorites-compact">
            <summary className="cursor-pointer text-sm font-semibold text-slate-600">Favourite places (coming soon)</summary>
            <div className="customer-favorite-grid mt-3">
              {FAVORITE_PLACE_SHORTCUTS.map((favorite) => (
                <button
                  key={favorite.label}
                  type="button"
                  className="customer-favorite-chip"
                  onClick={() =>
                    setMsg(
                      `${favorite.label} favourite places are coming soon.`,
                    )
                  }
                >
                  <strong>{favorite.label}</strong>
                  <span>{favorite.detail}</span>
                </button>
              ))}
            </div>
          </details>

        </div>

        {/* ── Confirm bar — always visible at bottom of sheet ── */}
        <div className="mbk-confirm-bar">
          <div className="mbk-confirm-summary">
            <div>
              <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
                Estimated total
              </div>
              <div
                className="mbk-footer-fare"
                aria-label={
                  displayFare == null ? "Estimate pending" : undefined
                }
              >
                {displayFare == null ? "\u00A0" : money(displayFare)}
              </div>
              {phase5Quote ? (
                <div className="mt-1 text-[11px] font-semibold text-slate-600">
                  <span>
                    Ride {formatFareRands(phase5Quote.rideFareCents / 100)}
                  </span>
                  <span>
                    {" "}
                    · Fee R{(phase5Quote.grossServiceFeeCents / 100).toFixed(2)}
                  </span>
                  {phase5Quote.membershipWaiverCents ? (
                    <span>
                      {" "}
                      · MOOVU+ −R
                      {(phase5Quote.membershipWaiverCents / 100).toFixed(2)}
                    </span>
                  ) : null}
                  {phase5Quote.promotionalCreditCents ? (
                    <span>
                      {" "}
                      · Credit −R
                      {(phase5Quote.promotionalCreditCents / 100).toFixed(2)}
                    </span>
                  ) : null}
                </div>
              ) : phase5QuoteLoading ? (
                <div className="mt-1 text-[11px] font-semibold text-slate-500">
                  Confirming authoritative price…
                </div>
              ) : null}
            </div>
            <button
              className="moovu-confirm-button flex-1"
              onClick={() => void bookNow()}
              disabled={busy || !canSubmit}
            >
              {busy
                ? rideType === "scheduled"
                  ? "Scheduling..."
                  : "Booking..."
                : rideType === "scheduled"
                  ? "Review schedule"
                  : displayFare != null
                    ? `Book ${selectedRide.name} · ${money(displayFare)}`
                    : `Book ${selectedRide.name}`}
            </button>
          </div>
          <BookForSomeone passenger={passenger} onChange={setPassenger} />
        </div>
      </div>
      <NotificationPermissionReminder role="customer" active={!authLoading && Boolean(customer) && !legalAcceptanceRequired} />
      {!authLoading && customer ? <LinkSignInPrompt next="/book" /> : null}
      <CustomerBottomNav
        className="booking-scroll-nav"
        visibilityMode="controlled"
        visible={showBookingNav && !homeMode}
      />
    </main>
  );
}

function greetingForHour(hour: number) {
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

const POPULAR_SIYABUSWA_PLACES = [
  "Total Siyabuswa",
  "Siyabuswa Mall",
  "Siyabuswa Complex",
  "Ibiza Sky Lounge Siyabuswa",
  "Siyabuswa Retail Centre",
  "Siyabuswa A",
  "Siyabuswa B",
  "Siyabuswa C",
  "Siyabuswa D",
  "Honesty Bar and Grill Siyabuswa",
  "Mementos Siyabuswa",
  "Moutse Mall",
] as const;

const SIYABUSWA_AREAS = [
  "Siyabuswa",
  "Kameelrivier",
  "Thabana",
  "Maphotla",
  "Marapyane",
  "Vaalbank",
  "Mdala",
] as const;

const BOOKING_DRAFT_KEY = "moovu:booking-draft";

type BookingDraft = {
  pickupAddress?: string;
  pickupPlaceId?: string;
  pickupLat?: number | null;
  pickupLng?: number | null;
  pickupPinned?: boolean;
  pickupInstruction?: string;
  pickupFromGps?: boolean;
  dropoffAddress?: string;
  dropoffPlaceId?: string;
  dropoffLat?: number | null;
  dropoffLng?: number | null;
  stops?: unknown[];
  paymentMethod?: string;
  selectedRideOption?: string;
  homeOpen?: boolean;
  savedAt?: number;
};

function readBookingDraft(): BookingDraft | null {
  try {
    const raw = window.sessionStorage.getItem(BOOKING_DRAFT_KEY);
    if (!raw) return null;
    const draft = JSON.parse(raw) as BookingDraft;
    // Ignore drafts older than 2 hours.
    if (!draft.savedAt || Date.now() - draft.savedAt > 2 * 60 * 60 * 1000) return null;
    return draft;
  } catch {
    return null;
  }
}

function writeBookingDraft(draft: BookingDraft) {
  try {
    window.sessionStorage.setItem(BOOKING_DRAFT_KEY, JSON.stringify({ ...draft, savedAt: Date.now() }));
  } catch {
    /* storage unavailable: booking still works, it just won't be remembered */
  }
}

function clearBookingDraft() {
  try {
    window.sessionStorage.removeItem(BOOKING_DRAFT_KEY);
  } catch {}
}
