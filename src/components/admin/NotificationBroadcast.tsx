"use client";

import { useCallback, useEffect, useState } from "react";
import { supabaseClient } from "@/lib/supabase/client";
import {
  BROADCAST_BODY_MAX, BROADCAST_TITLE_MAX, audienceRoles, templatesFor,
  type BroadcastAudience, type BroadcastRole, type BroadcastTemplate,
} from "@/lib/engagement/broadcastRules";

type Counts = { customers: number; drivers: number };
type Tally = { people: number; delivered: number; failed: number; removed: number };
type Person = { kind: BroadcastRole; id: string; name: string; phone: string | null };
type History = { id: string; role: string; title: string; body: string; sentAt: string; people: number; reached: number; noPhone: number };
type Target = BroadcastAudience | "one-customer" | "one-driver";

async function api(url: string, init?: RequestInit) {
  const { data: { session } } = await supabaseClient.auth.getSession();
  const res = await fetch(url, {
    ...init, cache: "no-store",
    headers: { Authorization: `Bearer ${session?.access_token ?? ""}`, ...(init?.body ? { "Content-Type": "application/json" } : {}) },
  }).catch(() => null);
  return res?.json().catch(() => null) ?? null;
}

const TARGETS: { key: Target; label: string }[] = [
  { key: "customers", label: "All customers" },
  { key: "drivers", label: "All drivers" },
  { key: "both", label: "Customers and drivers" },
  { key: "one-customer", label: "One customer" },
  { key: "one-driver", label: "One driver" },
];

function rolesFor(target: Target): BroadcastRole[] {
  if (target === "one-customer") return ["customer"];
  if (target === "one-driver") return ["driver"];
  return audienceRoles(target);
}

const when = (v: string) => new Date(v).toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg", dateStyle: "medium", timeStyle: "short" });

