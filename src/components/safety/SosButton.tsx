"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { supabaseClient } from "@/lib/supabase/client";

async function authHeaders(): Promise<Record<string, string>> {
  const { data: { session } } = await supabaseClient.auth.getSession();
  return { Authorization: `Bearer ${session?.access_token ?? ""}`, "Content-Type": "application/json" };
}

function currentPosition(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 4000, maximumAge: 30000 },
    );
  });
}

/**
 * SOS: one tap alerts MOOVU straight away (with live location), then offers
 * emergency calls, sharing the trip, and "I'm safe".
 */
export default function SosButton({ tripId, shareHref, className = "sos-btn", label = "SOS" }: {
  tripId: string; shareHref?: string; className?: string; label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"sending" | "sent" | "failed" | "safe">("sending");

  async function raise() {
    setOpen(true); setState("sending");
    const where = await currentPosition();
    const res = await fetch(`/api/trips/${tripId}/sos`, {
      method: "POST", headers: await authHeaders(), body: JSON.stringify(where ?? {}),
    }).catch(() => null);
    setState(res?.ok ? "sent" : "failed");
  }

  async function imSafe() {
    await fetch(`/api/trips/${tripId}/sos`, { method: "POST", headers: await authHeaders(), body: JSON.stringify({ safe: true }) }).catch(() => null);
    setState("safe");
    window.setTimeout(() => setOpen(false), 1500);
  }

  return (
    <>
      <button type="button" className={className} onClick={() => void raise()} aria-label="SOS emergency">{label}</button>
      {open && typeof document !== "undefined" && createPortal(
        <div className="sos-overlay" role="dialog" aria-modal="true" aria-label="Emergency">
          <div className="sos-sheet">
            <div className="sos-status" role="status">
              {state === "sending" && "Alerting MOOVU…"}
              {state === "sent" && "MOOVU has been alerted with your location."}
              {state === "failed" && "We couldn't reach MOOVU. Call for help below."}
              {state === "safe" && "Thanks. We've told MOOVU you're safe."}
            </div>
            <a className="sos-call is-main" href="tel:10111">Call police · 10111</a>
            <a className="sos-call" href="tel:112">Emergency from any phone · 112</a>
            {shareHref && <a className="sos-call" href={shareHref}>Share my live trip</a>}
            <div className="sos-row">
              <button type="button" className="sos-safe" onClick={() => void imSafe()} disabled={state === "safe"}>I&apos;m safe</button>
              <button type="button" className="sos-close" onClick={() => setOpen(false)}>Close</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
