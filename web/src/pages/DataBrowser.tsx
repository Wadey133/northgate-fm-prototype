import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { useModuleOn } from "../modules";

interface Relation { name: string; kind: "table" | "view"; rows: number; appendOnly: boolean; group: string }
interface Group { name: string; tables: Relation[] }
interface Column { name: string; type: string }
interface Page { name: string; kind: string; appendOnly: boolean; columns: Column[]; total: number; limit: number; offset: number; rows: Record<string, unknown>[] }
interface Chain { table_name: string; rows_checked: number; valid: boolean; first_bad_seq: number | null; problem: string | null }
interface Summary {
  samToday: { reference: string; start: string; priority: string; job_type: string; title: string; site: string; asset: string }[];
  finance: { invoices: number; billed_net: string; debtors: string; overdue: number };
}

const PAGE_SIZE = 50;
const gbpFormat = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 });
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

function formatCell(value: unknown): { text: string; title?: string; dim?: boolean; mono?: boolean } {
  if (value === null || value === undefined) return { text: "–", dim: true };
  if (typeof value === "boolean") return { text: value ? "yes" : "no" };
  if (typeof value === "object") {
    const s = JSON.stringify(value);
    return { text: s.length > 80 ? `${s.slice(0, 80)}…` : s, title: s, mono: true };
  }
  const s = String(value);
  if (HASH.test(s)) return { text: `${s.slice(0, 10)}…`, title: s, mono: true };
  if (UUID.test(s)) return { text: s.slice(0, 8), title: s, mono: true };
  if (ISO_TS.test(s)) {
    const d = new Date(s);
    return { text: d.toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }), title: s };
  }
  return { text: s.length > 90 ? `${s.slice(0, 90)}…` : s, title: s.length > 90 ? s : undefined };
}

function LockIcon() {
  return (
    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0" aria-hidden="true">
      <path fill="currentColor" d="M5 7V5a3 3 0 1 1 6 0v2h.5A1.5 1.5 0 0 1 13 8.5v5a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 13.5v-5A1.5 1.5 0 0 1 4.5 7H5Zm1.5 0h3V5a1.5 1.5 0 1 0-3 0v2Z" />
    </svg>
  );
}

