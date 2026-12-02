// Account balances (Prompt 20a): one company's accounts between two months, in its own currency; an account's months, its
// breakdown by one segment, and the ledger lines behind any figure. Says whether the balances agree with the ledger.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { getJson } from "../api";
import { useLive } from "../live";
import { dateTime, money } from "../manager/format";
import { Card, ErrorNote, PageSkeleton, Pill } from "../ui/kit";
import { periodOf, Sunburst, SunburstControls, type SunburstData } from "./Sunburst";

interface Sums { opening: number; debit: number; credit: number; closing: number; lines: number }
interface Setup { people: { id: string; name: string; role: string; company: string | null }[]; companies: { code: string; name: string; currency: string }[]; types: { code: string; name: string }[]; segments: { slot: number; name: string }[] }
interface Data {
  company: { code: string; name: string; currency: string }; from: string; to: string; by: number;
  check: { rows: number; valid: boolean; differences: number; problem: string | null };
  accounts: ({ account: string; name: string; type: string } & Sums)[];
  months: { month: string; debit: number; credit: number; closing: number; lines: number }[];
  parts: ({ value: string | null; name: string | null; of: number } & Sums)[];
}
interface Lines { total: number; debit: number; credit: number; lines: { seq: number; at: string; type: string; code: string; debit: number; credit: number; reason: string; who: string }[] }
const KEY = "ngfm.balancesUser";
const FIELD = "mt-1.5 block min-h-11 w-full min-w-0 rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm text-mist-100";
const monthName = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric" });

