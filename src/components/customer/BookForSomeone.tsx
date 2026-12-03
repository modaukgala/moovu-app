"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { UserRound } from "lucide-react";

export type Passenger = { name: string; phone: string };

const validPhone = (v: string) => /^(\+?27|0)[6-8]\d{8}$/.test(v.replace(/[\s-]/g, ""));

/** Small link under the Book button; opens a sheet to enter who is riding. */
export default function BookForSomeone({ passenger, onChange }: { passenger: Passenger | null; onChange: (p: Passenger | null) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(passenger?.name ?? "");
  const [phone, setPhone] = useState(passenger?.phone ?? "");
  const ok = name.trim().length >= 2 && validPhone(phone);

  return (
    <>
      <div className="bfs-row">
        {passenger ? (
          <>
            <button type="button" className="bfs-link is-set" onClick={() => setOpen(true)}>
              <UserRound aria-hidden="true" size={15} /> For {passenger.name.split(" ")[0]} · {passenger.phone}
            </button>
            <button type="button" className="bfs-clear" onClick={() => onChange(null)} aria-label="Book for me instead">Book for me</button>
          </>
        ) : (
          <button type="button" className="bfs-link" onClick={() => setOpen(true)}>
            <UserRound aria-hidden="true" size={15} /> Book for someone else
          </button>
        )}
      </div>
      {open && typeof document !== "undefined" && createPortal(
        <div className="rate-overlay" role="dialog" aria-modal="true" aria-label="Who is riding?">
          <div className="rate-sheet">
            <div className="rate-title">Who&apos;s riding?</div>
            <p className="bfs-note">The driver will see and call this person. You pay, get the receipt, and can follow the trip.</p>
            <input className="moovu-input" placeholder="Passenger's name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
            <input className="moovu-input" placeholder="Passenger's phone, e.g. 072 123 4567" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" />
            {!ok && phone.length > 6 && !validPhone(phone) ? <p className="rate-error">Enter a valid South African number.</p> : null}
            <div className="rate-actions">
              <button type="button" className="rate-skip" onClick={() => setOpen(false)}>Cancel</button>
              <button type="button" className="rate-send" disabled={!ok} onClick={() => { onChange({ name: name.trim(), phone: phone.replace(/[\s-]/g, "") }); setOpen(false); }}>Use this passenger</button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
