"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock } from "lucide-react";
import { supabaseClient } from "@/lib/supabase/client";

type Ride = { id: string; scheduledFor: string; pickup: string | null; dropoff: string | null; distanceKm: number | null; fare: number | null; riderFirstName: string | null; mine: boolean; canRelease: boolean };

async function headers(): Promise<Record<string, string>> {
  const { data: { session } } = await supabaseClient.auth.getSession();
  return { Authorization: `Bearer ${session?.access_token ?? ""}`, "Content-Type": "application/json" };
}
const when = (iso: string) => new Date(iso).toLocaleString("en-ZA", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" });

/** Driver home: paid scheduled rides to reserve, and the ones this driver has reserved. */
export default function UpcomingScheduledRides() {
  const [rides, setRides] = useState<Ride[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/driver/scheduled", { cache: "no-store", headers: await headers() }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (json?.ok) setRides(json.rides);
  }, []);
  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [load]);

  async function act(id: string, action: "reserve" | "release") {
    setBusy(id); setMsg(null);
    const res = await fetch("/api/driver/scheduled", { method: "POST", headers: await headers(), body: JSON.stringify({ tripId: id, action }) }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setBusy(null);
    if (!json?.ok) setMsg(json?.error ?? "Something went wrong.");
    else setMsg(action === "reserve" ? "Reserved. You'll get a \"Time to go\" alert 20 minutes before pickup." : "Ride dropped. It's open to other drivers again.");
    void load();
  }

  if (!rides.length) return null;
  return (
    <section className="dp-sched" aria-label="Upcoming scheduled rides">
      <div className="dp-sched-title"><CalendarClock aria-hidden="true" size={18} /> Scheduled rides</div>
      {msg && <p className="dp-sched-msg" role="status">{msg}</p>}
      {rides.map((r) => (
        <div key={r.id} className={`dp-sched-row${r.mine ? " is-mine" : ""}`}>
          <div className="min-w-0 flex-1">
            <div className="dp-sched-when">{when(r.scheduledFor)}{r.mine ? <span className="dp-sched-badge">Reserved by you</span> : null}</div>
            <div className="dp-sched-route">{r.pickup ?? "Pickup"} → {r.dropoff ?? "Drop-off"}</div>
            <div className="dp-sched-meta">{r.riderFirstName ? `${r.riderFirstName} · ` : ""}{r.distanceKm != null ? `${Number(r.distanceKm).toFixed(1)} km · ` : ""}Card · paid{r.fare != null ? ` · R${Number(r.fare).toFixed(0)}` : ""}</div>
          </div>
          {r.mine ? (
            r.canRelease ? <button type="button" className="dp-sched-btn is-ghost" disabled={busy === r.id} onClick={() => void act(r.id, "release")}>Drop</button> : null
          ) : (
            <button type="button" className="dp-sched-btn" disabled={busy === r.id} onClick={() => void act(r.id, "reserve")}>{busy === r.id ? "…" : "Reserve"}</button>
          )}
        </div>
      ))}
    </section>
  );
}