export function Balances() {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actor, setActor] = useState<string | null>(() => { try { return localStorage.getItem(KEY); } catch { return null; } });
  const [f, setF] = useState({ entity: "", account: "", type: "", from: "", to: "", by: "3" });
  const [drill, setDrill] = useState<{ title: string; q: Record<string, string> } | null>(null);
  const [lines, setLines] = useState<Lines | null>(null);
  const asked = useRef(0);
  const [chart, setChart] = useState({ kind: "costs", slot: 2 });
  const [sun, setSun] = useState<SunburstData | null>(null);
  const [sunError, setSunError] = useState<string | null>(null);
  const sunAsked = useRef(0);
  useEffect(() => { getJson<Setup>("/api/balances/setup").then(setSetup).catch((e: Error) => setError(e.message)); }, []);
  const me = setup?.people.find((p) => p.id === actor) ?? setup?.people.find((p) => p.name === "Imran Sadiq") ?? setup?.people[0];
  const meId = me?.id, own = me?.company ?? "";
  const entity = own || f.entity;
  const load = useCallback(() => {
    if (!meId) return;
    const n = ++asked.current;
    getJson<Data>(`/api/balances?${new URLSearchParams({ ...f, entity, actingUserId: meId })}`).then((r) => { if (n === asked.current) { setD(r); setError(null); } }).catch((e: Error) => { if (n === asked.current) setError(e.message); });
  }, [f, entity, meId]);
  useEffect(load, [load]);
  const loadSun = useCallback(() => {
    if (!meId || f.account) return;
    const n = ++sunAsked.current;
    const { account: _a, by: _b, ...page } = f;
    getJson<SunburstData>(`/api/balances/sunburst?${new URLSearchParams({ ...page, entity, actingUserId: meId, kind: chart.kind, slot: String(chart.slot) })}`)
      .then((r) => { if (n === sunAsked.current) { setSun(r); setSunError(null); } }).catch((e: Error) => { if (n === sunAsked.current) setSunError(e.message); });
  }, [f, entity, meId, chart]);
  useEffect(loadSun, [loadSun]);
  // Every posting is a job event, an invoice or an import: follow them.
  useLive((changes) => { if (!changes.length || changes.some((c) => ["invoices", "import_batches", "job_events", "fleet_work_orders"].includes(c.table))) { load(); loadSun(); } });
  useEffect(() => {
    setLines(null);
    if (!drill || !meId) return;
    getJson<Lines>(`/api/balances/lines?${new URLSearchParams({ ...f, entity, actingUserId: meId, ...drill.q })}`).then(setLines).catch((e: Error) => setError(e.message));
  }, [drill, meId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error && (!setup || !d)) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!setup || !d) return <PageSkeleton variant="list" label="Loading balances" />;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setDrill(null); setF({ ...f, [k]: e.target.value }); };
  const m = (v: number) => money(v, d.company.currency);
  const chosen = d.accounts.find((a) => a.account === f.account);
  const segment = setup.segments.find((s) => s.slot === d.by)?.name ?? "";
  const row = "flex w-full flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-3 text-left text-sm hover:bg-ink-850 min-h-11";
  const sums = (s: { debit: number; credit: number; closing: number }) => (
    <span className="flex flex-wrap gap-x-4 font-mono text-xs text-mist-300"><span>debit {m(s.debit)}</span><span>credit {m(s.credit)}</span><span className="text-sm text-mist-100">{m(s.closing)}</span></span>
  );

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6" data-testid="balances">
      <Link to="/data" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← Data</Link>
      <div className="mt-2 mb-6 flex flex-wrap items-end gap-4">
        <div className="mr-auto"><p className="text-sm text-mist-400">{d.company.name}, in {d.company.currency === "EUR" ? "euro" : "pounds"}</p><h1 className="text-3xl font-semibold tracking-tight">Balances</h1></div>
        <span data-testid="balances-check"><Pill tone={d.check.valid ? "teal" : "rose"}>{d.check.valid ? `${d.check.rows.toLocaleString("en-GB")} balances agree with the ledger` : "Balances do not agree with the ledger"}</Pill></span>
        <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-sm"><span className="text-mist-400">Acting as</span>
          <select value={meId} data-testid="balances-acting-as" className="min-h-11 w-full max-w-[22rem] min-w-0 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm sm:w-auto"
            onChange={(e) => { setDrill(null); setActor(e.target.value); setF({ ...f, entity: "" }); try { localStorage.setItem(KEY, e.target.value); } catch { /* fine */ } }}>
            {setup.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.role})</option>)}
          </select>
        </label>
      </div>
      {error && <div className="mb-4"><ErrorNote message={error} /></div>}
      {!d.check.valid && <div className="mb-4"><ErrorNote message={d.check.problem ?? "Balances differ from the ledger"} /></div>}

      <Card title="Show" className="mb-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-sm text-mist-300">Company{own ? <span className={`${FIELD} flex items-center`}>{d.company.name}</span> : <select value={d.company.code} onChange={set("entity")} className={FIELD} data-testid="balances-company">{setup.companies.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.currency})</option>)}</select>}</label>
          <label className="text-sm text-mist-300">From<input type="month" value={f.from || d.from} onChange={set("from")} className={FIELD} /></label>
          <label className="text-sm text-mist-300">To<input type="month" value={f.to || d.to} onChange={set("to")} className={FIELD} data-testid="balances-to" /></label>
          <label className="text-sm text-mist-300">Kind of posting<select value={f.type} onChange={set("type")} className={FIELD} data-testid="balances-type"><option value="">All</option>{setup.types.filter((t) => t.code !== "UNK").map((t) => <option key={t.code} value={t.code}>{t.name}</option>)}</select></label>
        </div>
      </Card>

      {!chosen && (
        <section className="mb-6 rounded-card border border-ink-700/60 bg-ink-900 p-5" data-testid="balances-sunburst">
          <header className="mb-4 flex flex-wrap items-center gap-3">
            <div className="mr-auto min-w-0"><h2 className="text-sm font-medium text-mist-300">Where it sits</h2>{sun && <p className="text-xs text-mist-400">{sun.label} by {sun.segment.toLowerCase()}, {periodOf(sun)}, in {sun.company.currency === "EUR" ? "euro" : "pounds"}</p>}</div>
            <SunburstControls kind={chart.kind} slot={chart.slot} segments={sun?.segments ?? [{ slot: 2, name: "Natural account" }]} onKind={(k) => setChart({ kind: k, slot: 2 })} onSlot={(s) => setChart({ ...chart, slot: s })} />
          </header>
          {sunError && <ErrorNote message={sunError} />}
          {sun ? <Sunburst d={sun} /> : !sunError && <p className="text-sm text-mist-400">Loading…</p>}
        </section>
      )}

      {!chosen ? (
        <section className="rounded-card border border-ink-700/60 bg-ink-900">
          <header className="border-b border-ink-800 px-5 py-4"><h2 className="text-sm font-medium text-mist-300">Accounts, {monthName(d.from)} to {monthName(d.to)}: movements and closing balance (credits are negative)</h2></header>
          <ul className="divide-y divide-ink-800" data-testid="balance-accounts">
            {d.accounts.map((a) => (
              <li key={a.account}><button className={row} onClick={() => { setDrill(null); setF({ ...f, account: a.account }); }} data-account={a.account}>
                <span className="font-mono text-mist-300">{a.account}</span><span className="min-w-0 flex-1 basis-44">{a.name}</span>{sums(a)}
              </button></li>
            ))}
          </ul>
        </section>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <button onClick={() => { setDrill(null); setF({ ...f, account: "" }); }} className="min-h-11 rounded-full border border-ink-600 px-4 text-sm" data-testid="all-accounts">← All accounts</button>
            <h2 className="text-xl font-semibold" data-testid="balance-title"><span className="font-mono">{chosen.account}</span> {chosen.name}</h2>
            <span className="text-sm text-mist-400">opening {m(chosen.opening)}, closing <span className="text-mist-100" data-testid="balance-closing">{m(chosen.closing)}</span></span>
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="min-w-0 rounded-card border border-ink-700/60 bg-ink-900">
              <header className="border-b border-ink-800 px-5 py-4"><h3 className="text-sm font-medium text-mist-300">By month</h3></header>
              <ul className="divide-y divide-ink-800" data-testid="balance-months">
                {d.months.map((x) => <li key={x.month}><button className={row} onClick={() => setDrill({ title: monthName(x.month), q: { month: x.month } })}><span className="min-w-0 flex-1 basis-24">{monthName(x.month)}</span>{sums(x)}</button></li>)}
              </ul>
            </section>
            <section className="min-w-0 rounded-card border border-ink-700/60 bg-ink-900">
              <header className="flex flex-wrap items-center gap-3 border-b border-ink-800 px-5 py-3"><h3 className="mr-auto text-sm font-medium text-mist-300">By</h3>
                <select value={f.by} onChange={set("by")} aria-label="Break down by" className="min-h-11 rounded-full border border-ink-700 bg-ink-850 px-3 text-sm" data-testid="balances-by">{setup.segments.map((s) => <option key={s.slot} value={s.slot}>{s.name}</option>)}</select></header>
              <ul className="divide-y divide-ink-800" data-testid="balance-parts">
                {d.parts.map((x) => <li key={x.value ?? ""}><button className={row} onClick={() => setDrill({ title: x.name ?? `No ${segment.toLowerCase()}`, q: { by: f.by, value: x.value ?? "" } })}><span className="min-w-0 flex-1 basis-32">{x.value && <span className="mr-2 font-mono text-mist-300">{x.value}</span>}{x.name ?? `No ${segment.toLowerCase()}`}</span>{sums(x)}</button></li>)}
              </ul>
              {(d.parts[0]?.of ?? 0) > d.parts.length && <p className="px-5 py-3 text-xs text-mist-400">The {d.parts.length} largest of {d.parts[0]!.of}.</p>}
            </section>
          </div>
          {drill && (
            <section className="mt-4 rounded-card border border-ink-700/60 bg-ink-900" data-testid="balance-lines">
              <header className="flex flex-wrap items-center gap-3 border-b border-ink-800 px-5 py-3"><h3 className="mr-auto text-sm font-medium text-mist-300">Ledger lines: {drill.title}</h3><button onClick={() => setDrill(null)} className="min-h-11 rounded-full border border-ink-600 px-4 text-sm">Close</button></header>
              {!lines ? <p className="px-5 py-4 text-sm text-mist-400">Loading…</p> : (
                <>
                  <p className="px-5 py-3 text-xs text-mist-400">{lines.total.toLocaleString("en-GB")} line{lines.total === 1 ? "" : "s"}: debit {m(lines.debit)}, credit {m(lines.credit)}{lines.total > lines.lines.length ? ` (the latest ${lines.lines.length} shown)` : ""}</p>
                  <ul className="divide-y divide-ink-800">
                    {lines.lines.map((l) => (
                      <li key={l.seq} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 px-5 py-3 text-sm">
                        <span className="w-28 shrink-0 font-mono text-xs text-mist-400">{dateTime(l.at)}</span>
                        <span className="min-w-0 flex-1 basis-56">{l.reason}<span className="block break-all font-mono text-[11px] text-mist-400">#{l.seq} · {l.type} · {l.code} · {l.who}</span></span>
                        <span className="font-mono">{l.debit ? `${m(l.debit)} debit` : `${m(l.credit)} credit`}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
