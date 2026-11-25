import { useState } from "react";
import { Card, Pill } from "../ui/kit";
import { LineChart } from "../board/Chart";

export interface InputScore { score: number | null; detail: string }
export interface Health {
  score: number;
  systems: { system: string; label: string; score: number; inputs: Record<"condition" | "planned" | "repeats" | "compliance" | "anomalies", InputScore> }[];
  trend: { month: string; score: number }[];
  risks: { title: string; systemLabel: string; level: "high" | "medium"; reasons: string[] }[];
  actions: { priority: number; title: string; detail: string; cost: number; booked?: string }[];
  actionsTotal: number;
  forecast: { year: number; planned: number; reactive: number; replacements: number; compliance: number; total: number }[];
  method: { systemWeights: Record<string, number>; inputWeights: Record<string, number> };
}

const money = (n: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(n);
const INPUT_LABEL = { condition: "Condition grades", planned: "Planned maintenance on time", repeats: "Repeat reactive visits", compliance: "Certificates in date", anomalies: "Sensor anomalies" } as const;
const band = (s: number) => (s >= 75 ? { label: "Good", tone: "teal" as const } : s >= 55 ? { label: "Fair", tone: "amber" as const } : { label: "Poor", tone: "rose" as const });
const SERIES = [
  { key: "planned", label: "Planned maintenance", colour: "var(--color-series-1)" },
  { key: "reactive", label: "Reactive repairs", colour: "var(--color-series-2)" },
  { key: "replacements", label: "Replacements", colour: "var(--color-series-3)" },
  { key: "compliance", label: "Certificates", colour: "var(--color-series-4)" },
] as const;

export function ScoreRing({ score, size = 116 }: { score: number; size?: number }) {
  const r = 46, c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} role="img" aria-label={`Building health ${score} out of 100`}>
      <circle cx="60" cy="60" r={r} fill="none" stroke="var(--color-ink-700)" strokeWidth="9" />
      <circle cx="60" cy="60" r={r} fill="none" stroke="var(--color-chart-1)" strokeWidth="9" strokeLinecap="round"
        strokeDasharray={`${(score / 100) * c} ${c}`} transform="rotate(-90 60 60)" className="transition-[stroke-dasharray] duration-700" />
      <text x="60" y="64" textAnchor="middle" className="fill-mist-100 text-[30px] font-semibold">{score}</text>
      <text x="60" y="82" textAnchor="middle" className="fill-mist-400 text-[10px]">out of 100</text>
    </svg>
  );
}

