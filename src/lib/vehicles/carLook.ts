/**
 * Turns what drivers typed ("VW / Polo sadan / White", "Suzuki  / Ertiga / Meroon")
 * into a clean name, body shape and paint colour for the car icon riders see.
 */
export type BodyShape = "hatch" | "sedan" | "suv" | "mpv";

const MAKE_ALIASES: Record<string, string> = {
  vw: "Volkswagen", volkswagen: "Volkswagen", volswagen: "Volkswagen", volkswagon: "Volkswagen",
  toyota: "Toyota", suzuki: "Suzuki", ford: "Ford", hyundai: "Hyundai", hyundi: "Hyundai",
  kia: "Kia", nissan: "Nissan", datsun: "Datsun", honda: "Honda", mazda: "Mazda", madza: "Mazda",
  chevrolet: "Chevrolet", chev: "Chevrolet", renault: "Renault", mahindra: "Mahindra",
  volvo: "Volvo", haval: "Haval", chery: "Chery", bmw: "BMW", mercedes: "Mercedes-Benz",
  audi: "Audi", opel: "Opel", peugeot: "Peugeot", isuzu: "Isuzu", mitsubishi: "Mitsubishi",
};

/** Known models → tidy name, make, body shape. Keys are lowercase, spaces removed. */
const MODELS: Record<string, { name: string; make: string; shape: BodyShape }> = {
  polovivo: { name: "Polo Vivo", make: "Volkswagen", shape: "hatch" },
  vivo: { name: "Polo Vivo", make: "Volkswagen", shape: "hatch" },
  polosedan: { name: "Polo Sedan", make: "Volkswagen", shape: "sedan" },
  polosadan: { name: "Polo Sedan", make: "Volkswagen", shape: "sedan" },
  poloclassic: { name: "Polo Classic", make: "Volkswagen", shape: "sedan" },
  polo: { name: "Polo", make: "Volkswagen", shape: "hatch" },
  golf: { name: "Golf", make: "Volkswagen", shape: "hatch" }, golfiv: { name: "Golf", make: "Volkswagen", shape: "hatch" },
  ertiga: { name: "Ertiga", make: "Suzuki", shape: "mpv" }, ertika: { name: "Ertiga", make: "Suzuki", shape: "mpv" },
  ballade: { name: "Ballade", make: "Honda", shape: "sedan" }, grandi10: { name: "Grand i10", make: "Hyundai", shape: "hatch" }, ciaz: { name: "Ciaz", make: "Suzuki", shape: "sedan" },
  swift: { name: "Swift", make: "Suzuki", shape: "hatch" }, dzire: { name: "Dzire", make: "Suzuki", shape: "sedan" },
  rumion: { name: "Rumion", make: "Toyota", shape: "mpv" }, avanza: { name: "Avanza", make: "Toyota", shape: "mpv" },
  previa: { name: "Previa", make: "Toyota", shape: "mpv" }, corollaverso: { name: "Corolla Verso", make: "Toyota", shape: "mpv" },
  etios: { name: "Etios", make: "Toyota", shape: "sedan" }, corolla: { name: "Corolla", make: "Toyota", shape: "sedan" },
  cressida: { name: "Cressida", make: "Toyota", shape: "sedan" }, yaris: { name: "Yaris", make: "Toyota", shape: "hatch" },
  vitz: { name: "Vitz", make: "Toyota", shape: "hatch" }, tazz: { name: "Tazz", make: "Toyota", shape: "sedan" },
  agya: { name: "Agya", make: "Toyota", shape: "hatch" }, starlet: { name: "Starlet", make: "Toyota", shape: "hatch" },
  fiesta: { name: "Fiesta", make: "Ford", shape: "hatch" }, ecosport: { name: "EcoSport", make: "Ford", shape: "suv" },
  figo: { name: "Figo", make: "Ford", shape: "hatch" }, accent: { name: "Accent", make: "Hyundai", shape: "sedan" },
  i10: { name: "i10", make: "Hyundai", shape: "hatch" }, i20: { name: "i20", make: "Hyundai", shape: "hatch" },
  pegas: { name: "Pegas", make: "Kia", shape: "sedan" }, picanto: { name: "Picanto", make: "Kia", shape: "hatch" },
  rio: { name: "Rio", make: "Kia", shape: "hatch" }, magnite: { name: "Magnite", make: "Nissan", shape: "suv" },
  almera: { name: "Almera", make: "Nissan", shape: "sedan" }, go: { name: "GO", make: "Datsun", shape: "hatch" },
  datsungo: { name: "GO", make: "Datsun", shape: "hatch" }, amaze: { name: "Amaze", make: "Honda", shape: "sedan" },
  brio: { name: "Brio", make: "Honda", shape: "hatch" }, aveo: { name: "Aveo", make: "Chevrolet", shape: "sedan" },
  spark: { name: "Spark", make: "Chevrolet", shape: "hatch" }, "323": { name: "323", make: "Mazda", shape: "sedan" },
  kwid: { name: "Kwid", make: "Renault", shape: "hatch" }, triber: { name: "Triber", make: "Renault", shape: "mpv" },
  kuv: { name: "KUV100", make: "Mahindra", shape: "suv" }, kuv100: { name: "KUV100", make: "Mahindra", shape: "suv" },
  s40: { name: "S40", make: "Volvo", shape: "sedan" }, jazz: { name: "Jazz", make: "Honda", shape: "hatch" },
};

