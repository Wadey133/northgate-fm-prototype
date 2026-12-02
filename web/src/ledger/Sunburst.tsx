// Sunburst (Prompt 20b): one company's accounts of one kind, by one segment, in its own currency. Headings in the inner ring,
// values outside; choose a heading (click, Enter or the table) to zoom into it, the centre to come back out. No negative
// slices: wrong-side amounts are listed as not drawn, and the slices plus those make the total. The table beside the chart
// carries every name and figure, so nothing depends on colour or on hovering. Own SVG, no chart library.
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { money } from "../manager/format";

export interface SunSlice { code: string | null; name: string; kind: "heading" | "value" | "others" | "none"; amount: number; count?: number; colour?: number; children?: SunSlice[] }
export interface SunburstData {
  company: { code: string; name: string; currency: string }; kind: string; label: string; measure: "movement" | "closing"; slot: number; segment: string;
  from: string; to: string; type: string | null; total: number; drawn: number;
  notDrawn: { code: string | null; name: string; heading: string | null; amount: number }[];
  root: SunSlice; path: string[]; segments: { slot: number; name: string }[];
}
export const KINDS = [["income", "Income"], ["costs", "Costs"], ["assets", "Assets"], ["liabilities", "Liabilities"]] as const;
export const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric" });
export const periodOf = (d: SunburstData) => d.measure === "closing" ? `closing balance at the end of ${monthName(d.to)}` : `movements, ${monthName(d.from)} to ${monthName(d.to)}`;

const SELECT = "min-h-11 w-full min-w-0 rounded-full border border-ink-700 bg-ink-850 px-3 text-sm sm:w-auto";
export function SunburstControls({ kind, slot, segments, onKind, onSlot }: { kind: string; slot: number; segments: { slot: number; name: string }[]; onKind: (k: string) => void; onSlot: (s: number) => void }) {
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      <select value={kind} onChange={(e) => onKind(e.target.value)} aria-label="Kind of account" className={SELECT} data-testid="sunburst-kind">
        {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <select value={slot} onChange={(e) => onSlot(Number(e.target.value))} aria-label="By segment" className={SELECT} data-testid="sunburst-segment">
        {segments.map((s) => <option key={s.slot} value={s.slot}>by {s.name.toLowerCase()}</option>)}
      </select>
    </div>
  );
}

interface N extends SunSlice { key: string; hue: number | null; kids: N[] }
const zoomable = (n: N) => n.kids.length > 0;
const depthOf = (n: N): number => (n.kids.length ? 1 + Math.max(...n.kids.map(depthOf)) : 0);
// Written out in full: Tailwind keeps only the theme colours it finds named in the source.
const SERIES = ["var(--color-series-1)", "var(--color-series-2)", "var(--color-series-3)", "var(--color-series-4)", "var(--color-series-5)", "var(--color-series-6)", "var(--color-series-7)", "var(--color-series-8)"];
const C = 160, HOLE = 58, OUTER = 156, GAP = 0.6;
const point = (r: number, a: number) => `${(C + r * Math.sin(a)).toFixed(2)} ${(C - r * Math.cos(a)).toFixed(2)}`;
function arc(a0: number, a1: number, r0: number, r1: number) {
  const span = Math.min(a1 - a0, Math.PI * 2 - 1e-4), end = a0 + span, big = span > Math.PI ? 1 : 0;
  return `M${point(r1, a0)}A${r1} ${r1} 0 ${big} 1 ${point(r1, end)}L${point(r0, end)}A${r0} ${r0} 0 ${big} 0 ${point(r0, a0)}Z`;
}
/** The heading's colour, fainter further out and alternating between neighbours; "Others" neutral; "Not analysed" hatched. */
function fill(n: N, ring: number, hatch: string, nth = 0) {
  if (n.kind === "none") return `url(#${hatch})`;
  if (n.hue === null || n.kind === "others") return "var(--color-ink-600)";
  const base = SERIES[(n.hue - 1) % SERIES.length]!;
  // Inside a heading (zoomed), its values share its colour: alternate them so neighbours stay apart.
  if (ring <= 1) return n.colour !== undefined || nth % 2 === 0 ? base : `color-mix(in oklab, ${base} 70%, var(--color-ink-900))`;
  return `color-mix(in oklab, ${base} ${ring === 2 ? (nth % 2 ? 52 : 74) : (nth % 2 ? 32 : 46)}%, var(--color-ink-900))`;
}
const pct = (part: number, whole: number) => whole > 0 ? `${(100 * part / whole).toFixed(part / whole < 0.01 ? 1 : 0)}%` : "–";
const describe = (n: N) => n.kind === "others" ? `Others (${n.count} smaller)` : n.name;

