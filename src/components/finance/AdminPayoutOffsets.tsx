"use client";

import { useEffect, useState } from "react";
import { supabaseClient } from "@/lib/supabase/client";
import { rand } from "@/lib/finance/payoutsV2";

type Trip = { tripId: string; completedAt: string; route: string; customerPaidCents: number; bookingFeeCents: number; commissionCents: number; driverShareCents: number; toCommissionCents: number; payoutDueCents: number };
type Driver = { driverId: string; name: string; phone: string | null; exempt: boolean; cashTrips: number; commissionOwedCents: number; paidSinceCents: number; cardEarningsCents: number; usedCents: number; stillOwesCents: number; payoutDueCents: number; trips: Trip[] };

const when = (v: string) => new Date(v).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Card-trip earnings that went to commission owed instead of a payout. */
export default function AdminPayoutOffsets() {
  const [drivers, setDrivers] = useState<Driver[] | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const token = (await supabaseClient.auth.getSession()).data.session?.access_token ?? "";
      const json = await fetch("/api/admin/payout-offsets", { cache: "no-store", headers: { Authorization: `Bearer ${token}` } }).then(r => r.json()).catch(() => null);
      if (!live) return;
      if (json?.ok) { setDrivers(json.drivers); setFrom(json.from ?? null); } else setError(json?.error ?? "Could not load card earnings.");
    })();
    return () => { live = false; };
  }, []);

  return (
    <section className="moovu-card space-y-4 p-5">
      <div>
        <h2 className="text-xl font-black text-slate-950">Card trips and commission</h2>
        <p className="text-sm text-slate-500">When a driver owes MOOVU commission, their card-trip earnings pay that off first. Only what is left over is paid out. Counts records from the new payout policy only{from ? ` (since ${new Date(from).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" })})` : ""}; older commission is not included.</p>
      </div>
      {error && <p className="text-sm text-red-700">{error}</p>}
      {!drivers && !error && <p className="text-sm text-slate-500">Loading…</p>}
      {drivers?.length === 0 && <p className="text-sm text-slate-500">No unpaid card earnings.</p>}
      {drivers?.map(d => (
        <details key={d.driverId} className="rounded-2xl border border-slate-200 bg-white p-4" open={drivers.length <= 3}>
          <summary className="flex cursor-pointer items-start justify-between gap-3">
            <div>
              <p className="font-black text-slate-950">{d.name}{d.exempt ? <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-600">No payouts (owner account)</span> : null}</p>
              <p className="text-xs text-slate-500">{d.trips.length} card trip{d.trips.length === 1 ? "" : "s"}{d.phone ? ` · ${d.phone}` : ""}</p>
            </div>
            <div className="text-right">
              <p className="text-xs font-bold uppercase text-slate-500">Payout due</p>
              <p className="text-2xl font-black text-[#1f74c9]">{rand(d.payoutDueCents)}</p>
            </div>
          </summary>

          <div className="mt-3 grid gap-1 rounded-xl bg-slate-50 p-3 text-sm">
            <div className="flex justify-between"><span>Commission + booking fees owed ({d.cashTrips} cash trip{d.cashTrips === 1 ? "" : "s"}{d.paidSinceCents ? `, after ${rand(d.paidSinceCents)} paid` : ""})</span><b>{rand(d.commissionOwedCents)}</b></div>
            <div className="flex justify-between"><span>Card-trip earnings used to pay it</span><b>− {rand(d.usedCents)}</b></div>
            <div className="flex justify-between border-t border-slate-200 pt-1"><span>Still owes MOOVU</span><b>{rand(d.stillOwesCents)}</b></div>
            <div className="flex justify-between"><span>Payout due</span><b>{rand(d.payoutDueCents)}</b></div>
          </div>

          <div className="mt-3 space-y-2">
            {d.trips.map(t => (
              <div key={t.tripId} className="rounded-xl border border-slate-200 p-3 text-sm">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-bold text-slate-950">{rand(t.customerPaidCents)} card trip · {when(t.completedAt)}</p>
                    {t.route && <p className="truncate text-xs text-slate-500">{t.route}</p>}
                  </div>
                  <div className="text-right">
                    <p className="text-xs text-slate-500">Payout due</p>
                    <p className="font-black">{rand(t.payoutDueCents)}</p>
                  </div>
                </div>
                <p className="mt-2 text-xs text-slate-600">
                  Customer paid {rand(t.customerPaidCents)}{t.bookingFeeCents ? ` (booking fee ${rand(t.bookingFeeCents)} to MOOVU)` : ""} · commission {rand(t.commissionCents)} · driver&apos;s share {rand(t.driverShareCents)}
                </p>
                {t.toCommissionCents > 0 && (
                  <p className="mt-1 text-xs font-semibold text-slate-800">
                    {rand(t.toCommissionCents)} of the driver&apos;s share paid commission owed{t.payoutDueCents > 0 ? `; ${rand(t.payoutDueCents)} left to pay out.` : ", so nothing is paid out for this trip."}
                  </p>
                )}
              </div>
            ))}
          </div>
        </details>
      ))}
    </section>
  );
}
