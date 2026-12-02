import type pg from "pg";
import { checkSql } from "./sqlGuard.js";
import type { Plan, Translator, Usage } from "./translator.js";

export interface BoardDeps {
  read: pg.Pool;      // app role, read-only transactions (dictionary, records)
  write: pg.Pool;     // app role, to log questions
  board: pg.Pool;     // northgate_board role: runs the model's SQL
  translator: Translator | null;
}

export class BoardError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

const MAX_ROWS = 500;
/** Board views for fixed screens only: never described to the model, so the SQL guard refuses them (026). */
export const NOT_FOR_ASK = ["account_balances"];
let dictionaryCache: { text: string; views: Set<string> } | null = null;

/** The data dictionary given to the model, built from the board views and their comments (deterministic order). */
export async function dictionary(db: pg.Pool) {
  if (dictionaryCache) return dictionaryCache;
  const r = await db.query(
    `SELECT c.relname AS view, obj_description(c.oid, 'pg_class') AS view_comment, a.attname AS col,
            format_type(a.atttypid, a.atttypmod) AS type, col_description(c.oid, a.attnum) AS col_comment
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'board'
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE c.relkind = 'v' AND NOT c.relname = ANY($1) ORDER BY c.relname, a.attnum`, [NOT_FOR_ASK]);
  const views = new Map<string, { comment: string; cols: string[] }>();
  for (const row of r.rows) {
    const v = views.get(row.view) ?? { comment: String(row.view_comment ?? ""), cols: [] as string[] };
    v.cols.push(`  - ${row.col} (${row.type})${row.col_comment ? `: ${row.col_comment}` : ""}`);
    views.set(row.view, v);
  }
  const text = [...views.entries()].map(([name, v]) => `board.${name}: ${v.comment}\n${v.cols.join("\n")}`).join("\n\n");
  dictionaryCache = { text, views: new Set(views.keys()) };
  return dictionaryCache;
}
export function resetDictionaryCache() {
  dictionaryCache = null;
}

async function runReadOnly(board: pg.Pool, sql: string) {
  const c = await board.connect();
  try {
    await c.query("BEGIN READ ONLY");
    await c.query("SET LOCAL statement_timeout = '3s'");
    const res = await c.query({ text: `SELECT * FROM (${sql}) AS answer LIMIT ${MAX_ROWS + 1}`, rowMode: "array" });
    const columns = res.fields.map((f) => f.name);
    const rows = (res.rows as unknown[][]).map((r) => Object.fromEntries(columns.map((col, i) => [col, r[i]])));
    return { columns, rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS };
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    c.release();
  }
}

