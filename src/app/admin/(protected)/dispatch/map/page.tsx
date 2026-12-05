"use client";
import { useReliableRead, useReadLoop } from "@/hooks/useReliableRead";
import { READ_POLICIES, readFailure } from "@/lib/reliability/readPolling";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import CenteredMessageBox from "@/components/ui/CenteredMessageBox";
import {
  carMarkerIcon,
  createOrMoveMarker,
  fitBoundsToPoints,
  makeRouteRenderer,
  stageCarIcon,
  stagePinIcon,
} from "@/lib/maps/liveMapMarkers";
import { headingWarning, pickupEstimate, stageOf, STAGE_STYLE, type MapStage } from "@/lib/dispatch/mapStages";
import { supabaseClient } from "@/lib/supabase/client";
import { usePageVisibility } from "@/hooks/usePageVisibility";

type DriverMarker = {
  id: string;
  name: string;
  phone: string | null;
  online: boolean | null;
  busy: boolean | null;
  status: string | null;
  subscription_status: string | null;
  lat: number;
  lng: number;
  last_seen: string | null;
};

type TripMarker = {
  id: string;
  driver_id: string | null;
  pickup_address: string | null;
  dropoff_address: string | null;
  pickup_lat: number;
  pickup_lng: number;
  dropoff_lat: number | null;
  dropoff_lng: number | null;
  fare_amount: number | null;
  status: string;
  offer_status: string | null;
  created_at: string;
  rider_name?: string | null;
  driver_arrived_at?: string | null;
  driver: {
    id: string;
    name: string;
    phone: string | null;
    online: boolean | null;
    busy: boolean | null;
    subscription_status: string | null;
    lat: number | null;
    lng: number | null;
    last_seen: string | null;
  } | null;
};

type AcceptedRow = {
  trip: TripMarker;
  number: number;
  stage: MapStage;
  driverPos: { lat: number; lng: number } | null;
  estimate: { km: number; minutes: number } | null;
  warning: "stale_gps" | "not_closer" | null;
  lastSeen: string | null;
};

