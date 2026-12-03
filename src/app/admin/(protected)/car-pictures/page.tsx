"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import CarIcon from "@/components/vehicles/CarIcon";
import type { BodyShape } from "@/lib/vehicles/carLook";
import { supabaseClient } from "@/lib/supabase/client";

type Car = { slug: string; name: string; colour: string; shape: BodyShape; paint: string; drivers: number; years: string[]; picture: string | null; standIn?: boolean };

async function token() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  return session?.access_token ?? "";
}

export default function AdminCarPicturesPage() {
  const [cars, setCars] = useState<Car[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const target = useRef<string>("");

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/car-pictures", { cache: "no-store", headers: { Authorization: `Bearer ${await token()}` } }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (!json?.ok) { setError(json?.error ?? "Could not load cars."); return; }
    setError(null); setCars(json.cars);
  }, []);
  useEffect(() => { const t = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(t); }, [load]);

  async function upload(file: File | undefined) {
    const slug = target.current;
    if (!file || !slug) return;
    setBusy(slug);
    const body = new FormData(); body.append("slug", slug); body.append("file", file);
    const res = await fetch("/api/admin/car-pictures", { method: "POST", headers: { Authorization: `Bearer ${await token()}` }, body }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setBusy(null);
    if (!json?.ok) { setError(json?.error ?? "Upload failed."); return; }
    void load();
  }

  async function remove(slug: string) {
    if (!window.confirm("Remove this picture? Riders will see the drawn car instead.")) return;
    setBusy(slug);
    await fetch(`/api/admin/car-pictures?slug=${encodeURIComponent(slug)}`, { method: "DELETE", headers: { Authorization: `Bearer ${await token()}` } }).catch(() => null);
    setBusy(null); void load();
  }

  const missing = cars.filter((c) => !c.picture || c.standIn).length;
  return (
    <main className="ad-page">
      <header className="mb-4">
        <h1 className="text-2xl font-semibold">Car pictures</h1>
        <p className="text-sm text-slate-600">
          Every car on MOOVU, by model and colour. Upload one picture per row and every driver with that car shows it to riders.
          Rows without a picture show a drawn car. {missing > 0 ? <strong>{missing} still need a picture.</strong> : <strong>All cars have a picture.</strong>}
        </p>
        <p className="mt-1 text-xs text-slate-500">Tip: use a picture of the car on a plain white background, facing front-right, like the manufacturer&apos;s website. Only use pictures you&apos;re allowed to use.</p>
      </header>
      {error && <div className="ad-card mb-3 text-red-700">{error}</div>}
      <input ref={picker} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void upload(f); }} />
      <div className="grid gap-2">
        {cars.map((c) => (
          <article key={c.slug} className="ad-card flex flex-wrap items-center gap-3">
            <div style={{ width: 120, height: 60, display: "grid", placeItems: "center", flex: "none" }}>
              {c.picture
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={c.picture} alt={`${c.colour} ${c.name}`} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
                : <CarIcon shape={c.shape} paint={c.paint} title={c.name} className="w-full" />}
            </div>
            <div className="min-w-0 flex-1">
              <strong>{c.name}</strong> <span className="text-slate-600">· {c.colour}</span>
              <div className="text-xs text-slate-500">{c.drivers} driver{c.drivers === 1 ? "" : "s"}{c.years.length ? ` · years ${c.years.join(", ")}` : ""}</div>
            </div>
            <span className="ad-badge">{c.picture ? (c.standIn ? "Using closest car" : "Has picture") : "Needs picture"}</span>
            <button type="button" className="ad-btn is-primary" disabled={busy === c.slug} onClick={() => { target.current = c.slug; picker.current?.click(); }}>
              {busy === c.slug ? "Uploading…" : c.picture ? "Replace" : "Upload picture"}
            </button>
            {c.picture && <button type="button" className="ad-btn" disabled={busy === c.slug} onClick={() => void remove(c.slug)}>Remove</button>}
          </article>
        ))}
      </div>
    </main>
  );
}
