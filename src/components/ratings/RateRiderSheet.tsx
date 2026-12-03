"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { supabaseClient } from "@/lib/supabase/client";

const TAGS = ["Friendly", "On time at pickup", "Respectful", "Clear directions"];
const LOW_TAGS = ["Late to pickup", "Rude", "Left a mess", "Wrong pickup spot", "Felt unsafe"];

/** Driver rates the rider right after a trip. Skippable, never blocks the next trip. */
export default function RateRiderSheet({ tripId, riderName, onDone }: { tripId: string; riderName?: string | null; onDone: () => void }) {
  const [stars, setStars] = useState(0);
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = riderName?.split(" ")[0] || "your rider";

  async function submit() {
    if (!stars) return;
    setBusy(true); setError(null);
    const { data: { session } } = await supabaseClient.auth.getSession();
    const res = await fetch("/api/driver/rate-customer", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session?.access_token ?? ""}` },
      body: JSON.stringify({ tripId, rating: stars, comment: tags.join(", ") }),
    }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setBusy(false);
    if (json?.ok || res?.status === 409) { onDone(); return; }
    setError(json?.error ?? "Could not save. You can skip.");
  }

  const options = stars > 0 && stars <= 3 ? LOW_TAGS : TAGS;
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="rate-overlay" role="dialog" aria-modal="true" aria-label="Rate your rider">
      <div className="rate-sheet">
        <div className="rate-title">How was your trip with {name}?</div>
        <div className="rate-stars" role="radiogroup" aria-label="Stars">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" role="radio" aria-checked={stars === n} aria-label={`${n} star${n > 1 ? "s" : ""}`}
              className={n <= stars ? "is-on" : ""} onClick={() => { setStars(n); setTags([]); }}>★</button>
          ))}
        </div>
        {stars > 0 && (
          <div className="rate-tags">
            {options.map((t) => (
              <button key={t} type="button" className={tags.includes(t) ? "is-on" : ""}
                onClick={() => setTags((x) => x.includes(t) ? x.filter((y) => y !== t) : [...x, t])}>{t}</button>
            ))}
          </div>
        )}
        {error && <div className="rate-error">{error}</div>}
        <div className="rate-actions">
          <button type="button" className="rate-skip" onClick={onDone}>Skip</button>
          <button type="button" className="rate-send" disabled={!stars || busy} onClick={() => void submit()}>{busy ? "Saving…" : "Submit"}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