/** Pick a ready-made message (or write one) and send it to everyone, a whole group, or one person. */
export default function NotificationBroadcast() {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [hourWarning, setHourWarning] = useState<string | null>(null);
  const [target, setTarget] = useState<Target>("customers");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Person[]>([]);
  const [person, setPerson] = useState<Person | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"test" | "send" | null>(null);
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [summary, setSummary] = useState<Record<string, Tally> | null>(null);
  const [history, setHistory] = useState<History[]>([]);

  const loadCounts = useCallback(async () => {
    const json = await api("/api/admin/notifications/broadcast");
    if (json?.ok) { setCounts(json.counts); setHourWarning(json.hourWarning ?? null); }
    else setNote({ tone: "bad", text: json?.error ?? "Couldn't load how many people can be reached." });
  }, []);
  const loadHistory = useCallback(async () => {
    const json = await api("/api/admin/notifications/broadcast?history=1");
    if (json?.ok) setHistory(json.history ?? []);
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => { void loadCounts(); void loadHistory(); }, 0);
    return () => window.clearTimeout(t);
  }, [loadCounts, loadHistory]);

  const single = target === "one-customer" || target === "one-driver";
  useEffect(() => {
    if (!single || q.trim().length < 2) { const t = window.setTimeout(() => setHits([]), 0); return () => window.clearTimeout(t); }
    const t = window.setTimeout(async () => {
      const json = await api(`/api/admin/search?q=${encodeURIComponent(q.trim())}`);
      if (!json?.ok) return;
      const list = target === "one-customer" ? json.customers : json.drivers;
      setHits(list.map((p: { id: string; name: string; phone: string | null }) => ({ kind: target === "one-customer" ? "customer" : "driver", ...p })));
    }, 250);
    return () => window.clearTimeout(t);
  }, [q, single, target]);

  const total = !counts ? 0
    : target === "customers" ? counts.customers
    : target === "drivers" ? counts.drivers
    : target === "both" ? counts.customers + counts.drivers : 1;
  const ready = title.trim().length > 0 && body.trim().length > 0 && title.length <= BROADCAST_TITLE_MAX && body.length <= BROADCAST_BODY_MAX
    && (!single || person !== null);

  function chooseTarget(next: Target) {
    setTarget(next); setConfirming(false); setPerson(null); setQ(""); setHits([]);
    if (templateId && !rolesFor(next).some((r) => templatesFor([r]).some((t) => t.id === templateId))) { setTemplateId(null); setTitle(""); setBody(""); }
  }
  function pickTemplate(t: BroadcastTemplate) {
    setTemplateId(t.id); setTitle(t.title); setBody(t.body); setConfirming(false); setNote(null);
  }

  async function sendTest() {
    setBusy("test"); setNote(null);
    const json = await api("/api/admin/notifications/broadcast", { method: "POST", body: JSON.stringify({ mode: "test", title, body }) });
    setBusy(null);
    setNote(json?.ok ? { tone: json.delivered > 0 ? "ok" : "bad", text: json.explanation } : { tone: "bad", text: json?.error ?? "The test couldn't be sent." });
  }

  async function send() {
    setBusy("send"); setNote(null); setSummary(null);
    const payload = single && person
      ? { mode: "person", kind: person.kind, id: person.id, title, body }
      : { mode: "send", audience: target, title, body, confirmRecipients: total };
    const json = await api("/api/admin/notifications/broadcast", { method: "POST", body: JSON.stringify(payload) });
    setBusy(null); setConfirming(false);
    if (!json?.ok) { setNote({ tone: "bad", text: json?.error ?? "It couldn't be sent." }); void loadCounts(); return; }
    if (json.person) { setNote({ tone: json.delivered > 0 ? "ok" : "bad", text: json.explanation }); return; }
    setSummary(json.summary); setNote({ tone: "ok", text: "Broadcast sent." });
    setTemplateId(null); setTitle(""); setBody("");
    void loadHistory();
  }

  const roles = rolesFor(target);
  const templates = templatesFor(roles);
  const recipientText = single ? (person ? person.name : "one person") : `${total} ${total === 1 ? "person" : "people"} (${TARGETS.find((t) => t.key === target)?.label.toLowerCase()})`;

  return (
    <section className="ad-card space-y-4" aria-label="Notification push">
      <div className="ad-card-head"><h2>Notification push</h2></div>
      <p className="ad-note">Choose who gets it, tap a ready-made message (you can still edit it), then send. Customers who tap it open the booking screen; drivers open their driver screen.</p>

      <div>
        <p className="mb-2 text-sm font-black">1. Who gets it</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Who gets it">
          {TARGETS.map(({ key, label }) => (
            <button key={key} type="button" role="radio" aria-checked={target === key}
              className={`ad-btn ${target === key ? "is-primary" : ""}`} onClick={() => chooseTarget(key)}>
              {label}
              {counts && key === "customers" ? ` · ${counts.customers}` : ""}
              {counts && key === "drivers" ? ` · ${counts.drivers}` : ""}
              {counts && key === "both" ? ` · ${counts.customers + counts.drivers}` : ""}
            </button>
          ))}
          <button type="button" className="ad-btn" onClick={() => void loadCounts()}>Refresh counts</button>
        </div>
        {single && (
          <div className="mt-3 space-y-2">
            {person ? (
              <div className="flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-3 text-sm">
                <b>{person.name}</b>{person.phone ? <span className="text-slate-500">· {person.phone}</span> : null}
                <button type="button" className="ad-btn" onClick={() => { setPerson(null); setConfirming(false); }}>Change</button>
              </div>
            ) : (
              <input type="search" className="w-full rounded-xl border border-slate-200 px-4 py-3" value={q} onChange={(e) => setQ(e.target.value)}
                placeholder={`Find a ${target === "one-customer" ? "customer" : "driver"} by name or phone`} aria-label="Find a person" />
            )}
            {!person && hits.length > 0 && (
              <div className="ad-rows">
                {hits.map((h) => (
                  <button key={h.id} type="button" className="ad-row text-left" onClick={() => { setPerson(h); setHits([]); setQ(""); }}>
                    <span><span className="ad-row-title">{h.name}</span><span className="ad-row-sub block">{h.phone ?? ""}</span></span>
                    <span className="ad-btn">Choose</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div>
        <p className="mb-2 text-sm font-black">2. Pick a message</p>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {templates.map((t) => (
            <button key={t.id} type="button" onClick={() => pickTemplate(t)} aria-pressed={templateId === t.id}
              className={`rounded-xl border p-3 text-left text-sm transition ${templateId === t.id ? "border-[var(--moovu-blue)] bg-blue-50" : "border-slate-200 bg-white hover:border-slate-400"}`}>
              <span className="block text-xs font-black uppercase tracking-wide text-slate-500">{t.role === "driver" ? "Drivers" : "Customers"} · {t.label}</span>
              <span className="mt-1 block font-bold">{t.title}</span>
              <span className="mt-1 block text-slate-600">{t.body}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-3">
        <p className="text-sm font-black">3. Check or edit the text</p>
        <label className="block text-sm font-bold">
          Title <span className="font-normal text-slate-500">({title.length}/{BROADCAST_TITLE_MAX})</span>
          <input className="mt-1 w-full rounded-xl border border-slate-200 px-4 py-3 font-normal" value={title} maxLength={BROADCAST_TITLE_MAX}
            onChange={(e) => { setTitle(e.target.value); setConfirming(false); }} placeholder="Pick a message above or write your own" />
        </label>
        <label className="block text-sm font-bold">
          Message <span className="font-normal text-slate-500">({body.length}/{BROADCAST_BODY_MAX})</span>
          <textarea className="mt-1 w-full rounded-xl border border-slate-200 px-4 py-3 font-normal" rows={3} value={body} maxLength={BROADCAST_BODY_MAX}
            onChange={(e) => { setBody(e.target.value); setConfirming(false); }} placeholder="Keep it short: what's on, until when, and what to do." />
        </label>
      </div>

      {hourWarning && !single && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{hourWarning}</p>}

      <div className="flex flex-wrap gap-2">
        <button type="button" className="ad-btn" disabled={!ready || busy !== null} onClick={() => void sendTest()}>
          {busy === "test" ? "Sending test…" : "Send test to my phone"}
        </button>
        {!confirming && (
          <button type="button" className="ad-btn is-primary" disabled={!ready || busy !== null || (!single && (!counts || total === 0))} onClick={() => setConfirming(true)}>
            Send to {single ? (person ? person.name : "…") : TARGETS.find((t) => t.key === target)?.label.toLowerCase()}…
          </button>
        )}
      </div>

      {confirming && (
        <div className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-950" role="alertdialog" aria-label="Confirm send">
          <p className="font-black">Send this to {recipientText}?</p>
          <p><b>{title}</b><br />{body}</p>
          {!single && <p>This can&apos;t be undone. Another broadcast to the same group is blocked for 10 minutes.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ad-btn is-primary" disabled={busy !== null} onClick={() => void send()}>
              {busy === "send" ? "Sending… keep this page open" : single ? "Yes, send" : `Yes, send to ${total}`}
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

      <div className="border-t border-slate-200 pt-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-black">Broadcasts sent (last 30 days)</p>
          <button type="button" className="ad-btn" onClick={() => void loadHistory()}>Refresh</button>
        </div>
        {history.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">No broadcasts sent yet.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {history.map((h) => (
              <li key={h.id} className="rounded-xl border border-slate-200 p-3 text-sm">
                <div className="flex flex-wrap justify-between gap-2 text-xs font-bold text-slate-500">
                  <span>{h.role === "driver" ? "All drivers" : "All customers"} · {when(h.sentAt)}</span>
                  <span>{h.reached} of {h.people} reached{h.noPhone ? ` · ${h.noPhone} no phone` : ""}</span>
                </div>
                <p className="mt-1 font-bold">{h.title}</p>
                <p className="text-slate-600">{h.body}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