export function Sunburst({ d }: { d: SunburstData }) {
  const hatch = `hatch${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const tree = useMemo(() => {
    const build = (s: SunSlice, key: string, hue: number | null): N => {
      const own = s.colour ?? hue;
      return { ...s, key, hue: own, kids: (s.children ?? []).map((c, i) => build(c, `${key}.${i}`, c.colour ?? own)) };
    };
    return build(d.root, "r", null);
  }, [d]);
  const [focusKey, setFocusKey] = useState("r");
  const [hover, setHover] = useState<N | null>(null);
  // A new choice starts at the top; a live refresh of the same choice keeps where you are.
  useEffect(() => { setFocusKey("r"); setHover(null); }, [d.company.code, d.kind, d.slot, d.from, d.to, d.type]);
  const chain = useMemo(() => {
    const out: N[] = [tree];
    for (const part of focusKey.split(".").slice(1)) { const next = out.at(-1)!.kids[Number(part)]; if (!next) break; out.push(next); }
    return out;
  }, [tree, focusKey]);
  const focus = chain.at(-1)!;
  const m = (v: number) => money(v, d.company.currency);

  // Lay out up to three rings below the focus.
  const rings = Math.min(3, Math.max(1, depthOf(focus)));
  const w = (OUTER - HOLE) / rings;
  const arcs: { n: N; ring: number; a0: number; a1: number; nth: number }[] = [];
  const place = (n: N, a0: number, a1: number, ring: number) => {
    if (ring > rings || n.amount <= 0) return;
    let a = a0;
    for (const [nth, k] of n.kids.entries()) {
      const span = (a1 - a0) * (k.amount / n.amount);
      arcs.push({ n: k, ring, a0: a, a1: a + span, nth });
      place(k, a, a + span, ring + 1);
      a += span;
    }
  };
  place(focus, 0, Math.PI * 2, 1);

  const zoom = (n: N) => { if (zoomable(n)) { setFocusKey(n.key); setHover(null); } };
  const out = () => { if (chain.length > 1) { setFocusKey(chain.at(-2)!.key); setHover(null); } };
  const key = (n: N) => (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); zoom(n); } };
  const shown = hover ?? focus;
  const label = (s: string, max = 24) => s.length > max ? `${s.slice(0, max - 1)}…` : s;
  const crumbs = [...d.path.slice(0, -1), ...chain.map((c) => c.name)];

  if (!tree.kids.length) {
    return <div className="rounded-xl border border-ink-800 px-4 py-6 text-sm text-mist-400" data-testid="sunburst-empty">Nothing to draw for {d.label.toLowerCase()} in this period{d.notDrawn.length ? ": every amount is on the wrong side (listed below)." : "."}{d.notDrawn.length > 0 && <NotDrawnList d={d} />}</div>;
  }
  return (
    <div className="min-w-0" data-testid="sunburst" data-company={d.company.code}>
      <nav aria-label="Where you are in the chart" className="mb-3 flex min-w-0 flex-wrap items-center gap-x-1 text-sm text-mist-400">
        {crumbs.map((c, i) => {
          const at = i - (crumbs.length - chain.length);
          return (
            <span key={`${i}-${c}`} className="inline-flex min-w-0 items-center gap-1">
              {i > 0 && <span aria-hidden>›</span>}
              {at >= 0 && at < chain.length - 1
                ? <button className="min-h-11 rounded-full px-2 text-teal-400 hover:underline" onClick={() => { setFocusKey(chain[at]!.key); setHover(null); }}>{c}</button>
                : <span className={`px-1 break-words ${at === chain.length - 1 ? "text-mist-100" : ""}`}>{c}</span>}
            </span>
          );
        })}
      </nav>
      <div className="grid min-w-0 grid-cols-1 items-start gap-6 md:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
        <svg viewBox="0 0 320 320" className="mx-auto w-full max-w-[300px]" role="group" aria-label={`${d.label} of ${d.company.name} by ${d.segment.toLowerCase()}, ${periodOf(d)}: ${m(focus.amount)} drawn`}>
          <defs>
            <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" style={{ fill: "var(--color-ink-800)" }} /><line x1="0" y1="0" x2="0" y2="6" style={{ stroke: "var(--color-mist-400)" }} strokeWidth="1.6" />
            </pattern>
          </defs>
          <g key={focusKey} className="motion-safe:animate-[fade-in_320ms_var(--ease-calm)]">
            {arcs.map(({ n, ring, a0, a1, nth }) => (
              <path key={n.key} d={arc(a0, a1, HOLE + (ring - 1) * w + GAP, HOLE + ring * w - GAP)} data-slice={n.name}
                style={{ fill: fill(n, ring, hatch, nth), stroke: "var(--color-ink-900)", strokeWidth: 1.5, opacity: hover && hover.key !== n.key && !hover.key.startsWith(`${n.key}.`) && !n.key.startsWith(`${hover.key}.`) ? 0.45 : 1 }}
                className={`outline-none transition-opacity duration-200 focus-visible:[stroke:var(--color-teal-400)] focus-visible:[stroke-width:3] ${zoomable(n) ? "cursor-pointer" : ""}`}
                tabIndex={ring === 1 ? 0 : -1} role={zoomable(n) ? "button" : "img"}
                aria-label={`${describe(n)}: ${m(n.amount)}, ${pct(n.amount, focus.amount)}${zoomable(n) ? ". Press Enter to look inside" : ""}`}
                onMouseEnter={() => setHover(n)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(n)} onBlur={() => setHover(null)}
                onClick={() => zoom(n)} onKeyDown={key(n)}>
                <title>{`${describe(n)}: ${m(n.amount)} (${pct(n.amount, focus.amount)})`}</title>
              </path>
            ))}
          </g>
          <g onClick={out} className={chain.length > 1 ? "cursor-pointer" : ""} role={chain.length > 1 ? "button" : undefined} tabIndex={chain.length > 1 ? 0 : undefined}
            aria-label={chain.length > 1 ? `Back out to ${chain.at(-2)!.name}` : undefined} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); out(); } }}>
            <circle cx={C} cy={C} r={HOLE - 3} style={{ fill: "var(--color-ink-900)" }} />
            <text x={C} y={C - 14} textAnchor="middle" style={{ fill: "var(--color-mist-400)" }} fontSize="11">{label(describe(shown))}</text>
            <text x={C} y={C + 6} textAnchor="middle" style={{ fill: "var(--color-mist-100)" }} fontSize="15" fontWeight="600" className="tabular-nums" data-testid="sunburst-centre">{m(shown.amount)}</text>
            <text x={C} y={C + 24} textAnchor="middle" style={{ fill: "var(--color-mist-400)" }} fontSize="10">{hover ? `${pct(hover.amount, focus.amount)} of ${label(focus.name, 14)}` : chain.length > 1 ? "‹ back" : "drawn"}</text>
          </g>
        </svg>

        <div className="min-w-0 max-w-2xl">
          <table className="w-full border-collapse text-sm" data-testid="sunburst-table">
            <caption className="sr-only">{focus.name}: {d.label.toLowerCase()} by {d.segment.toLowerCase()}, {periodOf(d)}</caption>
            <thead><tr className="text-xs text-mist-400"><th className="py-2 pr-2 text-left font-medium">{d.segment}</th><th className="py-2 px-2 text-right font-medium">{d.company.currency === "EUR" ? "€" : "£"}</th><th className="py-2 pl-2 text-right font-medium">Share</th></tr></thead>
            <tbody>
              {focus.kids.map((n, nth) => (
                <tr key={n.key} className={`border-t border-ink-800 ${hover?.key === n.key ? "bg-ink-850" : ""}`} onMouseEnter={() => setHover(n)} onMouseLeave={() => setHover(null)}>
                  <td className="min-w-0 py-1 pr-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <svg viewBox="0 0 12 12" className="size-3 shrink-0" aria-hidden><rect width="12" height="12" rx="3" style={{ fill: fill(n, 1, hatch, nth) }} /></svg>
                      {zoomable(n)
                        ? <button className="min-h-11 min-w-0 break-words text-left text-teal-400 hover:underline" onClick={() => zoom(n)}>{describe(n)}</button>
                        : <span className="flex min-h-11 min-w-0 items-center break-words">{describe(n)}</span>}
                    </span>
                  </td>
                  <td className="py-1 px-2 text-right font-mono text-xs whitespace-nowrap tabular-nums">{m(n.amount)}</td>
                  <td className="py-1 pl-2 text-right text-xs text-mist-400 tabular-nums">{pct(n.amount, focus.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="text-xs">
              <tr className="border-t border-ink-700"><td className="py-2 pr-2 text-mist-300">{chain.length > 1 ? focus.name : "Drawn"}</td><td className="py-2 px-2 text-right font-mono tabular-nums" data-testid="sunburst-drawn">{m(focus.amount)}</td><td /></tr>
              {chain.length === 1 && d.notDrawn.length > 0 && <tr><td className="py-1 pr-2 text-mist-300">Not drawn (wrong side, below)</td><td className="py-1 px-2 text-right font-mono tabular-nums">{m(d.notDrawn.reduce((t, x) => t + Math.round(x.amount * 100), 0) / 100)}</td><td /></tr>}
              {chain.length === 1 && <tr><td className="py-1 pr-2 font-medium text-mist-100">Total, as on Balances</td><td className="py-1 px-2 text-right font-mono font-medium tabular-nums" data-testid="sunburst-total">{m(d.total)}</td><td /></tr>}
            </tfoot>
          </table>
          {d.notDrawn.length > 0 && <NotDrawnList d={d} />}
        </div>
      </div>
    </div>
  );
}

function NotDrawnList({ d }: { d: SunburstData }) {
  const wrong = d.label === "Assets" || d.label === "Costs" ? "a credit" : "a debit";
  return (
    <div className="mt-4 rounded-xl border border-amber-400/40 px-4 py-3 text-sm" data-testid="sunburst-not-drawn">
      <p className="text-mist-300">Not drawn: {wrong} where {d.label.toLowerCase()} would show {wrong === "a credit" ? "a debit" : "a credit"}. A slice cannot be negative.</p>
      <ul className="mt-2 space-y-1">
        {d.notDrawn.map((x) => (
          <li key={x.code ?? "none"} className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="min-w-0 break-words">{x.code && d.slot === 2 && <span className="mr-2 font-mono text-mist-400">{x.code}</span>}{x.name}{x.heading && <span className="text-mist-400"> · {x.heading}</span>}</span>
            <span className="font-mono text-xs tabular-nums">{money(x.amount, d.company.currency)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
