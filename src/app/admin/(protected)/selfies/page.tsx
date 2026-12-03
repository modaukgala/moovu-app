"use client";

import { useCallback, useEffect, useState } from "react";
import { supabaseClient } from "@/lib/supabase/client";

type Item = {
  id: string; driverId: string; selfie: string | null; idImage: string | null;
  state: "pending" | "approved" | "rejected"; reason: string | null; updatedAt: string;
  driver: { first_name?: string | null; last_name?: string | null; phone?: string | null } | null;
};

async function headers(): Promise<Record<string, string>> {
  const { data: { session } } = await supabaseClient.auth.getSession();
  return { Authorization: `Bearer ${session?.access_token ?? ""}`, "Content-Type": "application/json" };
}

const REASONS = ["Face not clear", "Doesn't match the ID photo", "Face covered (sunglasses, hat or mask)", "Not a photo of a person", "Too dark"];

export default function AdminSelfiesPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/selfies", { cache: "no-store", headers: await headers() }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (!json?.ok) { setError(json?.error ?? "Could not load selfies."); return; }
    setError(null); setItems(json.items);
  }, []);
  useEffect(() => { const t = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(t); }, [load]);

  async function decide(id: string, decision: "approve" | "reject") {
    setBusy(id);
    const res = await fetch("/api/admin/selfies", { method: "POST", headers: await headers(), body: JSON.stringify({ id, decision, reason: reasons[id] }) }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setBusy(null);
    if (!json?.ok) { setError(json?.error ?? "Could not save."); return; }
    void load();
  }

  const [missingCount, setMissingCount] = useState<number | null>(null);
  const [reminded, setReminded] = useState<string | null>(null);
  useEffect(() => {
    const t = window.setTimeout(async () => {
      const res = await fetch("/api/admin/selfies/remind", { cache: "no-store", headers: await headers() }).catch(() => null);
      const json = await res?.json().catch(() => null);
      if (json?.ok) setMissingCount(json.count);
    }, 0);
    return () => window.clearTimeout(t);
  }, []);
  async function remindAll() {
    if (!window.confirm(`Send a push to ${missingCount} driver(s) asking them to upload a selfie?`)) return;
    setReminded("Sending…");
    const res = await fetch("/api/admin/selfies/remind", { method: "POST", headers: await headers() }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setReminded(json?.ok ? `Reminder sent to ${json.sent} driver(s).` : "Could not send. Try again.");
  }

  const name = (i: Item) => `${i.driver?.first_name ?? ""} ${i.driver?.last_name ?? ""}`.trim() || "Driver";

  return (
    <main className="ad-page">
      <header className="mb-4">
        <h1 className="text-2xl font-semibold">Driver selfies</h1>
        <p className="text-sm text-slate-600">Check each selfie against the driver&apos;s ID. Riders only see a driver&apos;s photo after you approve it.</p>
      </header>
      {missingCount ? (
        <div className="ad-card mb-3 flex flex-wrap items-center justify-between gap-2">
          <span><strong>{missingCount}</strong> approved driver{missingCount === 1 ? "" : "s"} still need a selfie.</span>
          {reminded ? <span className="text-sm text-slate-600">{reminded}</span> : <button type="button" className="ad-btn is-primary" onClick={() => void remindAll()}>Remind them</button>}
        </div>
      ) : null}
      {error && <div className="ad-card mb-3 text-red-700">{error}</div>}
      {items.length === 0 && !error && <div className="ad-card">No selfies to check.</div>}
      <div className="grid gap-3">
        {items.map((i) => (
          <article key={i.id} className="ad-card" style={i.state === "pending" ? { border: "2px solid #1f74c9" } : undefined}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong>{name(i)} {i.driver?.phone ? <span className="font-normal text-slate-500">· {i.driver.phone}</span> : null}</strong>
              <span className="ad-badge">{i.state === "pending" ? "Needs check" : i.state === "approved" ? "Approved" : `Rejected${i.reason ? `: ${i.reason}` : ""}`}</span>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <figure>
                <figcaption className="mb-1 text-xs font-semibold text-slate-500">Selfie</figcaption>
                {i.selfie ? <img src={i.selfie} alt={`Selfie of ${name(i)}`} className="aspect-square w-full rounded-xl object-cover" /> : <div className="rounded-xl bg-slate-100 p-6 text-sm">No image</div>}
              </figure>
              {i.state === "pending" && (
                <figure>
                  <figcaption className="mb-1 text-xs font-semibold text-slate-500">ID document</figcaption>
                  {i.idImage ? <a href={i.idImage} target="_blank" rel="noopener noreferrer"><img src={i.idImage} alt={`ID of ${name(i)}`} className="aspect-square w-full rounded-xl object-contain bg-slate-50" /></a> : <div className="rounded-xl bg-slate-100 p-6 text-sm">No ID image on file. Check in Driver applications.</div>}
                </figure>
              )}
            </div>
            {i.state === "pending" && (
              <div className="mt-3 grid gap-2">
                <div className="flex flex-wrap gap-2">
                  {REASONS.map((r) => <button key={r} type="button" className="ad-btn" style={reasons[i.id] === r ? { borderColor: "#dc2626", color: "#dc2626" } : undefined} onClick={() => setReasons((x) => ({ ...x, [i.id]: r }))}>{r}</button>)}
                </div>
                <input className="moovu-input" placeholder="Reason if rejecting (the driver sees this)" value={reasons[i.id] ?? ""} onChange={(e) => setReasons((x) => ({ ...x, [i.id]: e.target.value }))} />
                <div className="flex gap-2">
                  <button type="button" className="ad-btn is-primary" disabled={busy === i.id} onClick={() => void decide(i.id, "approve")}>Approve: same person</button>
                  <button type="button" className="ad-btn" disabled={busy === i.id || !(reasons[i.id] ?? "").trim()} onClick={() => void decide(i.id, "reject")}>Reject</button>
                </div>
              </div>
            )}
          </article>
        ))}
      </div>
    </main>
  );
}
