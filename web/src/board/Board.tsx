import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { EmptyState, ErrorNote, Lock, Pill } from "../ui/kit";
import { LiveDot } from "../manager/ActingAs";
import { ago, money0 } from "../manager/format";
import { EntitySwitcher, entityParam, useEntity } from "../entity";
import { BarChart, chartData, LineChart, type ValueFormat } from "./Chart";
import { FraudAlerts } from "../alerts/FraudAlerts";
import { BoardSunburst } from "./BoardSunburst";

interface Headlines {
  revenueThisMonth: number; revenueLastMonth: number; jobsCompletedToday: number; jobsScheduledToday: number;
  firstTimeFixRate: number | null; firstTimeFixPeriod: "this_month" | "last_month"; reactiveVisits: number; aiConfigured: boolean; me: { name: string };
  currency: string; entity: { code: string; name: string; currency: string } | null;
}
interface Answer {
  id: string; question: string; outcome: "answered" | "no_data" | "unanswerable" | "rejected" | "error"; answer: string;
  sql: string | null; assumptions: string; columns: string[]; rows: Record<string, unknown>[]; truncated: boolean;
  chart: { type: "bar" | "line" | "table" | "none"; label_column: string; value_column: string; value_format: ValueFormat } | null;
  model: string | null; durationMs: number;
}
interface Past { id: string; at: string; question: string; outcome: string; answer: string; askedBy: string }

const SUGGESTIONS = [
  "Which sites cost us most in repeat visits this quarter?",
  "What is our first-time fix rate by engineer this month?",
  "Which customers have invoices overdue more than 30 days?",
  "Which assets are most likely to fail in the next 90 days?",
];


function Tile({ label, value, caption, pulse }: { label: string; value: string; caption: string; pulse: boolean }) {
  return (
    <div className={`rounded-card border border-ink-700/60 bg-ink-900 px-6 py-5 transition ${pulse ? "animate-[flash_2.5s_ease-out]" : ""}`} data-testid="headline">
      <p className="text-sm text-mist-400">{label}</p>
      <p className="mt-1 text-4xl font-semibold tracking-tight tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-mist-400">{caption}</p>
    </div>
  );
}

function cell(col: string, v: unknown) {
  if (v === null || v === undefined) return <span className="text-ink-600">–</span>;
  const s = String(v);
  if (col === "job_reference" && /^NG-\d{6}$/.test(s)) return <Link to={`/records/jobs/${s}`} className="font-mono text-teal-400 hover:underline">{s}</Link>;
  if (col === "invoice_number" && /^INV-\d{6}$/.test(s)) return <Link to={`/records/invoices/${s}`} className="font-mono text-teal-400 hover:underline">{s}</Link>;
  if (col === "job_references") {
    return <span className="flex flex-wrap gap-x-2">{s.split(/,\s*/).map((r) => /^NG-\d{6}$/.test(r) ? <Link key={r} to={`/records/jobs/${r}`} className="font-mono text-teal-400 hover:underline">{r}</Link> : <span key={r}>{r}</span>)}</span>;
  }
  if (/_id$/.test(col) && /^[0-9a-f-]{36}$/.test(s)) return <span className="font-mono text-xs text-mist-400" title={s}>{s.slice(0, 8)}</span>;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return new Date(s).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: s.endsWith("T00:00:00.000Z") ? undefined : "short", timeZone: "Europe/London" });
  if (typeof v === "boolean") return v ? "yes" : "no";
  return s;
}

