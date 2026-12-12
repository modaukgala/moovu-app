"use client";
import RefundRequestCard from "@/components/customer/RefundRequestCard";
import { useReliableRead, useReadLoop } from "@/hooks/useReliableRead";
import { READ_POLICIES, readFailure } from "@/lib/reliability/readPolling";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Headphones, ReceiptText, Route, ShieldCheck, Tag } from "lucide-react";
import CenteredMessageBox from "@/components/ui/CenteredMessageBox";
import DriverSearchProgress from "@/components/customer/DriverSearchProgress";
import CustomerBackHomeNav from "@/components/app-shell/CustomerBackHomeNav";
import MoovuLoadingScreen from "@/components/customer/MoovuLoadingScreen";
import CarIcon from "@/components/vehicles/CarIcon";
import { carLook } from "@/lib/vehicles/carLook";
import ScheduledRideCard from "@/components/customer/ScheduledRideCard";
import { waLinkZA } from "@/lib/whatsapp";
import SosButton from "@/components/safety/SosButton";
import TripChatPanel from "@/components/trip-chat/TripChatPanel";
import { notifyInApp } from "@/lib/in-app-notifications";
import {
  carMarkerIcon,
  createOrMoveMarker,
  fitBoundsToPoints,
  makeRouteRenderer,
  stopMarkerIcon,
} from "@/lib/maps/liveMapMarkers";
import { minimumRequiredTripSeconds } from "@/lib/geo/tripGuards";
import { getDriverLevel } from "@/lib/trust/driverLevels";
import { supabaseClient } from "@/lib/supabase/client";
import { formatFareRands } from "@/lib/pricing/fareDisplay";

type RideTrip = {
  id: string;
  status: string;
  pickup_address: string | null;
  dropoff_address: string | null;
  pickup_lat: number | null;
  pickup_lng: number | null;
  dropoff_lat: number | null;
  dropoff_lng: number | null;
  distance_km: number | null;
  duration_min: number | null;
  fare_amount: number | null;
  payment_method: string | null;
  driver_id: string | null;
  created_at?: string | null;
  cancel_reason?: string | null;
  start_otp: string | null;
  end_otp: string | null;
  start_otp_verified: boolean | null;
  end_otp_verified: boolean | null;
  offer_status?: string | null;
  dispatch_cycle?: number | null;
  scheduled_for?: string | null;
  scheduled_driver_id?: string | null;
  fare_breakdown?: unknown;
  scheduled_release_at?: string | null;
  ride_type?: string | null;
  cancellation_fee_amount?: number | null;
  completed_at?: string | null;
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
};

type TripStop = {
  address: string;
  lat: number;
  lng: number;
  placeId?: string;
};

type Prediction = {
  description?: string;
  place_id?: string;
};

type Driver = {
  id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  lat?: number | null;
  lng?: number | null;
  last_seen?: string | null;
  vehicle_make?: string | null;
  vehicle_model?: string | null;
  vehicle_year?: string | null;
  vehicle_color?: string | null;
  vehicle_registration?: string | null;
  verification_status?: string | null;
  completed_trips_count?: number | null;
  average_rating?: number | null;
  photo_url?: string | null;
  car_image_url?: string | null;
};

type Rating = {
  id: string;
  rating: number;
  comment: string | null;
};

type SafetyAudioRecording = {
  id: string;
  file_name: string;
  mime_type: string;
  duration_seconds: number;
  status: string;
  created_at: string;
  url: string | null;
};

type Tracking = {
  liveState: string;
  driverFresh: boolean;
  freshnessSeconds: number | null;
  driverLastSeen: string | null;
  startOtpVerified: boolean;
  endOtpVerified: boolean;
  scheduledFor: string | null;
  scheduledReleaseAt: string | null;
};

type DetailModal =
  | "route"
  | "fare"
  | "safety"
  | "support"
  | "receipt"
  | "progress"
  | "driver"
  | "vehicle"
  | "payment"
  | "otp"
  | null;
type OtpModal = "start" | "end" | null;
type CancellationQuote = { quote_id: string; expires_at: string;
  terms: { kind: string; fee_cents: number; policy_version: string } };

declare global {
  interface Window {
    google: typeof google;
  }
}

const DEFAULT_CENTER = { lat: -25.12, lng: 29.05 };

const CANCEL_REASONS = [
  "No driver found yet",
  "Booked by mistake",
  "Testing the app",
  "Changed my mind",
  "Wrong pickup or destination",
  "Driver taking too long",
  "Found another ride",
  "Emergency",
  "Other",
] as const;

function statusLabel(status: string | null | undefined) {
  switch (status) {
    case "requested":
      return "Searching for driver";
    case "offered":
      return "Trip offer sent";
    case "assigned":
      return "Driver is on the way";
    case "arrived":
      return "Driver has arrived";
    case "ongoing":
      return "Trip in progress";
    case "completed":
      return "Trip completed";
    case "cancelled":
      return "Trip cancelled";
    case "scheduled":
      return "Ride scheduled";
    default:
      return status || "Unknown";
  }
}

function money(value: number | null | undefined) {
  return formatFareRands(Number(value ?? 0));
}

function displayValue(value: string | null | undefined) {
  return value?.trim() || "--";
}

function displayDistance(value: number | null | undefined) {
  return value == null ? "--" : `${Number(value).toFixed(1)} km`;
}

function displayDuration(value: number | null | undefined) {
  return value == null ? "--" : `${Math.round(Number(value))} min`;
}

function rideTypeLabel(value: string | null | undefined) {
  const normalized = String(value ?? "").toLowerCase();
  if (normalized === "group" || normalized === "xl" || normalized.includes("xl")) return "MOOVU Go XL";
  if (normalized === "scheduled") return "Scheduled ride";
  return "MOOVU Go";
}

function driverRatingLabel(driver: Driver | null) {
  const rating = Number(driver?.average_rating ?? 0);
  return rating > 0 ? `${rating.toFixed(1)} / 5` : "New Driver";
}

