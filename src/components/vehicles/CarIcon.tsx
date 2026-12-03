import type { BodyShape } from "@/lib/vehicles/carLook";

/**
 * Side-view car drawing (viewBox 0 0 160 64, ground at y=56), shaded in the car's paint
 * colour. Shapes: small hatch, sedan, SUV and 7-seater. Not a photo of the exact car.
 */
type Shape = {
  body: string;      // whole outline
  glass: string;     // side windows
  pillars: number[]; // x of B/C pillar lines through the glass
  doors: number[];   // x of door seams
  handles: number[]; // x of door handles
  mirror: [number, number];
  front: [number, number]; rear: [number, number]; // wheel centres (x)
  wheelR: number; beltY: number; sillY: number;
  head: string; tail: string;
};

const SHAPES: Record<BodyShape, Shape> = {
  hatch: {
    body: "M12 51 L10 41 C10 36 12 33 15 32 L18 23 C19 19 22 17 26 16.5 L60 14.5 C70 14 80 14.6 88 16 C93 17 97 19.5 101 23 L111 30 L141 33.5 C147 34.3 150 37 151 41 L152 48 C152 50 151 51 149 51 Z",
    glass: "M27 19.5 C28.5 18.3 30 18 32 17.9 L60 16.8 C70 16.4 79 16.9 86 18.2 C90 19 93 21 96 23.6 L105 30.3 L25.5 31 Z",
    pillars: [61], doors: [62, 100], handles: [72, 46],
    mirror: [104, 28], front: [125, 0], rear: [37, 0], wheelR: 11, beltY: 31, sillY: 47,
    head: "M141 34.5 L149 36.5 C150 38 150 39.5 149 40 L140 39 Z", tail: "M11 35 L16 33.5 L16 38.5 L11 39.5 Z",
  },
  sedan: {
    body: "M8 50 L7 41 C7 37 9 34.5 13 34 L33 32.5 L42 22.5 C45 19.5 49 17.5 54 17 L84 15.5 C92 15.3 98 16.8 103 20 L116 30 L142 33 C148 33.8 151 36.5 152 40.5 L153 47.5 C153 49.5 152 50.5 150 50.5 Z",
    glass: "M47 22.5 C49 20.6 52 19.6 55 19.4 L83 18 C90 17.8 95 19 99 21.8 L110 30.6 L38 31.4 Z",
    pillars: [77], doors: [76, 112, 40], handles: [87, 59],
    mirror: [109, 28.5], front: [127, 0], rear: [34, 0], wheelR: 11, beltY: 31.5, sillY: 47,
    head: "M143 34 L151 36.5 C151.5 38 151.3 39.4 150.5 40 L141 39 Z", tail: "M8 36 L14 35 L14 39.5 L8 40.5 Z",
  },
  suv: {
    body: "M10 50 L9 37 C9 32 11 29 14 28 L17 16 C18 12.5 21 11 25 10.8 L92 10 C98 10 102 11.5 105 14.5 L116 25 L142 28.5 C148 29.3 151 32 152 36.5 L153 46.5 C153 49 152 50 150 50 Z",
    glass: "M26 14.6 C27.5 13.7 29 13.5 31 13.4 L91 12.8 C95 12.8 98 13.8 100.5 16 L110 25.6 L24 26.5 Z",
    pillars: [61, 92], doors: [62, 101], handles: [74, 48],
    mirror: [112, 24], front: [126, 0], rear: [37, 0], wheelR: 12.5, beltY: 27, sillY: 45,
    head: "M142 29.5 L150 32 C151 33.5 151 35 150 35.5 L141 34.5 Z", tail: "M10 30 L16 29 L16 35 L10 36 Z",
  },
  mpv: {
    body: "M7 50 L6 37 C6 32 8 29 11 28 L13 17 C14 13 17 11.4 21 11.2 L101 10.2 C107 10.2 111 12 114 15.5 L123 26 L143 29 C149 29.8 152 32.5 153 37 L154 47 C154 49 153 50 151 50 Z",
    glass: "M22 14.6 C23.5 13.7 25 13.5 27 13.4 L100 12.7 C104 12.7 107 13.8 109.5 16.2 L117 26.4 L20.5 27.3 Z",
    pillars: [46, 82, 104], doors: [83, 118, 47], handles: [94, 59],
    mirror: [118, 24.5], front: [131, 0], rear: [32, 0], wheelR: 11.5, beltY: 27.5, sillY: 46,
    head: "M143 30 L152 33 C152.5 34.5 152.4 36 151.5 36.5 L142 35.5 Z", tail: "M7 30.5 L12.5 29.5 L12.5 35.5 L7 36.5 Z",
  },
};

