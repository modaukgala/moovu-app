import type { SupabaseClient } from "@supabase/supabase-js";

const BUCKET = "driver-docs";
const LINK_SECONDS = 60 * 60;
const cache = new Map<string, { url: string | null; until: number }>();

/**
 * Short-lived link to a driver's profile photo (private bucket), for the rider on
 * that driver's trip. Cached ~50 min per server instance to keep storage calls low.
 */
export async function driverPhotoUrl(db: SupabaseClient, driverId: string): Promise<string | null> {
  const hit = cache.get(driverId);
  if (hit && hit.until > Date.now()) return hit.url;
  let url: string | null = null;
  try {
    const { data: docs } = await db.from("driver_documents")
      .select("file_path,file_url,document_type,doc_type,updated_at,created_at")
      .eq("driver_id", driverId)
      .or("document_type.eq.profile_photo,doc_type.eq.profile_photo")
      .order("created_at", { ascending: false }).limit(1);
    const path = docs?.[0]?.file_path ?? docs?.[0]?.file_url ?? null;
    if (path && !/^https?:/i.test(path)) {
      const { data } = await db.storage.from(BUCKET).createSignedUrl(path, LINK_SECONDS);
      url = data?.signedUrl ?? null;
    }
  } catch {
    url = null;
  }
  cache.set(driverId, { url, until: Date.now() + (url ? 50 : 10) * 60 * 1000 });
  return url;
}