function SystemRows({ h }: { h: Health }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <ul className="space-y-1">
      {h.systems.map((s) => (
        <li key={s.system}>
          <button onClick={() => setOpen(open === s.system ? null : s.system)} aria-expanded={open === s.system} className="grid min-h-11 w-full grid-cols-[minmax(0,9rem)_minmax(0,1fr)_2.5rem] items-center gap-3 rounded-lg px-2 text-left hover:bg-ink-850">
            <span className="truncate text-sm">{s.label}</span>
            <span className="h-2 rounded-full bg-ink-800"><span className="block h-2 rounded-r-full" style={{ width: `${s.score}%`, background: "var(--color-chart-1)" }} /></span>
            <span className="text-right font-mono text-sm">{s.score}</span>
          </button>
          {open === s.system && (
            <ul className="mb-2 ml-2 space-y-1 border-l border-ink-700 pl-3 text-xs">
              {(Object.keys(INPUT_LABEL) as (keyof typeof INPUT_LABEL)[]).map((k) => (
                <li key={k} className="flex gap-2"><span className="w-44 shrink-0 text-mist-400">{INPUT_LABEL[k]}</span><span className="w-8 shrink-0 font-mono">{s.inputs[k].score === null ? "n/a" : Math.round(s.inputs[k].score!)}</span><span className="text-mist-300">{s.inputs[k].detail}</span></li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function Forecast({ h }: { h: Health }) {
  const [hover, setHover] = useState<{ year: number; key: string } | null>(null);
  const max = Math.max(...h.forecast.map((f) => f.total), 1);
  const H = 180;
  return (
    <figure aria-label="Five-year spend forecast">
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-mist-300">
        {SERIES.map((s) => <li key={s.key} className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: s.colour }} />{s.label}</li>)}
      </ul>
      <div className="relative grid grid-cols-5 items-end gap-3" style={{ height: H + 40 }}>
        {h.forecast.map((f) => (
          <div key={f.year} className="flex h-full flex-col items-center justify-end">
            <span className="mb-1 font-mono text-[11px] text-mist-300">{money(f.total)}</span>
            <div className="flex w-full max-w-[56px] flex-col-reverse gap-[2px]">
              {SERIES.map((s) => {
                const v = f[s.key];
                if (!v) return null;
                return (
                  <div key={s.key} onMouseEnter={() => setHover({ year: f.year, key: s.key })} onMouseLeave={() => setHover(null)}
                    className="w-full first:rounded-b-none last:rounded-t" title={`${f.year} ${s.label}: ${money(v)}`}
                    style={{ height: Math.max(2, (v / max) * H), background: s.colour, opacity: hover && (hover.year !== f.year || hover.key !== s.key) ? 0.55 : 1 }} />
                );
              })}
            </div>
            <span className="mt-1.5 text-xs text-mist-400">{f.year}</span>
          </div>
        ))}
        {hover && (() => {
          const f = h.forecast.find((x) => x.year === hover.year)!;
          const s = SERIES.find((x) => x.key === hover.key)!;
          return <div className="pointer-events-none absolute top-0 left-1/2 -translate-x-1/2 rounded-lg border border-ink-700 bg-ink-950/95 px-3 py-1.5 text-xs">{f.year} · {s.label}: <span className="font-mono">{money(f[s.key])}</span></div>;
        })()}
      </div>
      <details className="mt-3 text-xs">
        <summary className="min-h-11 cursor-pointer content-center text-mist-400">Forecast as a table</summary>
        <table className="w-full text-right">
          <thead><tr className="text-mist-400"><th className="text-left font-normal">Year</th>{SERIES.map((s) => <th key={s.key} className="font-normal">{s.label}</th>)}<th className="font-normal">Total</th></tr></thead>
          <tbody>{h.forecast.map((f) => <tr key={f.year} className="border-t border-ink-800"><td className="py-1 text-left">{f.year}</td>{SERIES.map((s) => <td key={s.key} className="font-mono">{money(f[s.key])}</td>)}<td className="font-mono">{money(f.total)}</td></tr>)}</tbody>
        </table>
      </details>
    </figure>
  );
}

/** Full breakdown for laptop; on phone the same content opens from a compact card. */
export function HealthPanel({ h }: { h: Health }) {
  const b = band(h.score);
  return (
    <div className="grid gap-4 xl:grid-cols-3" data-testid="health">
      <Card title="Building health">
        <div className="flex items-center gap-5">
          <ScoreRing score={h.score} />
          <div>
            <Pill tone={b.tone}>{b.label}</Pill>
            <p className="mt-2 text-xs leading-relaxed text-mist-400">Weighted by system: heating 30%, water hygiene 25%, fire 20%, electrical 15%, fabric 10%. Tap a system for its inputs.</p>
          </div>
        </div>
        <div className="mt-4"><SystemRows h={h} /></div>
      </Card>
      <div className="xl:col-span-2"><Card title="12-month trend">
        <LineChart data={h.trend.map((t) => ({ label: new Date(`${t.month}-01`).toLocaleDateString("en-GB", { month: "short" }), value: t.score }))} format="number" title="Building health score by month" domain={[0, 100]} />
        <p className="mt-2 text-xs text-mist-400">Score at each month end. Condition grades are as recorded today.</p>
      </Card></div>
      <Card title="Top three risks">
        <ol className="space-y-3">
          {h.risks.map((r, i) => (
            <li key={r.title} className="flex gap-3">
              <span className="grid size-7 shrink-0 place-items-center rounded-full bg-ink-800 font-mono text-xs">{i + 1}</span>
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">{r.title}<Pill tone={r.level === "high" ? "rose" : "amber"}>{r.level === "high" ? "High" : "Medium"}</Pill></p>
                <p className="text-xs text-mist-300">{r.reasons.join(" · ")}</p>
                <p className="text-[11px] text-mist-400">{r.systemLabel}</p>
              </div>
            </li>
          ))}
        </ol>
      </Card>
      <div className="xl:col-span-2"><Card title="Five-year spend forecast">
        <Forecast h={h} />
      </Card></div>
      <div className="xl:col-span-3">
        <Card title="Prioritised actions" aside={<span className="text-xs text-mist-400">Estimated {money(h.actionsTotal)} for the actions not yet booked</span>}>
          <ul className="divide-y divide-ink-800" data-testid="actions">
            {h.actions.map((a, i) => (
              <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                <Pill tone={a.priority === 1 ? "rose" : a.priority === 2 ? "amber" : "neutral"}>{a.priority === 1 ? "Now" : a.priority === 2 ? "Soon" : "Plan"}</Pill>
                <span className="min-w-0 flex-1"><span className="block text-sm">{a.title}</span><span className="text-xs text-mist-400">{a.detail}</span></span>
                {a.booked ? <span className="text-xs text-teal-400">Booked: {a.booked}</span> : <span className="font-mono text-sm">{money(a.cost)}</span>}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

export function HealthCompact({ h, onOpen }: { h: Health; onOpen: () => void }) {
  const b = band(h.score);
  return (
    <button onClick={onOpen} className="flex w-full items-center gap-4 rounded-card border border-ink-700/60 bg-ink-900 p-4 text-left" data-testid="health-compact">
      <ScoreRing score={h.score} size={84} />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-mist-400">Building health</p>
        <Pill tone={b.tone}>{b.label}</Pill>
        <p className="mt-1.5 truncate text-xs text-mist-300">Top risk: {h.risks[0]?.title ?? "none"}</p>
      </div>
      <span className="text-sm text-teal-400">Details ›</span>
    </button>
  );
}
