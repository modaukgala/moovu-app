"use client";

import { useEffect, useRef, useState } from "react";
import { Camera } from "lucide-react";
import { supabaseClient } from "@/lib/supabase/client";
import { uploadDriverDocumentFromClient } from "@/lib/driver-document-upload-client";

type Doc = { document_type?: string | null; doc_type?: string | null };

/** Asks approved drivers without a profile photo to add one (riders must see who's picking them up). */
export default function DriverPhotoPrompt({ driverId }: { driverId: string }) {
  const [needed, setNeeded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const { data: { session } } = await supabaseClient.auth.getSession();
      if (!session?.access_token) return;
      const res = await fetch("/api/driver/documents", { cache: "no-store", headers: { Authorization: `Bearer ${session.access_token}` } }).catch(() => null);
      const json = await res?.json().catch(() => null);
      if (!alive || !json?.ok) return;
      const has = (json.documents as Doc[] ?? []).some((d) => (d.document_type ?? d.doc_type) === "profile_photo");
      setNeeded(!has);
    })();
    return () => { alive = false; };
  }, [driverId]);

  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy(true); setMsg(null);
    const result = await uploadDriverDocumentFromClient({
      endpoint: "/api/driver/documents/upload", file, documentType: "profile_photo", driverId,
      sessionExpiredMessage: "Please sign in again, then add your photo.",
    });
    setBusy(false);
    if (!result.ok) { setMsg(result.error ?? "Upload failed. Try again."); return; }
    setNeeded(false);
  }

  if (!needed) return null;
  return (
    <section className="dp-photo-prompt" role="region" aria-label="Add your profile photo">
      <div className="dp-photo-icon"><Camera aria-hidden="true" size={22} /></div>
      <div className="min-w-0 flex-1">
        <strong>Add your profile photo</strong>
        <p>Riders see your photo so they know who&apos;s picking them up. The law requires it. Use a clear photo of your face.</p>
        {msg && <p className="dp-photo-error">{msg}</p>}
      </div>
      <button type="button" className="dp-photo-btn" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? "Uploading…" : "Add photo"}
      </button>
      <input ref={input} type="file" accept="image/*" capture="user" hidden onChange={(e) => void upload(e.target.files?.[0])} />
    </section>
  );
}
