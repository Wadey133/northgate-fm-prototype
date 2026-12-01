import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { getJson, postJson } from "../api";
import { useLive } from "../live";
import { EmptyState, Card, ErrorNote, Lock, Pill, Tick } from "../ui/kit";
import { dateShort, dateTime, money } from "../manager/format";
import { EntitySwitcher, entityParam, useEntity } from "../entity";

interface Overview {
  asAt: string; auditor: string; earliest: string | null;
  entity: { code: string; name: string; shortName: string } | null;
  currency: string; converted: boolean;
  trialBalance: { code: string; name: string; type: string; debit: number; credit: number; balance: number }[];
  totals: { debit: number; credit: number };
  counts: { ledgerEntries: number; jobEvents: number };
  invoices: { status: string; count: number; gross: number }[];
}
interface LedgerRow { seq: number; posted_at: string; account_code: string; account_name: string; code: string; debit: number; credit: number; entity_code: string; currency: string; reason: string; posted_by: string; invoice_number: string | null; job_reference: string | null; hash: string }
interface Verify {
  valid: boolean; total: number; checkedAt: string; durationMs: number;
  balances: { rows: number; valid: boolean; differences: number; problem: string | null };
  chains: { table: string; rows: number; valid: boolean; firstBadSeq: number | null; problem: string | null; broken: { data: Record<string, unknown>; stored_hash: string; recomputed_hash: string; invoiceNumber: string | null } | null }[];
}
interface SampleRow { number: string; customer: string; site: string; status: string; gross: number; issueDate: string; jobs: string[]; result: string; passed: number; failed: number; checks: { name: string; status: string; detail: string }[] }
interface Drill { account: string; seg: number; rows: { value: string | null; name: string | null; entries: number; debit: number; credit: number; balance: number }[] }
interface DemoStatus { enabled: boolean; active: { seq: number; account: string; invoiceNumber: string | null; before: number; after: number }[] }

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const SEGMENTS: [string, string][] = [["3", "Cost centre"], ["4", "Location"], ["5", "Service line"], ["6", "Sub-analysis"], ["7", "Contract or job"], ["8", "Intercompany"]];
const STATUS: Record<string, string> = { draft: "Draft", pending_second_approval: "Awaiting second approval", approved: "Approved, not sent", sent: "Sent" };

