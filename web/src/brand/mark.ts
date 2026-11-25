// The Northgate FM brand mark: one source for the app (React), the app icons and splash screens (make-icons) and the
// PDF certificates (pdfkit). No DOM or Node APIs here, so the web app and the server can both import it.
// The mark is a single-arch stone bridge (after Skerne Bridge, Darlington, 1825) on a Bridge Navy tile: a teal deck
// line above, the arch, and teal water lines below. Small sizes drop the arch ring, keystone and third water line.

/** Brand palette. These are fixed brand colours (the logo looks the same in light and dark mode). */
export const BRAND = {
  navy: "#0E2A3B", // Bridge Navy: the tile, and the group colour
  teal: "#2DD4BF", // Electric Teal: accent on dark
  deepTeal: "#0E7C70", // Deep Teal: accent and teal text on light
  sandstone: "#F4F7F8", // Sandstone: the bridge, and the light background
  nightSlate: "#0B1720", // Night Slate: the dark background (app default)
  liffey: "#15803D", // Liffey Green: the Ireland endorsement tag
  liffeyMist: "#E6F4EC", // Liffey Mist: Ireland highlight
} as const;

type Colour = keyof typeof BRAND;
export type MarkShape =
  | { kind: "rect"; x: number; y: number; w: number; h: number; r: number; fill: Colour; opacity?: number; detailOnly?: boolean }
  | { kind: "path"; d: string; fill?: Colour; stroke?: Colour; width?: number; opacity?: number; detailOnly?: boolean };

/** The mark on a 100 x 100 grid, drawn in order on top of the tile (rounded square, corner radius MARK_TILE_RADIUS). */
export const MARK_TILE_RADIUS = 22;
export const MARK_SHAPES: readonly MarkShape[] = [
  { kind: "rect", x: 18, y: 19, w: 64, h: 4.5, r: 1.2, fill: "teal" }, // deck
  { kind: "path", d: "M22 27H78V60H65A15 15 0 0 0 35 60H22Z", fill: "sandstone" }, // bridge and arch
  { kind: "path", d: "M31 60A19 19 0 0 1 69 60", stroke: "navy", width: 1.4, opacity: 0.4, detailOnly: true }, // arch ring
  { kind: "rect", x: 48.6, y: 38.6, w: 2.8, h: 4.2, r: 0.6, fill: "navy", opacity: 0.55, detailOnly: true }, // keystone
  { kind: "rect", x: 18, y: 65, w: 64, h: 4, r: 1.2, fill: "teal" }, // water
  { kind: "rect", x: 28, y: 72.5, w: 44, h: 3.2, r: 1.2, fill: "teal" },
  { kind: "rect", x: 40, y: 79, w: 20, h: 2.6, r: 1.2, fill: "teal", opacity: 0.55, detailOnly: true },
];

/** Below this size (px) the simplified mark is used. */
export const MARK_DETAIL_FROM = 40;

export interface MarkOptions {
  size: number;
  /** Full detail; defaults to on at MARK_DETAIL_FROM px and above. */
  detail?: boolean;
  /** Square, full-bleed tile with the mark inside the 80% safe zone (Android maskable icons, iPhone home screen). */
  maskable?: boolean;
  /** Accessible name; without one the SVG is decorative (aria-hidden). */
  title?: string;
}

export function markSvg({ size, detail = size >= MARK_DETAIL_FROM, maskable = false, title }: MarkOptions): string {
  const shapes = MARK_SHAPES.filter((s) => detail || !s.detailOnly).map((s) => {
    const op = s.opacity !== undefined ? ` opacity="${s.opacity}"` : "";
    if (s.kind === "rect") return `<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" rx="${s.r}" fill="${BRAND[s.fill]}"${op}/>`;
    const paint = s.stroke ? `fill="none" stroke="${BRAND[s.stroke]}" stroke-width="${s.width ?? 1}" stroke-linecap="round"` : `fill="${BRAND[s.fill ?? "sandstone"]}"`;
    return `<path d="${s.d}" ${paint}${op}/>`;
  }).join("");
  const scale = maskable ? 0.74 : 1;
  const offset = (100 - 100 * scale) / 2;
  const body = maskable ? `<g transform="translate(${offset} ${offset}) scale(${scale})">${shapes}</g>` : shapes;
  const a11y = title ? `role="img" aria-label="${title}"` : `aria-hidden="true"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 100 100" ${a11y}>`
    + `<rect width="100" height="100" rx="${maskable ? 0 : MARK_TILE_RADIUS}" fill="${BRAND.navy}"/>${body}</svg>`;
}
