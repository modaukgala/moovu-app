"use client";

import { useEffect, useState } from "react";
import { Megaphone } from "lucide-react";
import { supabaseClient } from "@/lib/supabase/client";

async function authHeader(): Promise<Record<string, string>> {
  const { data: { session } } = await supabaseClient.auth.getSession();
  return session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};
}

/** "Ride reminders and offers" on/off switch for customers. */
export default function RideRemindersToggle() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await fetch("/api/customer/ride-reminders", { cache: "no-store", headers: await authHeader() }).catch(() => null);
      const json = await res?.json().catch(() => null);
      if (alive && json?.ok) setEnabled(Boolean(json.enabled));
    })();
    return () => { alive = false; };
  }, []);

  async function toggle() {
    if (enabled == null || saving) return;
    const next = !enabled;
    setSaving(true); setEnabled(next);
    const res = await fetch("/api/customer/ride-reminders", {
      method: "POST", headers: { ...(await authHeader()), "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: next }),
    }).catch(() => null);
    const json = await res?.json().catch(() => null);
    if (!json?.ok) setEnabled(!next);
    setSaving(false);
  }

  return (
    <button type="button" className="customer-settings-row" onClick={toggle} disabled={enabled == null || saving}
      role="switch" aria-checked={enabled === true}>
      <span className="customer-settings-icon"><Megaphone aria-hidden="true" /></span>
      <span className="customer-settings-copy" style={{ flex: 1, textAlign: "left" }}>
        <strong>Ride reminders and offers</strong>
        <small>Up to 3 a week, when drivers are online near you</small>
      </span>
      <span aria-hidden="true" style={{ width: 46, height: 28, borderRadius: 999, padding: 3, flex: "none",
        background: enabled ? "#1f74c9" : "#cbd5e1", transition: "background .2s" }}>
        <span style={{ display: "block", width: 22, height: 22, borderRadius: "50%", background: "#fff",
          transform: enabled ? "translateX(18px)" : "none", transition: "transform .2s" }} />
      </span>
    </button>
  );
}
