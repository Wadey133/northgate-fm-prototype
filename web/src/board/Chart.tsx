import { useState } from "react";

export type ValueFormat = "gbp" | "percent" | "number" | "days";

export function formatValue(v: number, f: ValueFormat): string {
  if (!Number.isFinite(v)) return "–";
  switch (f) {
    case "gbp": return new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: Math.abs(v) >= 1000 ? 0 : 2 }).format(v);
    case "percent": return `${v.toFixed(1)}%`;
    case "days": return `${Math.round(v)} day${Math.round(v) === 1 ? "" : "s"}`;
    default: return new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 }).format(v);
  }
}

function labelOf(v: unknown): string {
  if (v instanceof Date) return v.toLocaleDateString("en-GB");
  const s = String(v ?? "");
  if (/^\d{4}-\d{2}-\d{2}(T|$)/.test(s)) {
    const d = new Date(s);
    return s.length <= 10 || s.endsWith("T00:00:00.000Z") ? d.toLocaleDateString("en-GB", { month: "short", year: "numeric", day: s.slice(8, 10) === "01" ? undefined : "numeric" }) : d.toLocaleDateString("en-GB");
  }
  return s;
}

interface Datum { label: string; value: number }

/** Horizontal bars: thin marks (max 20 px), 4 px rounded data-end, square at the baseline, value labelled at the end. */
export function BarChart({ data, format, title }: { data: Datum[]; format: ValueFormat; title: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...data.map((d) => d.value), 0) || 1;
  const row = 32;
  return (
    <figure aria-label={title} className="w-full">
      <ul className="space-y-0">
        {data.map((d, i) => {
          const pct = Math.max(0, d.value) / max;
          return (
            <li key={`${d.label}-${i}`} className="grid grid-cols-[minmax(0,34%)_minmax(0,1fr)] items-center gap-3 sm:grid-cols-[minmax(0,240px)_minmax(0,1fr)]" style={{ height: row }}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <span className={`truncate text-right text-sm ${hover === i ? "text-mist-100" : "text-mist-300"}`} title={d.label}>{d.label}</span>
              <span className="relative flex h-full items-center">
                <svg className="h-5 flex-none overflow-visible" style={{ width: `calc(${(pct * 78).toFixed(2)}% )` }} viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
                  <path d="M0 0 H96 Q100 0 100 4 V16 Q100 20 96 20 H0 Z" fill={hover === i ? "var(--color-teal-400)" : "var(--color-chart-1)"} vectorEffect="non-scaling-stroke" />
                </svg>
                <span className="ml-2 whitespace-nowrap font-mono text-xs text-mist-100">{formatValue(d.value, format)}</span>
              </span>
            </li>
          );
        })}
      </ul>
    </figure>
  );
}

/** Line over time: 2 px line, hairline baseline and two recessive gridlines, crosshair tooltip on hover. */
export function LineChart({ data, format, title, domain }: { data: Datum[]; format: ValueFormat; title: string; domain?: [number, number] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 720, H = 240, L = 64, R = 16, T = 16, B = 32;
  const max = domain ? domain[1] : Math.max(...data.map((d) => d.value), 0) * 1.1 || 1;
  const min = domain ? domain[0] : Math.min(0, ...data.map((d) => d.value));
  const x = (i: number) => L + (data.length <= 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (data.length - 1));
  const y = (v: number) => T + (H - T - B) * (1 - (v - min) / (max - min || 1));
  const path = data.map((d, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(d.value).toFixed(1)}`).join(" ");
  const ticks = [0, 0.5, 1].map((t) => min + (max - min) * t);
  const step = Math.max(1, Math.ceil(data.length / 8));
  return (
    <figure aria-label={title} className="relative w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" onMouseLeave={() => setHover(null)}>
        {ticks.map((t, i) => (
          <g key={i}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--color-ink-700)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <text x={L - 8} y={y(t) + 4} textAnchor="end" className="fill-mist-400 text-[11px]">{formatValue(t, format)}</text>
          </g>
        ))}
        {data.map((d, i) => (i % step === 0 || i === data.length - 1) && (
          <text key={i} x={x(i)} y={H - 10} textAnchor="middle" className="fill-mist-400 text-[11px]">{d.label}</text>
        ))}
        <path d={path} fill="none" stroke="var(--color-chart-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        {hover !== null && data[hover] && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke="var(--color-mist-400)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <circle cx={x(hover)} cy={y(data[hover].value)} r={5} fill="var(--color-teal-400)" stroke="var(--color-ink-900)" strokeWidth={2} />
          </g>
        )}
        {data.map((d, i) => (
          <rect key={i} x={x(i) - (W - L - R) / Math.max(1, data.length) / 2} y={T} width={(W - L - R) / Math.max(1, data.length)} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} />
        ))}
      </svg>
      {hover !== null && data[hover] && (
        <div className="pointer-events-none absolute top-2 rounded-lg border border-ink-700 bg-ink-950/95 px-3 py-2 text-xs shadow-lg"
          style={{ left: `${Math.min(80, (x(hover) / W) * 100)}%` }}>
          <div className="text-mist-400">{data[hover].label}</div>
          <div className="font-mono text-mist-100">{formatValue(data[hover].value, format)}</div>
        </div>
      )}
    </figure>
  );
}

/** Picks the chart the model suggested if the columns are really there and numeric; otherwise null (table only). */
export function chartData(rows: Record<string, unknown>[], labelCol: string, valueCol: string): Datum[] | null {
  if (!rows.length || !labelCol || !valueCol || !(labelCol in rows[0]!) || !(valueCol in rows[0]!)) return null;
  const data = rows.map((r) => ({ label: labelOf(r[labelCol]), value: Number(r[valueCol]) }));
  return data.every((d) => Number.isFinite(d.value)) ? data : null;
}
