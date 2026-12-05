/** Matching rules for car pictures. Pure (no imports) so they can be tested. */
export type CarPictureFile = { file: string; slug: string; year: number | null };

/** Models with no picture of their own borrow the closest one. */
const MODEL_STAND_INS: Record<string, string> = {
  "toyota-vitz": "toyota-yaris",
  "volkswagen-polo-sedan": "volkswagen-polo",
  "volkswagen": "volkswagen-polo",
  "suzuki-dzire": "suzuki-swift",
  "toyota-starlet": "suzuki-swift",
  "mazda-madza": "mazda-mazda2",
  "mazda-2": "mazda-mazda2",
};
const NEAR_COLOURS: Record<string, string[]> = {
  grey: ["silver"], silver: ["grey"], maroon: ["red", "brown"], brown: ["maroon"], gold: ["silver"], any: ["white", "silver", "grey"],
};

/** Picks the best picture for a car. Pure so it can be tested. */
export function choosePicture(files: CarPictureFile[], slug: string, year: number | null): CarPictureFile | null {
  const split = slug.match(/^(.*)-(white|silver|grey|black|maroon|red|blue|gold|brown|orange|yellow|green|any)$/);
  const model = split?.[1] ?? slug;
  const colour = split?.[2] ?? "any";
  const models = [model, MODEL_STAND_INS[model]].filter(Boolean) as string[];
  const colours = [colour, ...(NEAR_COLOURS[colour] ?? [])];
  for (const m of models) {
    for (const c of colours) {
      const options = files.filter((f) => f.slug === `${m}-${c}`);
      if (!options.length) continue;
      if (year == null) return options.sort((a, b) => (b.year ?? 0) - (a.year ?? 0))[0];
      return options.sort((a, b) => {
        const da = a.year == null ? 999 : Math.abs(a.year - year);
        const db = b.year == null ? 999 : Math.abs(b.year - year);
        return da - db || (b.year ?? 0) - (a.year ?? 0);
      })[0];
    }
  }
  return null;
}


export function parsePictureName(name: string): CarPictureFile | null {
  const m = name.match(/^([a-z0-9-]+?)(?:--(\d{4}))?\.(jpe?g|png|webp)$/i);
  return m ? { file: name, slug: m[1], year: m[2] ? Number(m[2]) : null } : null;
}
