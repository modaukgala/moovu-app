"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { supabaseClient } from "@/lib/supabase/client";

type Alert = { id: string; trip_id: string | null; reporter_role: string; message: string; status: string; admin_note: string | null; created_at: string; resolved_at: string | null };

async function headers(): Promise<Record<string, string>> {
  const { data: { session } } = await supabaseClient.auth.getSession();
  return { Authorization: `Bearer ${session?.access_token ?? ""}`, "Content-Type": "application/json" };
}

export default function AdminSafetyPage() {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/sos", { cache: "no-store", headers: await headers() }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (!json?.ok) { setError(json?.error ?? "Could not load SOS alerts."); return; }
    setError(null); setAlerts(json.alerts);
  }, []);

  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 15000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [load]);

  async function update(id: string, status: "in_review" | "resolved") {
    await fetch("/api/admin/sos", { method: "POST", headers: await headers(), body: JSON.stringify({ id, status, note: notes[id] }) }).catch(() => null);
    void load();
  }

  const linkify = (text: string) => text.split(/(https:\/\/maps\.google\.com\/\?q=[-\d.,]+)/).map((part, i) =>
    part.startsWith("https://maps.google.com") ? <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="font-semibold text-[#1f74c9] underline">Open live location on map</a> : <span key={i}>{part}</span>);
  const phones = (text: string) => Array.from(new Set(text.match(/0\d{9}|\+27\d{9}/g) ?? []));

  return (
    <main className="ad-page">
      <header className="mb-4">
        <h1 className="text-2xl font-semibold">Safety (SOS)</h1>
        <p className="text-sm text-slate-600">SOS alerts from riders and drivers. Open alerts are shown first. This page refreshes every 15 seconds.</p>
      </header>
      {error && <div className="ad-card text-red-700">{error}</div>}
      {alerts.length === 0 && !error && <div className="ad-card">No SOS alerts in the last 30 days.</div>}
      <div className="grid gap-3">
        {alerts.map((a) => (
          <article key={a.id} className="ad-card" style={a.status !== "resolved" ? { border: "2px solid #dc2626" } : undefined}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong>{a.status === "resolved" ? "Handled" : a.status === "in_review" ? "Being handled" : "🚨 OPEN SOS"} · {a.reporter_role}</strong>
              <span className="text-sm text-slate-500">{new Date(a.created_at).toLocaleString("en-ZA")}</span>
            </div>
            <div className="mt-2 whitespace-pre-line text-sm">{linkify(a.message)}</div>
            {a.admin_note && <div className="mt-2 text-sm text-slate-600">Note: {a.admin_note}</div>}
            <div className="mt-3 flex flex-wrap gap-2">
              {phones(a.message).map((p) => <a key={p} className="ad-btn" href={`tel:${p}`}>Call {p}</a>)}
              <a className="ad-btn" href="tel:10111">Call police 10111</a>
              {a.trip_id && <Link className="ad-btn" href={`/admin/trips/${a.trip_id}`}>Open trip</Link>}
            </div>
            {a.status !== "resolved" && (
              <div className="mt-3 grid gap-2">
                <input className="moovu-input" placeholder="What did you do? (e.g. called rider, police sent)" value={notes[a.id] ?? ""}
                  onChange={(e) => setNotes((n) => ({ ...n, [a.id]: e.target.value }))} />
                <div className="flex gap-2">
                  {a.status === "open" && <button type="button" className="ad-btn" onClick={() => update(a.id, "in_review")}>I&apos;m handling it</button>}
                  <button type="button" className="ad-btn is-primary" onClick={() => update(a.id, "resolved")}>Mark handled</button>
                </div>
              </div>
            )}
          </article>
        ))}
      </div>
    </main>
  );
}
