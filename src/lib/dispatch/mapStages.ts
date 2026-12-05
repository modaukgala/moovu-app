/** Admin dispatch map: trip stage colours, driver-to-pickup distance and "stuck" warnings. Pure. */
export type MapStage = "waiting" | "to_pickup" | "arrived" | "on_trip";

export const STAGE_STYLE: Record<MapStage, { colour: string; label: string }> = {
  waiting: { colour: "#2bb5a0", label: "Looking for a driver" },
  to_pickup: { colour: "#f59e0b", label: "Heading to pickup" },
  arrived: { colour: "#7c3aed", label: "Waiting for customer" },
  on_trip: { colour: "#0f172a", label: "On trip" },
};

export function stageOf(status: string): MapStage {
  if (status === "assigned") return "to_pickup";
  if (status === "arrived") return "arrived";
  if (status === "ongoing") return "on_trip";
  return "waiting";
}

export function straightKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Road estimate from straight-line distance: x1.3 for roads, 30 km/h town average. Free (no Google call). */
export function pickupEstimate(driver: { lat: number; lng: number }, pickup: { lat: number; lng: number }) {
  const km = Math.round(straightKm(driver, pickup) * 1.3 * 10) / 10;
  return { km, minutes: Math.max(1, Math.round((km / 30) * 60)) };
}

export const STALE_GPS_MS = 2 * 60_000;
export const NOT_CLOSER_MS = 3 * 60_000;

/**
 * history: earlier readings for this trip (oldest first). Warn when GPS is old, or when the
 * driver is no closer now than they were 3+ minutes ago (and still more than 300 m away).
 */
export function headingWarning(params: {
  now: number; lastSeenMs: number | null; km: number; history: { at: number; km: number }[];
}): "stale_gps" | "not_closer" | null {
  if (params.lastSeenMs == null || params.now - params.lastSeenMs > STALE_GPS_MS) return "stale_gps";
  if (params.km <= 0.3) return null;
  const old = params.history.find((h) => params.now - h.at >= NOT_CLOSER_MS);
  if (old && params.km >= old.km - 0.1) return "not_closer";
  return null;
}
