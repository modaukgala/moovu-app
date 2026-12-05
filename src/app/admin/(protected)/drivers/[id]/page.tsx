"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { supabaseClient } from "@/lib/supabase/client";
import CarIcon from "@/components/vehicles/CarIcon";
import { carLook } from "@/lib/vehicles/carLook";

type Overview = {
  driver: {
    id: string; name: string; phone: string | null; email: string | null;
    stage: string; stageLabel: string; removed: boolean; operating: string | null;
    online: boolean; busy: boolean; lastSeen: string | null; joined: string | null; linked: boolean;
    car: { make: string | null; model: string | null; color: string | null; registration: string | null; year: string | null; seats: number | null; pictureUrl: string | null };
    selfie: { state: "none" | "pending" | "approved" | "rejected"; url: string | null };
    rating: { average: number; count: number } | null;
    trips: { completed: number; last30: number; earned30: number };
    payout: string | null;
  };
  application: { id: string; status: string; cycle: number; updatedAt: string; completion: { received: number; total: number } | null; missing: string[] } | null;
  earlierDocuments: { id: string; label: string; status: string; path: string | null; uploadedAt: string | null }[];
};

const APP_STATUS: Record<string, string> = {
  DRAFT: "Still applying", SUBMITTED: "Waiting for your review", UNDER_REVIEW: "Waiting for your review",
  CORRECTION_REQUESTED: "Corrections requested", APPROVED: "Approved", REJECTED: "Rejected",
};
const SELFIE: Record<string, string> = { none: "No selfie yet", pending: "Selfie waiting for review", approved: "Selfie approved", rejected: "Selfie rejected" };

function day(v: string | null | undefined) {
  if (!v) return "–";
  return new Date(v).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });
}
function ago(v: string | null) {
  if (!v) return "never";
  const min = Math.round((Date.now() - new Date(v).getTime()) / 60000);
  if (min < 2) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return day(v);
}
function waLink(phone: string) {
  const d = phone.replace(/\D/g, "");
  return `https://wa.me/${d.startsWith("0") ? `27${d.slice(1)}` : d}`;
}

