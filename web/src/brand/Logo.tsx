// The brand mark and wordmark as React components. The mark's drawing lives in ./mark (shared with icons and PDFs).
import { BRAND, markSvg } from "./mark";

/** The bridge mark on its navy tile. Decorative unless given a title. */
export function Mark({ size = 32, title, className = "" }: { size?: number; title?: string; className?: string }) {
  return (
    <span className={`inline-block shrink-0 ${className}`} style={{ width: size, height: size }}
      // Static SVG built from constants in ./mark (no user input).
      dangerouslySetInnerHTML={{ __html: markSvg({ size, title }) }} />
  );
}

/**
 * The group endorsements. Each country adds its tag to the same mark and wordmark, so a new country follows the
 * same pattern: add an entry here. (The company and currency switcher arrives with the finance slice.)
 */
export const ENTITIES = {
  group: { tag: null, line: "Facilities management", context: "Group · UK · £ GBP" },
  ie: { tag: "Ireland", line: "Éire · Dublin", context: "Dublin · € EUR" },
} as const;
export type Entity = keyof typeof ENTITIES;

/**
 * Mark plus wordmark. tone "auto" follows the app's light or dark mode; "light" and "dark" fix the colours for a
 * given background (used on the brand page).
 */
export function Logo({ entity = "group", tone = "auto", size = "md", tagline = true }: {
  entity?: Entity; tone?: "auto" | "light" | "dark"; size?: "sm" | "md" | "lg"; tagline?: boolean;
}) {
  const e = ENTITIES[entity];
  const dims = { sm: { mark: 32, word: "text-[17px]", sub: "text-[9px]" }, md: { mark: 44, word: "text-2xl", sub: "text-[10px]" }, lg: { mark: 68, word: "text-[clamp(1.25rem,3.2vw,2.5rem)]", sub: "text-[10px] sm:text-[11px]" } }[size];
  const ink = tone === "light" ? BRAND.navy : tone === "dark" ? "#FFFFFF" : undefined;
  const fm = tone === "light" ? BRAND.deepTeal : tone === "dark" ? BRAND.teal : undefined;
  const muted = tone === "light" ? "#566573" : tone === "dark" ? "#93A4B5" : undefined;
  return (
    <span className="inline-flex min-w-0 items-center gap-[0.6em]">
      <Mark size={dims.mark} />
      <span className="flex min-w-0 flex-col">
        <span className={`${dims.word} leading-none font-extrabold whitespace-nowrap tracking-[0.01em] uppercase ${ink ? "" : "text-mist-100"}`} style={{ color: ink }}>
          Northgate <span className={fm ? "" : "text-teal-400"} style={{ color: fm }}>FM</span>
        </span>
        {tagline && (
          <span className={`mt-[0.45em] flex flex-wrap items-center gap-x-2 gap-y-1 ${dims.sub} font-semibold tracking-[0.22em] uppercase ${muted ? "" : "text-mist-400"}`} style={{ color: muted }}>
            {e.tag && <span className="rounded-[0.3em] px-[0.7em] py-[0.25em] font-bold text-white" style={{ background: BRAND.liffey }}>{e.tag}</span>}
            {e.line}
          </span>
        )}
      </span>
    </span>
  );
}