function formatTimer(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function driverInitials(driver: Driver | null) {
  const first = driver?.first_name?.trim()?.[0] ?? "";
  const last = driver?.last_name?.trim()?.[0] ?? "";
  return `${first}${last}`.toUpperCase() || "MD";
}

function friendlyTripError(value: unknown) {
  const message = typeof value === "string" ? value : "";
  if (!message || /supabase|postgres|schema|column|rls|jwt|service_role|stack depth/i.test(message)) {
    return "Something went wrong while loading your trip. Please try again.";
  }
  return message;
}

function selectedPlaceLabel(description: string | undefined, name: string | undefined) {
  const cleanName = (name ?? "").trim();
  if (cleanName) return cleanName;
  const cleanDescription = (description ?? "").trim();
  return cleanDescription.split(",")[0]?.trim() || cleanDescription;
}

function statusChipClass(status: string | null | undefined) {
  switch (status) {
    case "completed":
      return "moovu-chip moovu-chip-success";
    case "cancelled":
      return "moovu-chip moovu-chip-danger";
    case "ongoing":
      return "moovu-chip moovu-chip-primary";
    case "arrived":
      return "moovu-chip moovu-chip-warning";
    default:
      return "moovu-chip";
  }
}

function detailModalTitle(value: Exclude<DetailModal, null>) {
  switch (value) {
    case "otp":
      return "OTPs";
    case "progress":
      return "Trip progress";
    case "driver":
      return "Driver details";
    case "vehicle":
      return "Vehicle details";
    case "payment":
      return "Payment details";
    default:
      return value;
  }
}

export default function RideTrackingPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const params = useParams<{ tripId: string }>();
  const tripId = params.tripId;

  const [trip, setTrip] = useState<RideTrip | null>(null);
  const [driver, setDriver] = useState<Driver | null>(null);
  const [rating, setRating] = useState<Rating | null>(null);
  const [tracking, setTracking] = useState<Tracking | null>(null);

  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [authoritativeCancelQuote, setAuthoritativeCancelQuote] = useState<CancellationQuote | null>(null);
  const [legacyCancelReviewed, setLegacyCancelReviewed] = useState(false);
  const [cancelReason, setCancelReason] =
    useState<(typeof CANCEL_REASONS)[number] | "">("");
  const [cancelReasonDetails, setCancelReasonDetails] = useState("");
  const [mapError, setMapError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showCompletionPrompt, setShowCompletionPrompt] = useState(false);
  const [addStopOpen, setAddStopOpen] = useState(false);
  const [addStopInput, setAddStopInput] = useState("");
  const [addStopPredictions, setAddStopPredictions] = useState<Prediction[]>([]);
  const [selectedAddStop, setSelectedAddStop] = useState<TripStop | null>(null);
  const [addStopNote, setAddStopNote] = useState("");
  const [addStopBusy, setAddStopBusy] = useState(false);
  const [addStopError, setAddStopError] = useState<string | null>(null);
  const [activeDetailModal, setActiveDetailModal] = useState<DetailModal>(null);
  const [detailsMenuOpen, setDetailsMenuOpen] = useState(false);
  const [activeOtpModal, setActiveOtpModal] = useState<OtpModal>(null);
  const [dismissedOtpModal, setDismissedOtpModal] = useState<OtpModal>(null);
  const [audioRecordings, setAudioRecordings] = useState<SafetyAudioRecording[]>([]);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioUploading, setAudioUploading] = useState(false);
  const [audioDeletingId, setAudioDeletingId] = useState<string | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [audioSavedMessage, setAudioSavedMessage] = useState<string | null>(null);
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [realtimeConnected, setRealtimeConnected] = useState(false);

  const mapRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<google.maps.Map | null>(null);
  const pickupMarkerRef = useRef<google.maps.Marker | null>(null);
  const dropoffMarkerRef = useRef<google.maps.Marker | null>(null);
  const driverMarkerRef = useRef<google.maps.Marker | null>(null);
  const stopMarkerRefs = useRef<google.maps.Marker[]>([]);
  const directionsRendererRef = useRef<google.maps.DirectionsRenderer | null>(null);
  const lastRouteRenderKeyRef = useRef("");
  const addStopTimerRef = useRef<number | null>(null);
  const previousTripSnapshotRef = useRef<{
    status: string | null;
    startOtpVerified: boolean;
    endOtpVerified: boolean;
  } | null>(null);
  const ongoingStartedAtRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const recordingTimerRef = useRef<number | null>(null);
  const recordingSecondsRef = useRef(0);

  const tripStops = useMemo<TripStop[]>(() => {
    if (!Array.isArray(trip?.stops)) return [];
    return trip.stops
      .slice(0, 2)
      .map((stop) => {
        const item = (stop ?? {}) as { address?: unknown; lat?: unknown; lng?: unknown; placeId?: unknown };
        return {
          address: typeof item.address === "string" ? item.address : "",
          lat: Number(item.lat),
          lng: Number(item.lng),
          placeId: typeof item.placeId === "string" ? item.placeId : undefined,
        };
      })
      .filter((stop) => stop.address.trim() && Number.isFinite(stop.lat) && Number.isFinite(stop.lng));
  }, [trip?.stops]);

  const getAccessToken = useCallback(async () => {
    const {
      data: { session },
    } = await supabaseClient.auth.getSession();

    return session?.access_token || "";
  }, []);

  const canUseSafetyRecording = useMemo(() => {
    const status = String(trip?.status ?? "").toLowerCase();
    if (["assigned", "arrived", "ongoing"].includes(status)) return true;
    if (status !== "completed") return false;

    const completedAt = trip?.completed_at || trip?.fare_finalized_at || trip?.created_at;
    if (!completedAt) return false;

    const completedMs = new Date(completedAt).getTime();
    return Number.isFinite(completedMs) && Date.now() - completedMs <= 24 * 60 * 60 * 1000;
  }, [trip?.completed_at, trip?.created_at, trip?.fare_finalized_at, trip?.status]);

  const stopAudioTracks = useCallback(() => {
    audioStreamRef.current?.getTracks().forEach((track) => track.stop());
    audioStreamRef.current = null;
  }, []);

  const clearRecordingTimer = useCallback(() => {
    if (recordingTimerRef.current != null) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
  }, []);

  const loadAudioRecordings = useCallback(async () => {
    if (!tripId) return;

    const accessToken = await getAccessToken();
    if (!accessToken) return;

    setAudioLoading(true);
    setAudioError(null);

    try {
      const res = await fetch(`/api/customer/trip-audio?tripId=${encodeURIComponent(tripId)}`, {
        cache: "no-store",
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      const json = await res.json().catch(() => null);

      if (!res.ok || !json?.ok) {
        setAudioError(json?.error || "Could not load safety recordings.");
        return;
      }

      setAudioRecordings((json.recordings ?? []) as SafetyAudioRecording[]);
    } catch (error) {
      console.error("[ride-safety-audio] load failed", error);
      setAudioError("Could not load safety recordings.");
    } finally {
      setAudioLoading(false);
    }
  }, [getAccessToken, tripId]);

  const uploadAudioRecording = useCallback(async (blob: Blob, durationSeconds: number) => {
    const accessToken = await getAccessToken();
    if (!accessToken || !tripId) {
      setAudioError("Please sign in again before saving this recording.");
      return;
    }

    setAudioUploading(true);
    setAudioError(null);
    setAudioSavedMessage(null);

    try {
      const form = new FormData();
      form.append("tripId", tripId);
      form.append("durationSeconds", String(durationSeconds));
      form.append("file", blob, `moovu-safety-recording-${Date.now()}.webm`);

      const res = await fetch("/api/customer/trip-audio", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form,
      });
      const json = await res.json().catch(() => null);

      if (!res.ok || !json?.ok) {
        setAudioError(json?.error || "Could not save this recording. Please try again.");
        return;
      }

      setAudioRecordings((current) => [json.recording as SafetyAudioRecording, ...current]);
      setAudioSavedMessage("Recording saved securely with this trip.");
      notifyInApp({
        title: "Safety recording saved",
        body: "Your audio recording is linked to this trip.",
        tone: "success",
      });
    } catch (error) {
      console.error("[ride-safety-audio] upload failed", error);
      setAudioError("Could not save this recording. Please try again.");
    } finally {
      setAudioUploading(false);
    }
  }, [getAccessToken, tripId]);

  const startSafetyRecording = useCallback(async () => {
    setAudioError(null);
    setAudioSavedMessage(null);

    if (!canUseSafetyRecording) {
      setAudioError("Safety recording is only available during active trips or shortly after completion.");
      return;
    }

    if (typeof window === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setAudioError("Audio recording is not supported on this device or browser.");
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
        ? "audio/webm;codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";
      const recorder = preferredType ? new MediaRecorder(stream, { mimeType: preferredType }) : new MediaRecorder(stream);

      audioChunksRef.current = [];
      audioStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      setRecordingSeconds(0);
      setIsRecordingAudio(true);

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };

      recorder.onerror = (event) => {
        console.error("[ride-safety-audio] recorder error", event);
        setAudioError("Recording stopped unexpectedly. Please try again.");
      };

      recorder.onstop = () => {
        const duration = recordingSecondsRef.current;
        const blobType = recorder.mimeType || "audio/webm";
        const blob = new Blob(audioChunksRef.current, { type: blobType });
        audioChunksRef.current = [];
        stopAudioTracks();
        clearRecordingTimer();
        setIsRecordingAudio(false);

        if (blob.size <= 0) {
          setAudioError("No audio was captured. Please try again.");
          return;
        }

        void uploadAudioRecording(blob, duration);
      };

      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((value) => value + 1);
      }, 1000);
      recorder.start();
    } catch (error) {
      console.error("[ride-safety-audio] permission/start failed", error);
      stopAudioTracks();
      clearRecordingTimer();
      setIsRecordingAudio(false);
      setAudioError("Microphone permission is needed to record audio. Please allow microphone access and try again.");
    }
  }, [canUseSafetyRecording, clearRecordingTimer, stopAudioTracks, uploadAudioRecording]);

  const stopSafetyRecording = useCallback(() => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === "inactive") return;
    recorder.stop();
  }, []);

  const deleteAudioRecording = useCallback(async (id: string) => {
    const accessToken = await getAccessToken();
    if (!accessToken) {
      setAudioError("Please sign in again before deleting this recording.");
      return;
    }

    setAudioDeletingId(id);
    setAudioError(null);

    try {
      const res = await fetch("/api/customer/trip-audio", {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id }),
      });
      const json = await res.json().catch(() => null);

      if (!res.ok || !json?.ok) {
        setAudioError(json?.error || "Could not delete this recording. Please try again.");
        return;
      }

      setAudioRecordings((current) => current.filter((recording) => recording.id !== id));
      setAudioSavedMessage("Recording removed from your trip view.");
    } catch (error) {
      console.error("[ride-safety-audio] delete failed", error);
      setAudioError("Could not delete this recording. Please try again.");
    } finally {
      setAudioDeletingId(null);
    }
  }, [getAccessToken]);

  const tripRead = useReliableRead(READ_POLICIES.customerTrip, "customer-trip", realtimeConnected, tripId);
  const locationRead = useReliableRead(READ_POLICIES.location, "customer-location", realtimeConnected, tripId);
  const loadTrip = useCallback(() => tripRead.run(async (signal) => {
    const accessToken = await getAccessToken();

    if (!accessToken) {
      router.replace(`/customer/auth?next=/ride/${tripId}`);
      return readFailure(401);
    }

    const res = await fetch(`/api/customer/trip-status?tripId=${encodeURIComponent(tripId)}`, {
      signal,
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    const json = await res.json().catch(() => null);

    signal.throwIfAborted();
    if (!res.ok || !json?.ok) {
      setMsg(friendlyTripError(json?.error));
      setLoading(false);
      return readFailure(res.status);
    }

    setTrip(json.trip ?? null);
    setDriver(json.driver ?? null);
    setRating(json.rating ?? null);
    setTracking(json.tracking ?? null);
    setLoading(false);
  }), [getAccessToken, router, tripId, tripRead]);

  const loadLiveLocation = useCallback(() => locationRead.run(async (signal) => {
    const accessToken = await getAccessToken();
    if (!accessToken) return readFailure(401);
    const response = await fetch(`/api/customer/trip-location?tripId=${encodeURIComponent(tripId)}`, {
      signal,
      cache: "no-store",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const json = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (!response.ok || !json?.ok) return readFailure(response.status);

    if (json.location) {
      setDriver((current) =>
        current
          ? {
              ...current,
              lat: json.location.lat,
              lng: json.location.lng,
              last_seen: json.location.last_seen,
            }
          : current,
      );
      setTracking((current) =>
        current
          ? {
              ...current,
              driverFresh: true,
              freshnessSeconds: 0,
              driverLastSeen: json.location.last_seen,
            }
          : current,
      );
    }
    if (json.fare) {
      setTrip((current) =>
        current
          ? {
              ...current,
              current_fare: json.fare.final_fare ?? json.fare.fare_amount,
              final_fare: json.fare.final_fare,
              fare_amount: json.fare.fare_amount,
              actual_distance_km: json.fare.actual_distance_km,
              actual_duration_min: json.fare.actual_duration_min,
            }
          : current,
      );
    }
  }), [getAccessToken, tripId, locationRead]);

  const clearMapLayers = useCallback(() => {
    if (pickupMarkerRef.current) pickupMarkerRef.current.setMap(null);
    if (dropoffMarkerRef.current) dropoffMarkerRef.current.setMap(null);
    if (directionsRendererRef.current) directionsRendererRef.current.setMap(null);
    stopMarkerRefs.current.forEach((marker) => marker.setMap(null));

    pickupMarkerRef.current = null;
    dropoffMarkerRef.current = null;
    directionsRendererRef.current = null;
    stopMarkerRefs.current = [];
  }, []);

  const initMapIfNeeded = useCallback(() => {
    if (!mapRef.current || !window.google?.maps) return false;

    if (!mapInstanceRef.current) {
      mapInstanceRef.current = new window.google.maps.Map(mapRef.current, {
        center: DEFAULT_CENTER,
        zoom: 12,
        mapTypeControl: true,
        streetViewControl: false,
        fullscreenControl: true,
      });
    }

    return true;
  }, []);

  const updateMap = useCallback(() => {
    if (!trip || !initMapIfNeeded()) return;

    const map = mapInstanceRef.current!;
    const routeRenderKey = [
      trip.id,
      trip.pickup_lat ?? "",
      trip.pickup_lng ?? "",
      trip.dropoff_lat ?? "",
      trip.dropoff_lng ?? "",
      tripStops.map((stop) => `${stop.lat}:${stop.lng}`).join("|"),
    ].join(":");
    if (lastRouteRenderKeyRef.current === routeRenderKey) return;
    lastRouteRenderKeyRef.current = routeRenderKey;
    clearMapLayers();

    const points: google.maps.LatLngLiteral[] = [];

    if (trip.pickup_lat != null && trip.pickup_lng != null) {
      const pos = { lat: Number(trip.pickup_lat), lng: Number(trip.pickup_lng) };
      pickupMarkerRef.current = new window.google.maps.Marker({
        map,
        position: pos,
        title: "Pickup",
        icon: stopMarkerIcon("P"),
      });
      points.push(pos);
    }

    if (trip.dropoff_lat != null && trip.dropoff_lng != null) {
      const pos = { lat: Number(trip.dropoff_lat), lng: Number(trip.dropoff_lng) };
      dropoffMarkerRef.current = new window.google.maps.Marker({
        map,
        position: pos,
        title: "Dropoff",
        icon: stopMarkerIcon("D"),
      });
      points.push(pos);
    }

    tripStops.forEach((stop, index) => {
      const pos = { lat: stop.lat, lng: stop.lng };
      stopMarkerRefs.current.push(new window.google.maps.Marker({
        map,
        position: pos,
        title: `Stop ${index + 1}`,
        icon: stopMarkerIcon(index === 0 ? "1" : "2"),
      }));
      points.push(pos);
    });

    if (points.length > 0) {
      fitBoundsToPoints(map, points);
    } else {
      map.setCenter(DEFAULT_CENTER);
      map.setZoom(11);
    }

    if (
      trip.pickup_lat != null &&
      trip.pickup_lng != null &&
      trip.dropoff_lat != null &&
      trip.dropoff_lng != null
    ) {
      const directionsService = new window.google.maps.DirectionsService();
      const directionsRenderer = makeRouteRenderer(map);
      directionsRendererRef.current = directionsRenderer;

      directionsService.route(
        {
          origin: { lat: Number(trip.pickup_lat), lng: Number(trip.pickup_lng) },
          destination: { lat: Number(trip.dropoff_lat), lng: Number(trip.dropoff_lng) },
          waypoints: tripStops.map((stop) => ({
            location: { lat: stop.lat, lng: stop.lng },
            stopover: true,
          })),
          optimizeWaypoints: false,
          travelMode: window.google.maps.TravelMode.DRIVING,
        },
        (result, status) => {
          if (status === "OK" && result) {
            directionsRenderer.setDirections(result);
          } else {
            lastRouteRenderKeyRef.current = "";
          }
        }
      );
    }
  }, [clearMapLayers, initMapIfNeeded, trip, tripStops]);

  useEffect(() => {
    if (!initMapIfNeeded()) return;
    const map = mapInstanceRef.current;
    if (!map) return;

    if (driver?.lat == null || driver.lng == null) {
      driverMarkerRef.current?.setMap(null);
      driverMarkerRef.current = null;
      return;
    }

    driverMarkerRef.current = createOrMoveMarker({
      map,
      position: { lat: Number(driver.lat), lng: Number(driver.lng) },
      title: "Driver live location",
      marker: driverMarkerRef.current,
      icon: carMarkerIcon(),
    });
  }, [driver?.lat, driver?.lng, initMapIfNeeded]);

  useReadLoop(tripRead, loadTrip);

  // Trips aren't on the live database feed, so while we look for a driver, check every 3 seconds;
  // refresh immediately when a MOOVU notification arrives or the app comes back to the front.
  const searching = trip?.status === "requested" || trip?.status === "offered" || (!trip && loading);
  useEffect(() => {
    if (!searching) return;
    const timer = window.setInterval(() => { if (!document.hidden) void loadTrip(); }, 3000);
    return () => window.clearInterval(timer);
  }, [searching, loadTrip]);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void loadTrip(); };
    window.addEventListener("moovu:push-received", refresh);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("moovu:push-received", refresh);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [loadTrip]);
  useReadLoop(locationRead, loadLiveLocation, ["assigned", "arrived", "ongoing"].includes(trip?.status ?? ""));

  useEffect(() => {
    if (!tripId) return;

    const channel = supabaseClient
      .channel(`customer-trip-live-${tripId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "trips", filter: `id=eq.${tripId}` },
        () => {
          void loadTrip();
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "trip_events", filter: `trip_id=eq.${tripId}` },
        () => {
          void loadTrip();
        },
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "trip_live_locations", filter: `trip_id=eq.${tripId}` },
        () => {
          void loadLiveLocation();
        },
      )
      .subscribe((status) => {
        setRealtimeConnected(status === "SUBSCRIBED");
      });

    return () => {
      setRealtimeConnected(false);
      void supabaseClient.removeChannel(channel);
    };
  }, [loadLiveLocation, loadTrip, tripId]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);

    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    recordingSecondsRef.current = recordingSeconds;
  }, [recordingSeconds]);

  useEffect(() => {
    if (activeDetailModal === "safety") {
      void loadAudioRecordings();
    }
  }, [activeDetailModal, loadAudioRecordings]);

  useEffect(() => {
    return () => {
      clearRecordingTimer();
      stopAudioTracks();
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
        mediaRecorderRef.current.stop();
      }
    };
  }, [clearRecordingTimer, stopAudioTracks]);

  useEffect(() => {
    if (trip?.status === "ongoing") {
      if (!ongoingStartedAtRef.current) ongoingStartedAtRef.current = Date.now();
      return;
    }

    ongoingStartedAtRef.current = null;
  }, [trip?.status]);

  useEffect(() => {
    if (!trip) return;

    const previous = previousTripSnapshotRef.current;
    const current = {
      status: trip.status,
      startOtpVerified: Boolean(trip.start_otp_verified),
      endOtpVerified: Boolean(trip.end_otp_verified),
    };

    previousTripSnapshotRef.current = current;
    if (!previous) return;

    if (previous.status !== trip.status) {
      if (trip.status === "assigned") {
        notifyInApp({
          title: "Driver accepted the trip",
          body: "Your MOOVU driver is on the way to pickup.",
          tone: "success",
          loud: true,
        });
      }

      if (trip.status === "arrived") {
        setDismissedOtpModal(null);
        setActiveOtpModal("start");
        notifyInApp({
          title: "Driver arrived",
          body: "Share the start OTP only when you are ready to leave.",
          tone: "offer",
          loud: true,
        });
      }

      if (trip.status === "ongoing") {
        setDismissedOtpModal(null);
        ongoingStartedAtRef.current = Date.now();
        notifyInApp({
          title: "Trip started",
          body: "Start OTP verified. Your ride is now in progress.",
          tone: "success",
          loud: true,
        });
      }

      if (trip.status === "completed") {
        setActiveOtpModal(null);
        notifyInApp({
          title: "Trip completed",
          body: "End OTP verified. Your receipt is ready.",
          tone: "success",
          loud: true,
        });

        const promptKey = `moovu:completion-prompt:${trip.id}`;
        if (!rating && window.localStorage.getItem(promptKey) !== "1") {
          window.localStorage.setItem(promptKey, "1");
          window.setTimeout(() => setShowCompletionPrompt(true), 0);
        }
      }
    } else if (!previous.startOtpVerified && current.startOtpVerified) {
      notifyInApp({
        title: "Start OTP verified",
        body: "The trip has started securely.",
        tone: "success",
        loud: true,
      });
    } else if (!previous.endOtpVerified && current.endOtpVerified) {
      notifyInApp({
        title: "End OTP verified",
        body: "The trip has been completed securely.",
        tone: "success",
        loud: true,
      });
    }
  }, [rating, trip]);

  useEffect(() => {
    const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_BROWSER_API_KEY
      || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
      || "";
    if (!apiKey) {
      const timer = window.setTimeout(() => {
        setMapError("Map unavailable right now. Trip details are still below.");
      }, 0);

      return () => window.clearTimeout(timer);
    }

    function ready() {
      updateMap();
    }

    if (window.google?.maps) {
      ready();
      return;
    }

    const existingScript = document.getElementById(
      "google-maps-script-rider-secure"
    ) as HTMLScriptElement | null;

    if (existingScript) {
      existingScript.addEventListener("load", ready);
      return () => existingScript.removeEventListener("load", ready);
    }

    const script = document.createElement("script");
    script.id = "google-maps-script-rider-secure";
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places`;
    script.async = true;
    script.defer = true;
    script.onload = ready;
    script.onerror = () => setMapError("Map unavailable right now. Trip details are still below.");
    document.body.appendChild(script);
  }, [updateMap]);

  async function cancelTrip() {
    if (!trip) return;

    setCancelBusy(true);
    setMsg(null);

    try {
      const accessToken = await getAccessToken();

      if (!accessToken) {
        router.replace(`/customer/auth?next=/ride/${tripId}`);
        return;
      }

      let quote = authoritativeCancelQuote;
      if (!quote || Date.parse(quote.expires_at) <= Date.now()) {
        const quoteResponse = await fetch("/api/customer/cancellation-quote", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
          body: JSON.stringify({ tripId: trip.id }),
        });
        const quoted = await quoteResponse.json().catch(() => null);
        if (!quoted?.ok) {
          setMsg(quoted?.error || "Cancellation terms are unavailable.");
          setCancelBusy(false);
          return;
        }
        if (quoted.authority === "PHASE4") {
          quote = quoted.quote as CancellationQuote;
          setAuthoritativeCancelQuote(quote);
          setMsg(`Review and confirm: ${quote.terms.fee_cents > 0
            ? `R${(quote.terms.fee_cents / 100).toFixed(2)} cancellation fee` : "free cancellation"}.`);
          setCancelBusy(false);
          return;
        }
        if (!legacyCancelReviewed) {
          setLegacyCancelReviewed(true);
          setMsg("This trip uses the existing cancellation policy. Confirm cancellation to continue.");
          setCancelBusy(false);
          return;
        }
      }

      const res = await fetch("/api/customer/cancel-trip", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          tripId: trip.id,
          reason: cancelReason,
          reasonDetails: cancelReason === "Other" ? cancelReasonDetails : "",
          quoteId: quote?.quote_id,
        }),
      });

      const json = await res.json().catch(() => null);

      if (!json?.ok) {
        if (json?.requiresReconfirmation) {
          setAuthoritativeCancelQuote(null);
          setLegacyCancelReviewed(false);
        }
        setMsg(json?.error || "Failed to cancel trip.");
        setCancelBusy(false);
        return;
      }

      setMsg(json.message || "Trip cancelled successfully.");
      setAuthoritativeCancelQuote(null);
      setLegacyCancelReviewed(false);
      await loadTrip();
    } catch (error: unknown) {
      setMsg(error instanceof Error ? error.message : "Failed to cancel trip.");
    }

    setCancelBusy(false);
  }

  async function fetchAddStopPredictions(input: string) {
    if (input.trim().length < 3) {
      setAddStopPredictions([]);
      return;
    }

    const res = await fetch("/api/maps/autocomplete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input }),
    });
    const json = await res.json().catch(() => null);
    setAddStopPredictions(json?.ok ? ((json.predictions ?? []) as Prediction[]) : []);
  }

  function onAddStopInput(value: string) {
    setAddStopInput(value);
    setSelectedAddStop(null);
    setAddStopError(null);

    if (addStopTimerRef.current) window.clearTimeout(addStopTimerRef.current);
    addStopTimerRef.current = window.setTimeout(() => {
      void fetchAddStopPredictions(value);
    }, 500);
  }

  async function chooseAddStopPlace(placeId: string | undefined, description: string | undefined) {
    if (!placeId) return;

    setAddStopBusy(true);
    setAddStopError(null);

    try {
      const res = await fetch("/api/maps/place-details", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ place_id: placeId }),
      });
      const json = await res.json().catch(() => null);

      if (!json?.ok || typeof json.lat !== "number" || typeof json.lng !== "number") {
        setAddStopError(friendlyTripError(json?.error || "Could not load that stop. Please choose another place."));
        return;
      }

      const address = selectedPlaceLabel(description, json.name);
      setSelectedAddStop({
        address,
        placeId: json.place_id || placeId,
        lat: json.lat,
        lng: json.lng,
      });
      setAddStopInput(address);
      setAddStopPredictions([]);
    } finally {
      setAddStopBusy(false);
    }
  }

  async function submitActiveStop() {
    if (!trip || !selectedAddStop) {
      setAddStopError("Choose a stop from the list first.");
      return;
    }

    setAddStopBusy(true);
    setAddStopError(null);

    try {
      const accessToken = await getAccessToken();
      if (!accessToken) {
        router.replace(`/customer/auth?next=/ride/${tripId}`);
        return;
      }

      const res = await fetch("/api/customer/trips/add-stop", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          tripId: trip.id,
          stop: selectedAddStop,
          note: addStopNote,
        }),
      });
      const json = await res.json().catch(() => null);

      if (!res.ok || !json?.ok) {
        setAddStopError(friendlyTripError(json?.error || "Could not add this stop. Please try again."));
        return;
      }

      setTrip(json.trip ?? null);
      const stopCharge = Number(json?.fare?.addedStopCharge ?? 0);
      const nextFare = Number(json?.fare?.finalFare ?? json?.trip?.final_fare ?? 0);
      setMsg(`Stop added. ${money(stopCharge)} was added. Your trip fare is now ${money(nextFare)}.`);
      setAddStopOpen(false);
      setAddStopInput("");
      setAddStopNote("");
      setSelectedAddStop(null);
      setAddStopPredictions([]);
      await loadTrip();
    } finally {
      setAddStopBusy(false);
    }
  }

  const canCancel = useMemo(() => {
    if (!trip) return false;
    return trip.status !== "completed" && trip.status !== "cancelled" && trip.status !== "ongoing";
  }, [trip]);

  const canAddStop = useMemo(() => {
    if (!trip) return false;
    return ["assigned", "arrived", "ongoing"].includes(trip.status) && tripStops.length < 2;
  }, [trip, tripStops.length]);


  const cancellationReasonValid = cancelReason !== "" && (cancelReason !== "Other" || cancelReasonDetails.trim().length >= 3);

  const canOpenChat = useMemo(() => {
    if (!trip?.driver_id) return false;
    return ["assigned", "arrived", "ongoing", "completed", "cancelled"].includes(trip.status);
  }, [trip]);

  const canShowDriverDetails = useMemo(() => {
    if (!driver || !trip) return false;
    return ["assigned", "arrived", "ongoing", "completed", "cancelled"].includes(trip.status);
  }, [driver, trip]);

  const searchingForDriver = useMemo(() => {
    if (!trip) return false;
    return !trip.driver_id && ["requested", "offered"].includes(trip.status);
  }, [trip]);
  const dispatchRound = Math.min(3, Math.max(1, Number(trip?.dispatch_cycle ?? 1)));

  const carText = useMemo(() => {
    if (!driver) return "--";
    return [driver.vehicle_make, driver.vehicle_model, driver.vehicle_color]
      .filter(Boolean)
      .join(" - ") || "--";
  }, [driver]);
  const driverLevel = useMemo(
    () => getDriverLevel(driver?.completed_trips_count),
    [driver?.completed_trips_count],
  );

  const driverName = useMemo(() => {
    if (!driver) return "Searching...";
    return `${driver.first_name ?? ""} ${driver.last_name ?? ""}`.trim() || "Assigned driver";
  }, [driver]);

  const statusCta = useMemo(() => {
    switch (trip?.status) {
      case "requested":
      case "offered":
        return "We are finding a nearby MOOVU driver.";
      case "assigned":
        return "Your driver is on the way to pickup.";
      case "arrived":
        return "Your driver has arrived. Share the start OTP when ready.";
      case "ongoing":
        return "Trip in progress. Share trip details with someone you trust if needed.";
      case "completed":
        return "Trip complete. Your receipt is ready.";
      case "cancelled":
        return "This trip was cancelled.";
      default:
        return "Track your MOOVU trip status here.";
    }
  }, [trip?.status]);

  const stageDetail = useMemo(() => {
    switch (trip?.status) {
      case "requested":
      case "offered":
        return {
          eyebrow: "Live request",
          title: "Finding your Driver",
          body: "Your request is being sent to available drivers near you.",
          eta: "Checking availability",
        };
      case "assigned":
        return {
          eyebrow: "Driver assigned",
          title: "Your driver is coming",
          body: "Watch the map and confirm the vehicle, plate and driver before getting in.",
          eta: displayDuration(trip.duration_min),
        };
      case "arrived":
        return {
          eyebrow: "Pickup",
          title: "Your Driver has arrived",
          body: "Give the start OTP only when you are ready to begin the ride.",
          eta: "At pickup",
        };
      case "ongoing":
        return {
          eyebrow: "On trip",
          title: "Your trip has started",
          body: "Your ride is in progress. Keep trip details visible until completion.",
          eta: displayDuration(trip.duration_min),
        };
      case "completed":
        return {
          eyebrow: "Receipt ready",
          title: "You’ve arrived",
          body: "Your trip is complete. You can open the receipt or rate the ride.",
          eta: "Done",
        };
      case "cancelled":
        return {
          eyebrow: "Closed",
          title: "Trip cancelled",
          body: "This request has been closed. Cancellation details are shown below.",
          eta: "Cancelled",
        };
      default:
        return {
          eyebrow: "Ride status",
          title: statusLabel(trip?.status),
          body: statusCta,
          eta: "Live",
        };
    }
  }, [statusCta, trip?.duration_min, trip?.status]);

  // Plain-words status for the pill at the top of the trip screen.
  const liveStatusLabel = (() => {
    if (!trip) return "Loading your trip";
    if (searchingForDriver) return "Finding your driver";
    switch (trip.status) {
      case "scheduled": return "Ride scheduled";
      case "assigned": return "Driver on the way";
      case "arrived": return "Driver has arrived";
      case "ongoing": return "On your way";
      case "completed": return "Trip complete";
      case "cancelled": return "Trip cancelled";
      default: return statusLabel(trip.status);
    }
  })();

  // Rough distance/time from the driver's live position (straight line, ~30 km/h in town).
  const driverDistanceKm = (() => {
    const target = trip?.status === "ongoing"
      ? { lat: trip?.dropoff_lat, lng: trip?.dropoff_lng }
      : { lat: trip?.pickup_lat, lng: trip?.pickup_lng };
    if (driver?.lat == null || driver?.lng == null || target.lat == null || target.lng == null) return null;
    const rad = (d: number) => (d * Math.PI) / 180;
    const dLat = rad(Number(target.lat) - Number(driver.lat));
    const dLng = rad(Number(target.lng) - Number(driver.lng));
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(Number(driver.lat))) * Math.cos(rad(Number(target.lat))) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.sqrt(h)) * 1.3;
  })();
  const driverEtaLabel = driverDistanceKm == null
    ? (trip?.status === "ongoing" ? displayDuration(trip?.duration_min) : "On the way")
    : `${Math.max(1, Math.round((driverDistanceKm / 30) * 60))} min`;

  const progressSteps = useMemo(() => {
    const order = ["requested", "assigned", "arrived", "ongoing", "completed"];
    const labels = ["Request", "Driver", "Pickup", "Trip", "Done"];
    const currentIndex =
      trip?.status === "offered"
        ? 0
        : trip?.status === "cancelled"
          ? -1
          : Math.max(0, order.indexOf(trip?.status ?? "requested"));

    return labels.map((label, index) => ({
      label,
      active: currentIndex >= index,
      current: currentIndex === index,
    }));
  }, [trip?.status]);

  const tripTotalLabel = useMemo(() => {
    if (trip?.status === "completed") return "Final fare";
    return "Trip fare";
  }, [trip?.status]);

  const displayTotal = useMemo(() => {
    if (!trip) return 0;
    return Number(trip.final_fare ?? trip.fare_amount ?? trip.estimated_fare ?? 0);
  }, [trip]);

  const routeAddition = useMemo(() => {
    if (!trip) return 0;
    return Number(trip.fare_adjustment_amount ?? 0);
  }, [trip]);

  const endOtpReadyAtMs = useMemo(() => {
    if (!trip || trip.status !== "ongoing") return null;
    const startedAt = ongoingStartedAtRef.current;
    if (!startedAt) return null;
    return startedAt + minimumRequiredTripSeconds(trip.duration_min) * 1000;
  }, [trip]);

  const endOtpReady = useMemo(() => {
    if (!endOtpReadyAtMs) return false;
    return nowMs >= endOtpReadyAtMs;
  }, [endOtpReadyAtMs, nowMs]);

  const endOtpCountdown = useMemo(() => {
    if (!endOtpReadyAtMs || endOtpReady) return "";
    const remainingSeconds = Math.max(0, Math.ceil((endOtpReadyAtMs - nowMs) / 1000));
    const minutes = Math.floor(remainingSeconds / 60);
    const seconds = String(remainingSeconds % 60).padStart(2, "0");
    return `${minutes}:${seconds}`;
  }, [endOtpReady, endOtpReadyAtMs, nowMs]);

  const startOtpAvailable = Boolean(
    trip && trip.status === "arrived" && !trip.start_otp_verified && trip.start_otp
  );

  const endOtpAvailable = Boolean(
    trip && trip.status === "ongoing" && !trip.end_otp_verified && trip.end_otp && endOtpReady
  );

  useEffect(() => {
    if (startOtpAvailable && dismissedOtpModal !== "start" && activeOtpModal !== "start") {
      setActiveOtpModal("start");
    }
  }, [activeOtpModal, dismissedOtpModal, startOtpAvailable]);

  useEffect(() => {
    if (endOtpAvailable && dismissedOtpModal !== "end" && activeOtpModal !== "end") {
      setActiveOtpModal("end");
    }
  }, [activeOtpModal, dismissedOtpModal, endOtpAvailable]);

  const fareHelperText = useMemo(() => {
    if (trip?.status === "completed") return "Final fare: initial booking fare plus any stop you added.";
    if (trip?.status === "cancelled") return "Shown for reference after cancellation.";
    return "GPS, traffic and trip duration do not change this fare. Only a stop you add is included.";
  }, [trip?.status]);

  const tripActionIcons = {
    route: Route,
    fare: Tag,
    safety: ShieldCheck,
    support: Headphones,
    receipt: ReceiptText,
  } as const;

  if (loading) {
    return (
      <MoovuLoadingScreen message="Loading your journey..." />
    );
  }

  if (!trip) {
    return (
      <main className="moovu-page moovu-shell p-6 text-black">
        {msg && <CenteredMessageBox message={msg} onClose={() => setMsg(null)} />}
        Trip not found.
      </main>
    );
  }

  return (
    <main className={`moovu-page customer-trip-v3 ctl-page is-${trip.status} text-black`}>
      {msg && <CenteredMessageBox message={msg} onClose={() => setMsg(null)} />}
      {addStopOpen && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-950/45 px-4 backdrop-blur-sm">
          <section className="w-full max-w-lg rounded-[30px] border border-blue-100 bg-white p-5 shadow-[0_30px_80px_rgba(15,23,42,0.22)] sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="inline-flex rounded-full bg-blue-50 px-3 py-1 text-xs font-black uppercase tracking-[0.14em] text-blue-700">
                  Add stop
                </div>
                <h2 className="mt-4 text-2xl font-black text-slate-950">
                  Add a stop to this ride
                </h2>
                <p className="mt-2 text-sm leading-6 text-slate-600">
                  Choose a place from the list. Only the stop charge will be added to your initial fare.
                </p>
              </div>
              <button
                type="button"
                className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-slate-200 bg-white text-lg font-black text-slate-600"
                onClick={() => setAddStopOpen(false)}
                disabled={addStopBusy}
                aria-label="Close add stop"
              >
                x
              </button>
            </div>

            <div className="mt-5 space-y-4">
              <div className="relative">
                <label className="mb-2 block text-sm font-black text-slate-700">
                  Stop location
                </label>
                <input
                  className="moovu-input"
                  value={addStopInput}
                  onChange={(event) => onAddStopInput(event.target.value)}
                  onFocus={() => {
                    if (addStopPredictions.length > 0) setAddStopPredictions([...addStopPredictions]);
                  }}
                  placeholder="Search for mall, school, clinic, or area"
                  disabled={addStopBusy}
                />

                {addStopPredictions.length > 0 && (
                  <div className="absolute left-0 right-0 top-[calc(100%+8px)] z-[10000] max-h-64 overflow-y-auto rounded-[22px] border border-blue-100 bg-white p-2 shadow-[0_22px_60px_rgba(15,23,42,0.18)]">
                    {addStopPredictions.map((prediction) => (
                      <button
                        key={prediction.place_id || prediction.description}
                        type="button"
                        className="w-full rounded-2xl px-3 py-3 text-left text-sm font-semibold text-slate-800 hover:bg-blue-50 active:bg-blue-100"
                        onClick={() => void chooseAddStopPlace(prediction.place_id, prediction.description)}
                      >
                        {prediction.description}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {selectedAddStop && (
                <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-4 text-sm font-semibold text-emerald-800">
                  Selected stop: {selectedAddStop.address}
                </div>
              )}

              <div>
                <label className="mb-2 block text-sm font-black text-slate-700">
                  Note for driver (optional)
                </label>
                <input
                  className="moovu-input"
                  value={addStopNote}
                  onChange={(event) => setAddStopNote(event.target.value)}
                  placeholder="Example: quick pickup at entrance"
                  maxLength={240}
                  disabled={addStopBusy}
                />
              </div>

              {addStopError && (
                <div className="rounded-2xl border border-red-100 bg-red-50 p-4 text-sm font-semibold text-red-700">
                  {addStopError}
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  className="moovu-btn moovu-btn-primary w-full"
                  disabled={addStopBusy || !selectedAddStop}
                  onClick={() => void submitActiveStop()}
                >
                  {addStopBusy ? "Checking route..." : "Add stop and update fare"}
                </button>
                <button
                  type="button"
                  className="moovu-btn moovu-btn-secondary w-full"
                  disabled={addStopBusy}
                  onClick={() => setAddStopOpen(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
      {showCompletionPrompt && trip.status === "completed" && !rating && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-slate-950/45 px-4 backdrop-blur-sm">
          <section className="w-full max-w-md rounded-[30px] border border-emerald-100 bg-white p-6 shadow-[0_30px_80px_rgba(15,23,42,0.22)]">
            <div className="inline-flex rounded-full bg-emerald-50 px-3 py-1 text-xs font-black uppercase tracking-[0.14em] text-emerald-700">
              Trip completed
            </div>
            <h2 className="mt-4 text-2xl font-black text-slate-950">
              How was your MOOVU ride?
            </h2>
            <div className="mt-5 rounded-3xl bg-slate-950 px-5 py-6 text-center text-white">
              <div className="text-xs font-black uppercase tracking-[0.16em] text-slate-300">Final fare to pay</div>
              <div className="mt-2 text-5xl font-black">{money(displayTotal)}</div>
              <div className="mt-2 text-xs font-semibold text-slate-300">Pay this amount to your driver.</div>
            </div>
            <p className="mt-2 text-sm leading-6 text-slate-600">
              Your receipt is ready. You can rate the driver now or close this message and come back later.
            </p>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <Link
                href={`/ride/${trip.id}/rate`}
                className="moovu-btn moovu-btn-primary justify-center"
              >
                Rate trip
              </Link>
              <button
                type="button"
                className="moovu-btn moovu-btn-secondary"
                onClick={() => setShowCompletionPrompt(false)}
              >
                Close
              </button>
            </div>
          </section>
        </div>
      )}
      {activeOtpModal && (
        <div className="customer-otp-overlay">
          <section className="customer-otp-popup" role="dialog" aria-modal="true">
            <div className="customer-otp-kicker">
              {activeOtpModal === "start" ? "Driver has arrived" : "Trip completion"}
            </div>
            <h2>{activeOtpModal === "start" ? "START TRIP OTP" : "END TRIP OTP"}</h2>
            <div className="customer-otp-code">
              {activeOtpModal === "start" ? trip.start_otp ?? "--" : trip.end_otp ?? "--"}
            </div>
            <p>
              {activeOtpModal === "start"
                ? "Give this code to your driver to begin the trip."
                : "Give this code to your driver to complete the trip."}
            </p>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                className="moovu-btn moovu-btn-primary"
                onClick={() => {
                  setActiveOtpModal(null);
                  window.setTimeout(() => {
                    document.getElementById("customer-driver-card")?.scrollIntoView({ behavior: "smooth", block: "center" });
                  }, 80);
                }}
              >
                {activeOtpModal === "start" ? "Show Driver" : "View Driver"}
              </button>
              <button
                type="button"
                className="moovu-btn moovu-btn-secondary"
                onClick={() => {
                  setDismissedOtpModal(activeOtpModal);
                  setActiveOtpModal(null);
                }}
              >
                Close
              </button>
            </div>
          </section>
        </div>
      )}
      {detailsMenuOpen && (
        <div className="customer-detail-overlay" onClick={() => setDetailsMenuOpen(false)}>
          <section
            className="customer-detail-sheet customer-more-menu-sheet"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="customer-detail-handle" />
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="moovu-section-title">More details</div>
                <h2 className="mt-2 text-2xl font-black text-slate-950">Trip menu</h2>
              </div>
              <button
                type="button"
                className="grid h-10 w-10 place-items-center rounded-full border border-slate-200 bg-white text-lg font-black text-slate-600"
                onClick={() => setDetailsMenuOpen(false)}
                aria-label="Close trip menu"
              >
                x
              </button>
            </div>
            <div className="customer-more-menu-grid">
              {([
                ["progress", "Trip progress"],
                ["driver", "Driver details"],
                ["vehicle", "Vehicle details"],
                ["route", "Route"],
                ["fare", "Fare"],
                ["otp", "OTPs"],
                ["safety", "Safety"],
                ["support", "Support"],
                ["receipt", "Receipt"],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className="customer-more-menu-item"
                  onClick={() => {
                    setDetailsMenuOpen(false);
                    setActiveDetailModal(key);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </section>
        </div>
      )}
      {activeDetailModal && (
        <div className="customer-detail-overlay" onClick={() => setActiveDetailModal(null)}>
          <section
            className="customer-detail-sheet"
            role="dialog"
            aria-modal="true"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="customer-detail-handle" />
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="moovu-section-title">Trip details</div>
                <h2 className="mt-2 text-2xl font-black capitalize text-slate-950">
                  {detailModalTitle(activeDetailModal)}
                </h2>
              </div>
              <button
                type="button"
                className="grid h-10 w-10 place-items-center rounded-full border border-slate-200 bg-white text-lg font-black text-slate-600"
                onClick={() => setActiveDetailModal(null)}
                aria-label="Close trip details"
              >
                x
              </button>
            </div>

            {activeDetailModal === "route" && (
              <div className="customer-detail-body">
                <div className="moovu-route-mini">
                  <div><strong>Pickup</strong><span>{displayValue(trip.pickup_address)}</span></div>
                  {tripStops.map((stop, index) => (
                    <div key={`${stop.address}-${index}`}><strong>Stop {index + 1}</strong><span>{displayValue(stop.address)}</span></div>
                  ))}
                  <div><strong>Destination</strong><span>{displayValue(trip.dropoff_address)}</span></div>
                </div>
                <div className="customer-detail-grid">
                  <div><span>Ride type</span><strong>{rideTypeLabel(trip.ride_type)}</strong></div>
                  <div><span>Distance</span><strong>{displayDistance(trip.distance_km)}</strong></div>
                  <div><span>Duration</span><strong>{displayDuration(trip.duration_min)}</strong></div>
                  <div><span>Stops</span><strong>{tripStops.length}</strong></div>
                </div>
              </div>
            )}

            {activeDetailModal === "fare" && (
              <div className="customer-detail-body">
                <div className="customer-fare-total">
                  <span>{tripTotalLabel}</span>
                  <strong>{money(displayTotal)}</strong>
                  <em>{fareHelperText}</em>
                </div>
                <div className="customer-detail-grid">
                  <div><span>Initial fare</span><strong>{money(trip.estimated_fare ?? trip.fare_amount)}</strong></div>
                  <div><span>Stop additions</span><strong>{money(routeAddition)}</strong></div>
                  <div><span>Trip fare</span><strong>{money(displayTotal)}</strong></div>
                  <div><span>Payment</span><strong className="capitalize">{displayValue(trip.payment_method)}</strong></div>
                  <div><span>Route distance</span><strong>{displayDistance(trip.actual_distance_km ?? trip.distance_km)}</strong></div>
                  <div><span>Trip time</span><strong>{displayDuration(trip.actual_duration_min ?? trip.duration_min)}</strong></div>
                </div>
              </div>
            )}

            {activeDetailModal === "safety" && (
              <div className="customer-detail-body">
                <div className="rounded-2xl bg-blue-50 p-4 text-sm font-semibold leading-6 text-blue-800">
                  Check driver details before entering the vehicle. MOOVU uses driver details, OTP trip starts, and live updates to help protect your trip.
                </div>
                <div className="rounded-[28px] border border-red-100 bg-white p-4 shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-black uppercase tracking-[0.18em] text-red-500">
                        Safety Audio Recording
                      </div>
                      <h3 className="mt-2 text-xl font-black text-slate-950">Record Audio</h3>
                      <p className="mt-2 text-sm font-semibold leading-6 text-slate-600">
                        Use this only if you feel unsafe during a trip. Your recording will be saved securely with this trip.
                      </p>
                    </div>
                    {isRecordingAudio && (
                      <div className="rounded-full bg-red-50 px-4 py-2 text-sm font-black text-red-700">
                        <span className="mr-2 inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-red-500" />
                        Recording {formatTimer(recordingSeconds)}
                      </div>
                    )}
                  </div>

                  {!canUseSafetyRecording && (
                    <div className="mt-4 rounded-2xl bg-slate-50 p-3 text-sm font-semibold leading-6 text-slate-600">
                      Audio recording is only available during an assigned, arrived, ongoing, or recently completed trip.
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap gap-3">
                    {!isRecordingAudio ? (
                      <button
                        type="button"
                        className="moovu-btn moovu-btn-primary"
                        disabled={!canUseSafetyRecording || audioUploading}
                        onClick={startSafetyRecording}
                      >
                        {audioUploading ? "Saving..." : "Record Audio"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="moovu-btn bg-red-600 text-white shadow-lg shadow-red-200 hover:bg-red-700"
                        onClick={stopSafetyRecording}
                      >
                        Stop Recording
                      </button>
                    )}
                    <button
                      type="button"
                      className="moovu-btn moovu-btn-secondary"
                      onClick={() => void loadAudioRecordings()}
                      disabled={audioLoading}
                    >
                      {audioLoading ? "Loading..." : "Refresh Recordings"}
                    </button>
                  </div>

                  {audioError && (
                    <div className="mt-4 rounded-2xl bg-red-50 p-3 text-sm font-semibold leading-6 text-red-700">
                      {audioError}
                    </div>
                  )}
                  {audioSavedMessage && (
                    <div className="mt-4 rounded-2xl bg-emerald-50 p-3 text-sm font-semibold leading-6 text-emerald-700">
                      {audioSavedMessage}
                    </div>
                  )}

                  <div className="mt-5 space-y-3">
                    {audioLoading && audioRecordings.length === 0 && (
                      <div className="rounded-2xl bg-slate-50 p-4 text-sm font-semibold text-slate-600">
                        Loading saved recordings...
                      </div>
                    )}
                    {!audioLoading && audioRecordings.length === 0 && (
                      <div className="rounded-2xl bg-slate-50 p-4 text-sm font-semibold text-slate-600">
                        No safety recordings saved for this trip yet.
                      </div>
                    )}
                    {audioRecordings.map((recording) => (
                      <div key={recording.id} className="rounded-2xl border border-slate-100 bg-slate-50 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="text-sm font-black text-slate-950">
                              {new Date(recording.created_at).toLocaleString()}
                            </div>
                            <div className="text-xs font-bold text-slate-500">
                              Duration {formatTimer(Number(recording.duration_seconds ?? 0))}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="rounded-full border border-slate-200 bg-white px-3 py-2 text-xs font-black text-slate-700"
                            disabled={audioDeletingId === recording.id}
                            onClick={() => void deleteAudioRecording(recording.id)}
                          >
                            {audioDeletingId === recording.id ? "Removing..." : "Delete"}
                          </button>
                        </div>
                        {recording.url ? (
                          <div className="mt-3 space-y-2">
                            <audio controls className="w-full" src={recording.url}>
                              <track kind="captions" />
                            </audio>
                            <a
                              href={recording.url}
                              download={recording.file_name}
                              className="inline-flex text-sm font-black text-blue-700 underline"
                            >
                              Download recording
                            </a>
                          </div>
                        ) : (
                          <div className="mt-3 rounded-xl bg-white p-3 text-sm font-semibold text-slate-600">
                            Playback link expired. Refresh recordings to generate a new secure link.
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Link href={`/ride/${trip.id}/share`} className="moovu-btn moovu-btn-primary justify-center">
                    Share Trip
                  </Link>
                  <SosButton tripId={trip.id} shareHref={`/ride/${trip.id}/share`} className="moovu-btn moovu-btn-secondary" label="SOS emergency" />
                </div>
              </div>
            )}

            {activeDetailModal === "support" && (
              <div className="customer-detail-body">
                <div className="rounded-2xl bg-slate-50 p-4 text-sm font-semibold leading-6 text-slate-700">
                  Need help with this trip? Report an issue or contact MOOVU support from here.
                </div>
                {canAddStop && (
                  <div className="rounded-2xl border border-blue-100 bg-blue-50 p-4">
                    <div className="text-sm font-black text-blue-900">Need to add a stop?</div>
                    <p className="mt-2 text-sm font-semibold leading-6 text-blue-800">
                      You can add up to 2 stops. Extra route cost is discounted by 40%.
                    </p>
                    <button
                      type="button"
                      className="moovu-btn moovu-btn-primary mt-3"
                      onClick={() => {
                        setActiveDetailModal(null);
                        setAddStopOpen(true);
                      }}
                    >
                      Add stop
                    </button>
                  </div>
                )}
                {trip.status === "cancelled" ? (
                  <div className="rounded-2xl bg-red-50 p-4 text-sm font-semibold text-red-700">
                    Trip cancelled. Reason: {trip.cancel_reason ?? "--"}
                    {Number(trip.cancellation_fee_amount ?? 0) > 0 && (
                      <div className="mt-2">Cancellation fee: {money(trip.cancellation_fee_amount)}</div>
                    )}
                    <RefundRequestCard tripId={trip.id} />
                  </div>
                ) : trip.status === "completed" ? (
                  <div className="rounded-2xl bg-emerald-50 p-4 text-sm font-semibold text-emerald-700">
                    Completed trips cannot be cancelled.
                  </div>
                ) : trip.status === "ongoing" ? (
                  <div className="rounded-2xl bg-amber-50 p-4 text-sm font-semibold text-amber-700">
                    Once a trip has started, use support for any issue instead of cancelling here.
                  </div>
                ) : (
                  <div className="rounded-2xl border border-slate-100 bg-white p-4">
                    <label className="mb-2 block text-sm font-black text-slate-700">
                      Cancellation reason
                    </label>
                    <select
                      className="moovu-input"
                      value={cancelReason}
                      onChange={(e) =>
                        setCancelReason(e.target.value as (typeof CANCEL_REASONS)[number])
                      }
                    >
                      <option value="" disabled>Choose a reason</option>
{CANCEL_REASONS.map((reason) => (
                        <option key={reason} value={reason}>
                          {reason}
                        </option>
                      ))}
                    </select>
                    {cancelReason === "Other" && (
                      <textarea
                        className="moovu-input mt-3 min-h-24 resize-y"
                        value={cancelReasonDetails}
                        maxLength={240}
                        onChange={(event) => setCancelReasonDetails(event.target.value)}
                        placeholder="Briefly tell us why you are cancelling"
                        aria-label="Other cancellation reason"
                      />
                    )}
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <button
                        disabled={!canCancel || cancelBusy || !cancellationReasonValid}
                        onClick={cancelTrip}
                        className="moovu-btn bg-red-600 text-white disabled:opacity-60"
                      >
                        {cancelBusy ? "Checking..." : legacyCancelReviewed ? "Confirm cancellation" : authoritativeCancelQuote
                          ? `Confirm cancellation — ${authoritativeCancelQuote.terms.fee_cents > 0
                            ? `R${(authoritativeCancelQuote.terms.fee_cents / 100).toFixed(2)}` : "free"}`
                          : "Review cancellation terms"}
                      </button>
                      <button
                        type="button"
                        className="moovu-btn moovu-btn-secondary"
                        disabled={cancelBusy}
                        onClick={() => setActiveDetailModal(null)}
                      >
                        Keep ride
                      </button>
                    </div>
                    <p className="mt-3 text-xs font-semibold leading-5 text-slate-500">
                      {authoritativeCancelQuote
                        ? `Authoritative quote expires ${new Date(authoritativeCancelQuote.expires_at).toLocaleTimeString()}. Changes require fresh confirmation.`
                        : "Review current server terms before you confirm cancellation."}
                    </p>
                  </div>
                )}
                <div className="grid gap-3 sm:grid-cols-2">
                  <Link href={`/ride/${trip.id}/support`} className="moovu-btn moovu-btn-primary justify-center">
                    Report Issue
                  </Link>
                  <Link href="/contact" className="moovu-btn moovu-btn-secondary justify-center">
                    Contact Support
                  </Link>
                </div>
              </div>
            )}

            {activeDetailModal === "receipt" && (
              <div className="customer-detail-body">
                <div className="rounded-2xl bg-emerald-50 p-4 text-sm font-semibold leading-6 text-emerald-800">
                  Your receipt is available after trip completion and remains accessible from ride history.
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Link href={`/ride/${trip.id}/receipt`} className="moovu-btn moovu-btn-primary justify-center">
                    Open Receipt
                  </Link>
                  {trip.status === "completed" && !rating && (
                    <Link href={`/ride/${trip.id}/rate`} className="moovu-btn moovu-btn-secondary justify-center">
                      Rate Trip
                    </Link>
                  )}
                </div>
              </div>
            )}

            {activeDetailModal === "progress" && (
              <div className="customer-detail-body">
                <div className="customer-trip-progress" aria-label="Trip progress">
                  {progressSteps.map((step) => (
                    <div
                      key={step.label}
                      className={[
                        "customer-trip-progress-step",
                        step.active ? "is-active" : "",
                        step.current ? "is-current" : "",
                      ].join(" ")}
                    >
                      <span />
                      <strong>{step.label}</strong>
                    </div>
                  ))}
                </div>
                <div className="rounded-2xl bg-blue-50 p-4 text-sm font-semibold leading-6 text-blue-800">
                  {stageDetail.body}
                </div>
                <div className="customer-detail-grid">
                  <div><span>Current status</span><strong>{statusLabel(trip.status)}</strong></div>
                  <div><span>ETA</span><strong>{stageDetail.eta}</strong></div>
                  <div><span>Live state</span><strong>{tracking?.liveState?.replace(/_/g, " ") || statusLabel(trip.status)}</strong></div>
                  <div><span>Requested</span><strong>{trip.created_at ? new Date(trip.created_at).toLocaleString() : "--"}</strong></div>
                </div>
              </div>
            )}

            {activeDetailModal === "driver" && (
              <div className="customer-detail-body">
                {!canShowDriverDetails ? (
                  <div className="rounded-2xl bg-blue-50 p-4 text-sm font-semibold leading-6 text-blue-800">
                    Driver details unlock after a MOOVU driver accepts your trip.
                  </div>
                ) : (
                  <>
                    <div className="customer-verified-driver-panel">
                      <div className="customer-verified-badge">
                        <span />
                        Verified MOOVU Driver
                      </div>
                      <p className="mt-2 text-xs font-semibold leading-5 text-emerald-800">
                        Always confirm the vehicle, plate and driver before starting your trip.
                      </p>
                    </div>
                    <div className="customer-detail-grid">
                      <div><span>Name</span><strong>{driverName}</strong></div>
                      <div><span>Phone</span><strong>{displayValue(driver?.phone)}</strong></div>
                      <div><span>Completed trips</span><strong>{Number(driver?.completed_trips_count ?? 0)}</strong></div>
                      <div><span>Rating</span><strong>{driverRatingLabel(driver)}</strong></div>
                      <div><span>Location</span><strong>{tracking?.driverFresh ? "Online now" : "Updates pending"}</strong></div>
                      <div><span>Driver level</span><strong>{driverLevel.label}</strong></div>
                    </div>
                    {driver?.phone && (
                      <a href={`tel:${driver.phone}`} className="moovu-btn moovu-btn-primary justify-center">
                        Call driver
                      </a>
                    )}
                  </>
                )}
              </div>
            )}

            {activeDetailModal === "vehicle" && (
              <div className="customer-detail-body">
                {!canShowDriverDetails ? (
                  <div className="rounded-2xl bg-blue-50 p-4 text-sm font-semibold leading-6 text-blue-800">
                    Vehicle details unlock after a MOOVU driver accepts your trip.
                  </div>
                ) : (
                  <div className="customer-detail-grid">
                    <div><span>Vehicle</span><strong>{carText}</strong></div>
                    <div><span>Plate</span><strong>{displayValue(driver?.vehicle_registration)}</strong></div>
                    <div><span>Make</span><strong>{displayValue(driver?.vehicle_make)}</strong></div>
                    <div><span>Model</span><strong>{displayValue(driver?.vehicle_model)}</strong></div>
                    <div><span>Colour</span><strong>{displayValue(driver?.vehicle_color)}</strong></div>
                    <div><span>Year</span><strong>{displayValue(driver?.vehicle_year)}</strong></div>
                  </div>
                )}
              </div>
            )}

            {activeDetailModal === "payment" && (
              <div className="customer-detail-body">
                <div className="customer-fare-total">
                  <span>{tripTotalLabel}</span>
                  <strong>{money(displayTotal)}</strong>
                  <em>{fareHelperText}</em>
                </div>
                <div className="customer-detail-grid">
                  <div><span>Payment method</span><strong className="capitalize">{displayValue(trip.payment_method)}</strong></div>
                  <div><span>Trip status</span><strong>{statusLabel(trip.status)}</strong></div>
                  <div><span>Initial fare</span><strong>{money(trip.estimated_fare ?? trip.fare_amount)}</strong></div>
                  <div><span>Stop additions</span><strong>{money(routeAddition)}</strong></div>
                  <div><span>Final fare</span><strong>{money(displayTotal)}</strong></div>
                </div>
              </div>
            )}

            {activeDetailModal === "otp" && (
              <div className="customer-detail-body">
                <div className="rounded-2xl bg-blue-50 p-4 text-sm font-semibold leading-6 text-blue-800">
                  OTPs are shown as popups only when they are needed. Share them with the driver only at the correct trip stage.
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    className="moovu-btn moovu-btn-primary"
                    disabled={!startOtpAvailable}
                    onClick={() => {
                      setActiveDetailModal(null);
                      setActiveOtpModal("start");
                    }}
                  >
                    View Start OTP
                  </button>
                  <button
                    type="button"
                    className="moovu-btn moovu-btn-primary"
                    disabled={!endOtpAvailable}
                    onClick={() => {
                      setActiveDetailModal(null);
                      setActiveOtpModal("end");
                    }}
                  >
                    View End OTP
                  </button>
                </div>
                {trip.status === "ongoing" && !endOtpReady && !trip.end_otp_verified && (
                  <div className="rounded-2xl bg-amber-50 p-3 text-sm font-semibold text-amber-800">
                    End OTP unlocks in {endOtpCountdown || "a moment"}.
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      <div className="moovu-shell">
        <CustomerBackHomeNav fallbackHref="/book" />
        <section className="customer-trip-hero mb-4 hidden">
          <div className="min-w-0">
            <div className="moovu-section-title">{stageDetail.eyebrow}</div>
            <h1 className="mt-2 text-3xl font-black tracking-tight text-slate-950 sm:text-4xl">
              {stageDetail.title}
            </h1>
            <p className="mt-1 max-w-2xl text-sm font-semibold leading-5 text-slate-600">
              {stageDetail.body}
            </p>
          </div>

          <div className="customer-trip-hero-side">
            <div className="customer-trip-eta">
              <span>ETA</span>
              <strong>{stageDetail.eta}</strong>
            </div>
          </div>
        </section>

        <div className="grid gap-4">
          {/* Full-screen live map behind the trip sheet. */}
          <section className="customer-trip-map-card ctl-map">
            {mapError ? (
              <div className="flex h-full items-center justify-center bg-slate-50 p-6 text-sm text-slate-700">{mapError}</div>
            ) : (
              <div ref={mapRef} className="h-full w-full bg-slate-100" />
            )}
          </section>

          {["assigned", "arrived", "ongoing"].includes(String(trip.status)) ? (
            <div className="sos-float"><SosButton tripId={trip.id} shareHref={`/ride/${trip.id}/share`} /></div>
          ) : null}

          <div className="ctl-pill" role="status" aria-live="polite">
            <span className="ctl-dot" aria-hidden="true" />
            {liveStatusLabel}
          </div>

          <section id="customer-driver-card" className="ctl-sheet" aria-label="Trip status">
            <div className="ctl-grab" aria-hidden="true" />

            {trip.status === "scheduled" && trip.scheduled_for ? (
              <ScheduledRideCard tripId={trip.id} scheduledFor={trip.scheduled_for} driverReserved={Boolean(trip.scheduled_driver_id)}
                onCancelled={() => void loadTrip()} />
            ) : null}

            {searchingForDriver ? (
              <>
                <div>
                  <h1 className="ctl-title">Finding your driver</h1>
                  <p className="ctl-sub">Asking MOOVU drivers near you · usually under 2 minutes</p>
                </div>
                <div className="ctl-progress" aria-hidden="true"><i /></div>
              </>
            ) : null}

            {!searchingForDriver && !canShowDriverDetails ? (
              <div>
                <h1 className="ctl-title">{stageDetail.title}</h1>
                <p className="ctl-sub">{stageDetail.body}</p>
              </div>
            ) : null}

            {canShowDriverDetails && driver ? (() => {
              const look = carLook({ make: driver.vehicle_make, model: driver.vehicle_model, color: driver.vehicle_color });
              const active = ["assigned", "arrived", "ongoing"].includes(trip.status);
              const heroLabel = trip.status === "arrived" ? "Your driver is" : trip.status === "ongoing" ? "Drop-off in" : trip.status === "assigned" ? "Pickup in" : "Your driver";
              const heroValue = trip.status === "arrived" ? "Here" : active ? driverEtaLabel : driverName.split(" ")[0];
              return (
                <>
                  <div className="ctl-hero">
                    <div className="ctl-hero-text">
                      <span>{heroLabel}</span>
                      <b>{heroValue}</b>
                    </div>
                    <div className="ctl-hero-pic">
                      {driver.car_image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={driver.car_image_url} alt={`${look.colour} ${look.name}`.trim()} className="ctl-hero-car" />
                      ) : (
                        <CarIcon shape={look.shape} paint={look.paint} className="ctl-hero-car is-drawn" title={`${look.colour} ${look.name}`.trim()} />
                      )}
                      <div className="ctl-hero-face">
                        {driver.photo_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={driver.photo_url} alt={`Photo of ${driverName}`} />
                        ) : <span>{driverInitials(driver)}</span>}
                      </div>
                      {driver.photo_url ? (
                        <svg className="ctl-hero-badge" viewBox="0 0 24 24" aria-label="Verified MOOVU driver" role="img">
                          <path d="M12 1.8l2.3 1.7 2.8-.3 1.1 2.6 2.6 1.1-.3 2.8 1.7 2.3-1.7 2.3.3 2.8-2.6 1.1-1.1 2.6-2.8-.3L12 22.2l-2.3-1.7-2.8.3-1.1-2.6-2.6-1.1.3-2.8L1.8 12l1.7-2.3-.3-2.8 2.6-1.1 1.1-2.6 2.8.3z" fill="#1f74c9" />
                          <path d="M7.8 12.2l2.8 2.8 5.6-5.8" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      ) : null}
                    </div>
                  </div>
                  <div className="ctl-hero-meta">
                    <b>{[driver.vehicle_registration, look.colour, look.name || carText].filter(Boolean).join(" · ")}</b>
                    <span>{driverName.split(" ")[0]}{driver.average_rating ? ` · ★ ${Number(driver.average_rating).toFixed(1)}` : " · New driver"}{active && trip.status === "assigned" && driverDistanceKm != null && driverDistanceKm >= 0.1 ? ` · ${driverDistanceKm.toFixed(1)} km away` : ""}</span>
                  </div>
                </>
              );
            })() : null}

            {trip && ["assigned", "arrived"].includes(String(trip.status)) && !trip.start_otp_verified && trip.start_otp ? (
              <div className="ctl-code" aria-label="Start code"><span>Start code for your driver</span><b>{String(trip.start_otp)}</b></div>
            ) : null}
            {trip && trip.status === "ongoing" && !trip.end_otp_verified && trip.end_otp ? (
              <div className="ctl-code" aria-label="End code"><span>End code for your driver</span><b>{String(trip.end_otp)}</b></div>
            ) : null}

            {canShowDriverDetails && ["assigned", "arrived"].includes(trip.status) ? (
              <div className="ctl-actions">
                {canOpenChat ? <TripChatPanel tripId={trip.id} label="Message" buttonClassName="ctl-btn" initialOpen={searchParams.get("chat") === "1"} /> : null}
                {driver?.phone ? <a className="ctl-btn is-primary" href={`tel:${driver.phone}`}>Call driver</a> : <button type="button" className="ctl-btn is-primary" onClick={() => setActiveDetailModal("support")}>Help</button>}
              </div>
            ) : null}
            {trip.status === "ongoing" ? (
              <div className="ctl-actions is-three">
                {canOpenChat ? <TripChatPanel tripId={trip.id} label="Message" buttonClassName="ctl-btn" /> : null}
                <Link href={`/ride/${trip.id}/share`} className="ctl-btn">Share trip</Link>
                <button type="button" className="ctl-btn" onClick={() => setActiveDetailModal("safety")}>Safety</button>
              </div>
            ) : null}

            {!["completed", "cancelled"].includes(String(trip.status)) ? (
              <div className="ctl-routecard" aria-label="Route">
                <div className="ctl-routecard-row">
                  <i className="is-pickup" aria-hidden="true" />
                  <div><b>{trip.pickup_address}</b><span>Pickup</span></div>
                </div>
                {tripStops.map((stop, index) => (
                  <div key={`${stop.address}-${index}`} className="ctl-routecard-row">
                    <i className="is-stop" aria-hidden="true" />
                    <div><b>{stop.address}</b><span>Stop {index + 1}</span></div>
                  </div>
                ))}
                {canAddStop ? (
                  <button type="button" className="ctl-routecard-row is-add" onClick={() => setAddStopOpen(true)}>
                    <i className="is-stop" aria-hidden="true" />
                    <div><b>Add stop</b></div>
                    <span className="ctl-routecard-plus" aria-hidden="true">+</span>
                  </button>
                ) : null}
                <div className="ctl-routecard-row">
                  <i className="is-drop" aria-hidden="true" />
                  <div><b>{trip.dropoff_address}</b><span>Drop-off</span></div>
                </div>
              </div>
            ) : null}

            {(() => {
              const bookedFor = (trip.fare_breakdown as { bookedFor?: { name?: string; phone?: string } | null } | null | undefined)?.bookedFor;
              if (!bookedFor?.name || !bookedFor.phone || ["completed", "cancelled"].includes(String(trip.status))) return null;
              const first = bookedFor.name.split(" ")[0];
              const lines = [
                `Hi ${first}, I booked you a MOOVU ride.`,
                `Pickup: ${trip.pickup_address ?? ""}`,
                `To: ${trip.dropoff_address ?? ""}`,
                driver ? `Driver: ${driverName} · ${[driver.vehicle_color, driver.vehicle_make, driver.vehicle_model].filter(Boolean).join(" ")} · ${driver.vehicle_registration ?? ""}` : "We'll find a driver and they'll call you.",
                trip.start_otp ? `Give the driver this code when you get in: ${trip.start_otp}` : "",
                trip.end_otp ? `At the end, give this code: ${trip.end_otp}` : "",
              ].filter(Boolean).join("\n");
              const wa = waLinkZA(bookedFor.phone, lines);
              return (
                <div className="bfs-trip">
                  <span>Booked for <strong>{bookedFor.name}</strong></span>
                  {wa ? <a href={wa} target="_blank" rel="noopener noreferrer">Send {first} the trip</a> : null}
                </div>
              );
            })()}

            <div className="ctl-fare">
              <span>{rideTypeLabel(trip.ride_type)} · {trip.payment_method === "online" ? "Card" : "Cash"}</span>
              <b>{money(displayTotal)}</b>
            </div>

            {trip.status === "completed" ? (
              <div className={`ctl-actions${!rating && trip.driver_id ? " is-three" : ""}`}>
                {!rating && trip.driver_id ? <Link href={`/ride/${trip.id}/rate`} className="ctl-btn is-primary">★ Rate driver</Link> : null}
                <button type="button" className="ctl-btn" onClick={() => setActiveDetailModal("receipt")}>Receipt</button>
                <button type="button" className={`ctl-btn${rating || !trip.driver_id ? " is-primary" : ""}`} onClick={() => router.push("/book")}>Done</button>
              </div>
            ) : null}

            <div className="ctl-links">
              {trip.status !== "ongoing" && canShowDriverDetails ? <button type="button" onClick={() => setActiveDetailModal("safety")}>Safety</button> : null}
              {(["route", "fare", "support"] as const).map((action) => (
                <button key={action} type="button" onClick={() => setActiveDetailModal(action)}>{action === "support" ? "Help" : action === "route" ? "Route" : "Fare"}</button>
              ))}
              <button type="button" onClick={() => setDetailsMenuOpen(true)}>More</button>
              {canCancel && trip.status !== "scheduled" ? <button type="button" className="is-danger" onClick={() => setActiveDetailModal("support")}>Cancel trip</button> : null}
            </div>
          </section>

          <aside className="hidden space-y-4">
            <section id="customer-driver-card" className="customer-trip-summary-card">
              <div className="customer-trip-summary-top">
                <div className="min-w-0">
                  <div className="text-xs font-black uppercase tracking-[0.16em] text-blue-700">
                    {rideTypeLabel(trip.ride_type)}
                  </div>
                  <h2 className="mt-2 truncate text-2xl font-black text-slate-950">
                    {canShowDriverDetails ? `With ${driverName}` : "Looking for driver"}
                  </h2>
                  <p className="mt-1 text-sm font-bold text-slate-500">
                    {trip.created_at ? new Date(trip.created_at).toLocaleString() : "Live trip"}
                  </p>
                </div>
                <div className={canShowDriverDetails ? "customer-driver-avatar is-live" : "customer-driver-avatar"}>
                  {canShowDriverDetails ? driverInitials(driver) : <span />}
                </div>
              </div>

              <div className="customer-trip-summary-money">
                <div>
                  <span>{tripTotalLabel}</span>
                  <strong>{money(displayTotal)}</strong>
                </div>
                <div className={statusChipClass(trip.status)}>
                  <span className="moovu-chip-dot" />
                  {statusLabel(trip.status)}
                </div>
              </div>

              {canShowDriverDetails && (
                <div className="customer-trip-summary-vehicle">
                  <div>
                    <span>Vehicle</span>
                    <strong>{carText}</strong>
                  </div>
                  <div>
                    <span>Plate</span>
                    <strong>{displayValue(driver?.vehicle_registration)}</strong>
                  </div>
                </div>
              )}

              {!canShowDriverDetails ? (
                <div className="mt-4 rounded-[24px] border border-blue-100 bg-[#eaf3ff] p-4">
                  <div className="flex items-start gap-3">
                    <div className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-white text-xl shadow-sm">
                      {searchingForDriver ? "..." : "!"}
                    </div>
                    <div>
                      <div className="text-sm font-black text-[#244f9e]">
                        {searchingForDriver ? "Looking for nearby MOOVU drivers..." : "Nearby drivers are currently unavailable."}
                      </div>
                      {searchingForDriver && (
                        <div className="mt-1 text-xs font-black uppercase tracking-[0.12em] text-blue-700">
                          Offer round {dispatchRound} of 3
                        </div>
                      )}
                      <p className="mt-2 text-sm font-semibold leading-6 text-[#244f9e]">
                        {searchingForDriver
                          ? dispatchRound < 3
                            ? "Your request is being sent to available drivers near you."
                            : "Trying more available drivers while your request remains open."
                          : "Please try again shortly or keep your request open while we continue checking."}
                      </p>
                    </div>
                  </div>
                  <div className="customer-search-steps mt-4" aria-label="Driver search progress">
                    {["Checking online drivers", "Sending request", "Waiting for accept"].map((step, index) => (
                      <div key={step} className={searchingForDriver || index === 0 ? "customer-search-step is-active" : "customer-search-step"}>
                        <span />
                        <strong>{step}</strong>
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="moovu-btn moovu-btn-secondary mt-4 w-full"
                    onClick={() => void loadTrip()}
                  >
                    Retry status check
                  </button>
                  <div className="mt-3 text-xs font-semibold text-blue-700">
                    Driver details, vehicle, phone, and chat unlock only after a driver accepts your trip.
                  </div>
                </div>
              ) : (
                <div className="mt-4 grid gap-3">
                  <div className="customer-verified-driver-panel">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="customer-verified-badge">
                          <span />
                          Verified MOOVU Driver
                        </div>
                        <p className="mt-2 text-xs font-semibold leading-5 text-emerald-800">
                          Always confirm the vehicle, plate and driver before starting your trip.
                        </p>
                      </div>
                      <span className={`rounded-full border px-3 py-1 text-xs font-black ${driverLevel.className}`}>
                        {driverLevel.label} driver
                      </span>
                    </div>
                  </div>

                  <div className="customer-driver-detail-grid">
                    <div>
                      <span>Phone</span>
                      <strong>{displayValue(driver?.phone)}</strong>
                    </div>
                    <div>
                      <span>Vehicle</span>
                      <strong>{carText}</strong>
                    </div>
                    <div>
                      <span>Plate</span>
                      <strong>{displayValue(driver?.vehicle_registration)}</strong>
                    </div>
                    <div>
                      <span>Status</span>
                      <strong>{tracking?.driverFresh ? "Online now" : "Updates pending"}</strong>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="rounded-2xl bg-slate-50 p-3">
                      <div className="text-xs text-slate-500">Completed trips</div>
                      <div className="mt-1 text-sm font-black text-slate-900">
                        {Number(driver?.completed_trips_count ?? 0)}
                      </div>
                    </div>

                    <div className="rounded-2xl bg-slate-50 p-3">
                      <div className="text-xs text-slate-500">Driver rating</div>
                      <div className="mt-1 text-sm font-black text-slate-900">
                        {driverRatingLabel(driver)}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {tracking && canShowDriverDetails && (
                <div className="mt-4 rounded-2xl bg-slate-50 p-3 text-sm font-semibold text-slate-700">
                  Driver location updates automatically while your trip is active.
                </div>
              )}

              {canShowDriverDetails && driver?.phone && (
                <a href={`tel:${driver.phone}`} className="moovu-btn moovu-btn-primary mt-4 w-full">
                  Call driver
                </a>
              )}

            </section>

            <section className="moovu-card p-5">
              <div className="text-sm font-black uppercase tracking-[0.14em] text-slate-500">Next step</div>
              <div className="mt-4 grid gap-3">
                {startOtpAvailable && (
                  <button
                    type="button"
                    className="moovu-btn moovu-btn-primary w-full"
                    onClick={() => setActiveOtpModal("start")}
                  >
                    View Start OTP
                  </button>
                )}

                {trip.status === "ongoing" && !endOtpReady && !trip.end_otp_verified && (
                  <div className="rounded-2xl bg-amber-50 p-3 text-sm font-semibold text-amber-800">
                    End OTP unlocks in {endOtpCountdown || "a moment"}.
                  </div>
                )}

                {endOtpAvailable && (
                  <button
                    type="button"
                    className="moovu-btn moovu-btn-primary w-full"
                    onClick={() => setActiveOtpModal("end")}
                  >
                    View End OTP
                  </button>
                )}

                {trip.status === "completed" && (
                  <button
                    type="button"
                    onClick={() => router.push("/")}
                    className="moovu-btn moovu-btn-primary w-full"
                  >
                    Done
                  </button>
                )}
              </div>
            </section>
          </aside>
        </div>

        <div className="mt-4 hidden">
          <section className="customer-route-summary-card">
            <div>
              <div className="moovu-section-title">Route summary</div>
              <h2 className="mt-2 text-2xl font-black text-slate-950">Pickup to destination</h2>
            </div>
            <div className="customer-route-summary-list">
              <div>
                <span className="pickup" />
                <div>
                  <strong>Pickup</strong>
                  <p>{displayValue(trip.pickup_address)}</p>
                </div>
              </div>
              {tripStops.map((stop, index) => (
                <div key={`${stop.address}-${index}-summary`}>
                  <span className="stop">{index + 1}</span>
                  <div>
                    <strong>Stop {index + 1}</strong>
                    <p>{displayValue(stop.address)}</p>
                  </div>
                </div>
              ))}
              <div>
                <span className="dropoff" />
                <div>
                  <strong>Destination</strong>
                  <p>{displayValue(trip.dropoff_address)}</p>
                </div>
              </div>
            </div>
          </section>

          <section className="moovu-card mt-4 p-5">
              <div className="text-sm font-medium text-slate-500">Trip controls</div>

              {canAddStop && (
                <div className="mt-4 rounded-2xl border border-blue-100 bg-blue-50 p-4">
                  <div className="text-sm font-black text-blue-900">
                    Need to add a stop?
                  </div>
                  <p className="mt-2 text-sm font-semibold leading-6 text-blue-800">
                    You can add up to 2 stops. Extra route cost is discounted by 40%, then the total is finalized after the end OTP.
                  </p>
                  <button
                    type="button"
                    className="moovu-btn moovu-btn-primary mt-3"
                    onClick={() => setAddStopOpen(true)}
                  >
                    Add stop
                  </button>
                </div>
              )}

              {trip.status === "cancelled" ? (
                <div className="mt-4 rounded-2xl bg-red-50 p-4">
                <div className="text-sm font-semibold text-red-700">Trip cancelled</div>
                <div className="mt-2 text-sm text-red-700">
                  Reason: {trip.cancel_reason ?? "--"}
                </div>
                {Number(trip.cancellation_fee_amount ?? 0) > 0 && (
                  <div className="mt-2 text-sm font-medium text-red-700">
                    Cancellation fee: {money(trip.cancellation_fee_amount)}
                  </div>
                )}
                <RefundRequestCard tripId={trip.id} />
              </div>
            ) : trip.status === "completed" ? (
              <div className="mt-4 rounded-2xl bg-emerald-50 p-4 text-sm text-emerald-700">
                Completed trips cannot be cancelled.
              </div>
            ) : trip.status === "ongoing" ? (
              <div className="mt-4 rounded-2xl bg-amber-50 p-4 text-sm text-amber-700">
                Once a trip has started, use the support section for any issue instead of cancelling here.
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                <div className="rounded-2xl bg-slate-50 p-4">
                  <label className="mb-2 block text-sm font-medium text-slate-700">
                    Select cancellation reason
                  </label>
                  <select
                    className="moovu-input"
                    value={cancelReason}
                    onChange={(e) =>
                      setCancelReason(e.target.value as (typeof CANCEL_REASONS)[number])
                    }
                  >
                    <option value="" disabled>Choose a reason</option>
{CANCEL_REASONS.map((reason) => (
                      <option key={reason} value={reason}>
                        {reason}
                      </option>
                    ))}
                  </select>
                  {cancelReason === "Other" && (
                    <textarea
                      className="moovu-input mt-3 min-h-24 resize-y"
                      value={cancelReasonDetails}
                      maxLength={240}
                      onChange={(event) => setCancelReasonDetails(event.target.value)}
                      placeholder="Briefly tell us why you are cancelling"
                      aria-label="Other cancellation reason"
                    />
                  )}
                </div>

                <button
                  disabled={!canCancel || cancelBusy || !cancellationReasonValid}
                  onClick={cancelTrip}
                  className="moovu-btn bg-red-600 text-white disabled:opacity-60"
                >
                  {cancelBusy ? "Checking..." : legacyCancelReviewed ? "Confirm cancellation" : authoritativeCancelQuote
                    ? `Confirm cancellation — ${authoritativeCancelQuote.terms.fee_cents > 0
                      ? `R${(authoritativeCancelQuote.terms.fee_cents / 100).toFixed(2)}` : "free"}`
                    : "Review cancellation terms"}
                </button>

                <div className="rounded-2xl bg-slate-50 p-4 text-sm text-slate-700">
                  {authoritativeCancelQuote
                    ? `Authoritative quote expires ${new Date(authoritativeCancelQuote.expires_at).toLocaleTimeString()}. Changes require fresh confirmation.`
                    : "Review current server terms before you confirm cancellation."}
                </div>
              </div>
            )}

            {rating ? (
              <div className="mt-5 rounded-2xl bg-slate-100 p-4 text-slate-900">
                <div className="text-sm text-slate-500">Your rating</div>
                <div className="mt-1 text-2xl font-semibold">{rating.rating} / 5</div>
                {rating.comment && (
                  <div className="mt-2 text-sm text-slate-700">{rating.comment}</div>
                )}
              </div>
            ) : trip.status === "completed" ? (
              <div className="mt-5 rounded-2xl bg-slate-100 p-4 text-sm font-semibold text-slate-700">
                Rating feature coming soon. You can still use the Rate driver button if ratings are enabled for this trip.
              </div>
            ) : null}
          </section>
        </div>
      </div>

      {["arrived", "ongoing"].includes(trip.status) && (
        <button
          type="button"
          className="customer-floating-otp min-h-11 rounded-full border border-blue-200 bg-white px-4 text-xs font-black text-blue-700 shadow-lg"
          onClick={() => {
            if (startOtpAvailable) setActiveOtpModal("start");
            else if (endOtpAvailable) setActiveOtpModal("end");
            else setActiveDetailModal("otp");
          }}
        >
          Show codes
        </button>
      )}

    </main>
  );
}