const COLOURS: [RegExp, string][] = [
  [/white|pearl/i, "#f8fafc"], [/silver/i, "#c0c6cf"], [/dark\s*(grey|gray)|charcoal|gun/i, "#4b5563"],
  [/bluish|blue\s*gr[ae]y/i, "#64748b"], [/gr[ae]y/i, "#8a939f"], [/black/i, "#1f2937"],
  [/maroon|meroon|burgundy|wine/i, "#7f1d1d"], [/red/i, "#dc2626"], [/sky\s*blue|light\s*blue/i, "#7dd3fc"],
  [/navy|dark\s*blue/i, "#1e3a8a"], [/blue/i, "#2563eb"], [/gold|champagne|beige/i, "#c9a85c"],
  [/brown|bronze/i, "#7c4a2d"], [/orange/i, "#f97316"], [/yellow/i, "#facc15"], [/green/i, "#15803d"],
];

/** Basic colour families, so "Pearl white" and "Cream white" share one picture. */
const COLOUR_GROUPS: [RegExp, string][] = [
  [/white|pearl|cream/i, "White"], [/silver/i, "Silver"], [/gr[ae]y|charcoal|gun/i, "Grey"], [/black/i, "Black"],
  [/maroon|meroon|burgundy|wine/i, "Maroon"], [/red/i, "Red"], [/blue|navy/i, "Blue"], [/gold|champagne|beige/i, "Gold"],
  [/brown|bronze/i, "Brown"], [/orange/i, "Orange"], [/yellow/i, "Yellow"], [/green/i, "Green"],
];

const key = (v: unknown) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const title = (v: string) => v.trim().replace(/\s+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export function carLook(input: { make?: string | null; model?: string | null; color?: string | null }) {
  const makeKey = key(input.make);
  const modelKey = key(input.model);
  // Drivers sometimes swap fields ("Polo / Bujwa", "Datsun Go / Datsun Go", "KUV / Mahindra").
  const known = MODELS[modelKey] ?? MODELS[makeKey] ?? MODELS[key(`${input.make}${input.model}`)]
    ?? Object.entries(MODELS).find(([k]) => (k.length > 3 && (modelKey.includes(k) || makeKey.includes(k))) || (k.length === 3 && modelKey.startsWith(k)))?.[1];
  const make = known?.make ?? MAKE_ALIASES[makeKey] ?? MAKE_ALIASES[modelKey] ?? (input.make ? title(String(input.make)) : "");
  const name = known ? `${known.make} ${known.name}` : [make, /^\d{4}$|^vw$/i.test(String(input.model ?? "").trim()) ? "" : title(String(input.model ?? ""))].filter(Boolean).join(" ");
  const colourText = String(input.color ?? "").trim();
  const paint = COLOURS.find(([re]) => re.test(colourText))?.[1] ?? "#94a3b8";
  const colourGroup = COLOUR_GROUPS.find(([re]) => re.test(colourText))?.[1] ?? "";
  const slug = `${name || "car"}-${colourGroup || "any"}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return { slug, colourGroup, name: name || "Car", colour: colourText ? title(colourText.replace(/meroon/i, "maroon")) : "", paint, shape: known?.shape ?? "sedan" as BodyShape };
}
