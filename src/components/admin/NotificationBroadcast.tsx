"use client";

import { useCallback, useEffect, useState } from "react";
import { supabaseClient } from "@/lib/supabase/client";
import { BROADCAST_BODY_MAX, BROADCAST_TITLE_MAX, type BroadcastAudience } from "@/lib/engagement/broadcastRules";

type Counts = { customers: number; drivers: number };
type Tally = { people: number; delivered: number; failed: number; removed: number };

async function api(url: string, init?: RequestInit) {
  const { data: { session } } = await supabaseClient.auth.getSession();
  const res = await fetch(url, {
    ...init, cache: "no-store",
    headers: { Authorization: `Bearer ${session?.access_token ?? ""}`, ...(init?.body ? { "Content-Type": "application/json" } : {}) },
  }).catch(() => null);
  return res?.json().catch(() => null) ?? null;
}

const AUDIENCE_LABEL: Record<BroadcastAudience, string> = { customers: "All customers", drivers: "All drivers", both: "Customers and drivers" };

/** Send one notification to every customer, every driver, or both. Test on your own phone first. */
export default function NotificationBroadcast() {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [hourWarning, setHourWarning] = useState<string | null>(null);
  const [audience, setAudience] = useState<BroadcastAudience>("customers");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"test" | "send" | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [summary, setSummary] = useState<Record<string, Tally> | null>(null);

  const loadCounts = useCallback(async () => {
    const json = await api("/api/admin/notifications/broadcast");
    if (json?.ok) { setCounts(json.counts); setHourWarning(json.hourWarning ?? null); }
    else setNote({ tone: "bad", text: json?.error ?? "Couldn't load how many people can be reached." });
  }, []);

  useEffect(() => { const t = window.setTimeout(() => void loadCounts(), 0); return () => window.clearTimeout(t); }, [loadCounts]);

  const total = counts ? (audience === "customers" ? counts.customers : audience === "drivers" ? counts.drivers : counts.customers + counts.drivers) : 0;
  const ready = title.trim().length > 0 && body.trim().length > 0 && title.length <= BROADCAST_TITLE_MAX && body.length <= BROADCAST_BODY_MAX;

  async function sendTest() {
    setBusy("test"); setNote(null);
    const json = await api("/api/admin/notifications/broadcast", { method: "POST", body: JSON.stringify({ mode: "test", title, body }) });
    setBusy(null);
    setNote(json?.ok ? { tone: json.delivered > 0 ? "ok" : "bad", text: json.explanation } : { tone: "bad", text: json?.error ?? "The test couldn't be sent." });
  }

  async function sendAll() {
    setBusy("send"); setNote(null); setSummary(null);
    const json = await api("/api/admin/notifications/broadcast", {
      method: "POST", body: JSON.stringify({ mode: "send", audience, title, body, confirmRecipients: total }),
    });
    setBusy(null); setConfirming(false);
    if (json?.ok) { setSummary(json.summary); setNote({ tone: "ok", text: "Broadcast sent." }); setTitle(""); setBody(""); }
    else { setNote({ tone: "bad", text: json?.error ?? "The broadcast couldn't be sent." }); void loadCounts(); }
  }

  return (
    <section className="ad-card space-y-3" aria-label="Send a notification to everyone">
      <div className="ad-card-head"><h2>Send to everyone</h2></div>
      <p className="ad-note">One notification to every customer, every driver, or both. Customers who tap it open the booking screen; drivers open their driver screen. Send a test to your own phone first.</p>

      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Who gets it">
        {(Object.keys(AUDIENCE_LABEL) as BroadcastAudience[]).map((a) => (
          <button key={a} type="button" role="radio" aria-checked={audience === a}
            className={`ad-btn ${audience === a ? "is-primary" : ""}`} onClick={() => { setAudience(a); setConfirming(false); }}>
            {AUDIENCE_LABEL[a]}
            {counts ? ` · ${a === "customers" ? counts.customers : a === "drivers" ? counts.drivers : counts.customers + counts.drivers}` : ""}
          </button>
        ))}
        <button type="button" className="ad-btn" onClick={() => void loadCounts()}>Refresh counts</button>
      </div>

      <label className="block text-sm font-bold">
        Title <span className="font-normal text-slate-500">({title.length}/{BROADCAST_TITLE_MAX})</span>
        <input className="mt-1 w-full rounded-xl border border-slate-200 px-4 py-3 font-normal" value={title} maxLength={BROADCAST_TITLE_MAX}
          onChange={(e) => { setTitle(e.target.value); setConfirming(false); }} placeholder="e.g. 🎄 Festive rides in Siyabuswa" />
      </label>
      <label className="block text-sm font-bold">
        Message <span className="font-normal text-slate-500">({body.length}/{BROADCAST_BODY_MAX})</span>
        <textarea className="mt-1 w-full rounded-xl border border-slate-200 px-4 py-3 font-normal" rows={3} value={body} maxLength={BROADCAST_BODY_MAX}
          onChange={(e) => { setBody(e.target.value); setConfirming(false); }} placeholder="Keep it short: what's on offer, until when, and what to do." />
      </label>

      {hourWarning && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{hourWarning}</p>}

      <div className="flex flex-wrap gap-2">
        <button type="button" className="ad-btn" disabled={!ready || busy !== null} onClick={() => void sendTest()}>
          {busy === "test" ? "Sending test…" : "Send test to my phone"}
        </button>
        {!confirming ? (
          <button type="button" className="ad-btn is-primary" disabled={!ready || busy !== null || !counts || total === 0} onClick={() => setConfirming(true)}>
            Send to {AUDIENCE_LABEL[audience].toLowerCase()}…
          </button>
        ) : null}
      </div>

      {confirming && (
        <div className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-950" role="alertdialog" aria-label="Confirm broadcast">
          <p className="font-black">Send this to {total} {total === 1 ? "person" : "people"} ({AUDIENCE_LABEL[audience].toLowerCase()})?</p>
          <p><b>{title}</b><br />{body}</p>
          <p>This can&apos;t be undone. Another broadcast to the same group is blocked for 10 minutes.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ad-btn is-primary" disabled={busy !== null} onClick={() => void sendAll()}>
              {busy === "send" ? "Sending… keep this page open" : `Yes, send to ${total}`}
            </button>
            <button type="button" className="ad-btn" disabled={busy !== null} onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}

      {note && <p role="status" className={`rounded-xl p-3 text-sm ${note.tone === "ok" ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-900"}`}>{note.text}</p>}
      {summary && (
        <ul className="space-y-1 rounded-xl bg-slate-50 p-3 text-sm">
          {Object.entries(summary).map(([role, t]) => (
            <li key={role}>
              <b>{role === "driver" ? "Drivers" : "Customers"}:</b> {t.people} people, reached {t.delivered} phone{t.delivered === 1 ? "" : "s"}
              {t.failed ? `, ${t.failed} failed` : ""}{t.removed ? ` (${t.removed} old phone registrations cleaned up)` : ""}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
