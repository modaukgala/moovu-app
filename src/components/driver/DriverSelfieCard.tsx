"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera } from "lucide-react";
import { Capacitor } from "@capacitor/core";
import { supabaseClient } from "@/lib/supabase/client";

type State = "loading" | "none" | "pending" | "approved" | "rejected";

async function token() {
  const { data: { session } } = await supabaseClient.auth.getSession();
  return session?.access_token ?? "";
}

/** Front-camera selfie on phones; file picker with front camera hint on web. */
async function takeSelfie(): Promise<File | null> {
  if (!Capacitor.isNativePlatform()) return null;
  const { Camera: Cam, CameraResultType, CameraSource, CameraDirection } = await import("@capacitor/camera");
  const photo = await Cam.getPhoto({ resultType: CameraResultType.Uri, source: CameraSource.Camera, direction: CameraDirection.Front,
    quality: 85, width: 1200, height: 1200, correctOrientation: true, saveToGallery: false });
  if (!photo.webPath) return null;
  const blob = await (await fetch(photo.webPath)).blob();
  return new File([blob], "selfie.jpg", { type: blob.type || "image/jpeg" });
}

/** Shrink to max 1200 px JPEG so uploads stay small. */
async function shrink(file: File): Promise<File> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const n = new Image(); n.onload = () => ok(n); n.onerror = bad; n.src = url; });
    const scale = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale);
    c.getContext("2d")?.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.85));
    return blob ? new File([blob], "selfie.jpg", { type: "image/jpeg" }) : file;
  } catch { return file; } finally { URL.revokeObjectURL(url); }
}

/**
 * Face selfie for riders to see. Shows when the driver has none or it was rejected,
 * a small "waiting for approval" note while pending, and nothing once approved
 * (unless `alwaysShow`, used in onboarding).
 */
export default function DriverSelfieCard({ alwaysShow = false, onStateChange }: { alwaysShow?: boolean; onStateChange?: (state: State) => void }) {
  const [state, setState] = useState<State>("loading");
  const [reason, setReason] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const update = useCallback((next: State) => { setState(next); onStateChange?.(next); }, [onStateChange]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const res = await fetch("/api/driver/selfie", { cache: "no-store", headers: { Authorization: `Bearer ${await token()}` } }).catch(() => null);
      const json = await res?.json().catch(() => null);
      if (!alive || !json?.ok) return;
      setReason(json.reason ?? null); update(json.state);
    })();
    return () => { alive = false; };
  }, [update]);

  async function send(file: File | null | undefined) {
    if (!file) return;
    setBusy(true); setMsg(null);
    const body = new FormData(); body.append("file", await shrink(file));
    const res = await fetch("/api/driver/selfie", { method: "POST", headers: { Authorization: `Bearer ${await token()}` }, body }).catch(() => null);
    const json = await res?.json().catch(() => null);
    setBusy(false);
    if (!json?.ok) { setMsg(json?.error ?? "Upload failed. Try again."); return; }
    setReason(null); update("pending");
  }

  async function start() {
    try {
      const native = await takeSelfie();
      if (native) return void send(native);
    } catch { /* cancelled or unavailable: fall back to the picker */ }
    input.current?.click();
  }

  if (state === "loading") return null;
  if (state === "approved" && !alwaysShow) return null;

  return (
    <section className="dp-photo-prompt" aria-label="Your face selfie">
      <div className="dp-photo-icon"><Camera aria-hidden="true" size={22} /></div>
      <div className="min-w-0 flex-1">
        <strong>
          {state === "approved" ? "Selfie approved" : state === "pending" ? "Selfie sent, waiting for MOOVU to check it" : state === "rejected" ? "Please retake your selfie" : "Take a face selfie"}
        </strong>
        <p>
          {state === "approved" ? "Riders see this photo so they know who's picking them up."
            : state === "pending" ? "MOOVU checks it against your ID. Riders see it once it's approved."
            : state === "rejected" ? (reason ? `Reason: ${reason}` : "It couldn't be approved. Take a new, clear photo of your face.")
            : "Riders see your face so they know who's picking them up. The law requires it. Look straight at the camera, good light, no sunglasses or hat."}
        </p>
        {msg && <p className="dp-photo-error">{msg}</p>}
      </div>
      {state !== "pending" && (
        <button type="button" className="dp-photo-btn" disabled={busy} onClick={() => void start()}>
          {busy ? "Uploading…" : state === "approved" ? "Retake" : state === "rejected" ? "Retake" : "Take selfie"}
        </button>
      )}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" capture="user" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void send(f); }} />
    </section>
  );
}
