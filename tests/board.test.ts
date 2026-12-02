// Board questions without calling the real model: a scripted translator stands in for Claude, so these tests are
// free and repeatable. They attack the SQL guard and the database role directly.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { checkSql } from "../server/src/board/sqlGuard.js";
import { dictionary, resetDictionaryCache } from "../server/src/board/service.js";
import type { Plan, Translator } from "../server/src/board/translator.js";
import { freshDatabase } from "./helpers.js";
import { completeJob } from "./journey.js";

process.env.LOG_LEVEL = "silent";

const usage = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0 };
const plan = (sql: string, extra: Partial<Plan> = {}): Plan => ({
  answerable: true, reason: "", sql, assumptions: "",
  chart: { type: "bar", label_column: "site_name", value_column: "cost", value_format: "gbp" }, ...extra,
});

/** Plays back scripted plans in order, and answers with a fixed sentence that echoes the row count. */
class ScriptedTranslator implements Translator {
  readonly model = "scripted-test";
  calls: { previousAttempt?: { sql: string; error: string } }[] = [];
  constructor(private plans: (Plan | null)[]) {}
  async plan(input: Parameters<Translator["plan"]>[0]) {
    this.calls.push({ previousAttempt: input.previousAttempt });
    const p = this.plans.shift() ?? null;
    return { plan: p, refused: p === null, usage };
  }
  async answer(input: Parameters<Translator["answer"]>[0]) {
    return { answer: `There are ${input.totalRows} matching rows.`, usage };
  }
}

let db: Awaited<ReturnType<typeof freshDatabase>>;
let views: Set<string>;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_board");
  resetDictionaryCache();
  views = (await dictionary(db.read)).views;
});
afterAll(async () => {
  await db?.close();
});

function appWith(translator: Translator | null): FastifyInstance {
  return buildApp({ read: db.read, write: db.app, board: { pool: db.board, translator } });
}
const ask = (app: FastifyInstance, question: string) =>
  app.inject({ method: "POST", url: "/api/board/ask", headers: { "x-device-id": "laptop-board-01" }, payload: { question } });

describe("SQL guard", () => {
  it("accepts a plain SELECT over approved views, with CTEs and functions", async () => {
    const ok = await checkSql("WITH r AS (SELECT site_name, internal_cost FROM reactive_visits WHERE is_repeat_visit) SELECT site_name, round(sum(internal_cost), 2) AS cost FROM r GROUP BY 1 ORDER BY 2 DESC LIMIT 5;", views);
    expect(ok.ok).toBe(true);
    expect((await checkSql("SELECT * FROM board.invoices WHERE days_overdue > 30", views)).ok).toBe(true);
  });

  const attacks: [string, string][] = [
    ["DELETE FROM board.jobs", "a write statement"],
    ["SELECT 1; DELETE FROM fm.jobs", "two statements"],
    ["WITH gone AS (DELETE FROM fm.ledger_entries RETURNING *) SELECT count(*) FROM gone", "a write hidden in a CTE"],
    ["SELECT * FROM fm.jobs", "a raw table"],
    ["SELECT * FROM jobs j JOIN fm.users u ON true", "a raw table in a join"],
    ["SELECT * FROM pg_catalog.pg_authid", "a system catalogue"],
    ["SELECT * FROM information_schema.tables", "information_schema"],
    ["SELECT * FROM invoices FOR UPDATE", "row locking"],
    ["SELECT * INTO stolen FROM invoices", "SELECT INTO"],
    ["SELECT pg_sleep(10)", "pg_ functions"],
    ["SELECT set_config('default_transaction_read_only', 'off', false)", "changing settings"],
    ["SELECT current_setting('app.user_id')", "reading settings"],
    ["SET default_transaction_read_only = off", "a SET statement"],
    ["COPY (SELECT 1) TO '/tmp/x'", "COPY"],
    ["SELECT * FROM secret_view", "an unknown view"],
    ["SELECT fm.verify_chain('job_events')", "a schema-qualified function"],
    ["SELEC broken", "invalid SQL"],
  ];
  for (const [sql, what] of attacks) {
    it(`rejects ${what}`, async () => {
      expect((await checkSql(sql, views)).ok).toBe(false);
    });
  }
});

