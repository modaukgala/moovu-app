"use client";

import { useEffect, useRef, useState } from "react";
import { supabaseClient } from "@/lib/supabase/client";
import CarIcon from "@/components/vehicles/CarIcon";
import { carLook } from "@/lib/vehicles/carLook";
import { BadgeDollarSign, CarFront, FileCheck2, Headphones, History, LogOut, Settings, ShieldCheck, WalletCards, X } from "lucide-react";
import DriverOnboardingEntry from "@/components/driver/DriverOnboardingEntry";
import type { Driver } from "./types";

export default function DriverDrawer({ open, driver, levelLabel, completedTrips, onClose, onNavigate, onLogout }: { open: boolean; driver: Driver | null; levelLabel: string; completedTrips: number; onClose: () => void; onNavigate: (path: string) => void; onLogout: () => void }) {
  const drawerRef = useRef<HTMLElement | null>(null);
  const touchStartXRef = useRef<number | null>(null);
  const [pictures, setPictures] = useState<{ photoUrl: string | null; carUrl: string | null } | null>(null);

  // Photo and car picture: fetched once, the first time the menu opens.
  useEffect(() => {
    if (!open || pictures) return;
    let cancelled = false;
    void (async () => {
      const token = (await supabaseClient.auth.getSession()).data.session?.access_token;
      if (!token) return;
      const json = await fetch("/api/driver/selfie?profile=1", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } })
        .then((r) => r.json()).catch(() => null);
      if (!cancelled && json?.ok) setPictures({ photoUrl: json.photoUrl ?? null, carUrl: json.carUrl ?? null });
    })();
    return () => { cancelled = true; };
  }, [open, pictures]);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const drawer = drawerRef.current;
    const focusable = drawer?.querySelectorAll<HTMLElement>("button, a, [tabindex]:not([tabindex='-1'])");
    focusable?.[0]?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab" || !focusable?.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = "";
      previousFocus?.focus();
    };
  }, [onClose, open]);

  if (!open || !driver) return null;
  const navigate = (path: string) => { onClose(); onNavigate(path); };
  const name = [driver.first_name, driver.last_name].filter(Boolean).join(" ") || "MOOVU Driver";
  const carName = [driver.vehicle_color, driver.vehicle_make, driver.vehicle_model].filter(Boolean).join(" ");
  const look = carLook({ make: driver.vehicle_make, model: driver.vehicle_model, color: driver.vehicle_color });
  const verified = ["approved", "verified", "active"].includes(String(driver.verification_status ?? driver.status ?? "").toLowerCase());
  return (
    <div className="driver-drawer-backdrop" onClick={onClose}>
      <aside
        ref={drawerRef}
        className="driver-drawer"
        aria-label="Driver control centre"
        aria-modal="true"
        role="dialog"
        onClick={(event) => event.stopPropagation()}
        onTouchStart={(event) => { touchStartXRef.current = event.touches[0]?.clientX ?? null; }}
        onTouchEnd={(event) => {
          const start = touchStartXRef.current;
          const end = event.changedTouches[0]?.clientX;
          if (start != null && end != null && start - end > 70) onClose();
          touchStartXRef.current = null;
        }}
      >
        <div className="driver-drawer-top">
          <button type="button" onClick={onClose} aria-label="Close driver menu"><X aria-hidden="true" /></button>
        </div>
        <section className="driver-drawer-card">
          <div className="driver-drawer-who">
            <div className="driver-drawer-photo">
              {pictures?.photoUrl
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={pictures.photoUrl} alt="Your profile photo" />
                : <span>{(driver.first_name?.[0] ?? "M").toUpperCase()}{(driver.last_name?.[0] ?? "D").toUpperCase()}</span>}
            </div>
            <div className="min-w-0">
              <h2>
                <span className="truncate">{name}</span>
                {verified && <ShieldCheck className="h-[18px] w-[18px] flex-none text-[#1f74c9]" aria-label="Verified MOOVU Driver" />}
              </h2>
              <p>{levelLabel} driver · {completedTrips.toLocaleString()} trips</p>
              {driver.phone && <p>{driver.phone}</p>}
            </div>
          </div>
          {carName && (
            <div className="driver-drawer-car">
              <div className="driver-drawer-car-pic">
                {pictures?.carUrl
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={pictures.carUrl} alt={carName} />
                  : <CarIcon shape={look.shape} paint={look.paint} className="h-9 w-14" title={carName} />}
              </div>
              <div className="min-w-0">
                <strong>{carName}</strong>
                <p>{[driver.vehicle_year, driver.vehicle_registration].filter(Boolean).join(" · ")}</p>
              </div>
            </div>
          )}
        </section>
        <DriverOnboardingEntry onNavigate={navigate} />
        <div className="driver-drawer-links">
          <button type="button" onClick={() => navigate("/driver/earnings")}><WalletCards aria-hidden="true" />Money</button>
          <button type="button" onClick={() => navigate("/driver/history")}><History aria-hidden="true" />Trip history</button>
          <button type="button" onClick={() => navigate("/driver/trip-offers")}><CarFront aria-hidden="true" />Trip offers</button>
          <button type="button" onClick={() => navigate("/driver/commission-payments")}><BadgeDollarSign aria-hidden="true" />Commission payments</button>
          <button type="button" onClick={() => navigate("/driver/complete-profile")}><FileCheck2 aria-hidden="true" />Documents &amp; vehicle</button>
          <button type="button" onClick={() => navigate("/driver/account")}><Settings aria-hidden="true" />Settings</button>
          <button type="button" onClick={() => navigate("/driver/contact")}><Headphones aria-hidden="true" />Help (WhatsApp)</button>
        </div>
        <footer className="driver-drawer-footer">
          <button type="button" onClick={() => navigate("/driver/privacy-policy")}>Privacy Policy</button>
          <button type="button" onClick={() => navigate("/driver/terms")}>Terms and Conditions</button>
          <button type="button" onClick={() => navigate("/driver/contact")}>Contact support</button>
          <button type="button" className="is-danger" onClick={onLogout}><LogOut aria-hidden="true" />Log out</button>
        </footer>
      </aside>
    </div>
  );
}