function esc(v: string) {
  return v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

declare global {
  interface Window {
    google: typeof google;
  }
}

export default function DispatchMapPage() {
  const mapRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<google.maps.Map | null>(null);
  const driverMarkersRef = useRef<Map<string, google.maps.Marker>>(new Map());
  const tripMarkersRef = useRef<google.maps.Marker[]>([]);
  const routeRenderersRef = useRef<google.maps.DirectionsRenderer[]>([]);
  const routeSignatureRef = useRef("");
  const infoWindowRef = useRef<google.maps.InfoWindow | null>(null);

  const [drivers, setDrivers] = useState<DriverMarker[]>([]);
  const [trips, setTrips] = useState<TripMarker[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const refreshDebounceRef = useRef<number | null>(null);
  const isPageVisible = usePageVisibility();
  const pickupLinesRef = useRef<google.maps.Polyline[]>([]);
  const focusedRef = useRef(false);
  const historyRef = useRef<Map<string, { at: number; km: number }[]>>(new Map());
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setClock(Date.now()), 30_000); return () => window.clearInterval(t); }, []);

  // Accepted trips get a number shared by the driver's car and the pickup pin (oldest first).
  const accepted = useMemo<AcceptedRow[]>(() => {
    const now = Date.now();
    return trips
      .filter((t) => t.driver_id && ["assigned", "arrived", "ongoing"].includes(t.status))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((trip, i) => {
        const live = drivers.find((d) => d.id === trip.driver_id);
        const lat = live?.lat ?? trip.driver?.lat ?? null;
        const lng = live?.lng ?? trip.driver?.lng ?? null;
        const lastSeen = live?.last_seen ?? trip.driver?.last_seen ?? null;
        const driverPos = lat != null && lng != null && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
        const stage = stageOf(trip.status);
        const estimate = driverPos ? pickupEstimate(driverPos, { lat: trip.pickup_lat, lng: trip.pickup_lng }) : null;
        const history = historyRef.current.get(trip.id) ?? [];
        const warning = stage === "to_pickup"
          ? (estimate ? headingWarning({ now, lastSeenMs: lastSeen ? new Date(lastSeen).getTime() : null, km: estimate.km, history }) : "stale_gps")
          : null;
        return { trip, number: i + 1, stage, driverPos, estimate, warning, lastSeen };
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trips, drivers, clock]);

  useEffect(() => {
    const now = Date.now();
    const keep = new Set<string>();
    for (const r of accepted) {
      if (r.stage !== "to_pickup" || !r.estimate) continue;
      keep.add(r.trip.id);
      const h = historyRef.current.get(r.trip.id) ?? [];
      if (!h.length || now - h[h.length - 1].at >= 20_000) h.push({ at: now, km: r.estimate.km });
      historyRef.current.set(r.trip.id, h.filter((x) => now - x.at <= 10 * 60_000));
    }
    for (const id of historyRef.current.keys()) if (!keep.has(id)) historyRef.current.delete(id);
  }, [accepted]);

  const acceptedRef = useRef<AcceptedRow[]>([]);
  const driversRef = useRef<DriverMarker[]>([]);
  useEffect(() => { acceptedRef.current = accepted; driversRef.current = drivers; }, [accepted, drivers]);

  const getAccessToken = useCallback(async () => {
    const {
      data: { session },
    } = await supabaseClient.auth.getSession();

    return session?.access_token ?? null;
  }, []);

  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const mapRead = useReliableRead(READ_POLICIES.adminMap, "admin-map", realtimeConnected);
  const loadBoardMap = useCallback(() => mapRead.run(async (signal) => {
    const token = await getAccessToken();

    if (!token) {
      setMsg("Missing access token.");
      setDrivers([]);
      setTrips([]);
      return readFailure(401);
    }

    const res = await fetch("/api/admin/dispatch/map", {
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    const json = await res.json();
    signal.throwIfAborted();

    if (!res.ok || !json.ok) {
      setMsg(json.error || "Failed to load map data");
      setDrivers([]);
      setTrips([]);
      return readFailure(res.status);
    }

    setMsg(null);
    setDrivers(json.drivers ?? []);
    setTrips(json.trips ?? []);
  }), [getAccessToken, mapRead]);

  function clearMarkers(arr: google.maps.Marker[]) {
    for (const m of arr) m.setMap(null);
    arr.length = 0;
  }

  function clearRoutes() {
    for (const renderer of routeRenderersRef.current) renderer.setMap(null);
    routeRenderersRef.current.length = 0;
  }

  function renderMarkers() {
    const map = mapInstanceRef.current;
    if (!map || !window.google) return;

    clearMarkers(tripMarkersRef.current);
    for (const line of pickupLinesRef.current) line.setMap(null);
    pickupLinesRef.current.length = 0;

    // Full road routes only for trips in progress; drivers heading to pickup get a free dashed line.
    const ongoing = trips.filter((t) => t.status === "ongoing");
    const routeSignature = JSON.stringify(ongoing.map((t) => [t.id, t.pickup_lat, t.pickup_lng, t.dropoff_lat, t.dropoff_lng]));
    const routeChanged = routeSignatureRef.current !== routeSignature;
    if (routeChanged) {
      clearRoutes();
      routeSignatureRef.current = routeSignature;
    }

    if (!infoWindowRef.current) infoWindowRef.current = new window.google.maps.InfoWindow();
    const routeBoundsPoints: google.maps.LatLngLiteral[] = [];

    const byDriver = new Map(accepted.map((r) => [r.trip.driver_id as string, r]));
    const allDrivers = new Map<string, { id: string; name: string; phone: string | null; lat: number; lng: number; last_seen: string | null; online: boolean | null; busy: boolean | null }>();
    for (const d of drivers) allDrivers.set(d.id, d);
    for (const r of accepted) {
      const d = r.trip.driver;
      if (d && d.lat != null && d.lng != null && !allDrivers.has(d.id)) allDrivers.set(d.id, { ...d, lat: d.lat, lng: d.lng });
    }

    for (const [driverId, marker] of driverMarkersRef.current) {
      if (!allDrivers.has(driverId)) {
        marker.setMap(null);
        driverMarkersRef.current.delete(driverId);
      }
    }

    for (const d of allDrivers.values()) {
      const row = byDriver.get(d.id);
      const existingMarker = driverMarkersRef.current.get(d.id) ?? null;
      const marker = createOrMoveMarker({
        map,
        marker: existingMarker,
        position: { lat: d.lat, lng: d.lng },
        title: row ? `${d.name} · ${STAGE_STYLE[row.stage].label}` : d.name,
        icon: row ? stageCarIcon(STAGE_STYLE[row.stage].colour, row.number) : carMarkerIcon(),
      });
      marker.setZIndex(row ? 20 : 10);
      if (!existingMarker) {
        marker.addListener("click", () => showDriver(d.id, marker));
      }
      driverMarkersRef.current.set(d.id, marker);
    }

    for (const t of trips) {
      const row = accepted.find((r) => r.trip.id === t.id);
      const stage = stageOf(t.status);
      const marker = new window.google.maps.Marker({
        map,
        position: { lat: t.pickup_lat, lng: t.pickup_lng },
        title: `${STAGE_STYLE[stage].label} · ${t.pickup_address ?? "pickup"}`,
        icon: stagePinIcon(STAGE_STYLE[stage].colour, row ? String(row.number) : "P"),
        zIndex: 15,
      });
      marker.addListener("click", () => {
        infoWindowRef.current?.setContent(`
          <div style="min-width:240px">
            <div style="font-weight:700">${row ? `#${row.number} · ` : ""}${esc(STAGE_STYLE[stage].label)}</div>
            <div>Customer: ${esc(t.rider_name ?? "—")}</div>
            <div>Pickup: ${esc(t.pickup_address ?? "—")}</div>
            <div>Dropoff: ${esc(t.dropoff_address ?? "—")}</div>
            <div>Fare: R${t.fare_amount ?? "—"}</div>
            <div>Driver: ${esc(t.driver?.name ?? "Not assigned yet")}</div>
            ${row?.estimate && stage === "to_pickup" ? `<div><b>${row.estimate.km} km · about ${row.estimate.minutes} min</b> to pickup</div>` : ""}
            <div style="margin-top:8px"><a href="/admin/trips/${encodeURIComponent(t.id)}" target="_blank" rel="noreferrer">Open trip</a></div>
          </div>
        `);
        infoWindowRef.current?.open({ map, anchor: marker });
      });
      tripMarkersRef.current.push(marker);

      if (row && (stage === "to_pickup" || stage === "arrived") && row.driverPos) {
        pickupLinesRef.current.push(new window.google.maps.Polyline({
          map,
          path: [row.driverPos, { lat: t.pickup_lat, lng: t.pickup_lng }],
          strokeOpacity: 0,
          icons: [{ icon: { path: "M 0,-1 0,1", strokeOpacity: 1, strokeColor: STAGE_STYLE[stage].colour, strokeWeight: 3, scale: 3 }, offset: "0", repeat: "14px" }],
        }));
      }

      if (routeChanged && stage === "on_trip" && t.dropoff_lat != null && t.dropoff_lng != null) {
        const origin = { lat: Number(t.pickup_lat), lng: Number(t.pickup_lng) };
        const destination = { lat: Number(t.dropoff_lat), lng: Number(t.dropoff_lng) };
        const renderer = makeRouteRenderer(map);
        routeRenderersRef.current.push(renderer);
        routeBoundsPoints.push(origin, destination);
        new window.google.maps.DirectionsService().route(
          { origin, destination, travelMode: window.google.maps.TravelMode.DRIVING },
          (result, status) => { if (status === "OK" && result) renderer.setDirections(result); },
        );
      }
    }

    if (routeBoundsPoints.length > 0 && !focusedRef.current) fitBoundsToPoints(map, routeBoundsPoints);
  }

  function showDriver(driverId: string, marker: google.maps.Marker) {
    const map = mapInstanceRef.current;
    if (!map) return;
    const row = acceptedRef.current.find((r) => r.trip.driver_id === driverId);
    const d = driversRef.current.find((x) => x.id === driverId) ?? row?.trip.driver ?? null;
    if (!d) return;
    infoWindowRef.current?.setContent(`
      <div style="min-width:220px">
        <div style="font-weight:700">${esc(d.name)}</div>
        <div>Phone: ${esc(d.phone ?? "—")}</div>
        ${row ? `<div><b>#${row.number} · ${esc(STAGE_STYLE[row.stage].label)}</b></div><div>Customer: ${esc(row.trip.rider_name ?? "—")}</div>` : `<div>${d.busy ? "Busy" : "Available"}</div>`}
        ${row?.estimate && row.stage === "to_pickup" ? `<div>${row.estimate.km} km · about ${row.estimate.minutes} min to pickup</div>` : ""}
        <div>Last seen: ${d.last_seen ? new Date(d.last_seen).toLocaleTimeString("en-ZA") : "—"}</div>
      </div>
    `);
    infoWindowRef.current?.open({ map, anchor: marker });
  }

  function focusRow(row: AcceptedRow) {
    const map = mapInstanceRef.current;
    if (!map || !window.google) return;
    focusedRef.current = true;
    const pickup = { lat: row.trip.pickup_lat, lng: row.trip.pickup_lng };
    if (row.driverPos) fitBoundsToPoints(map, [row.driverPos, pickup]);
    else { map.panTo(pickup); map.setZoom(15); }
    const marker = row.trip.driver_id ? driverMarkersRef.current.get(row.trip.driver_id) : null;
    if (marker && row.trip.driver_id) showDriver(row.trip.driver_id, marker);
  }

  useEffect(() => {
    let cancelled = false;

    async function boot() {
      await loadBoardMap();

      if (cancelled) return;

      if (!window.google) {
        const script = document.createElement("script");
        script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(
          process.env.NEXT_PUBLIC_GOOGLE_MAPS_BROWSER_API_KEY
            || process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
            || ""
        )}`;
        script.async = true;
        script.defer = true;

        script.onload = () => {
          if (cancelled || !mapRef.current) return;

          mapInstanceRef.current = new window.google.maps.Map(mapRef.current, {
            center: { lat: -25.12, lng: 29.05 },
            zoom: 11,
            mapTypeControl: true,
            streetViewControl: false,
            fullscreenControl: true,
          });

          setLoaded(true);
        };

        document.body.appendChild(script);
      } else {
        if (!mapRef.current) return;

        mapInstanceRef.current = new window.google.maps.Map(mapRef.current, {
          center: { lat: -25.12, lng: 29.05 },
          zoom: 11,
          mapTypeControl: true,
          streetViewControl: false,
          fullscreenControl: true,
        });

        setLoaded(true);
      }
    }

    boot();

    return () => {
      cancelled = true;
    };
  }, [loadBoardMap]);

  useEffect(() => {
    if (!loaded) return;
    renderMarkers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, drivers, trips, accepted]);

  useReadLoop(mapRead, loadBoardMap, true, false);

  useEffect(() => {
    const channel = supabaseClient
      .channel("admin-dispatch-map-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "drivers" }, () => {
        if (!isPageVisible || refreshDebounceRef.current != null) return;
        refreshDebounceRef.current = window.setTimeout(() => {
          refreshDebounceRef.current = null;
          void loadBoardMap();
        }, 1200);
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "trips" }, () => {
        if (!isPageVisible || refreshDebounceRef.current != null) return;
        refreshDebounceRef.current = window.setTimeout(() => {
          refreshDebounceRef.current = null;
          void loadBoardMap();
        }, 1200);
      })
      .subscribe((status) => setRealtimeConnected(status === "SUBSCRIBED"));

    return () => {
      if (refreshDebounceRef.current != null) {
        window.clearTimeout(refreshDebounceRef.current);
        refreshDebounceRef.current = null;
      }
      void supabaseClient.removeChannel(channel);
    };
  }, [isPageVisible, loadBoardMap]);

  const stats = useMemo(() => {
    const onlineDrivers = drivers.length;
    const busyDrivers = drivers.filter((d) => d.busy).length;
    const activeTrips = trips.length;
    const offeredTrips = trips.filter((t) => t.status === "offered").length;

    return { onlineDrivers, busyDrivers, activeTrips, offeredTrips };
  }, [drivers, trips]);

  return (
    <main className="moovu-admin-operations-page space-y-5 text-black">
      <section className="moovu-hero-panel p-4 sm:p-5">
        <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <div className="text-xs font-black uppercase tracking-[0.18em] text-white/70">
              Dispatch visibility
            </div>
            <h1 className="mt-3 text-3xl font-black tracking-tight text-white sm:text-5xl">
              Live driver map
            </h1>
            <p className="mt-3 max-w-2xl text-sm leading-6 text-white/74">
              Each accepted trip has a number: the driver&apos;s car and the pickup pin share it, with a dashed line between them.
            </p>
          </div>

          <button className="moovu-btn bg-white text-slate-950" onClick={() => void loadBoardMap()}>
            Refresh map
          </button>
        </div>
      </section>

      {msg && <CenteredMessageBox message={msg} onClose={() => setMsg(null)} />}

      <section className="grid gap-4 md:grid-cols-4">
        <div className="moovu-stat-card">
          <div className="moovu-stat-label">Online drivers</div>
          <div className="moovu-stat-value">{stats.onlineDrivers}</div>
        </div>

        <div className="moovu-stat-card moovu-stat-card-primary">
          <div className="moovu-stat-label">Busy drivers</div>
          <div className="moovu-stat-value">{stats.busyDrivers}</div>
        </div>

        <div className="moovu-stat-card">
          <div className="moovu-stat-label">Active trips</div>
          <div className="moovu-stat-value">{stats.activeTrips}</div>
        </div>

        <div className="moovu-stat-card">
          <div className="moovu-stat-label">Offered trips</div>
          <div className="moovu-stat-value">{stats.offeredTrips}</div>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div className="overflow-hidden rounded-[34px] border border-[var(--moovu-border)] bg-white p-3 shadow-md">
          <div ref={mapRef} className="h-[70vh] w-full rounded-[28px] bg-slate-100" />
          <div className="flex flex-wrap gap-3 px-2 pt-3 text-xs font-semibold text-slate-600">
            <span className="flex items-center gap-1"><i className="inline-block h-3 w-3 rounded-full" style={{ background: "#1f74c9" }} />Available</span>
            {(Object.keys(STAGE_STYLE) as MapStage[]).map((k) => (
              <span key={k} className="flex items-center gap-1"><i className="inline-block h-3 w-3 rounded-full" style={{ background: STAGE_STYLE[k].colour }} />{STAGE_STYLE[k].label}</span>
            ))}
          </div>
        </div>

        <aside className="rounded-[28px] border border-[var(--moovu-border)] bg-white p-4 shadow-md">
          <h2 className="text-lg font-black">On their way</h2>
          <p className="text-xs text-slate-500">Accepted trips, closest to pickup first. Tap one to zoom in.</p>
          <div className="mt-3 max-h-[64vh] space-y-2 overflow-auto">
            {accepted.length === 0 && <p className="text-sm text-slate-500">No accepted trips right now.</p>}
            {[...accepted].sort((a, b) => {
              const order = { to_pickup: 0, arrived: 1, on_trip: 2, waiting: 3 } as const;
              return order[a.stage] - order[b.stage] || (a.estimate?.km ?? 999) - (b.estimate?.km ?? 999);
            }).map((r) => (
              <button
                key={r.trip.id}
                type="button"
                onClick={() => focusRow(r)}
                className={`w-full rounded-2xl border p-3 text-left ${r.warning ? "border-red-300 bg-red-50" : "border-slate-200 bg-white"}`}
              >
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full text-xs font-black text-white" style={{ background: STAGE_STYLE[r.stage].colour }}>{r.number}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-bold">{r.trip.driver?.name ?? "Driver"}</div>
                    <div className="truncate text-xs text-slate-500">{STAGE_STYLE[r.stage].label} · {r.trip.rider_name ?? "Customer"}</div>
                  </div>
                  {r.stage === "to_pickup" && r.estimate && (
                    <div className="text-right text-xs font-bold text-slate-800">{r.estimate.km} km<br /><span className="font-semibold text-slate-500">~{r.estimate.minutes} min</span></div>
                  )}
                </div>
                {r.warning && (
                  <div className="mt-2 text-xs font-bold text-red-700">
                    {r.warning === "stale_gps" ? "GPS not updating, phone the driver" : "Not getting closer for 3+ min, check in"}
                  </div>
                )}
              </button>
            ))}
          </div>
        </aside>
      </section>
    </main>
  );
}