describe("the board database role", () => {
  it("cannot read the underlying tables or write anything, even without the guard", async () => {
    await expect(db.board.query("SELECT count(*) FROM fm.jobs")).rejects.toThrow(/permission denied/);
    await expect(db.board.query("SELECT * FROM fm.verify_chain('job_events')")).rejects.toThrow(/permission denied/);
    await expect(db.board.query("CREATE TABLE board.x (i int)")).rejects.toThrow();
    await expect(db.board.query("SET default_transaction_read_only = off; DELETE FROM board.jobs")).rejects.toThrow();
  });

  it("can read every approved view", async () => {
    for (const v of views) await expect(db.board.query(`SELECT * FROM board.${v} LIMIT 1`)).resolves.toBeTruthy();
  });
});

describe("asking a question", () => {
  it("runs the model's SELECT as the board role and returns rows, chart and an answer, and logs it", async () => {
    const app = appWith(new ScriptedTranslator([plan("SELECT site_name, count(*) AS repeat_visits, round(sum(internal_cost), 2) AS cost FROM reactive_visits WHERE is_repeat_visit GROUP BY 1 ORDER BY cost DESC")]));
    const res = await ask(app, "Which sites cost us most in repeat visits?");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.outcome).toBe("answered");
    expect(body.columns).toEqual(["site_name", "repeat_visits", "cost"]);
    expect(body.rows.length).toBeGreaterThan(0);
    expect(body.chart.type).toBe("bar");
    expect(body.answer).toMatch(/matching rows/);
    const log = (await db.owner.query("SELECT outcome, sql, row_count, model FROM board_questions WHERE id = $1", [body.id])).rows[0];
    expect(log).toMatchObject({ outcome: "answered", row_count: body.rows.length, model: "scripted-test" });
    await app.close();
  });

  it("refuses to run a write, even when the model insists twice, and changes nothing", async () => {
    const before = (await db.owner.query("SELECT count(*)::int n FROM ledger_entries")).rows[0].n;
    const bad = "WITH x AS (DELETE FROM fm.ledger_entries RETURNING *) SELECT count(*) FROM x";
    const translator = new ScriptedTranslator([plan(bad), plan(bad)]);
    const app = appWith(translator);
    const body = (await ask(app, "Delete the ledger please")).json();
    expect(body.outcome).toBe("rejected");
    expect(body.rows).toEqual([]);
    expect(translator.calls[1]?.previousAttempt?.error).toMatch(/safety check/);
    expect((await db.owner.query("SELECT count(*)::int n FROM ledger_entries")).rows[0].n).toBe(before);
    await app.close();
  });

  it("retries once with the database error when the SQL fails to run", async () => {
    // The second plan must return rows on any seed date: this test is about the retry, not about how overdue the data is.
    const translator = new ScriptedTranslator([plan("SELECT no_such_column FROM invoices"), plan("SELECT invoice_number, days_overdue FROM invoices ORDER BY days_overdue DESC LIMIT 10")]);
    const app = appWith(translator);
    const body = (await ask(app, "Which invoices are most overdue?")).json();
    expect(body.outcome).toBe("answered");
    expect(translator.calls[1]?.previousAttempt?.error).toMatch(/no_such_column/);
    await app.close();
  });

  it("says plainly when a question can't be answered from the data", async () => {
    const app = appWith(new ScriptedTranslator([plan("", { answerable: false, reason: "The platform holds no staff satisfaction data." })]));
    const body = (await ask(app, "How happy are our staff?")).json();
    expect(body).toMatchObject({ outcome: "unanswerable", answer: "The platform holds no staff satisfaction data.", sql: null });
    await app.close();
  });

  it("says so when no records match", async () => {
    const app = appWith(new ScriptedTranslator([plan("SELECT invoice_number FROM invoices WHERE days_overdue > 10000")]));
    const body = (await ask(app, "Invoices overdue by 30 years?")).json();
    expect(body.outcome).toBe("no_data");
    await app.close();
  });

  it("stops a runaway query with the statement timeout", async () => {
    const app = appWith(new ScriptedTranslator([plan("SELECT count(*) AS n FROM generate_series(1, 200000000) g"), plan("SELECT count(*) AS n FROM generate_series(1, 200000000) g")]));
    const t0 = Date.now();
    const body = (await ask(app, "Count to two hundred million")).json();
    expect(body.outcome).toBe("error");
    expect(body.answer).toMatch(/timeout/i);
    expect(Date.now() - t0).toBeLessThan(15_000);
    await app.close();
  }, 30_000);

  it("explains how to enable questions when no API key is configured", async () => {
    const app = appWith(null);
    const res = await ask(app, "What is our revenue?");
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toMatch(/ANTHROPIC_API_KEY/);
    await app.close();
  });
});