export function DataBrowser() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [selected, setSelected] = useState("jobs");
  const [page, setPage] = useState<Page | null>(null);
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<{ col: string; dir: "asc" | "desc" } | null>(null);
  const [filter, setFilter] = useState<{ col: string; val: string } | null>(null);
  const [chains, setChains] = useState<Chain[] | null>(null);
  const [balances, setBalances] = useState<{ rows: number; valid: boolean; differences: number; problem: string | null } | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    getJson<{ groups: Group[] }>("/api/tables").then((r) => setGroups(r.groups)).catch((e: Error) => setError(e.message));
    getJson<Summary>("/api/summary").then(setSummary).catch(() => undefined);
  }, []);

  const verify = useCallback(() => {
    setChains(null);
    getJson<{ chains: Chain[]; balances: { rows: number; valid: boolean; differences: number; problem: string | null } }>("/api/integrity").then((r) => { setChains(r.chains); setBalances(r.balances); }).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(verify, [verify]);

  useEffect(() => {
    const qs = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
    if (sort) { qs.set("sort", sort.col); qs.set("dir", sort.dir); }
    if (filter) { qs.set("col", filter.col); qs.set("val", filter.val); }
    setLoading(true);
    getJson<Page>(`/api/tables/${selected}?${qs.toString()}`)
      .then((p) => { setPage(p); setError(null); })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [selected, offset, sort, filter]);

  const importsOn = useModuleOn("dataio");
  const choose = (name: string) => { setSelected(name); setOffset(0); setSort(null); setFilter(null); };
  const all = useMemo(() => groups.flatMap((g) => g.tables), [groups]);
  const current = all.find((t) => t.name === selected);

  return (
    <div className="min-h-dvh">
      <header className="border-b border-ink-700/60">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-6 gap-y-3 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="text-lg font-semibold tracking-tight">Data browser</span>
            <span className="text-sm text-mist-400">read-only</span>
          </div>
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            {chains === null ? (
              <span className="text-sm text-mist-400">Verifying hash chains…</span>
            ) : (
              chains.map((c) => (
                <span key={c.table_name} title={c.problem ?? `${c.rows_checked} rows recomputed from genesis`}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${c.valid ? "border-teal-400/40 text-teal-400" : "border-rose-400/50 text-rose-400"}`}>
                  <LockIcon /> {c.table_name} {c.valid ? "✓" : "✗"} <span className="text-mist-400">{c.rows_checked.toLocaleString("en-GB")}</span>
                </span>
              ))
            )}
            {balances && chains !== null && (
              <span title={balances.problem ?? `${balances.rows} balances compared with the ledger`} data-testid="balances-chip"
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${balances.valid ? "border-teal-400/40 text-teal-400" : "border-rose-400/50 text-rose-400"}`}>
                balances = ledger {balances.valid ? "✓" : "✗"} <span className="text-mist-400">{balances.rows.toLocaleString("en-GB")}</span>
              </span>
            )}
            <Link to="/data/balances" data-testid="balances-link" className="inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm text-mist-100">Balances</Link>
            <Link to="/data/access" data-testid="access-link" className="inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm text-mist-100">People and access</Link>
            <Link to="/data/registry" data-testid="registry-link" className="inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm text-mist-100">Registry</Link>
            <Link to="/data/segments" data-testid="segments-link" className="inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm text-mist-100">Segments</Link>
            {importsOn && <Link to="/data/imports" data-testid="imports-link" className="inline-flex min-h-11 items-center rounded-full bg-teal-400 px-4 text-sm font-semibold text-ink-950">Imports</Link>}
            <button onClick={verify} className="min-h-11 rounded-full bg-ink-800 px-4 text-sm text-mist-100 transition hover:bg-ink-700 active:scale-[0.98]">
              Verify integrity
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6">
        {summary && (
          <section className="mb-6 grid gap-4 lg:grid-cols-[2fr_1fr]">
            <div className="rounded-card border border-ink-700/60 bg-ink-900 p-5">
              <h2 className="mb-3 text-sm font-medium text-mist-400">Today · Sam Patel</h2>
              <ol className="space-y-2">
                {summary.samToday.map((j, i) => (
                  <li key={j.reference} className={`grid grid-cols-[3rem_1.75rem_minmax(0,1fr)] items-baseline gap-x-2 rounded-xl px-3 py-2 ${i === 0 ? "bg-teal-400/10 ring-1 ring-teal-400/30" : ""}`}>
                    <span className="font-mono text-sm text-mist-300">{j.start}</span>
                    <span className={`text-xs font-semibold ${j.priority === "P1" ? "text-rose-400" : "text-mist-400"}`}>{j.priority}</span>
                    <span className="flex min-w-0 flex-col gap-x-4 sm:flex-row sm:items-baseline sm:justify-between">
                      <span className="text-sm">{j.title}</span>
                      <span className="text-sm text-mist-400 sm:text-right">{j.site} · {j.asset}</span>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
            <div className="grid grid-cols-2 gap-4">
              {[
                ["Invoices", summary.finance.invoices.toLocaleString("en-GB")],
                ["Billed (net, group in £)", gbpFormat.format(Number(summary.finance.billed_net))],
                ["Trade debtors (group in £)", gbpFormat.format(Number(summary.finance.debtors))],
                ["Overdue invoices", String(summary.finance.overdue)],
              ].map(([label, value]) => (
                <div key={label} className="rounded-card border border-ink-700/60 bg-ink-900 p-4">
                  <div className="text-xs text-mist-400">{label}</div>
                  <div className="mt-1 text-2xl font-semibold tracking-tight">{value}</div>
                </div>
              ))}
            </div>
          </section>
        )}

        <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
          {/* Phone and tablet: a picker. Laptop: a sidebar. */}
          <label className="lg:hidden">
            <span className="mb-1 block text-xs text-mist-400">Table</span>
            <select value={selected} onChange={(e) => choose(e.target.value)}
              className="min-h-12 w-full rounded-xl border border-ink-700 bg-ink-900 px-3 text-base">
              {groups.map((g) => (
                <optgroup key={g.name} label={g.name}>
                  {g.tables.map((t) => <option key={t.name} value={t.name}>{t.name} ({t.rows.toLocaleString("en-GB")})</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <nav className="hidden lg:block">
            {groups.map((g) => (
              <div key={g.name} className="mb-5">
                <div className="mb-1.5 px-3 text-xs font-medium uppercase tracking-wider text-mist-400">{g.name}</div>
                {g.tables.map((tb) => (
                  <button key={tb.name} onClick={() => choose(tb.name)}
                    className={`flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-sm transition ${tb.name === selected ? "bg-ink-800 text-teal-400" : "text-mist-300 hover:bg-ink-900"}`}>
                    <span className="flex-1 truncate">{tb.name}{tb.kind === "view" && <span className="ml-1.5 text-xs text-mist-400">view</span>}</span>
                    {tb.appendOnly && <span className="text-amber-400" title="Append-only, hash-chained"><LockIcon /></span>}
                    <span className="font-mono text-xs text-mist-400">{tb.rows.toLocaleString("en-GB")}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>

          <section className="min-w-0">
            <div className="mb-4 flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-semibold tracking-tight">{selected}</h1>
              {current?.appendOnly && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/10 px-3 py-1 text-xs text-amber-400"><LockIcon /> append-only · hash-chained</span>
              )}
              {page && <span className="text-sm text-mist-400">{page.total.toLocaleString("en-GB")} rows</span>}
              {filter && (
                <button onClick={() => { setFilter(null); setOffset(0); }} className="min-h-11 rounded-full border border-teal-400/40 px-3 text-xs text-teal-400">
                  {filter.col} = {filter.val.length > 12 ? `${filter.val.slice(0, 12)}…` : filter.val} ✕
                </button>
              )}
              <div className="ml-auto flex items-center gap-2">
                <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  className="min-h-11 min-w-11 rounded-xl bg-ink-800 px-4 text-sm disabled:opacity-40">Prev</button>
                <span className="text-sm text-mist-400">{page ? `${page.total === 0 ? 0 : offset + 1}–${Math.min(offset + PAGE_SIZE, page.total)}` : ""}</span>
                <button disabled={!page || offset + PAGE_SIZE >= page.total} onClick={() => setOffset(offset + PAGE_SIZE)}
                  className="min-h-11 min-w-11 rounded-xl bg-ink-800 px-4 text-sm disabled:opacity-40">Next</button>
              </div>
            </div>
            <p className="mb-3 text-xs text-mist-400">Click a column heading to sort. Click a value to filter by it.</p>

            {error && <div className="mb-4 rounded-xl border border-rose-400/40 bg-rose-400/10 p-4 text-sm text-rose-400">{error}</div>}

            {page && (
              <div className={`transition-opacity ${loading ? "opacity-60" : ""}`}>
                {/* Laptop and tablet: a table that scrolls inside its card */}
                <div className="hidden overflow-x-auto rounded-card border border-ink-700/60 bg-ink-900 md:block">
                  <table className="w-full border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-ink-700">
                        {page.columns.map((c) => (
                          <th key={c.name} className="whitespace-nowrap px-3 py-0 text-left font-medium text-mist-400">
                            <button className="inline-flex min-h-11 min-w-11 items-center hover:text-mist-100" title={c.type}
                              onClick={() => { setSort({ col: c.name, dir: sort?.col === c.name && sort.dir === "asc" ? "desc" : "asc" }); setOffset(0); }}>
                              {c.name}{sort?.col === c.name ? (sort.dir === "asc" ? " ↑" : " ↓") : ""}
                            </button>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {page.rows.map((row, i) => (
                        <tr key={i} className="border-b border-ink-800 last:border-0 hover:bg-ink-850">
                          {page.columns.map((c) => {
                            const f = formatCell(row[c.name]);
                            return (
                              <td key={c.name} title={f.title}
                                onClick={() => { if (row[c.name] !== null && typeof row[c.name] !== "object") { setFilter({ col: c.name, val: String(row[c.name]) }); setOffset(0); } }}
                                className={`cursor-pointer whitespace-nowrap px-3 py-2 ${f.dim ? "text-ink-600" : ""} ${f.mono ? "font-mono text-xs text-mist-300" : ""}`}>
                                {f.text}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {/* Phone: one card per row */}
                <div className="space-y-3 md:hidden">
                  {page.rows.map((row, i) => (
                    <div key={i} className="rounded-card border border-ink-700/60 bg-ink-900 p-4">
                      <dl className="grid grid-cols-[minmax(0,40%)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
                        {page.columns.map((c) => {
                          const f = formatCell(row[c.name]);
                          return [
                            <dt key={`${c.name}-k`} className="truncate text-mist-400">{c.name}</dt>,
                            <dd key={`${c.name}-v`} className={`break-words ${f.dim ? "text-ink-600" : ""} ${f.mono ? "font-mono text-xs" : ""}`}>{f.text}</dd>,
                          ];
                        })}
                      </dl>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