export default function AdminDriverPage() {
  const params = useParams<{ id: string }>();
  const driverId = String(params?.id ?? "");
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [confirmSuspend, setConfirmSuspend] = useState(false);

  const token = async () => (await supabaseClient.auth.getSession()).data.session?.access_token ?? "";

  const load = useCallback(async () => {
    const res = await fetch(`/api/admin/drivers/${encodeURIComponent(driverId)}/overview`, {
      cache: "no-store", headers: { Authorization: `Bearer ${await token()}` },
    }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (!json?.ok) { setError(json?.error ?? "Could not load this driver."); return; }
    setError(null);
    setData(json as Overview);
  }, [driverId]);

  useEffect(() => { const t = window.setTimeout(() => void load(), 0); return () => window.clearTimeout(t); }, [load]);

  async function post(url: string, body: unknown, done: (json: Record<string, unknown>) => string) {
    setBusy(true); setMsg(null);
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` }, body: JSON.stringify(body) }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setBusy(false);
    if (!json?.ok) { setMsg(json?.error ?? "That didn't work. Please try again."); return false; }
    setMsg(done(json));
    return true;
  }

  async function openDoc(path: string | null) {
    if (!path) return;
    const viewer = window.open("", "_blank");
    const res = await fetch("/api/admin/driver-docs/signed-url", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${await token()}` }, body: JSON.stringify({ path }) }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (json?.ok && json.url && viewer) viewer.location.href = json.url; else { viewer?.close(); setMsg("Could not open this document."); }
  }

  if (error) return <div className="ad-page"><Link href="/admin/drivers" className="ad-note font-bold">← Drivers</Link><section className="ad-card mt-4"><p>{error}</p></section></div>;
  if (!data) return <div className="ad-page"><p className="ad-note">Loading driver…</p></div>;

  const { driver: d, application: app } = data;
  const car = [d.car.color, d.car.make, d.car.model].filter(Boolean).join(" ");
  const suspended = d.operating === "inactive";
  const canRemind = app && ["DRAFT", "CORRECTION_REQUESTED"].includes(app.status);
  const pct = app?.completion && app.completion.total ? Math.round((app.completion.received / app.completion.total) * 100) : 0;

  return (
    <div className="ad-page space-y-4">
      <Link href="/admin/drivers" className="ad-note font-bold">← Drivers</Link>

      {/* Who */}
      <section className="ad-card">
        <div className="flex flex-wrap items-center gap-4">
          <div className="h-20 w-20 shrink-0 overflow-hidden rounded-full bg-slate-100">
            {d.selfie.url
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={d.selfie.url} alt={`${d.name} selfie`} className="h-full w-full object-cover" />
              : <div className="flex h-full w-full items-center justify-center text-2xl font-black text-slate-400">{d.name.slice(0, 1)}</div>}
          </div>
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-black text-slate-950">{d.name}</h1>
            <p className="mt-1 text-sm text-slate-600">
              <span className="font-bold text-[#1f74c9]">{d.removed ? "Removed" : suspended ? "Suspended" : d.stageLabel}</span>
              {" · "}{d.online ? (d.busy ? "On a trip" : "Online now") : `Last seen ${ago(d.lastSeen)}`}
              {d.rating && <> · ★ {d.rating.average} ({d.rating.count})</>}
            </p>
            <p className="mt-1 text-xs text-slate-500">{[d.phone, d.email].filter(Boolean).join(" · ")} · joined {day(d.joined)}{d.linked ? "" : " · no login linked"}</p>
          </div>
          {d.phone && <div className="flex gap-2">
            <a className="ad-btn" href={`tel:${d.phone}`}>Call</a>
            <a className="ad-btn is-primary" href={waLink(d.phone)} target="_blank" rel="noreferrer">WhatsApp</a>
          </div>}
        </div>
      </section>

      {msg && <p role="status" className="rounded-xl bg-blue-50 p-3 text-sm font-semibold text-blue-900">{msg}</p>}

      {/* Application */}
      <section className="ad-card space-y-3">
        <h2 className="text-lg font-bold">Application</h2>
        {app ? <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-bold">{APP_STATUS[app.status] ?? app.status}{app.status === "APPROVED" ? ` · ${day(app.updatedAt)}` : ""}</p>
              {app.completion && app.status !== "APPROVED" && <p className="text-sm text-slate-600">{app.completion.received} of {app.completion.total} required items done · updated {ago(app.updatedAt)}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {canRemind && <button type="button" className="ad-btn" disabled={busy} onClick={() => void post("/api/admin/drivers/remind-application", { driverId: d.id }, j => Number(j.sent) > 0 ? "Reminder sent to the driver's phone." : "This driver has no login to notify. Try WhatsApp.")}>Remind to finish</button>}
              <Link href={`/admin/onboarding?application=${app.id}`} className="ad-btn is-primary">Open application</Link>
            </div>
          </div>
          {app.completion && app.status !== "APPROVED" && <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-[#1f74c9]" style={{ width: `${pct}%` }} /></div>}
          {app.missing.length > 0 && <p className="text-sm text-slate-600"><span className="font-semibold">Still missing:</span> {app.missing.join(", ")}</p>}
        </> : <>
          <p className="text-sm text-slate-600">Joined before the new application process. These are the documents they uploaded then.</p>
          {data.earlierDocuments.length === 0 ? <p className="text-sm text-slate-500">No documents on file.</p> :
            <div className="ad-rows">{data.earlierDocuments.map(doc => (
              <div key={doc.id} className="ad-row">
                <div><div className="ad-row-title">{doc.label}</div><div className="ad-row-sub">{doc.status} · {day(doc.uploadedAt)}</div></div>
                {doc.path && <div className="ad-row-actions"><button type="button" className="ad-btn" onClick={() => void openDoc(doc.path)}>View</button></div>}
              </div>))}
            </div>}
        </>}
      </section>

      {/* Car */}
      <section className="ad-card">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex h-20 w-32 items-center justify-center overflow-hidden rounded-xl bg-slate-50">
            {d.car.pictureUrl
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={d.car.pictureUrl} alt={car || "Car"} className="h-full w-full object-cover" />
              : (() => { const look = carLook({ make: d.car.make, model: d.car.model, color: d.car.color }); return <CarIcon shape={look.shape} paint={look.paint} className="h-16 w-28" title={car} />; })()}
          </div>
          <div className="flex-1">
            <h2 className="text-lg font-bold">{car || "No car details yet"}</h2>
            <p className="text-sm text-slate-600">{[d.car.registration, d.car.year, d.car.seats ? `${d.car.seats} seats` : null].filter(Boolean).join(" · ") || "–"}</p>
          </div>
          <button type="button" className="ad-btn" onClick={() => { setForm({ firstName: d.name.split(" ")[0] ?? "", lastName: d.name.split(" ").slice(1).join(" "), vehicleMake: d.car.make ?? "", vehicleModel: d.car.model ?? "", vehicleColor: d.car.color ?? "", vehicleRegistration: d.car.registration ?? "", vehicleYear: d.car.year ?? "", seatingCapacity: d.car.seats ? String(d.car.seats) : "" }); setEditing(true); }}>Edit details</button>
        </div>
      </section>

      {/* Activity */}
      <section className="ad-stats">
        <div className="ad-stat"><small>Trips completed</small><strong>{d.trips.completed}</strong></div>
        <div className="ad-stat"><small>Trips, last 30 days</small><strong>{d.trips.last30}</strong></div>
        <div className="ad-stat"><small>Earned, last 30 days</small><strong>R{d.trips.earned30}</strong></div>
        <div className="ad-stat"><small>Payout details</small><strong className="text-base">{d.payout ?? "Not added"}</strong></div>
      </section>
      <p className="ad-note">{SELFIE[d.selfie.state]}{d.selfie.state === "pending" && <> · <Link href="/admin/selfies" className="font-bold text-[#1f74c9]">Review selfies</Link></>}</p>

      {/* Actions */}
      <section className="ad-card space-y-3">
        <h2 className="text-lg font-bold">Actions</h2>
        <div className="flex flex-wrap gap-2">
          {!d.removed && (suspended
            ? <button type="button" className="ad-btn is-primary" disabled={busy} onClick={() => void post("/api/admin/drivers/status", { driverId: d.id, status: "active" }, () => "Driver reactivated.").then(ok => { if (ok) void load(); })}>Reactivate</button>
            : <button type="button" className="ad-btn" disabled={busy} onClick={() => setConfirmSuspend(true)}>Suspend</button>)}
          <button type="button" className="ad-btn" disabled={busy} onClick={() => void post("/api/admin/reset-code", { driverId: d.id }, j => j.code ? `Password reset code: ${j.code} — send it to the driver on WhatsApp.` : "Reset code created.")}>Password reset code</button>
          {!d.linked && <Link href="/admin/link-driver" className="ad-btn">Link a login</Link>}
        </div>
      </section>

      {confirmSuspend && <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
        <div className="w-full max-w-sm rounded-2xl bg-white p-5">
          <h2 className="text-lg font-bold">Suspend {d.name}?</h2>
          <p className="mt-2 text-sm text-slate-600">They won&apos;t get trips until you reactivate them. Nothing is deleted.</p>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="ad-btn" onClick={() => setConfirmSuspend(false)}>Cancel</button>
            <button type="button" className="ad-btn is-primary" disabled={busy} onClick={() => void post("/api/admin/drivers/status", { driverId: d.id, status: "inactive" }, () => "Driver suspended.").then(ok => { setConfirmSuspend(false); if (ok) void load(); })}>Suspend</button>
          </div>
        </div>
      </div>}

      {editing && <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
        <div className="max-h-[90dvh] w-full max-w-md overflow-auto rounded-2xl bg-white p-5">
          <h2 className="text-lg font-bold">Edit details</h2>
          <p className="mt-1 text-xs text-slate-500">ID and licence details are changed by the driver through their application.</p>
          <div className="mt-3 grid grid-cols-2 gap-3">
            {([["firstName", "First name"], ["lastName", "Surname"], ["vehicleMake", "Car make"], ["vehicleModel", "Model"], ["vehicleColor", "Colour"], ["vehicleRegistration", "Registration"], ["vehicleYear", "Year"], ["seatingCapacity", "Seats"]] as const).map(([k, label]) => (
              <label key={k} className="text-sm font-semibold">{label}
                <input className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-normal" value={form[k] ?? ""} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} />
              </label>))}
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className="ad-btn" onClick={() => setEditing(false)}>Cancel</button>
            <button type="button" className="ad-btn is-primary" disabled={busy} onClick={() => void post("/api/admin/drivers/edit", { driverId: d.id, ...form }, () => "Details saved.").then(ok => { if (ok) { setEditing(false); void load(); } })}>Save</button>
          </div>
        </div>
      </div>}
    </div>
  );
}