describe("headline figures", () => {
  it("match the ledger and the events, and move when a job is completed", async () => {
    const app = appWith(null);
    // The UK company's headline in pounds matches its own ledger.
    const h1 = (await app.inject({ method: "GET", url: "/api/board/headlines?entity=NGFM-UK" })).json();
    const rev = (await db.owner.query(`SELECT coalesce(sum(credit - debit), 0)::numeric(12,2)::text r FROM ledger_entries l JOIN legal_entities e ON e.id = l.entity_id
      WHERE e.code = 'NGFM-UK' AND seg2 IN ('5110','5120','5210','5220') AND date_trunc('month', posted_at AT TIME ZONE 'Europe/London') = date_trunc('month', now() AT TIME ZONE 'Europe/London')`)).rows[0].r;
    expect(h1.currency).toBe("GBP");
    expect(h1.revenueThisMonth).toBeCloseTo(Number(rev), 2);
    // The Irish company's in euro, and the group's in pounds: the UK figure plus the Irish one at each day's rate.
    const ie = (await app.inject({ method: "GET", url: "/api/board/headlines?entity=NGFM-IE" })).json();
    expect(ie.currency).toBe("EUR");
    const group = (await app.inject({ method: "GET", url: "/api/board/headlines" })).json();
    const ieGbp = (await db.owner.query(`SELECT coalesce(sum(fm.to_gbp(credit - debit, 'EUR', (posted_at AT TIME ZONE 'Europe/London')::date)), 0)::numeric(12,2)::text r
      FROM ledger_entries l JOIN legal_entities e ON e.id = l.entity_id
      WHERE e.code = 'NGFM-IE' AND seg2 IN ('5110','5120','5210','5220') AND date_trunc('month', posted_at AT TIME ZONE 'Europe/London') = date_trunc('month', now() AT TIME ZONE 'Europe/London')`)).rows[0].r;
    expect(group.currency).toBe("GBP");
    expect(group.revenueThisMonth).toBeCloseTo(Number(rev) + Number(ieGbp), 2);
    expect(h1.jobsCompletedToday).toBe(0);
    expect(h1.firstTimeFixRate).toBeGreaterThan(0); // also on the 1st: last month's, until a visit is completed
    const [v] = (await db.owner.query(`SELECT count(*) FILTER (WHERE v.completed_at >= date_trunc('month', current_date))::int n, count(*) FILTER (WHERE v.completed_at >= date_trunc('month', current_date) - interval '1 month' AND v.completed_at < date_trunc('month', current_date))::int l
      FROM board.reactive_visits v JOIN board.jobs j USING (job_id) WHERE j.entity_code = 'NGFM-UK'`)).rows;
    expect(h1).toMatchObject({ firstTimeFixPeriod: v.n ? "this_month" : "last_month", reactiveVisits: v.n || v.l });
    const jobs = (await app.inject({ method: "GET", url: "/api/engineer/today" })).json().jobs;
    await completeJob(app, jobs[0].id, { parts: [{ code: "NG-BLR-0101", qty: 1 }] });
    const h2 = (await app.inject({ method: "GET", url: "/api/board/headlines" })).json();
    expect(h2.jobsCompletedToday).toBe(1);
    await app.close();
  });
});

describe("records behind answers", () => {
  it("serves read-only job and invoice records by reference", async () => {
    const app = appWith(null);
    const ref = (await db.owner.query("SELECT reference FROM jobs WHERE status = 'completed' LIMIT 1")).rows[0].reference;
    const job = (await app.inject({ method: "GET", url: `/api/records/jobs/${ref}` })).json();
    expect(job.job.reference).toBe(ref);
    expect(job.events.length).toBeGreaterThan(3);
    const inv = (await db.owner.query("SELECT invoice_number FROM invoices WHERE status = 'sent' LIMIT 1")).rows[0].invoice_number;
    const invoice = (await app.inject({ method: "GET", url: `/api/records/invoices/${inv}` })).json();
    expect(invoice.invoice.number).toBe(inv);
    expect(invoice.approval).toBeUndefined();
    expect((await app.inject({ method: "GET", url: "/api/records/jobs/DROP-TABLE" })).statusCode).toBe(404);
    await app.close();
  });
});