export interface AskResult {
  id: string;
  question: string;
  outcome: "answered" | "no_data" | "unanswerable" | "rejected" | "error";
  answer: string;
  sql: string | null;
  assumptions: string;
  columns: string[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  chart: Plan["chart"] | null;
  model: string | null;
  durationMs: number;
}

/** The company the board member is looking at, as an instruction for the query (null = the whole group). */
export function scopeNote(entity: { code: string; name: string; currency: string } | null): string | undefined {
  if (!entity) return "The board member is looking at the whole group: for money across both companies use the _gbp columns, in pounds.";
  return `The board member is looking at ${entity.name}: unless the question names the other company or the group, limit results to entity_code = '${entity.code}', with amounts in ${entity.currency}.`;
}

export async function ask(deps: BoardDeps, question: string, user: { id: string; device: string }, scope?: string): Promise<AskResult> {
  const q = question.trim();
  if (q.length < 3 || q.length > 500) throw new BoardError("Ask a question of 3 to 500 characters");
  if (!deps.translator) throw new BoardError("Board questions need an Anthropic API key. Add ANTHROPIC_API_KEY to .env and restart.", 503);
  const t0 = Date.now();
  const today = (await deps.read.query("SELECT to_char(current_date, 'FMDay DD Month YYYY') AS d")).rows[0].d as string;
  const dict = await dictionary(deps.read);
  const usage: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  const add = (u: Usage) => { usage.inputTokens += u.inputTokens; usage.outputTokens += u.outputTokens; usage.cacheReadTokens += u.cacheReadTokens; };

  let result: Omit<AskResult, "id" | "durationMs" | "question" | "model">;
  try {
    let attempt: { sql: string; error: string } | undefined;
    let plan: Plan | null = null;
    let run: Awaited<ReturnType<typeof runReadOnly>> | null = null;
    let lastError = "";
    for (let i = 0; i < 2 && !run; i++) {
      const p = await deps.translator.plan({ question: q, today, dictionary: dict.text, scope, previousAttempt: attempt });
      add(p.usage);
      plan = p.plan;
      if (p.refused || !plan) throw new BoardError("The model declined or could not interpret this question.", 422);
      if (!plan.answerable) break;
      const guard = await checkSql(plan.sql, dict.views);
      if (!guard.ok) {
        lastError = guard.reason;
        attempt = { sql: plan.sql, error: `Rejected by the safety check: ${guard.reason}` };
        continue;
      }
      try {
        run = await runReadOnly(deps.board, guard.sql);
        plan = { ...plan, sql: guard.sql };
      } catch (err) {
        lastError = (err as Error).message;
        attempt = { sql: guard.sql, error: lastError };
      }
    }
    if (!plan) throw new BoardError("No plan", 500);
    if (!plan.answerable) {
      result = { outcome: "unanswerable", answer: plan.reason || "That can't be answered from the data the platform holds.", sql: null, assumptions: "", columns: [], rows: [], truncated: false, chart: null };
    } else if (!run) {
      const rejected = /safety check|not allowed|Only|Unknown or unapproved|Exactly one/.test(attempt?.error ?? "");
      result = { outcome: rejected ? "rejected" : "error", answer: rejected ? "That question would need a query outside the approved, read-only views, so it was not run." : "The query could not be run. Try rephrasing the question.", sql: plan.sql, assumptions: plan.assumptions, columns: [], rows: [], truncated: false, chart: null };
      result.answer += lastError ? ` (${lastError})` : "";
    } else {
      const a = await deps.translator.answer({ question: q, today, sql: plan.sql, assumptions: plan.assumptions, rows: run.rows, totalRows: run.rows.length });
      add(a.usage);
      result = {
        outcome: run.rows.length ? "answered" : "no_data",
        answer: a.answer ?? (run.rows.length ? `${run.rows.length} records match.` : "No records match that question."),
        sql: plan.sql, assumptions: plan.assumptions, columns: run.columns, rows: run.rows, truncated: run.truncated,
        chart: plan.chart.type === "none" || !run.rows.length ? null : plan.chart,
      };
    }
  } catch (err) {
    if (err instanceof BoardError && err.status !== 422) throw err;
    result = { outcome: "error", answer: err instanceof BoardError ? err.message : "Something went wrong answering that question.", sql: null, assumptions: "", columns: [], rows: [], truncated: false, chart: null };
    if (!(err instanceof BoardError)) console.error("board ask failed:", err);
  }

  const durationMs = Date.now() - t0;
  const logged = await deps.write.query(
    `INSERT INTO fm.board_questions (user_id, device_id, question, outcome, sql, row_count, answer, chart, model, input_tokens, output_tokens, cache_read_tokens, duration_ms, error)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
    [user.id, user.device, q, result.outcome, result.sql, result.rows.length, result.answer, result.chart ? JSON.stringify(result.chart) : null,
      deps.translator.model, usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, durationMs,
      result.outcome === "error" || result.outcome === "rejected" ? result.answer.slice(0, 1000) : null]);
  return { id: logged.rows[0].id, question: q, model: deps.translator.model, durationMs, ...result };
}

/** The three live headline figures. Fixed queries over the same approved views; no model involved. */
/** One company in its own currency, or the group (entity null) in pounds. */
export async function headlines(board: pg.Pool, entity: string | null = null) {
  const rev = entity ? "total_revenue" : "total_revenue_gbp";
  const r = await board.query(`
    SELECT (SELECT coalesce(sum(${rev}), 0) FROM revenue_by_month WHERE month = date_trunc('month', current_date)::date AND ($1::text IS NULL OR entity_code = $1)) AS revenue_month,
           (SELECT coalesce(sum(${rev}), 0) FROM revenue_by_month WHERE month = (date_trunc('month', current_date) - interval '1 month')::date AND ($1::text IS NULL OR entity_code = $1)) AS revenue_last_month,
           (SELECT count(*)::int FROM jobs WHERE completed_at::date = current_date AND ($1::text IS NULL OR entity_code = $1)) AS completed_today,
           (SELECT count(*)::int FROM jobs WHERE scheduled_start::date = current_date AND status <> 'cancelled' AND ($1::text IS NULL OR entity_code = $1)) AS scheduled_today,
           (SELECT round(100.0 * avg(v.fixed_first_time::int), 1) FROM reactive_visits v JOIN jobs j USING (job_id) WHERE v.completed_at >= date_trunc('month', current_date) AND ($1::text IS NULL OR j.entity_code = $1)) AS ftf_month,
           (SELECT count(*)::int FROM reactive_visits v JOIN jobs j USING (job_id) WHERE v.completed_at >= date_trunc('month', current_date) AND ($1::text IS NULL OR j.entity_code = $1)) AS reactive_month,
           (SELECT round(100.0 * avg(v.fixed_first_time::int), 1) FROM reactive_visits v JOIN jobs j USING (job_id) WHERE v.completed_at >= date_trunc('month', current_date) - interval '1 month' AND v.completed_at < date_trunc('month', current_date) AND ($1::text IS NULL OR j.entity_code = $1)) AS ftf_last,
           (SELECT count(*)::int FROM reactive_visits v JOIN jobs j USING (job_id) WHERE v.completed_at >= date_trunc('month', current_date) - interval '1 month' AND v.completed_at < date_trunc('month', current_date) AND ($1::text IS NULL OR j.entity_code = $1)) AS reactive_last,
           (SELECT currency FROM legal_entities WHERE entity_code = $1) AS currency`, [entity]);
  const h = r.rows[0];
  return {
    currency: (h.currency as string | null) ?? "GBP",
    revenueThisMonth: Number(h.revenue_month ?? 0),
    revenueLastMonth: Number(h.revenue_last_month ?? 0),
    jobsCompletedToday: h.completed_today,
    jobsScheduledToday: h.scheduled_today,
    // Before the month's first reactive visit is completed, last month's figure, labelled as such.
    firstTimeFixRate: (h.ftf_month ?? h.ftf_last) === null ? null : Number(h.ftf_month ?? h.ftf_last),
    firstTimeFixPeriod: h.ftf_month === null && h.ftf_last !== null ? ("last_month" as const) : ("this_month" as const),
    reactiveVisits: (h.ftf_month === null && h.ftf_last !== null ? h.reactive_last : h.reactive_month) as number,
  };
}

export async function history(read: pg.Pool) {
  const r = await read.query(
    `SELECT q.id, q.asked_at, q.question, q.outcome, q.answer, u.display_name AS asked_by FROM fm.board_questions q JOIN fm.users u ON u.id = q.user_id
      ORDER BY q.asked_at DESC LIMIT 12`);
  return r.rows.map((x) => ({ id: x.id, at: x.asked_at, question: x.question, outcome: x.outcome, answer: x.answer, askedBy: x.asked_by }));
}
