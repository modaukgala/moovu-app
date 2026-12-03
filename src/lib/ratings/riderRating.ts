import type { SupabaseClient } from "@supabase/supabase-js";

const cache = new Map<string, { value: { average: number; count: number } | null; until: number }>();

/** Average rating drivers gave this rider (cached 10 min; offers are polled often). */
export async function riderRating(db: SupabaseClient, customerId: string | null | undefined) {
  if (!customerId) return null;
  const hit = cache.get(customerId);
  if (hit && hit.until > Date.now()) return hit.value;
  const { data } = await db.from("trip_ratings").select("rating").eq("customer_id", customerId).eq("reviewee_role", "customer").limit(200);
  const ratings = (data ?? []).map((r) => Number(r.rating)).filter((n) => n >= 1 && n <= 5);
  const value = ratings.length ? { average: Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10, count: ratings.length } : null;
  cache.set(customerId, { value, until: Date.now() + 10 * 60 * 1000 });
  return value;
}
