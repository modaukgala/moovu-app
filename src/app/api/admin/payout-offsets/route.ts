import { NextResponse } from "next/server";
import { requireAdminUser } from "@/lib/auth/admin";
import { allocateCardEarnings } from "@/lib/finance/payoutOffsets";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** Drivers with unpaid card-trip earnings: how much went to commission owed, and what payout is due, per trip. */
export async function GET(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status, headers: NO_STORE });
  const db = auth.supabaseAdmin;

  // New payout policy only: records from the switch-on time (moovu_payout_v2_from).
  const { data: fromValue } = await db.rpc("moovu_payout_v2_from");
  const from = typeof fromValue === "string" ? fromValue : null;
  if (!from) return NextResponse.json({ ok: true, from: null, drivers: [] }, { headers: NO_STORE });

  // Card earnings not yet paid out: same rule as payout requests (succeeded payment, not requested or paid).
  const { data: payables, error } = await db.from("online_driver_payables")
    .select("id,trip_id,driver_id,fare_cents,commission_cents,payable_cents,earned_at,payment_attempt_id")
    .in("state", ["EARNED", "PAYABLE"]).gte("earned_at", from).order("earned_at", { ascending: false }).limit(1000);
  if (error) return NextResponse.json({ ok: false, error: "Could not load card earnings." }, { status: 503, headers: NO_STORE });
  const ids = (payables ?? []).map((p) => String(p.id));
  const attemptIds = (payables ?? []).map((p) => String(p.payment_attempt_id));
  const [attemptsRes, itemsRes, requestsRes] = await Promise.all([
    attemptIds.length ? db.from("online_payment_attempts").select("id,state").in("id", attemptIds) : Promise.resolve({ data: [] }),
    ids.length ? db.from("online_payout_items").select("payable_id").in("payable_id", ids) : Promise.resolve({ data: [] }),
    db.from("driver_payout_requests").select("payable_ids").in("status", ["REQUESTED", "PAID"]),
  ]);
  const succeeded = new Set((attemptsRes.data ?? []).filter((a) => a.state === "SUCCEEDED").map((a) => String(a.id)));
  const taken = new Set<string>([
    ...(itemsRes.data ?? []).map((i) => String(i.payable_id)),
    ...(requestsRes.data ?? []).flatMap((r) => ((r.payable_ids as string[] | null) ?? []).map(String)),
  ]);
  const open = (payables ?? []).filter((p) => succeeded.has(String(p.payment_attempt_id)) && !taken.has(String(p.id)));

  const driverIds = [...new Set(open.map((p) => String(p.driver_id)))];
  const tripIds = open.map((p) => String(p.trip_id));
  const [driversRes, tripsRes, cashRes, settledRes, exemptRes] = await Promise.all([
    driverIds.length ? db.from("drivers").select("id,first_name,last_name,phone").in("id", driverIds) : Promise.resolve({ data: [] }),
    tripIds.length ? db.from("trips").select("id,completed_at,pickup_address,dropoff_address,fare_amount,phase5_customer_total_cents,phase5_service_fee_cents").in("id", tripIds) : Promise.resolve({ data: [] }),
    // Owed under the new policy: commission + booking fee on cash trips since switch-on.
    driverIds.length ? db.from("trips").select("driver_id,commission_amount,phase5_service_fee_cents")
      .in("driver_id", driverIds).eq("status", "completed").eq("payment_method", "cash").gte("completed_at", from).limit(5000) : Promise.resolve({ data: [] }),
    driverIds.length ? db.from("driver_settlements").select("driver_id,amount_paid").in("driver_id", driverIds).gte("created_at", from).limit(5000) : Promise.resolve({ data: [] }),
    driverIds.length ? db.from("driver_finance_exemptions").select("driver_id").in("driver_id", driverIds) : Promise.resolve({ data: [] }),
  ]);
  const driverById = new Map((driversRes.data ?? []).map((d) => [String(d.id), d]));
  const tripById = new Map((tripsRes.data ?? []).map((t) => [String(t.id), t]));
  const exempt = new Set((exemptRes.data ?? []).map((e) => String(e.driver_id)));
  const cents = (v: unknown) => Math.round(Number(v ?? 0) * 100);

  const drivers = driverIds.map((driverId) => {
    const cash = (cashRes.data ?? []).filter((t) => String(t.driver_id) === driverId);
    const owedCashCents = cash.reduce((s, t) => s + cents(t.commission_amount) + Number(t.phase5_service_fee_cents ?? 0), 0);
    const settledCents = (settledRes.data ?? []).filter((x) => String(x.driver_id) === driverId).reduce((s, x) => s + cents(x.amount_paid), 0);
    const debt = Math.max(0, owedCashCents - settledCents);
    const mine = open.filter((p) => String(p.driver_id) === driverId);
    const allocated = allocateCardEarnings(mine.map((p) => ({ id: String(p.id), earnedAt: String(p.earned_at), payableCents: Number(p.payable_cents) })), debt);
    const cardEarningsCents = allocated.reduce((s, a) => s + a.payableCents, 0);
    const usedCents = allocated.reduce((s, a) => s + a.toCommissionCents, 0);
    const d = driverById.get(driverId);
    return {
      driverId,
      name: [d?.first_name, d?.last_name].filter(Boolean).join(" ") || "Driver",
      phone: d?.phone ?? null,
      exempt: exempt.has(driverId),
      cashTrips: cash.length,
      commissionOwedCents: debt,
      paidSinceCents: settledCents,
      cardEarningsCents,
      usedCents,
      stillOwesCents: debt - usedCents,
      payoutDueCents: cardEarningsCents - usedCents,
      trips: allocated.reverse().map((a) => {
        const p = mine.find((x) => String(x.id) === a.id)!;
        const t = tripById.get(String(p.trip_id));
        return {
          tripId: String(p.trip_id),
          completedAt: t?.completed_at ?? a.earnedAt,
          route: [t?.pickup_address, t?.dropoff_address].filter(Boolean).join(" → "),
          customerPaidCents: Number(t?.phase5_customer_total_cents ?? cents(t?.fare_amount)),
          bookingFeeCents: Number(t?.phase5_service_fee_cents ?? 0),
          commissionCents: Number(p.commission_cents),
          driverShareCents: a.payableCents,
          toCommissionCents: a.toCommissionCents,
          payoutDueCents: a.payoutDueCents,
        };
      }),
    };
  });
  drivers.sort((a, b) => (b.trips[0]?.completedAt ?? "").localeCompare(a.trips[0]?.completedAt ?? ""));
  return NextResponse.json({ ok: true, from, drivers }, { headers: NO_STORE });
}
