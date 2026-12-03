import type { SupabaseClient } from "@supabase/supabase-js";

/** Owner-uploaded car pictures, one per model + colour family, e.g. car-catalog/suzuki-ertiga-white.jpg */
export const CAR_PICTURE_BUCKET = "vehicle_photos";
export const CAR_PICTURE_FOLDER = "car-catalog";

let listing: { names: Map<string, string>; until: number } | null = null;
const links = new Map<string, { url: string; until: number }>();

/** slug -> file name for every uploaded picture (cached 5 minutes). */
export async function carPictureFiles(db: SupabaseClient, fresh = false) {
  if (!fresh && listing && listing.until > Date.now()) return listing.names;
  const { data } = await db.storage.from(CAR_PICTURE_BUCKET).list(CAR_PICTURE_FOLDER, { limit: 1000 });
  const names = new Map<string, string>();
  for (const f of data ?? []) {
    const slug = f.name.replace(/\.(jpe?g|png|webp)$/i, "");
    if (slug !== f.name) names.set(slug, f.name);
  }
  listing = { names, until: Date.now() + 5 * 60 * 1000 };
  return names;
}

export function forgetCarPictures() { listing = null; links.clear(); }

/** Signed link (1 hour) to the picture for this slug, or null if none uploaded yet. */
export async function carPictureUrl(db: SupabaseClient, slug: string) {
  const hit = links.get(slug);
  if (hit && hit.until > Date.now()) return hit.url;
  const file = (await carPictureFiles(db)).get(slug);
  if (!file) return null;
  const { data } = await db.storage.from(CAR_PICTURE_BUCKET).createSignedUrl(`${CAR_PICTURE_FOLDER}/${file}`, 3600);
  if (!data?.signedUrl) return null;
  links.set(slug, { url: data.signedUrl, until: Date.now() + 50 * 60 * 1000 });
  return data.signedUrl;
}
