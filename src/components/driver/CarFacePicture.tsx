"use client";

import { useEffect, useState } from "react";
import { supabaseClient } from "@/lib/supabase/client";
import CarIcon from "@/components/vehicles/CarIcon";
import { carLook } from "@/lib/vehicles/carLook";

type Pictures = { photoUrl: string | null; carUrl: string | null };
let cached: Pictures | null = null;
let pending: Promise<Pictures | null> | null = null;

/** The signed-in driver's own selfie and car picture (fetched once per app session). */
function loadPictures(): Promise<Pictures | null> {
  if (cached) return Promise.resolve(cached);
  if (!pending) {
    pending = (async () => {
      const token = (await supabaseClient.auth.getSession()).data.session?.access_token;
      if (!token) return null;
      const json = await fetch("/api/driver/selfie?profile=1", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json()).catch(() => null);
      if (!json?.ok) return null;
      cached = { photoUrl: json.photoUrl ?? null, carUrl: json.carUrl ?? null };
      return cached;
    })().finally(() => { pending = null; });
  }
  return pending;
}

/** Same look as the customer trip screen: car picture with the driver's round face over it. */
export default function CarFacePicture(props: {
  make?: string | null; model?: string | null; color?: string | null;
  initials: string; verified?: boolean; className?: string;
}) {
  const [pics, setPics] = useState<Pictures | null>(cached);
  useEffect(() => {
    let live = true;
    void loadPictures().then((p) => { if (live && p) setPics(p); });
    return () => { live = false; };
  }, []);
  const look = carLook({ make: props.make, model: props.model, color: props.color });
  const carName = `${look.colour} ${look.name}`.trim() || "Your car";
  return (
    <div className={`ctl-hero-pic ${props.className ?? ""}`}>
      {pics?.carUrl
        // eslint-disable-next-line @next/next/no-img-element
        ? <img src={pics.carUrl} alt={carName} className="ctl-hero-car" />
        : <CarIcon shape={look.shape} paint={look.paint} className="ctl-hero-car is-drawn" title={carName} />}
      <div className="ctl-hero-face">
        {pics?.photoUrl
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={pics.photoUrl} alt="Your profile photo" />
          : <span>{props.initials}</span>}
      </div>
      {props.verified ? (
        <svg className="ctl-hero-badge" viewBox="0 0 24 24" aria-label="Verified MOOVU driver" role="img">
          <path d="M12 1.8l2.3 1.7 2.8-.3 1.1 2.6 2.6 1.1-.3 2.8 1.7 2.3-1.7 2.3.3 2.8-2.6 1.1-1.1 2.6-2.8-.3L12 22.2l-2.3-1.7-2.8.3-1.1-2.6-2.6-1.1.3-2.8L1.8 12l1.7-2.3-.3-2.8 2.6-1.1 1.1-2.6 2.8.3z" fill="#1f74c9" />
          <path d="M7.8 12.2l2.8 2.8 5.6-5.8" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : null}
    </div>
  );
}
