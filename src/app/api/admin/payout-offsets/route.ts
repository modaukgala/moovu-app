import { NextResponse } from "next/server";
import { requireAdminUser } from "@/lib/auth/admin";
import { allocateCardEarnings } from "@/lib/finance/payoutOffsets";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** Drivers with unpaid card-trip earnings: how much went to commission owed, and what payout is due, per trip. */
export async function GET(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status, headers: NO_STORE });
  const db = auth.supabaseAdmin;

  const { data: payables, error } = await db.from("online_driver_payables")
    .select("id,trip_id,driver_id,fare_cents,commission_cents,payable_cents,earned_at")
    .eq("state", "EARNED").order("earned_at", { ascending: false }).limit(1000);
  if (error) return NextResponse.json({ ok: false, error: "Could not load card earnings." }, { status: 503, headers: NO_STORE });

  const driverIds = [...new Set((payables ?? []).map((p) => String(p.driver_id)))];
  const tripIds = (payables ?? []).map((p) => String(p.trip_id));
  const [driversRes, tripsRes] = await Promise.all([
    driverIds.length ? db.from("drivers").select("id,first_name,last_name,phone").in("id", driverIds) : Promise.resolve({ data: [] }),
    tripIds.length ? db.from("trips").select("id,completed_at,pickup_address,dropoff_address,fare_amount,phase5_customer_total_cents,phase5_service_fee_cents").in("id", tripIds) : Promise.resolve({ data: [] }),
  ]);
  const driverById = new Map((driversRes.data ?? []).map((d) => [String(d.id), d]));
  const tripById = new Map((tripsRes.data ?? []).map((t) => [String(t.id), t]));

  const drivers = [];
  for (const driverId of driverIds) {
    const { data: pos } = await db.rpc("phase2_driver_finance_position", { p_driver_id: driverId });
    if (!pos) continue;
    const mine = (payables ?? []).filter((p) => String(p.driver_id) === driverId);
    const debt = Number(pos.commission_debt_cents ?? 0);
    const allocated = allocateCardEarnings(mine.map((p) => ({ id: String(p.id), earnedAt: String(p.earned_at), payableCents: Number(p.payable_cents) })), debt);
    const d = driverById.get(driverId);
    drivers.push({
      driverId,
      name: [d?.first_name, d?.last_name].filter(Boolean).join(" ") || "Driver",
      phone: d?.phone ?? null,
      exempt: Boolean(pos.finance_exempt),
      commissionOwedCents: debt,
      cardEarningsCents: Number(pos.card_earnings_cents ?? 0),
      stillOwesCents: Number(pos.net_owed_cents ?? 0),
      payoutDueCents: Number(pos.payout_due_cents ?? 0),
      trips: allocated.reverse().map((a) => {
        const p = mine.find((x) => String(x.id) === a.id)!;
        const t = tripById.get(String(p.trip_id));
        return {
          tripId: String(p.trip_id),
          completedAt: t?.completed_at ?? a.earnedAt,
          route: [t?.pickup_address, t?.dropoff_address].filter(Boolean).join(" → "),
          customerPaidCents: Number(t?.phase5_customer_total_cents ?? Math.round(Number(t?.fare_amount ?? 0) * 100)),
          bookingFeeCents: Number(t?.phase5_service_fee_cents ?? 0),
          commissionCents: Number(p.commission_cents),
          driverShareCents: a.payableCents,
          toCommissionCents: a.toCommissionCents,
          payoutDueCents: a.payoutDueCents,
        };
      }),
    });
  }
  drivers.sort((a, b) => (b.trips[0]?.completedAt ?? "").localeCompare(a.trips[0]?.completedAt ?? ""));
  return NextResponse.json({ ok: true, drivers }, { headers: NO_STORE });
}
