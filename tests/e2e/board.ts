// End-to-end: the Board screen at 1440 px. Asks the four suggested questions, opens "Show working", follows a record
// link, and checks the headline figures update live when an engineer completes a job.
// Uses the real model when ANTHROPIC_API_KEY is set (costs a few pence); otherwise a scripted stand-in replays
// known-good SQL so the screens can still be checked. Run with: npm run e2e:board
import "dotenv/config";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import puppeteer, { type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { LiveHub } from "../../server/src/live.js";
import { resetDictionaryCache } from "../../server/src/board/service.js";
import { ClaudeTranslator, type Plan, type Translator } from "../../server/src/board/translator.js";
import { freshDatabase, withDb } from "../helpers.js";
import { completeJob } from "../journey.js";
import { chromePath } from "./drive.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3103;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.resolve("e2e-output/board");

const QUESTIONS = [
  "Which sites cost us most in repeat visits this quarter?",
  "What is our first-time fix rate by engineer this month?",
  "Which customers have invoices overdue more than 30 days?",
  "Which assets are most likely to fail in the next 90 days?",
];

const CANNED: Record<string, Plan> = {
  [QUESTIONS[0]!]: { answerable: true, reason: "", assumptions: "Completed repeat visits since 1 October, costed at on-site hours times the internal rate plus parts", sql: "SELECT site_name, count(*) AS repeat_visits, round(sum(internal_cost), 2) AS repeat_visit_cost, string_agg(job_reference, ', ') AS job_references FROM reactive_visits WHERE is_repeat_visit AND completed_at >= date_trunc('quarter', current_date) GROUP BY site_name ORDER BY repeat_visit_cost DESC", chart: { type: "bar", label_column: "site_name", value_column: "repeat_visit_cost", value_format: "gbp" } },
  [QUESTIONS[1]!]: { answerable: true, reason: "", assumptions: "Reactive visits completed this calendar month", sql: "SELECT engineer_name, count(*) AS reactive_visits, round(100.0 * avg(fixed_first_time::int), 1) AS first_time_fix_pct FROM reactive_visits WHERE completed_at >= date_trunc('month', current_date) GROUP BY engineer_name ORDER BY first_time_fix_pct DESC, reactive_visits DESC", chart: { type: "bar", label_column: "engineer_name", value_column: "first_time_fix_pct", value_format: "percent" } },
  [QUESTIONS[2]!]: { answerable: true, reason: "", assumptions: "Sent invoices more than 30 days past their due date with money outstanding", sql: "SELECT customer_name, invoice_number, due_date, days_overdue, outstanding FROM invoices WHERE days_overdue > 30 ORDER BY days_overdue DESC", chart: { type: "table", label_column: "", value_column: "", value_format: "gbp" } },
  [QUESTIONS[3]!]: { answerable: true, reason: "", assumptions: "Highest failure-risk scores (heuristic: condition, age, fault history, sensor drift, open alerts)", sql: "SELECT asset_tag || ' ' || site_name AS asset, asset_type, condition_grade, age_years, reactive_jobs_12m, sensor_drift_pct, failure_risk_score FROM assets ORDER BY failure_risk_score DESC LIMIT 10", chart: { type: "bar", label_column: "asset", value_column: "failure_risk_score", value_format: "number" } },
};

class Canned implements Translator {
  readonly model = "scripted (no API key)";
  async plan({ question }: Parameters<Translator["plan"]>[0]) {
    const p = CANNED[question] ?? { answerable: false, reason: "Scripted mode only knows the four suggested questions.", sql: "", assumptions: "", chart: { type: "none" as const, label_column: "", value_column: "", value_format: "number" as const } };
    return { plan: p, refused: false, usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } };
  }
  async answer({ totalRows }: Parameters<Translator["answer"]>[0]) {
    return { answer: totalRows ? `Scripted answer: ${totalRows} rows (add ANTHROPIC_API_KEY for real answers).` : "No records match.", usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } };
  }
}

