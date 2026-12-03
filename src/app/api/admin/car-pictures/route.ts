import { NextResponse } from "next/server";
import { requireAdminUser } from "@/lib/auth/admin";
import { carLook } from "@/lib/vehicles/carLook";
import { CAR_PICTURE_BUCKET, CAR_PICTURE_FOLDER, carPictureFiles, carPictureForSlug, forgetCarPictures } from "@/lib/vehicles/carPictures";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** Admin: every car (model + colour) driven on MOOVU, how many drivers have it, and its picture. */
export async function GET(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const db = auth.supabaseAdmin;
  const { data: drivers, error } = await db.from("drivers").select("vehicle_make,vehicle_model,vehicle_color,vehicle_year")
    .eq("status", "approved").or("is_deleted.is.null,is_deleted.eq.false");
  if (error) return NextResponse.json({ ok: false, error: "Could not load cars." }, { status: 500, headers: NO_STORE });
  const groups = new Map<string, { slug: string; name: string; colour: string; shape: string; paint: string; drivers: number; years: Set<string> }>();
  for (const d of drivers ?? []) {
    const look = carLook({ make: d.vehicle_make, model: d.vehicle_model, color: d.vehicle_color });
    const g = groups.get(look.slug) ?? { slug: look.slug, name: look.name, colour: look.colourGroup || "Colour not given", shape: look.shape, paint: look.paint, drivers: 0, years: new Set<string>() };
    g.drivers += 1;
    if (d.vehicle_year) g.years.add(String(d.vehicle_year));
    groups.set(look.slug, g);
  }
  await carPictureFiles(db, true);
  const cars = await Promise.all([...groups.values()].map(async (g) => {
    const years = [...g.years].sort();
    const pick = await carPictureForSlug(db, g.slug, years.length ? Number(years[years.length - 1]) : null);
    return { ...g, years, picture: pick?.url ?? null, standIn: Boolean(pick && !pick.file.replace(/^builtin:/, "").startsWith(`${g.slug}.`) && !pick.file.replace(/^builtin:/, "").startsWith(`${g.slug}--`)) };
  }));
  cars.sort((a, b) => Number(Boolean(a.picture)) - Number(Boolean(b.picture)) || b.drivers - a.drivers || a.name.localeCompare(b.name));
  return NextResponse.json({ ok: true, cars, missing: cars.filter((c) => !c.picture).length }, { headers: NO_STORE });
}

/** Admin uploads (or replaces) the picture for one car + colour. multipart: slug, file */
export async function POST(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const form = await req.formData().catch(() => null);
  const slug = String(form?.get("slug") ?? "");
  const file = form?.get("file");
  if (!/^[a-z0-9-]{3,80}$/.test(slug)) return NextResponse.json({ ok: false, error: "Unknown car." }, { status: 400 });
  if (!(file instanceof File) || file.size === 0 || file.size > 5 * 1024 * 1024 || !/^image\/(jpeg|png|webp)$/.test(file.type)) {
    return NextResponse.json({ ok: false, error: "Use a JPEG, PNG or WebP picture under 5 MB." }, { status: 400 });
  }
  const db = auth.supabaseAdmin;
  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const old = (await carPictureFiles(db, true)).find((f) => f.slug === slug && f.year == null && !f.file.startsWith("builtin:"))?.file;
  const path = `${CAR_PICTURE_FOLDER}/${slug}.${ext}`;
  const { error } = await db.storage.from(CAR_PICTURE_BUCKET).upload(path, Buffer.from(await file.arrayBuffer()), { contentType: file.type, upsert: true });
  if (error) return NextResponse.json({ ok: false, error: "Upload failed. Try again." }, { status: 502, headers: NO_STORE });
  if (old && old !== `${slug}.${ext}`) await db.storage.from(CAR_PICTURE_BUCKET).remove([`${CAR_PICTURE_FOLDER}/${old}`]).catch(() => null);
  forgetCarPictures();
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}

/** Admin removes a picture (riders then see the drawn car again). */
export async function DELETE(req: Request) {
  const auth = await requireAdminUser(req);
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: auth.status });
  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  const db = auth.supabaseAdmin;
  const files = (await carPictureFiles(db, true)).filter((f) => f.slug === slug && !f.file.startsWith("builtin:")).map((f) => `${CAR_PICTURE_FOLDER}/${f.file}`);
  if (files.length) await db.storage.from(CAR_PICTURE_BUCKET).remove(files);
  forgetCarPictures();
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