function ResultTable({ a }: { a: Answer }) {
  return (
    <>
    {/* Phone: one card per row, every column labelled. */}
    <ul className="max-h-[520px] space-y-2 overflow-auto md:hidden" data-testid="result-cards">
      {a.rows.map((r, i) => (
        <li key={i} className="rounded-xl border border-ink-800 bg-ink-850 px-3 py-2">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-sm">
            {a.columns.map((c) => <div key={c} className="contents"><dt className="py-0.5 text-xs text-mist-400">{c.replace(/_/g, " ")}</dt><dd className="min-w-0 break-words py-0.5 text-right">{cell(c, r[c])}</dd></div>)}
          </dl>
        </li>
      ))}
    </ul>
    <div className="hidden max-h-[420px] overflow-auto rounded-xl border border-ink-800 md:block">
      <table className="w-full border-collapse text-sm" data-testid="result-table">
        <thead className="sticky top-0 bg-ink-850">
          <tr>{a.columns.map((c) => <th key={c} className="whitespace-nowrap px-3 py-2 text-left font-medium text-mist-400">{c.replace(/_/g, " ")}</th>)}</tr>
        </thead>
        <tbody>
          {a.rows.map((r, i) => (
            <tr key={i} className="border-t border-ink-800">
              {a.columns.map((c) => <td key={c} className="whitespace-nowrap px-3 py-2">{cell(c, r[c])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

function AnswerCard({ a }: { a: Answer }) {
  const [working, setWorking] = useState(false);
  const data = a.chart && (a.chart.type === "bar" || a.chart.type === "line") ? chartData(a.rows, a.chart.label_column, a.chart.value_column) : null;
  const tone = a.outcome === "answered" ? "teal" : a.outcome === "no_data" ? "neutral" : "amber";
  const label = { answered: "Answered from the records", no_data: "No matching records", unanswerable: "Can't be answered from the data", rejected: "Not run: outside the approved views", error: "Could not answer" }[a.outcome];
  return (
    <section className="rounded-card border border-ink-700/60 bg-ink-900 p-6" data-testid="answer">
      <p className="text-sm text-mist-400">{a.question}</p>
      <p className="mt-3 text-2xl leading-snug font-medium tracking-tight" data-testid="answer-text">{a.answer}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-mist-400">
        <Pill tone={tone}>{label}</Pill>
        {a.assumptions && <span>Interpreted as: {a.assumptions}</span>}
      </div>

      {data && data.length > 0 && (
        <div className="mt-6">
          {a.chart!.type === "line" && data.length > 1
            ? <LineChart data={data} format={a.chart!.value_format} title={a.question} />
            : <BarChart data={data.slice(0, 15)} format={a.chart!.value_format} title={a.question} />}
          {a.chart!.type !== "line" && data.length > 15 && <p className="mt-2 text-xs text-mist-400">Top 15 shown; all {data.length} rows are in Show working.</p>}
        </div>
      )}
      {!data && a.rows.length > 0 && <div className="mt-6"><ResultTable a={a} /></div>}

      {a.sql && (
        <div className="mt-6 border-t border-ink-800 pt-4">
          <button onClick={() => setWorking(!working)} aria-expanded={working} data-testid="show-working"
            className="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-teal-400">
            <span className={`transition ${working ? "rotate-90" : ""}`}>›</span> {working ? "Hide working" : "Show working"}
          </button>
          {working && (
            <div className="mt-3 space-y-4">
              <p className="flex items-start gap-2 text-xs text-mist-400">
                <span className="mt-0.5 text-amber-400"><Lock className="size-3" /></span>
                Run as the read-only database role northgate_board, which can only read the approved board views, inside a read-only transaction that was rolled back, with a 3-second limit. {a.rows.length} row{a.rows.length === 1 ? "" : "s"}{a.truncated ? " (capped at 500)" : ""} · {(a.durationMs / 1000).toFixed(1)} s · query written by {a.model}.
              </p>
              <pre className="whitespace-pre-wrap break-words rounded-xl bg-ink-950 p-4 font-mono text-xs leading-relaxed text-mist-300" data-testid="sql">{a.sql}</pre>
              {a.rows.length > 0 && (
                <div>
                  <p className="mb-2 text-xs text-mist-400">Records used. Job and invoice references open the underlying record.</p>
                  <ResultTable a={a} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function Board() {
  const [h, setH] = useState<Headlines | null>(null);
  const [pulse, setPulse] = useState(false);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [past, setPast] = useState<Past[]>([]);
  const prev = useRef<string>("");

  const entity = useEntity();
  const loadHeadlines = useCallback(async () => {
    try {
      const next = await getJson<Headlines>(`/api/board/headlines?entity=${entityParam(entity)}`);
      const key = `${next.revenueThisMonth}|${next.jobsCompletedToday}|${next.firstTimeFixRate}`;
      if (prev.current && prev.current !== key) {
        setPulse(true);
        setTimeout(() => setPulse(false), 2500);
      }
      prev.current = key;
      setH(next);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [entity]);
  const loadPast = useCallback(() => getJson<{ questions: Past[] }>("/api/board/history").then((r) => setPast(r.questions)).catch(() => undefined), []);
  useEffect(() => { void loadHeadlines(); void loadPast(); }, [loadHeadlines, loadPast]);
  const connected = useLive(() => void loadHeadlines());

  const submit = async (q: string, e?: FormEvent) => {
    e?.preventDefault();
    const text = q.trim();
    if (text.length < 3 || asking) return;
    setQuestion(text);
    setAsking(text);
    setError(null);
    setAnswer(null);
    try {
      setAnswer(await postJson<Answer>("/api/board/ask", { question: text, entity: entityParam(entity) }));
      void loadPast();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
    } finally {
      setAsking(null);
    }
  };

  const ftf = h?.firstTimeFixRate;
  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <p className="text-sm text-mist-400">Board{h ? ` · ${h.me.name}` : ""} · {h?.entity ? h.entity.name : "Whole group, figures in £"}</p>
          <h1 className="text-3xl font-semibold tracking-tight">Ask the business</h1>
        </div>
        <EntitySwitcher className="lg:hidden" />
        <LiveDot connected={connected} />
      </div>

      <div className="mb-8 grid gap-4 md:grid-cols-3">
        <Tile label={h?.entity ? "Revenue this month" : "Group revenue this month"} value={h ? money0(h.revenueThisMonth, h.currency) : "–"} pulse={pulse}
          caption={h ? `Net of VAT, from the ledger${h.entity ? "" : ", both companies in £ at each day's rate"} · last month ${money0(h.revenueLastMonth, h.currency)}` : ""} />
        <Tile label="Jobs completed today" value={h ? String(h.jobsCompletedToday) : "–"} pulse={pulse}
          caption={h ? `of ${h.jobsScheduledToday} scheduled · from engineers' departure events` : ""} />
        <Tile label="First-time fix rate" value={ftf === null || ftf === undefined ? "–" : `${ftf.toFixed(1)}%`} pulse={pulse}
          caption={h ? `${h.firstTimeFixPeriod === "last_month" ? "Last month (none completed yet this month)" : "This month"} · ${h.reactiveVisits} reactive visits · no repeat within 30 days` : ""} />
      </div>

      <FraudAlerts scope="board" />

      <BoardSunburst entity={entity} />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-6">
          <form onSubmit={(e) => void submit(question, e)} className="rounded-card border border-ink-700/60 bg-ink-900 p-2 focus-within:border-teal-400/50">
            <label htmlFor="ask" className="sr-only">Ask a question</label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <textarea id="ask" rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={500}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(question); } }}
                placeholder="Ask anything about jobs, sites, assets, invoices or revenue…"
                className="min-h-16 flex-1 resize-none bg-transparent px-4 py-3 text-lg placeholder:text-mist-400 focus:outline-none" />
              <button type="submit" disabled={!!asking || question.trim().length < 3 || h?.aiConfigured === false} data-testid="ask-button"
                className="min-h-14 rounded-2xl bg-teal-400 px-8 text-base font-semibold text-ink-950 shadow-[0_0_28px_-8px_var(--color-teal-400)] transition active:scale-[0.98] disabled:bg-ink-700 disabled:text-mist-400 disabled:shadow-none">
                {asking ? "Thinking…" : "Ask"}
              </button>
            </div>
          </form>
          <div className="flex flex-wrap gap-2">
            {SUGGESTIONS.map((s) => (
              <button key={s} onClick={() => void submit(s)} disabled={!!asking || h?.aiConfigured === false}
                className="min-h-11 rounded-full border border-ink-700 bg-ink-900 px-4 text-left text-sm text-mist-300 transition hover:border-teal-400/40 hover:text-mist-100 disabled:opacity-50">
                {s}
              </button>
            ))}
          </div>

          {h?.aiConfigured === false && (
            <ErrorNote message="Board questions need an Anthropic API key. Add ANTHROPIC_API_KEY to .env and restart the app. The headline figures above work without it." />
          )}
          <ErrorNote message={error} />

          {asking && (
            <section className="rounded-card border border-ink-700/60 bg-ink-900 p-6" aria-live="polite">
              <p className="text-sm text-mist-400">{asking}</p>
              <div className="mt-4 flex items-center gap-3 text-mist-300">
                <span className="size-4 animate-spin rounded-full border-2 border-ink-600 border-t-teal-400" />
                Writing a read-only query against the approved views, running it, and reading the results…
              </div>
            </section>
          )}
          {answer && <AnswerCard a={answer} />}
        </div>

        <aside className="min-w-0">
          <h2 className="mb-3 text-xs font-medium uppercase tracking-wider text-mist-400">Recently asked</h2>
          {past.length === 0 && <EmptyState title="No questions asked yet" body="Ask about revenue, margins, overdue payments, compliance or engineer performance. Every answer comes from the records, with the query shown." icon="?" />}
          <ul className="space-y-2">
            {past.map((p) => (
              <li key={p.id}>
                <button onClick={() => void submit(p.question)} disabled={!!asking} className="block w-full rounded-xl bg-ink-900 px-4 py-3 text-left transition hover:bg-ink-850 disabled:opacity-60">
                  <span className="block text-sm">{p.question}</span>
                  <span className="mt-1 block truncate text-xs text-mist-400">{ago(p.at)} · {p.answer}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs leading-relaxed text-mist-400">Every question, its query and its answer is kept in an append-only log.</p>
        </aside>
      </div>
    </div>
  );
}


