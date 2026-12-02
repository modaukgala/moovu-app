import { NextResponse } from "next/server";
import { getTripChatAccess } from "@/lib/trip-chat";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { notifyAdmins } from "@/lib/push-notify";

const NO_STORE = { "Cache-Control": "private, no-store" };
const mapLink = (lat?: number | null, lng?: number | null) =>
  lat != null && lng != null ? `https://maps.google.com/?q=${lat},${lng}` : "no live location";

/**
 * SOS from a rider or driver on a trip. Saves a safety report (category "sos"),
 * logs it on the trip and alerts every MOOVU admin straight away.
 * POST { lat?, lng? } raises; POST { safe: true } marks "I'm safe".
 */
export async function POST(req: Request, { params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = await params;
  const auth = await getTripChatAccess(req, tripId);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status, headers: NO_STORE });
  const role = auth.access.role;
  const body = (await req.json().catch(() => null)) as { lat?: number; lng?: number; safe?: boolean } | null;
  const lat = Number.isFinite(Number(body?.lat)) ? Number(body?.lat) : null;
  const lng = Number.isFinite(Number(body?.lng)) ? Number(body?.lng) : null;

  const { data: trip } = await supabaseAdmin.from("trips")
    .select("id,status,customer_id,driver_id,rider_name,rider_phone,pickup_address,dropoff_address")
    .eq("id", tripId).maybeSingle();
  if (!trip) return NextResponse.json({ ok: false, error: "Trip not found." }, { status: 404, headers: NO_STORE });
  const { data: driver } = trip.driver_id
    ? await supabaseAdmin.from("drivers").select("first_name,last_name,phone,vehicle_registration,lat,lng").eq("id", trip.driver_id).maybeSingle()
    : { data: null };

  const who = role === "driver" ? `Driver ${driver?.first_name ?? ""}`.trim() : `Rider ${trip.rider_name ?? ""}`.trim();

  if (body?.safe) {
    await supabaseAdmin.from("support_reports").update({ status: "resolved", admin_note: `${who} tapped "I'm safe".`, resolved_at: new Date().toISOString() })
      .eq("trip_id", tripId).eq("category", "sos").neq("status", "resolved");
    await supabaseAdmin.from("trip_events").insert({ trip_id: tripId, event_type: "sos_safe", message: `${who} marked themselves safe.` });
    await notifyAdmins("SOS update: marked safe", `${who} on trip ${tripId.slice(0, 8)} says they are safe. Still check in.`, "/admin/safety").catch(() => null);
    return NextResponse.json({ ok: true, safe: true }, { headers: NO_STORE });
  }

  // Don't flood: one open SOS per person per trip in 30 seconds.
  const since = new Date(Date.now() - 30_000).toISOString();
  const { data: recent } = await supabaseAdmin.from("support_reports").select("id")
    .eq("trip_id", tripId).eq("category", "sos").eq("reporter_role", role).gte("created_at", since).limit(1);

  const where = mapLink(lat ?? (role === "driver" ? driver?.lat : null), lng ?? (role === "driver" ? driver?.lng : null));
  const message = [
    `SOS raised by ${who} (${role}).`,
    `Location: ${where}`,
    `Trip status: ${trip.status}. From: ${trip.pickup_address ?? "-"} To: ${trip.dropoff_address ?? "-"}`,
    `Rider: ${trip.rider_name ?? "-"} ${trip.rider_phone ?? ""}`,
    `Driver: ${driver ? `${driver.first_name ?? ""} ${driver.last_name ?? ""} ${driver.phone ?? ""} · ${driver.vehicle_registration ?? ""}` : "-"}`,
  ].join("\n");

  if (!recent?.length) {
    const { error } = await supabaseAdmin.from("support_reports").insert({
      trip_id: tripId, reporter_role: role, reporter_id: auth.access.userId ?? null,
      customer_id: trip.customer_id, driver_id: trip.driver_id, category: "sos", message, status: "open",
    });
    if (error) console.error("[sos] save failed", { tripId, code: error.code });
    await supabaseAdmin.from("trip_events").insert({ trip_id: tripId, event_type: "sos", message: `SOS raised by ${who}. ${where}` });
  }

  // Always alert, even if saving failed.
  await notifyAdmins(`🚨 SOS — ${who}`, `Trip ${tripId.slice(0, 8)} · ${where}. Open MOOVU admin now.`, "/admin/safety").catch(() => null);
  console.warn("[sos] raised", { tripId, role });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
