// The Board's sunburst panel (Prompt 20b): the company chosen in the header, or for the group both companies side by side,
// each in its own currency. Pounds and euros are never added together. Read as the Board's read-only role.
import { useCallback, useEffect, useRef, useState } from "react";
import { getJson } from "../api";
import { useLive } from "../live";
import { type EntityChoice } from "../entity";
import { periodOf, Sunburst, SunburstControls, type SunburstData } from "../ledger/Sunburst";
import { ErrorNote } from "../ui/kit";

export function BoardSunburst({ entity }: { entity: EntityChoice }) {
  const [chart, setChart] = useState({ kind: "income", slot: 2 });
  const [charts, setCharts] = useState<SunburstData[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(0);
  const companies = entity === "group" ? ["NGFM-UK", "NGFM-IE"] : [entity];
  const load = useCallback(() => {
    const n = ++asked.current;
    Promise.all(companies.map((c) => getJson<SunburstData>(`/api/board/sunburst?${new URLSearchParams({ entity: c, kind: chart.kind, slot: String(chart.slot) })}`)))
      .then((r) => { if (n === asked.current) { setCharts(r); setError(null); } })
      .catch((e: Error) => { if (n === asked.current) setError(e.message); });
  }, [entity, chart]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(load, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => ["invoices", "import_batches", "job_events", "fleet_work_orders"].includes(c.table))) load(); });
  const first = charts?.[0];

  return (
    <section className="mb-8 rounded-card border border-ink-700/60 bg-ink-900 p-5 sm:p-6" data-testid="board-sunburst">
      <header className="mb-5 flex flex-wrap items-center gap-3">
        <div className="mr-auto min-w-0">
          <h2 className="text-lg font-semibold tracking-tight">Where the money sits</h2>
          {first && <p className="text-sm text-mist-400">{first.label} by {first.segment.toLowerCase()}, {periodOf(first)}{entity === "group" ? ". Each company in its own currency: pounds and euros are not added together." : ""}</p>}
        </div>
        <SunburstControls kind={chart.kind} slot={chart.slot} segments={first?.segments ?? [{ slot: 2, name: "Natural account" }]} onKind={(k) => setChart({ kind: k, slot: 2 })} onSlot={(s) => setChart({ ...chart, slot: s })} />
      </header>
      {error && <ErrorNote message={error} />}
      {!charts ? !error && <p className="text-sm text-mist-400">Loading…</p> : (
        <div className={`grid min-w-0 gap-8 ${charts.length > 1 ? "xl:grid-cols-2" : ""}`}>
          {charts.map((d) => (
            <div key={d.company.code} className="min-w-0">
              {charts.length > 1 && <h3 className="mb-2 text-sm font-medium text-mist-300">{d.company.name}, in {d.company.currency === "EUR" ? "euro" : "pounds"}</h3>}
              <Sunburst d={d} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
