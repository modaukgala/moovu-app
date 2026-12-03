import type { SupabaseClient } from "@supabase/supabase-js";
import { carLook } from "@/lib/vehicles/carLook";
import { BUILT_IN_CAR_PICTURES } from "@/lib/vehicles/carCatalog";
import { choosePicture, parsePictureName, type CarPictureFile } from "@/lib/vehicles/carPictureMatch";
export { choosePicture, parsePictureName };

/**
 * Owner-supplied car pictures in storage, named "<model-colour slug>--<year>.<ext>"
 * (e.g. car-catalog/suzuki-ertiga-white--2015.jpg) or "<slug>.<ext>" for any year.
 * Each driver is matched to the closest picture: same model + colour, nearest year;
 * then a near colour (grey/silver); then a close model (Vitz -> Yaris, etc.).
 */
export const CAR_PICTURE_BUCKET = "vehicle_photos";
export const CAR_PICTURE_FOLDER = "car-catalog";

let listing: { files: CarPictureFile[]; until: number } | null = null;
const links = new Map<string, { url: string; until: number }>();


/** Every uploaded picture (cached 5 minutes per server). */
export async function carPictureFiles(db: SupabaseClient, fresh = false) {
  if (!fresh && listing && listing.until > Date.now()) return listing.files;
  const { data } = await db.storage.from(CAR_PICTURE_BUCKET).list(CAR_PICTURE_FOLDER, { limit: 1000 });
  const uploaded = (data ?? []).map((f) => parsePictureName(f.name)).filter((f): f is CarPictureFile => Boolean(f));
  // Admin uploads win over the built-in catalogue for the same car, colour and year.
  const taken = new Set(uploaded.map((f) => `${f.slug}|${f.year}`));
  const builtIn = BUILT_IN_CAR_PICTURES.map((n) => parsePictureName(n)).filter((f): f is CarPictureFile => Boolean(f))
    .filter((f) => !taken.has(`${f.slug}|${f.year}`)).map((f) => ({ ...f, file: `builtin:${f.file}` }));
  const files = [...uploaded, ...builtIn];
  listing = { files, until: Date.now() + 5 * 60 * 1000 };
  return files;
}

export function forgetCarPictures() { listing = null; links.clear(); }

async function signed(db: SupabaseClient, file: string) {
  if (file.startsWith("builtin:")) return `/car-catalog/${file.slice(8)}`;
  const hit = links.get(file);
  if (hit && hit.until > Date.now()) return hit.url;
  const { data } = await db.storage.from(CAR_PICTURE_BUCKET).createSignedUrl(`${CAR_PICTURE_FOLDER}/${file}`, 3600);
  if (!data?.signedUrl) return null;
  links.set(file, { url: data.signedUrl, until: Date.now() + 50 * 60 * 1000 });
  return data.signedUrl;
}

/** Signed link (1 hour) to the best picture for a driver's car, or null (drawn car is shown). */
export async function carPictureUrl(db: SupabaseClient, car: { make?: string | null; model?: string | null; color?: string | null; year?: string | number | null }) {
  const files = await carPictureFiles(db);
  const year = Number.parseInt(String(car.year ?? ""), 10);
  const pick = choosePicture(files, carLook(car).slug, Number.isFinite(year) ? year : null);
  return pick ? signed(db, pick.file) : null;
}

/** For admin: the picture a given model+colour row would use. */
export async function carPictureForSlug(db: SupabaseClient, slug: string, year: number | null) {
  const pick = choosePicture(await carPictureFiles(db), slug, year);
  return pick ? { url: await signed(db, pick.file), file: pick.file } : null;
}