const results: { step: string; ok: boolean; detail?: string }[] = [];
function check(step: string, ok: boolean, detail?: string) {
  results.push({ step, ok, detail });
  console.log(`${ok ? "  ✓" : "  ✗"} ${step}${detail ? `: ${detail}` : ""}`);
}
async function noOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`${label}: no horizontal overflow`, overflow <= 0, overflow > 0 ? `${overflow}px too wide` : undefined);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (!existsSync(path.resolve("dist/web/index.html"))) throw new Error("Run `npm run build` first");
  const live = !!process.env.ANTHROPIC_API_KEY;
  console.log(live ? "Using the real model (ANTHROPIC_API_KEY is set)." : "No ANTHROPIC_API_KEY: using the scripted stand-in.");
  const db = await freshDatabase("northgate_e2e");
  resetDictionaryCache();
  const hub = new LiveHub(withDb(process.env.DATABASE_URL as string, "northgate_e2e"));
  await hub.start();
  const translator: Translator = live ? new ClaudeTranslator() : new Canned();
  const server = buildApp({ read: db.read, write: db.app, live: hub, board: { pool: db.board, translator } });
  await server.listen({ port: PORT, host: "127.0.0.1" });
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--no-first-run"] });
  const errors: string[] = [];
  const answers: { question: string; answer: string; sql: string; rows: number; seconds: number }[] = [];
  let page: Page | undefined;
  try {
    page = await browser.newPage();
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(`${ORIGIN}/board`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-testid=live-indicator]::-p-text(Live)");
    await page.waitForFunction(() => {
      const v = [...document.querySelectorAll("[data-testid=headline] p:nth-child(2)")].map((e) => e.textContent);
      return v.length === 3 && v.every((x) => x && x !== "–");
    }, { polling: 100 });
    await page.evaluate(() => { (window as unknown as { __noReload: boolean }).__noReload = true; });
    const before = await page.$$eval("[data-testid=headline] p:nth-child(2)", (els) => els.map((e) => e.textContent));
    await page.screenshot({ path: path.join(OUT, "01-board.png") });
    await noOverflow(page, "Board at 1440 px");

    // The sunburst (Prompt 20b): the group (the default) as two charts in their own currencies, never added; then one company.
    await page.waitForFunction(() => document.querySelectorAll("[data-testid=sunburst-total]").length === 2, { polling: 100 });
    const both = await page.$$eval("[data-testid=sunburst-total]", (els) => els.map((e) => e.textContent ?? ""));
    check("Board group shows each company in its own currency", both[0]!.includes("£") && both[1]!.includes("€"), both.join(" and "));
    await page.screenshot({ path: path.join(OUT, "01b-board-sunburst-group.png"), fullPage: true });
    await page.evaluate(() => localStorage.setItem("ngfm.entity", "NGFM-UK"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-testid=sunburst-total]");
    await page.select("[data-testid=sunburst-kind]", "assets");
    await page.waitForFunction(() => /closing balance/.test(document.querySelector("[data-testid=board-sunburst]")?.textContent ?? ""), { polling: 100 });
    const one = await page.$$eval("[data-testid=sunburst]", (els) => els.map((e) => e.getAttribute("data-company")));
    check("Board chart shows the chosen company", one.join() === "NGFM-UK", one.join(", "));
    await page.screenshot({ path: path.join(OUT, "01c-board-sunburst-uk.png"), fullPage: true });
    await noOverflow(page, "Board chart at 1440 px");
    await page.evaluate(() => localStorage.removeItem("ngfm.entity"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-testid=live-indicator]::-p-text(Live)");
    await page.waitForFunction(() => [...document.querySelectorAll("[data-testid=headline] p:nth-child(2)")].every((x) => x.textContent && x.textContent !== "–"), { polling: 100 });
    await page.evaluate(() => { (window as unknown as { __noReload: boolean }).__noReload = true; });

    for (const [i, q] of QUESTIONS.entries()) {
      const t0 = Date.now();
      await page.locator(`button::-p-text(${q})`).click();
      await page.waitForFunction((question) => {
        const a = document.querySelector("[data-testid=answer]");
        return !!a && a.textContent?.includes(question) && !document.body.innerText.includes("Thinking…");
      }, { timeout: 120_000, polling: 200 }, q);
      const answer = await page.$eval("[data-testid=answer-text]", (e) => e.textContent ?? "");
      await page.locator("[data-testid=show-working]").click();
      await page.waitForSelector("[data-testid=sql]");
      const sql = await page.$eval("[data-testid=sql]", (e) => e.textContent ?? "");
      const rows = await page.$$eval("[data-testid=answer] [data-testid=result-table] tbody tr", (r) => r.length);
      answers.push({ question: q, answer, sql, rows, seconds: (Date.now() - t0) / 1000 });
      check(`Q${i + 1} answered with SQL shown`, answer.length > 10 && /select/i.test(sql), `${rows} rows, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      await page.screenshot({ path: path.join(OUT, `0${i + 2}-q${i + 1}.png`), fullPage: true });
    }

    // Records behind an answer: follow the first invoice link from the overdue question
    await page.locator(`button::-p-text(${QUESTIONS[2]})`).click();
    await page.waitForFunction(() => !document.body.innerText.includes("Thinking…") && !!document.querySelector("[data-testid=answer]"), { timeout: 120_000, polling: 200 });
    const link = await page.$("[data-testid=answer] a[href^='/records/']");
    if (!link) await page.locator("[data-testid=show-working]").click();
    const href = await page.$eval("[data-testid=answer] a[href^='/records/']", (a) => a.getAttribute("href")).catch(() => null);
    check("Answer links to the underlying records", !!href, href ?? "no record link");

    // Live headline update: complete Sam's first job through the API, watch "Jobs completed today" change, no reload
    const jobs = (await (await fetch(`${ORIGIN}/api/engineer/today`)).json()) as { jobs: { id: string }[] };
    await completeJob(server, jobs.jobs[0]!.id, { parts: [{ code: "NG-BLR-0101", qty: 1 }] });
    const expected = String(Number(before[1]) + 1);
    await page.waitForFunction((want) => {
      const now = [...document.querySelectorAll("[data-testid=headline] p:nth-child(2)")].map((e) => e.textContent);
      return now[1] === want;
    }, { timeout: 10_000, polling: 100 }, expected);
    const after = await page.$$eval("[data-testid=headline] p:nth-child(2)", (els) => els.map((e) => e.textContent));
    check("Headline figures updated live without a reload", await page.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload === true), `jobs completed today ${before[1]} → ${after[1]}`);
    await page.screenshot({ path: path.join(OUT, "06-headlines-updated.png") });

    if (href) {
      await page.goto(`${ORIGIN}${href}`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("::-p-text(Read-only record)");
      await page.screenshot({ path: path.join(OUT, "07-record.png"), fullPage: true });
      await noOverflow(page, "Record page");
    }

    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.goto(`${ORIGIN}/board`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-testid=headline]");
    await noOverflow(page, "Board at 390 px");
    await page.screenshot({ path: path.join(OUT, "08-board-390.png"), fullPage: true });

    const logged = (await db.owner.query("SELECT count(*)::int n, sum(input_tokens)::int i, sum(output_tokens)::int o, sum(cache_read_tokens)::int c FROM board_questions")).rows[0];
    check("Every question logged", logged.n >= 5, `${logged.n} logged; tokens in ${logged.i}, out ${logged.o}, cache read ${logged.c}`);
    check("No console errors", errors.length === 0, errors.join(" | ") || undefined);
  } catch (err) {
    await page?.screenshot({ path: path.join(OUT, "failure.png"), fullPage: true }).catch(() => undefined);
    throw err;
  } finally {
    await browser.close();
    await server.close();
    await hub.stop();
    await db.close();
  }
  console.log("\nAnswers:");
  for (const a of answers) console.log(`\n• ${a.question}\n  ${a.answer}\n  (${a.rows} rows, ${a.seconds.toFixed(1)} s)\n  ${a.sql.replace(/\s+/g, " ")}`);
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots in ${OUT}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