function shade(hex: string, amount: number) {
  const n = hex.replace("#", "");
  const full = n.length === 3 ? n.split("").map((c) => c + c).join("") : n;
  const num = parseInt(full, 16);
  const mix = (c: number) => Math.round(amount >= 0 ? c + (255 - c) * amount : c * (1 + amount));
  const r = mix((num >> 16) & 255), g = mix((num >> 8) & 255), b = mix(num & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function Wheel({ x, r, id }: { x: number; r: number; id: string }) {
  const spokes = Array.from({ length: 5 }, (_, i) => (i * 72 * Math.PI) / 180);
  return (
    <g>
      <circle cx={x} cy={56 - r} r={r} fill="#111418" />
      <circle cx={x} cy={56 - r} r={r - 2.2} fill="#1c2127" />
      <circle cx={x} cy={56 - r} r={r * 0.62} fill={`url(#rim-${id})`} stroke="#6b7280" strokeWidth=".6" />
      {spokes.map((a) => (
        <line key={a} x1={x} y1={56 - r} x2={x + Math.cos(a) * r * 0.58} y2={56 - r + Math.sin(a) * r * 0.58} stroke="#9aa3ad" strokeWidth="1.6" strokeLinecap="round" />
      ))}
      <circle cx={x} cy={56 - r} r={r * 0.17} fill="#4b5563" />
    </g>
  );
}

export default function CarIcon({ shape, paint, className, title }: { shape: BodyShape; paint: string; className?: string; title?: string }) {
  const s = SHAPES[shape];
  const id = `${shape}-${paint.replace("#", "")}`;
  const isLight = (() => { const v = parseInt(paint.slice(1), 16); return (((v >> 16) & 255) * 0.3 + ((v >> 8) & 255) * 0.59 + (v & 255) * 0.11) > 190; })();
  const top = shade(paint, isLight ? 0.15 : 0.32);
  const bottom = shade(paint, isLight ? -0.16 : -0.38);
  const line = isLight ? "rgba(71,85,105,.45)" : "rgba(0,0,0,.35)";
  const fr = s.front[0], rr = s.rear[0], R = s.wheelR;
  const arch = (x: number) => `M${x - R - 3} ${56} A${R + 3} ${R + 3} 0 0 1 ${x + R + 3} ${56} Z`;
  return (
    <svg viewBox="0 0 160 64" className={className} role="img" aria-label={title ?? "Car"}>
      {title ? <title>{title}</title> : null}
      <defs>
        <linearGradient id={`paint-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={top} />
          <stop offset=".45" stopColor={paint} />
          <stop offset="1" stopColor={bottom} />
        </linearGradient>
        <linearGradient id={`glass-${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5b6b7f" />
          <stop offset=".55" stopColor="#1f2937" />
          <stop offset="1" stopColor="#0f172a" />
        </linearGradient>
        <radialGradient id={`rim-${id}`} cx=".4" cy=".35" r=".7">
          <stop offset="0" stopColor="#f1f5f9" />
          <stop offset="1" stopColor="#8b95a1" />
        </radialGradient>
        <clipPath id={`clip-${id}`}><path d={s.body} /></clipPath>
      </defs>

      <ellipse cx="80" cy="57.5" rx="74" ry="3.2" fill="rgba(15,23,42,.18)" />
      <path d={s.body} fill={`url(#paint-${id})`} stroke={line} strokeWidth=".8" strokeLinejoin="round" />
      <g clipPath={`url(#clip-${id})`}>
        {/* shoulder highlight and lower body shadow */}
        <path d={`M0 ${s.beltY + 1.2} L160 ${s.beltY - 0.8}`} stroke="rgba(255,255,255,.55)" strokeWidth="1.1" />
        <rect x="0" y={s.sillY} width="160" height="12" fill="rgba(0,0,0,.18)" />
        {s.doors.map((x) => <line key={x} x1={x} y1={s.beltY - 4} x2={x - 1} y2={s.sillY} stroke={line} strokeWidth=".7" />)}
        {s.handles.map((x) => <rect key={x} x={x} y={s.beltY + 3} width="6" height="1.6" rx=".8" fill={shade(paint, -0.3)} />)}
        <path d={arch(fr)} fill="#14181d" />
        <path d={arch(rr)} fill="#14181d" />
      </g>
      <path d={s.glass} fill={`url(#glass-${id})`} />
      <path d={s.glass} fill="none" stroke="rgba(15,23,42,.6)" strokeWidth=".6" />
      {s.pillars.map((x) => <rect key={x} x={x - 1.4} y="8" width="2.8" height={s.beltY - 7} fill={shade(paint, -0.45)} clipPath={`url(#clip-${id})`} />)}
      <path d={s.glass.replace(/Z$/, "")} fill="none" stroke="rgba(255,255,255,.18)" strokeWidth="1.2" strokeDasharray="12 200" />
      <path d={`M${s.mirror[0]} ${s.mirror[1]} l5 -1.2 c1.3 .2 1.6 2 .3 2.8 l-4.8 1.6 Z`} fill={shade(paint, -0.2)} stroke={line} strokeWidth=".5" />
      <path d={s.head} fill="#fef3c7" stroke="rgba(0,0,0,.3)" strokeWidth=".5" />
      <path d={s.tail} fill="#dc2626" stroke="rgba(0,0,0,.3)" strokeWidth=".5" />
      <Wheel x={fr} r={R} id={id} />
      <Wheel x={rr} r={R} id={id} />
    </svg>
  );
}
