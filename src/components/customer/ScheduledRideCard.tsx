"use client";

import { useState } from "react";
import { CalendarClock } from "lucide-react";
import { supabaseClient } from "@/lib/supabase/client";
import { canCustomerCancel, cancelDeadline, SCHEDULE_CANCEL_REFUND_PERCENT } from "@/lib/scheduled/policy";

const fmt = (d: Date, withDay = true) => d.toLocaleString("en-ZA", {
  ...(withDay ? { weekday: "long", day: "numeric", month: "short" } : {}), hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg",
});

/** Rider view of a booked (not yet started) scheduled ride, with cancel until 30 min before. */
export default function ScheduledRideCard({ tripId, scheduledFor, driverReserved, onCancelled }: {
  tripId: string; scheduledFor: string; driverReserved: boolean; onCancelled: () => void;
}) {
  const when = new Date(scheduledFor);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const cancellable = canCustomerCancel(when);

  async function cancel() {
    setBusy(true); setMsg(null);
    const { data: { session } } = await supabaseClient.auth.getSession();
    const res = await fetch("/api/customer/scheduled-cancel", {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token ?? ""}` },
      body: JSON.stringify({ tripId }),
    }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setBusy(false);
    if (!json?.ok) { setMsg(json?.error ?? "Could not cancel. Try again."); return; }
    setMsg(json.refundCents != null
      ? `Ride cancelled. A refund of R${(json.refundCents / 100).toFixed(2)} (${SCHEDULE_CANCEL_REFUND_PERCENT}%) has been requested. MOOVU will process it and let you know.`
      : "Ride cancelled. Contact MOOVU on WhatsApp about your refund.");
    onCancelled();
  }

  return (
    <div className="sch-card">
      <div className="sch-head"><CalendarClock aria-hidden="true" size={22} /><div>
        <div className="ctl-title">Pickup {fmt(when)}</div>
        <p className="ctl-sub">{driverReserved ? "A driver has reserved your ride. We'll tell you when they're on the way." : "Paid. We'll match you with a driver before pickup and let you know."}</p>
      </div></div>
      {msg && <p className="sch-msg" role="status">{msg}</p>}
      {cancellable ? (
        confirming ? (
          <div className="sch-confirm">
            <p>Cancel this ride? You&apos;ll get {SCHEDULE_CANCEL_REFUND_PERCENT}% back once MOOVU processes your refund (10% covers payment fees).</p>
            <div className="ctl-actions">
              <button type="button" className="ctl-btn" onClick={() => setConfirming(false)} disabled={busy}>Keep ride</button>
              <button type="button" className="ctl-btn sch-danger" onClick={() => void cancel()} disabled={busy}>{busy ? "Cancelling…" : "Yes, cancel"}</button>
            </div>
          </div>
        ) : (
          <button type="button" className="sch-cancel" onClick={() => setConfirming(true)}>
            Cancel ride (until {fmt(cancelDeadline(when), false)})
          </button>
        )
      ) : (
        <p className="ctl-sub">It&apos;s less than 30 minutes to pickup, so this ride can no longer be cancelled.</p>
      )}
    </div>
  );
}
