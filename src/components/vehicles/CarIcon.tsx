import type { BodyShape } from "@/lib/vehicles/carLook";

/** Side-view outlines (viewBox 0 0 120 50): body, glass. Wheels are drawn separately. */
const SHAPES: Record<BodyShape, { body: string; glass: string; wheels: [number, number] }> = {
  hatch: {
    body: "M8 36 C8 30 11 27 18 26 L30 24 L42 13 C44 11 47 10 50 10 L74 10 C78 10 81 12 83 15 L91 25 L104 27 C110 28 112 31 112 36 L112 39 L8 39 Z",
    glass: "M46 14 L50 13 L72 13 C75 13 77 14 79 16 L86 25 L37 25 Z",
    wheels: [30, 92],
  },
  sedan: {
    body: "M6 35 C6 30 9 28 15 27 L32 25 L44 14 C46 12 49 11 52 11 L72 11 C76 11 79 13 81 15 L91 25 L106 27 C112 28 114 31 114 35 L114 39 L6 39 Z",
    glass: "M48 15 L52 14 L71 14 C74 14 76 15 78 17 L85 25 L39 25 Z",
    wheels: [30, 92],
  },
  suv: {
    body: "M8 34 C8 27 11 24 17 23 L29 22 L38 10 C40 8 43 7 46 7 L80 7 C84 7 87 9 89 12 L96 22 L104 23 C110 24 112 28 112 34 L112 39 L8 39 Z",
    glass: "M41 11 L45 10 L79 10 C82 10 84 11 86 13 L92 22 L33 22 Z",
    wheels: [30, 90],
  },
  mpv: {
    body: "M6 34 C6 28 9 25 15 24 L26 22 L36 9 C38 7 41 6 45 6 L92 6 C97 6 100 9 102 13 L107 23 C112 25 114 29 114 34 L114 39 L6 39 Z",
    glass: "M39 10 L44 9 L91 9 C94 9 96 11 98 14 L102 22 L30 22 Z",
    wheels: [28, 94],
  },
};

/** Drawn car in the car's colour and body shape (not a photo of the exact car). */
export default function CarIcon({ shape, paint, className, title }: { shape: BodyShape; paint: string; className?: string; title?: string }) {
  const s = SHAPES[shape];
  const light = /^#(f|e|d|c)/i.test(paint);
  return (
    <svg viewBox="0 0 120 50" className={className} role="img" aria-label={title ?? "Car"}>
      {title ? <title>{title}</title> : null}
      <ellipse cx="60" cy="45" rx="54" ry="3" fill="rgba(15,23,42,.12)" />
      <path d={s.body} fill={paint} stroke={light ? "#94a3b8" : "rgba(0,0,0,.25)"} strokeWidth="1.2" strokeLinejoin="round" />
      <path d={s.glass} fill="#1e293b" opacity=".85" />
      <line x1={(s.wheels[0] + s.wheels[1]) / 2 - 2} y1="15" x2={(s.wheels[0] + s.wheels[1]) / 2 - 2} y2="25" stroke={paint} strokeWidth="2.4" />
      <rect x="104" y="29" width="7" height="3" rx="1.5" fill="#fde68a" />
      <rect x="9" y="29" width="5" height="3" rx="1.5" fill="#ef4444" />
      {s.wheels.map((x) => (
        <g key={x}>
          <circle cx={x} cy="39" r="8.5" fill="#111827" />
          <circle cx={x} cy="39" r="4" fill="#cbd5e1" />
        </g>
      ))}
    </svg>
  );
}
