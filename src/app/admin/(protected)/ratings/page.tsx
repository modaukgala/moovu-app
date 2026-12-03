"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { supabaseClient } from "@/lib/supabase/client";

type Person = { id: string; name: string; phone: string | null; average: number; count: number; low: number; flagged: boolean };
type Low = { rating: number; comment: string | null; at: string; tripId: string; about: string; name: string };
type Data = { drivers: Person[]; customers: Person[]; recentLow: Low[]; totals: { driverRatings: number; riderRatings: number } };

export default function AdminRatingsPage() {
  const [data, setData] = useState<Data | null>(null);
  const [tab, setTab] = useState<"drivers" | "customers" | "low">("drivers");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data: { session } } = await supabaseClient.auth.getSession();
    const res = await fetch("/api/admin/ratings", { cache: "no-store", headers: { Authorization: `Bearer ${session?.access_token ?? ""}` } }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (!json?.ok) { setError(json?.error ?? "Could not load ratings."); return; }
    setError(null); setData(json);
  }, []);
  useEffect(() => { const t = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(t); }, [load]);

  const list = tab === "drivers" ? data?.drivers : data?.customers;
  return (
    <main className="ad-page">
      <header className="mb-4">
        <h1 className="text-2xl font-semibold">Ratings</h1>
        <p className="text-sm text-slate-600">Riders rate drivers and drivers rate riders after each trip. People with 3+ ratings averaging under 4.0 are flagged first.</p>
      </header>
      {error && <div className="ad-card mb-3 text-red-700">{error}</div>}
      {data && (
        <div className="ad-stats mb-3">
          <div className="ad-card"><span className="text-xs text-slate-500">Ratings of drivers</span><strong className="block text-xl">{data.totals.driverRatings}</strong></div>
          <div className="ad-card"><span className="text-xs text-slate-500">Ratings of riders</span><strong className="block text-xl">{data.totals.riderRatings}</strong></div>
          <div className="ad-card"><span className="text-xs text-slate-500">Flagged</span><strong className="block text-xl">{[...data.drivers, ...data.customers].filter((p) => p.flagged).length}</strong></div>
        </div>
      )}
      <div className="ad-tabs mb-3">
        {(["drivers", "customers", "low"] as const).map((t) => (
          <button key={t} type="button" className={tab === t ? "is-active" : ""} onClick={() => setTab(t)}>
            {t === "drivers" ? "Drivers" : t === "customers" ? "Riders" : "Recent 1–2 star ratings"}
          </button>
        ))}
      </div>
      {tab !== "low" ? (
        <div className="grid gap-2">
          {(list ?? []).length === 0 && <div className="ad-card">No ratings yet.</div>}
          {(list ?? []).map((p) => (
            <article key={p.id} className="ad-card flex flex-wrap items-center gap-3" style={p.flagged ? { border: "2px solid #dc2626" } : undefined}>
              <div className="min-w-0 flex-1"><strong>{p.name}</strong>{p.phone ? <span className="text-slate-500"> · {p.phone}</span> : null}
                <div className="text-xs text-slate-500">{p.count} rating{p.count === 1 ? "" : "s"}{p.low ? ` · ${p.low} low` : ""}</div></div>
              <span className="text-lg font-semibold" style={{ color: p.average < 4 ? "#b91c1c" : "#b45309" }}>★ {p.average.toFixed(1)}</span>
              {p.flagged && <span className="ad-badge">Follow up</span>}
            </article>
          ))}
        </div>
      ) : (
        <div className="grid gap-2">
          {(data?.recentLow ?? []).length === 0 && <div className="ad-card">No low ratings.</div>}
          {(data?.recentLow ?? []).map((r, i) => (
            <article key={i} className="ad-card">
              <div className="flex flex-wrap justify-between gap-2"><strong>{"★".repeat(r.rating)} {r.about === "customer" ? "Rider" : "Driver"}: {r.name}</strong>
                <span className="text-sm text-slate-500">{new Date(r.at).toLocaleString("en-ZA")}</span></div>
              {r.comment && <p className="mt-1 text-sm">{r.comment}</p>}
              <Link className="ad-btn mt-2 inline-flex" href={`/admin/trips/${r.tripId}`}>Open trip</Link>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