function Seal() {
  return (
    <svg viewBox="0 0 64 64" className="size-16 shrink-0" aria-hidden="true">
      <circle cx="32" cy="32" r="29" fill="color-mix(in oklab, var(--color-teal-400) 16%, transparent)" stroke="var(--color-teal-400)" strokeWidth="2.5" />
      <circle cx="32" cy="32" r="22" fill="none" stroke="var(--color-teal-400)" strokeWidth="1" strokeDasharray="2 3" />
      <path d="m21 33 7 7 15-16" fill="none" stroke="var(--color-teal-400)" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Section({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return <Card title={<span className="text-base font-semibold text-mist-100">{title}</span>} aside={aside}>{children}</Card>;
}

export function Auditor() {
  const [asAt, setAsAt] = useState(today());
  const entity = useEntity();
  const [o, setO] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verify, setVerify] = useState<Verify | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [filters, setFilters] = useState({ account: "", seg: "", value: "", from: "", to: "", q: "", min: "" });
  const [offset, setOffset] = useState(0);
  const [ledger, setLedger] = useState<{ total: number; debits: number; credits: number; rows: LedgerRow[] } | null>(null);
  const [drillOn, setDrillOn] = useState<{ account: string; seg: string } | null>(null);
  const [drill, setDrill] = useState<Drill | null>(null);
  const [seed, setSeed] = useState("");
  const [sample, setSample] = useState<{ seed: number; invoices: SampleRow[] } | null>(null);
  const [sampling, setSampling] = useState(false);
  const [demo, setDemo] = useState<DemoStatus | null>(null);
  const [showDemo, setShowDemo] = useState(false);

  useEffect(() => {
    if (!drillOn) { setDrill(null); return; }
    let stale = false;
    getJson<Drill>(`/api/audit/drill?${new URLSearchParams({ asAt, account: drillOn.account, seg: drillOn.seg, ...(entityParam(entity) ? { entity } : {}) })}`)
      .then((d) => { if (!stale) setDrill(d); }).catch((e: Error) => { if (!stale) setError(e.message); });
    return () => { stale = true; };
  }, [drillOn, asAt, entity]);
  const qs = useCallback((extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ asAt, ...(entityParam(entity) ? { entity } : {}), ...Object.fromEntries(Object.entries(filters).filter(([k, v]) => v || (k === "value" && filters.seg))), ...extra });
    return p.toString();
  }, [asAt, filters, entity]);

  const loadOverview = useCallback(() => getJson<Overview>(`/api/audit/overview?asAt=${asAt}&entity=${entityParam(entity)}`).then(setO).catch((e: Error) => setError(e.message)), [asAt, entity]);
  const loadLedger = useCallback(() => getJson<typeof ledger>(`/api/audit/ledger?${qs({ limit: "25", offset: String(offset) })}`).then(setLedger).catch((e: Error) => setError(e.message)), [qs, offset]);
  useEffect(() => { void loadOverview(); }, [loadOverview]);
  useEffect(() => { void loadLedger(); }, [loadLedger]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "invoices" || c.table === "job_events")) { void loadOverview(); void loadLedger(); } });

  const loadDemo = useCallback(() => getJson<DemoStatus & { enabled: boolean }>("/api/demo/status").then((s) => setDemo(s.enabled ? s : null)).catch(() => setDemo(null)), []);
  useEffect(() => { void loadDemo(); }, [loadDemo]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.shiftKey && (e.key === "D" || e.key === "d") && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) setShowDemo((v) => !v); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const runVerify = async () => {
    setVerifying(true);
    setVerify(null);
    try {
      setVerify(await getJson<Verify>("/api/audit/verify"));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setVerifying(false);
    }
  };
  const runSample = async () => {
    setSampling(true);
    try {
      const r = await getJson<{ seed: number; invoices: SampleRow[] }>(`/api/audit/sample?asAt=${asAt}${seed ? `&seed=${seed}` : ""}`);
      setSample(r);
      setSeed(String(r.seed));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSampling(false);
    }
  };
  const demoAction = async (path: "tamper" | "restore") => {
    try {
      await postJson(`/api/demo/${path}`);
      await loadDemo();
      setVerify(null);
      // A direct database change sends no live notification, so refresh what the auditor is looking at.
      void loadLedger();
      void loadOverview();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const badSeq = verify?.chains.find((c) => c.table === "ledger_entries" && !c.valid)?.firstBadSeq ?? null;
  const balanced = o ? Math.abs(o.totals.debit - o.totals.credit) < 0.005 : false;
  const setF = (k: keyof typeof filters, v: string) => { setFilters({ ...filters, [k]: v }); setOffset(0); };

  return (
    <div className="mx-auto max-w-[1500px] px-4 py-6 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <p className="text-sm text-mist-400">Auditor{o ? ` · ${o.auditor}` : ""}</p>
          <h1 className="text-3xl font-semibold tracking-tight">Audit</h1>
        </div>
        <Pill><Lock className="size-3" /> Read-only: the database refuses writes from this screen</Pill>
        <EntitySwitcher className="lg:hidden" />
        <label className="flex items-center gap-2 text-sm">
          <span className="text-mist-400">Records as at</span>
          <input type="date" value={asAt} max={today()} min={o?.earliest ?? undefined} onChange={(e) => { if (e.target.value) { setAsAt(e.target.value); setOffset(0); } }}
            className="min-h-11 rounded-xl border border-ink-700 bg-ink-900 px-3 text-sm [color-scheme:dark]" data-testid="as-at" />
        </label>
      </div>
      <ErrorNote message={error} />

      <div className="mb-6 grid gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,0.8fr)]">
        <Section title="Integrity" aside={<span className="text-xs text-mist-400">job events, ledger and balances</span>}>
          {!verify && !verifying && <p className="mb-4 text-sm text-mist-300">Recompute the SHA-256 chain over every job event and ledger entry, from the very first record, and compare it with what was stored.</p>}
          {verifying && <p className="mb-4 flex items-center gap-3 text-sm text-mist-300"><span className="size-4 animate-spin rounded-full border-2 border-ink-600 border-t-teal-400" />Recomputing every hash…</p>}
          {verify?.valid && (
            <div className="mb-4 flex items-center gap-4" data-testid="verify-ok">
              <Seal />
              <div>
                <p className="text-lg font-semibold text-teal-400">All {verify.total.toLocaleString("en-GB")} records verified: complete and unaltered</p>
                <p className="text-xs text-mist-400">{verify.chains.map((c) => `${c.rows.toLocaleString("en-GB")} ${c.table.replace("_", " ")}`).join(" · ")} · {verify.balances.rows.toLocaleString("en-GB")} balances agree with the ledger · {(verify.durationMs / 1000).toFixed(2)} s · {dateTime(verify.checkedAt)}</p>
              </div>
            </div>
          )}
          {verify && !verify.balances.valid && (
            <div className="mb-4 rounded-xl border border-rose-400/50 bg-rose-400/10 p-4 text-sm" data-testid="balances-broken">
              <p className="text-base font-semibold text-rose-400">The ledger no longer equals its balances</p>
              <p className="mt-1 break-words text-mist-200">{verify.balances.problem}{verify.balances.differences > 1 ? ` (and ${verify.balances.differences - 1} more)` : ""}. The balances are kept separately as each entry is posted, so this is a second alarm.</p>
            </div>
          )}
          {verify && !verify.valid && verify.chains.filter((c) => !c.valid).map((c) => (
            <div key={c.table} className="mb-4 rounded-xl border border-rose-400/50 bg-rose-400/10 p-4 text-sm" data-testid="verify-broken">
              <p className="text-base font-semibold text-rose-400">Integrity break in {c.table.replace("_", " ")} at record #{c.firstBadSeq}</p>
              <p className="mt-1 text-mist-200">{c.problem}. The {Math.max(0, (c.firstBadSeq ?? c.rows + 1) - 1).toLocaleString("en-GB")} records before it verify; this one was changed outside the platform.</p>
              {c.broken && (
                <dl className="mt-3 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
                  {"debit" in c.broken.data && <><dt className="text-mist-400">Row now says</dt><dd>account {String(c.broken.data.seg2 ?? c.broken.data.account_code)} · Dr {money(Number(c.broken.data.debit))} · Cr {money(Number(c.broken.data.credit))} · {String(c.broken.data.reason)}</dd></>}
                  {c.broken.invoiceNumber && <><dt className="text-mist-400">Evidence</dt><dd><Link to={`/records/invoices/${c.broken.invoiceNumber}`} className="font-mono text-teal-400">{c.broken.invoiceNumber}</Link></dd></>}
                  <dt className="text-mist-400">Stored hash</dt><dd className="truncate font-mono" title={c.broken.stored_hash}>{c.broken.stored_hash}</dd>
                  <dt className="text-mist-400">Contents hash to</dt><dd className="truncate font-mono text-rose-400" title={c.broken.recomputed_hash}>{c.broken.recomputed_hash}</dd>
                </dl>
              )}
            </div>
          ))}
          <button onClick={() => void runVerify()} disabled={verifying} data-testid="verify"
            className="min-h-12 w-full rounded-2xl bg-teal-400 text-base font-semibold text-ink-950 shadow-[0_0_28px_-8px_var(--color-teal-400)] transition active:scale-[0.98] disabled:opacity-50">
            Verify integrity
          </button>
        </Section>

        <Section title={o?.entity ? `Trial balance · ${o.entity.name}` : "Trial balance · group in £"} aside={o && <span className={`text-xs ${balanced ? "text-teal-400" : "text-rose-400"}`}>{balanced ? "Debits = credits" : "Out of balance"}</span>}>
          {o && (
            <table className="w-full text-sm" data-testid="trial-balance">
              <tbody>
                {o.trialBalance.map((a) => (
                  <tr key={a.code} className="border-b border-ink-800 last:border-0">
                    <td className="font-mono text-xs text-mist-400">{a.code}</td>
                    <td><button onClick={() => setDrillOn((d) => (d?.account === a.code ? null : { account: a.code, seg: d?.seg ?? "4" }))} aria-expanded={drillOn?.account === a.code} className={`min-h-11 w-full text-left ${drillOn?.account === a.code ? "text-teal-400" : "hover:text-teal-400"}`} data-testid={`drill-${a.code}`}>{a.name}</button></td>
                    <td className="py-1.5 text-right font-mono">{a.balance >= 0 ? `Dr ${money(a.balance, o.currency)}` : `Cr ${money(-a.balance, o.currency)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {o && drillOn && (
            <div className="mt-3 rounded-xl bg-ink-850 p-3" data-testid="drill">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 basis-40">{drillOn.account} {o.trialBalance.find((a) => a.code === drillOn.account)?.name} by</span>
                <select value={drillOn.seg} onChange={(e) => setDrillOn({ ...drillOn, seg: e.target.value })} aria-label="Drill down by" className="min-h-11 rounded-xl border border-ink-700 bg-ink-900 px-3 text-sm" data-testid="drill-seg">
                  {SEGMENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              </div>
              <ul className="mt-2 max-h-72 divide-y divide-ink-800 overflow-y-auto text-sm">
                {drill && drill.account === drillOn.account && String(drill.seg) === drillOn.seg && drill.rows.map((r) => (
                  <li key={r.value ?? ""}>
                    <button onClick={() => { setFilters((f) => ({ ...f, account: drillOn.account, seg: drillOn.seg, value: r.value ?? "" })); setOffset(0); document.getElementById("audit-ledger")?.scrollIntoView({ behavior: "smooth" }); }} className="flex min-h-11 w-full items-center gap-3 text-left hover:text-teal-400">
                      <span className="min-w-0 flex-1">{r.value ? <><span className="font-mono text-xs text-mist-400">{r.value}</span> {r.name}</> : <span className="text-mist-400">Blank</span>}</span>
                      <span className="shrink-0 font-mono">{r.balance >= 0 ? `Dr ${money(r.balance, o.currency)}` : `Cr ${money(-r.balance, o.currency)}`}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {o && <p className="mt-2 text-xs text-mist-400">{o.counts.ledgerEntries.toLocaleString("en-GB")} ledger entries posted by {dateShort(o.asAt)}{o.converted ? ". Euro postings converted to pounds at each day's rate; each company's own books balance in its own currency." : ""}</p>}
        </Section>

        <Section title={`Invoices as at ${o ? dateShort(o.asAt) : ""}`}>
          <ul className="space-y-2 text-sm">
            {o?.invoices.map((s) => (
              <li key={s.status} className="flex justify-between gap-3"><span>{STATUS[s.status] ?? s.status}</span><span className="font-mono">{s.count} · {money(s.gross, o.currency)}</span></li>
            ))}
          </ul>
          <p className="mt-3 text-xs text-mist-400">Statuses rebuilt from the approval and adjustment log, as they stood on the date.</p>
        </Section>
      </div>

      <div className="mb-6 scroll-mt-20" id="audit-ledger">
        <Section title="Ledger" aside={<a href={`/api/audit/ledger.csv?${qs()}`} className="inline-flex min-h-11 items-center rounded-xl border border-ink-600 px-4 text-sm text-teal-400" data-testid="ledger-csv">Export CSV</a>}>
          <div className="mb-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <select value={filters.account} onChange={(e) => setF("account", e.target.value)} aria-label="Account" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm">
              <option value="">All accounts</option>
              {o?.trialBalance.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name}</option>)}
            </select>
            <input type="date" value={filters.from} onChange={(e) => setF("from", e.target.value)} aria-label="From" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm [color-scheme:dark]" />
            <input type="date" value={filters.to} onChange={(e) => setF("to", e.target.value)} aria-label="To" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm [color-scheme:dark]" />
            <input value={filters.q} onChange={(e) => setF("q", e.target.value)} placeholder="Search reason, invoice or job" aria-label="Search" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm" />
            <input value={filters.min} onChange={(e) => setF("min", e.target.value)} inputMode="decimal" placeholder="Minimum amount" aria-label="Minimum amount" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm" />
          </div>
          {filters.seg && (
            <p className="mb-3 flex flex-wrap items-center gap-3 text-sm" data-testid="segment-filter">
              <span>Only {SEGMENTS.find(([k]) => k === filters.seg)?.[1].toLowerCase()} <span className="font-mono text-xs">{filters.value || "blank"}</span></span>
              <button onClick={() => { setFilters((f) => ({ ...f, seg: "", value: "" })); setOffset(0); }} className="min-h-11 rounded-full border border-ink-600 px-4 text-sm">Show all</button>
            </p>
          )}
          {ledger && (
            <>
              <p className="mb-2 text-xs text-mist-400">{ledger.total.toLocaleString("en-GB")} entries{o?.entity ? ` · Dr ${money(ledger.debits, o.currency)} · Cr ${money(ledger.credits, o.currency)}` : " · choose a company to total them (each company keeps its own currency)"}</p>
              {ledger.rows.length === 0 && <EmptyState title="No ledger entries match" body="Try a wider date range, another account, or clear the search. Entries appear here the moment an invoice is approved." icon="∅" />}
              {/* Phone: one card per entry. Tablet and laptop: the full ledger table. */}
              <ul className="space-y-2 md:hidden" data-testid="ledger-cards">
                {ledger.rows.map((r) => (
                  <li key={r.seq} data-seq={r.seq} className={`rounded-xl border p-3 text-sm ${r.seq === badSeq ? "border-rose-400/60 bg-rose-400/15" : "border-ink-800 bg-ink-850"}`}>
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate"><span className="font-mono text-xs text-mist-400">#{r.seq}</span> {r.account_code} <span className="text-mist-400">{r.account_name}</span></span>
                      <span className={`shrink-0 font-mono ${r.seq === badSeq ? "text-rose-400" : ""}`}>{r.debit ? `Dr ${money(r.debit, r.currency)}` : `Cr ${money(r.credit ?? 0, r.currency)}`}</span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] break-all text-mist-400">{r.code}</p>
                    <p className="mt-1 text-mist-300">{r.reason}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-mist-400">
                      <span>{dateTime(r.posted_at)} · {r.posted_by}</span>
                      {r.invoice_number && <Link to={`/records/invoices/${r.invoice_number}`} className="inline-flex min-h-11 items-center font-mono text-teal-400">{r.invoice_number}</Link>}
                      {r.job_reference && <Link to={`/records/jobs/${r.job_reference}`} className="inline-flex min-h-11 items-center font-mono text-teal-400">{r.job_reference}</Link>}
                      <span className="font-mono text-[11px]" title={r.hash}>{r.hash.slice(0, 12)}…</span>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-sm" data-testid="ledger">
                  <thead><tr className="text-left text-xs text-mist-400">
                    {["#", "Posted", "Account", "Description", "Debit", "Credit", "By", "Evidence", "Hash"].map((h) => <th key={h} className="whitespace-nowrap px-2 py-2 font-medium">{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {ledger.rows.map((r) => (
                      <tr key={r.seq} className={`border-t border-ink-800 ${r.seq === badSeq ? "bg-rose-400/15 outline outline-1 outline-rose-400/60" : ""}`} data-seq={r.seq}>
                        <td className="px-2 py-2 font-mono text-xs text-mist-400">{r.seq}</td>
                        <td className="whitespace-nowrap px-2 py-2">{dateTime(r.posted_at)}</td>
                        <td className="whitespace-nowrap px-2 py-2">{r.account_code} <span className="text-mist-400">{r.account_name}</span><span className="block font-mono text-[11px] text-mist-400">{r.code}</span></td>
                        <td className="min-w-[16rem] px-2 py-2">{r.reason}</td>
                        <td className="px-2 py-2 text-right font-mono">{r.debit ? money(r.debit, r.currency) : ""}</td>
                        <td className={`px-2 py-2 text-right font-mono ${r.seq === badSeq ? "text-rose-400" : ""}`}>{r.credit ? money(r.credit, r.currency) : ""}</td>
                        <td className="whitespace-nowrap px-2 py-2 text-mist-300">{r.posted_by}</td>
                        <td className="whitespace-nowrap px-2 py-2">
                          {r.invoice_number && <Link to={`/records/invoices/${r.invoice_number}`} className="mr-2 font-mono text-teal-400">{r.invoice_number}</Link>}
                          {r.job_reference && <Link to={`/records/jobs/${r.job_reference}`} className="font-mono text-teal-400">{r.job_reference}</Link>}
                        </td>
                        <td className="max-w-[8rem] truncate px-2 py-2 font-mono text-[11px] text-mist-400" title={r.hash}>{r.hash.slice(0, 12)}…</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex items-center justify-end gap-2">
                <button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 25))} className="min-h-11 rounded-xl bg-ink-800 px-4 text-sm disabled:opacity-40">Previous</button>
                <span className="text-sm text-mist-400">{ledger.total ? `${offset + 1}–${Math.min(offset + 25, ledger.total)}` : "0"}</span>
                <button disabled={offset + 25 >= ledger.total} onClick={() => setOffset(offset + 25)} className="min-h-11 rounded-xl bg-ink-800 px-4 text-sm disabled:opacity-40">Next</button>
              </div>
            </>
          )}
        </Section>
      </div>

      <Section title="Sample" aside={sample && <a href={`/api/audit/sample.csv?asAt=${asAt}&seed=${sample.seed}`} className="inline-flex min-h-11 items-center rounded-xl border border-ink-600 px-4 text-sm text-teal-400" data-testid="sample-csv">Export CSV</a>}>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <p className="mr-auto text-sm text-mist-300">Pick 10 approved or sent invoices at random and assemble an evidence pack for each. The same seed always draws the same sample.</p>
          <input value={seed} onChange={(e) => setSeed(e.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="Seed (optional)" aria-label="Seed" className="min-h-11 w-36 rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm" />
          <button onClick={() => void runSample()} disabled={sampling} data-testid="sample" className="min-h-11 rounded-xl bg-ink-700 px-5 text-sm font-medium text-teal-400 disabled:opacity-50">{sampling ? "Assembling…" : "Draw sample"}</button>
        </div>
        {sample && (
          <ul className="divide-y divide-ink-800" data-testid="sample-results">
            {sample.invoices.map((s) => (
              <li key={s.number} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                <Link to={`/auditor/packs/${s.number}`} className="font-mono text-teal-400">{s.number}</Link>
                <span className="min-w-0 flex-1 truncate text-sm">{s.customer} · {s.site} · {s.jobs.join(", ")}</span>
                <span className="font-mono text-sm">{money(s.gross)}</span>
                {s.result === "clean" ? <Pill tone="teal"><Tick className="size-3" /> {s.passed} checks passed</Pill> : <Pill tone="rose">{s.failed} exception{s.failed === 1 ? "" : "s"}</Pill>}
                <Link to={`/auditor/packs/${s.number}`} className="min-h-11 content-center text-sm text-teal-400">Evidence pack ›</Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {showDemo && demo?.enabled && (
        <aside className="fixed right-4 bottom-4 z-40 w-[min(360px,calc(100vw-2rem))] rounded-2xl border border-dashed border-amber-400/60 bg-ink-950/95 p-4 shadow-2xl" data-testid="demo-controls">
          <p className="text-xs font-semibold uppercase tracking-wider text-amber-400">Demo controls · simulated direct database change</p>
          <p className="mt-1 text-xs text-mist-400">Changes one ledger amount directly in the database, bypassing the platform. Exists only in demo mode. Shift+D hides this.</p>
          {demo.active.map((t) => <p key={t.seq} className="mt-2 text-sm">Ledger #{t.seq}{t.invoiceNumber ? ` (${t.invoiceNumber})` : ""}: {money(t.before)} → <span className="text-rose-400">{money(t.after)}</span></p>)}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button onClick={() => void demoAction("tamper")} disabled={demo.active.length > 0} className="min-h-11 rounded-xl border border-rose-400/50 text-sm text-rose-400 disabled:opacity-40" data-testid="demo-tamper">Tamper with a row</button>
            <button onClick={() => void demoAction("restore")} disabled={demo.active.length === 0} className="min-h-11 rounded-xl border border-teal-400/50 text-sm text-teal-400 disabled:opacity-40" data-testid="demo-restore">Restore</button>
          </div>
        </aside>
      )}
    </div>
  );
}
