import type { SupabaseClient } from "@supabase/supabase-js";
import { latestSelfie } from "@/lib/drivers/selfie";

const BUCKET = "driver-docs";
const LINK_SECONDS = 60 * 60;
const cache = new Map<string, { url: string | null; until: number }>();

/**
 * Short-lived link to a driver's selfie for the rider on that driver's trip.
 * Only selfies an admin has APPROVED are ever shown. Cached briefly per server.
 */
export async function driverPhotoUrl(db: SupabaseClient, driverId: string): Promise<string | null> {
  const hit = cache.get(driverId);
  if (hit && hit.until > Date.now()) return hit.url;
  let url: string | null = null;
  try {
    const { row, state } = await latestSelfie(db, driverId);
    const path = row?.file_path ?? row?.file_url ?? null;
    if (state === "approved" && path && !/^https?:/i.test(path)) {
      const { data } = await db.storage.from(BUCKET).createSignedUrl(path, LINK_SECONDS);
      url = data?.signedUrl ?? null;
    }
  } catch {
    url = null;
  }
  // Short cache so an admin approval/rejection shows within a few minutes.
  cache.set(driverId, { url, until: Date.now() + 5 * 60 * 1000 });
  return url;
}
