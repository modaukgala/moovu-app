import { NextResponse } from "next/server";
import { requireAdminUser } from "@/lib/auth/admin";

const NO_STORE = { "Cache-Control": "private, no-store" };
type Row = { rating: number; comment: string | null; created_at: string; reviewee_role: string | null; customer_id: string | null; driver_id: string | null; trip_id: string };

/** Admin: average ratings for drivers and riders, low-rated people first, and recent low ratings. */
export async function GET(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const db = auth.supabaseAdmin;
  const { data, error } = await db.from("trip_ratings")
    .select("rating,comment,created_at,reviewee_role,customer_id,driver_id,trip_id")
    .order("created_at", { ascending: false }).limit(5000);
  if (error) return NextResponse.json({ ok: false, error: "Could not load ratings." }, { status: 500, headers: NO_STORE });
  const rows = (data ?? []) as Row[];

  const group = (role: "driver" | "customer") => {
    const m = new Map<string, { id: string; sum: number; count: number; low: number; last: string }>();
    for (const r of rows) {
      const isRole = (r.reviewee_role ?? "driver") === role;
      const id = role === "driver" ? r.driver_id : r.customer_id;
      if (!isRole || !id) continue;
      const g = m.get(id) ?? { id, sum: 0, count: 0, low: 0, last: r.created_at };
      g.sum += Number(r.rating); g.count += 1; if (Number(r.rating) <= 2) g.low += 1;
      m.set(id, g);
    }
    return [...m.values()].map((g) => ({ id: g.id, average: Math.round((g.sum / g.count) * 10) / 10, count: g.count, low: g.low, last: g.last }));
  };
  const drivers = group("driver");
  const customers = group("customer");
  const [{ data: dn }, { data: cn }] = await Promise.all([
    drivers.length ? db.from("drivers").select("id,first_name,last_name,phone").in("id", drivers.map((d) => d.id)) : Promise.resolve({ data: [] }),
    customers.length ? db.from("customers").select("id,first_name,last_name,phone").in("id", customers.map((c) => c.id)) : Promise.resolve({ data: [] }),
  ]);
  const names = new Map([...(dn ?? []), ...(cn ?? [])].map((p) => [String(p.id), { name: `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim() || "Unnamed", phone: p.phone ?? null }]));
  const withNames = <T extends { id: string; average: number; count: number }>(list: T[]) => list
    .map((x) => ({ ...x, ...(names.get(x.id) ?? { name: "Unknown", phone: null }), flagged: x.count >= 3 && x.average < 4 }))
    .sort((a, b) => Number(b.flagged) - Number(a.flagged) || a.average - b.average || b.count - a.count);
  const recentLow = rows.filter((r) => Number(r.rating) <= 2).slice(0, 30).map((r) => ({
    rating: r.rating, comment: r.comment, at: r.created_at, tripId: r.trip_id, about: r.reviewee_role ?? "driver",
    name: names.get(String((r.reviewee_role ?? "driver") === "driver" ? r.driver_id : r.customer_id))?.name ?? "Unknown",
  }));
  return NextResponse.json({ ok: true, drivers: withNames(drivers), customers: withNames(customers), recentLow,
    totals: { driverRatings: rows.filter((r) => (r.reviewee_role ?? "driver") === "driver").length, riderRatings: rows.filter((r) => r.reviewee_role === "customer").length } }, { headers: NO_STORE });
}
