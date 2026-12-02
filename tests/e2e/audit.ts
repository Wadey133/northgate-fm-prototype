// End-to-end: fraud alerts on the Client Manager and Board screens, and the Auditor screen at 1440 px:
// verify integrity, the hidden demo tamper caught and restored, as-at date, sample and evidence pack, CSV exports.
// Run with: npm run e2e:audit   (builds first). Screenshots land in e2e-output/audit/.
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import puppeteer, { type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { LiveHub } from "../../server/src/live.js";
import { FraudDetector } from "../../server/src/fraud/detector.js";
import { freshDatabase, withDb } from "../helpers.js";
import { chromePath } from "./drive.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3104;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.resolve("e2e-output/audit");

const results: { step: string; ok: boolean; detail?: string }[] = [];
function check(step: string, ok: boolean, detail?: string) {
  results.push({ step, ok, detail });
  console.log(`${ok ? "  ✓" : "  ✗"} ${step}${detail ? `: ${detail}` : ""}`);
}
async function noOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`${label}: no horizontal overflow`, overflow <= 0, overflow > 0 ? `${overflow}px too wide` : undefined);
}
const text = (page: Page, sel: string) => page.$eval(sel, (e) => (e as HTMLElement).innerText);
const click = (page: Page, sel: string) => page.$eval(sel, (e) => (e as HTMLElement).click());
const until = (page: Page, fn: string, timeout = 15_000) => page.waitForFunction(fn, { timeout, polling: 100 });

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (!existsSync(path.resolve("dist/web/index.html"))) throw new Error("Run `npm run build` first");
  console.log("Seeding northgate_e2e…");
  const db = await freshDatabase("northgate_e2e");
  const live = new LiveHub(withDb(process.env.DATABASE_URL as string, "northgate_e2e"));
  await live.start();
  const detector = new FraudDetector(db.app);
  await detector.start(live);
  const server = buildApp({ read: db.read, write: db.app, live, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  await server.listen({ port: PORT, host: "127.0.0.1" });
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--no-first-run"] });
  const errors: string[] = [];
  let page: Page | undefined;
  try {
    page = await browser.newPage();
    page.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text()); });
    page.on("response", (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.setViewport({ width: 1440, height: 900 });

    // Client manager (Hannah): Dan's time claim at Calder DC Wakefield
    await page.goto(`${ORIGIN}/manager`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-testid=fraud-alerts] [data-alert=fraud_time_claim]");
    check("Client manager sees the time-claim alert", (await text(page, "[data-testid=fraud-alerts]")).includes("Dan Whitaker"));
    await click(page, "[data-alert=fraud_time_claim] [data-testid=alert-evidence-toggle]");
    await page.waitForSelector("[data-testid=alert-evidence] svg[role=img]");
    check("Evidence shows the map, arrival distance and events", /km away/.test(await text(page, "[data-testid=alert-evidence]")));
    await page.screenshot({ path: path.join(OUT, "01-manager-alert-evidence.png") });
    await page.$$eval("[data-alert=fraud_time_claim] button", (bs) => (bs.find((b) => b.textContent === "Assign reviewer") as HTMLButtonElement).click());
    await page.waitForSelector("select[aria-label=Reviewer]");
    const owen = await page.$$eval("select[aria-label=Reviewer] option", (os) => (os.find((o) => o.textContent?.startsWith("Nadia")) as HTMLOptionElement).value); // the Fraud reviewer
    await page.select("select[aria-label=Reviewer]", owen);
    await page.type("textarea[aria-label='Note for the reviewer']", "Please check Dan's location history for that morning.");
    await page.$$eval("[data-alert=fraud_time_claim] button", (bs) => (bs.find((b) => b.textContent === "Assign") as HTMLButtonElement).click());
    await until(page, `document.querySelector("[data-alert=fraud_time_claim]")?.innerText.includes("Reviewer: Nadia Qureshi")`);
    check("Reviewer assigned and shown", true);
    await noOverflow(page, "Manager with alerts");

    // Board: both alerts; explain the approval-limit one
    await page.goto(`${ORIGIN}/board`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-testid=fraud-alerts] [data-alert=fraud_approval_limit]");
    check("Board sees both alerts", (await page.$$("[data-testid=fraud-alerts] [data-alert]")).length === 2);
    await click(page, "[data-alert=fraud_approval_limit] [data-testid=alert-evidence-toggle]");
    await page.waitForSelector("[data-alert=fraud_approval_limit] [data-testid=alert-evidence]");
    check("Approval-limit evidence shows the compressor priced above catalogue", /above|catalogue/.test(await text(page, "[data-alert=fraud_approval_limit] [data-testid=alert-evidence]")));
    await page.screenshot({ path: path.join(OUT, "02-board-alerts.png") });
    await page.$$eval("[data-alert=fraud_approval_limit] button", (bs) => (bs.find((b) => b.textContent === "Mark as explained") as HTMLButtonElement).click());
    await page.type("textarea[aria-label=Explanation]", "Compressor price confirmed against the supplier's invoice; job genuinely took 9.5 hours.");
    await page.$$eval("[data-alert=fraud_approval_limit] button", (bs) => (bs.filter((b) => b.textContent === "Mark as explained").pop() as HTMLButtonElement).click());
    await until(page, `document.querySelector("[data-alert=fraud_approval_limit]")?.innerText.includes("Explained by Fiona Ashworth")`);
    check("Marked as explained, with the explanation shown", true);
    await page.screenshot({ path: path.join(OUT, "03-board-explained.png") });

    // Auditor: verify integrity
    await page.goto(`${ORIGIN}/auditor`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-testid=trial-balance]");
    await click(page, "[data-testid=verify]");
    await page.waitForSelector("[data-testid=verify-ok]", { timeout: 30_000 });
    const sealText = await text(page, "[data-testid=verify-ok]");
    const expected = (await db.owner.query("SELECT (SELECT count(*) FROM job_events) + (SELECT count(*) FROM ledger_entries) AS n")).rows[0].n;
    check("Verify shows the green seal with the real count", sealText.includes(`All ${Number(expected).toLocaleString("en-GB")} records verified: complete and unaltered`), sealText.split("\n")[0]);
    await page.screenshot({ path: path.join(OUT, "04-auditor-verified.png") });

    // Hidden demo control: tamper, catch, restore
    check("Demo controls hidden until Shift+D", (await page.$("[data-testid=demo-controls]")) === null);
    await page.keyboard.down("Shift");
    await page.keyboard.press("D");
    await page.keyboard.up("Shift");
    await page.waitForSelector("[data-testid=demo-controls]");
    await click(page, "[data-testid=demo-tamper]");
    await until(page, `document.querySelector("[data-testid=demo-controls]")?.innerText.includes("→")`);
    await click(page, "[data-testid=verify]");
    await page.waitForSelector("[data-testid=verify-broken]", { timeout: 30_000 });
    const brokenText = await text(page, "[data-testid=verify-broken]");
    check("Verification catches the tampered ledger row", /Integrity break in ledger entries at record #\d+/.test(brokenText), brokenText.split("\n")[0]);
    await until(page, `document.body.innerText.includes("Out of balance")`);
    check("Trial balance shows the tampered ledger out of balance", true);
    const second = await text(page, "[data-testid=balances-broken]");
    check("The balances raise a second alarm", /no longer equals its balances/.test(second) && /the ledger says/.test(second), second.split("\n")[1]);
    await page.screenshot({ path: path.join(OUT, "05-auditor-tamper-caught.png") });
    await click(page, "[data-testid=demo-restore]");
    await until(page, `!document.querySelector("[data-testid=demo-controls]")?.innerText.includes("→")`);
    await click(page, "[data-testid=verify]");
    await page.waitForSelector("[data-testid=verify-ok]", { timeout: 30_000 });
    check("After restore, everything verifies again", true);
    await page.keyboard.down("Shift");
    await page.keyboard.press("D");
    await page.keyboard.up("Shift");

    // As-at date
    const tbNow = await text(page, "[data-testid=trial-balance]");
    await page.$eval("[data-testid=as-at]", (el) => {
      const input = el as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "2026-06-30");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await until(page, `document.querySelector("[data-testid=trial-balance]")?.innerText !== ${JSON.stringify(tbNow)}`);
    check("As-at date changes the trial balance", true);
    await page.screenshot({ path: path.join(OUT, "06-auditor-as-at.png") });

    // Balances: the list, one account by segment, and down to its ledger lines; laptop then phone.
    const main = page.url();
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewport({ width: w, height: h });
      await page.goto(new URL("/data/balances", main).href);
      await page.waitForSelector("[data-testid=balance-accounts] [data-account='6410']");
      check(`${w}: balances agree with the ledger`, (await text(page, "[data-testid=balances-check]")).includes("agree with the ledger"));
      // The sunburst (Prompt 20b): costs by location, total as on Balances; zoom into a heading and back.
      await page.waitForSelector("[data-testid=sunburst-total]");
      await page.select("[data-testid=sunburst-segment]", "4");
      await until(page, `/Midlands/.test(document.querySelector("[data-testid=sunburst-table]")?.innerText ?? "")`);
      await page.$eval("[data-testid=sunburst-table] tbody button", (b) => (b as HTMLElement).click());
      await until(page, `!document.querySelector("[data-testid=sunburst-total]") && /Birmingham|Leeds|London/.test(document.querySelector("[data-testid=sunburst-table]")?.innerText ?? "")`);
      check(`${w}: the balances chart zooms into a heading`, true);
      await page.screenshot({ path: path.join(OUT, `balances-sunburst-${w}.png`), fullPage: true });
      await page.$eval("[data-testid=sunburst] svg [aria-label^='Back out']", (g) => (g as unknown as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
      await page.waitForSelector("[data-testid=sunburst-total]");
      check(`${w}: balances chart has no overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await click(page, "[data-account='6410']");
      await page.waitForSelector("[data-testid=balance-parts] li button");
      await page.select("[data-testid=balances-by]", "4");
      await until(page, `/LE01/.test(document.querySelector("[data-testid=balance-parts]")?.innerText ?? "")`);
      await page.$eval("[data-testid=balance-parts] li button", (b) => (b as HTMLElement).click());
      await until(page, `/line/.test(document.querySelector("[data-testid=balance-lines]")?.innerText ?? "") && !/Loading/.test(document.querySelector("[data-testid=balance-lines]").innerText)`);
      check(`${w}: a figure drills to its ledger lines`, (await text(page, "[data-testid=balance-lines]")).includes("Fuel card statement"));
      check(`${w}: balances have no overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.screenshot({ path: path.join(OUT, `balances-account-${w}.png`), fullPage: true });
    }
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(main);
    await page.waitForSelector("[data-testid=sample]");

    // Sample and evidence pack
    await page.type("input[aria-label=Seed]", "777");
    await click(page, "[data-testid=sample]");
    await page.waitForSelector("[data-testid=sample-results] li", { timeout: 60_000 });
    const n = (await page.$$("[data-testid=sample-results] li")).length;
    check("Sample of 10 invoices with check results", n === 10, `${n} invoices`);
    await page.screenshot({ path: path.join(OUT, "07-auditor-sample.png"), fullPage: true });
    const csvHref = await page.$eval("[data-testid=sample-csv]", (a) => (a as HTMLAnchorElement).href);
    const csv = await (await fetch(csvHref)).text();
    check("Sample exports to CSV", csv.split(/\r\n/).filter(Boolean).length === 11);
    const ledgerCsv = await (await fetch(await page.$eval("[data-testid=ledger-csv]", (a) => (a as HTMLAnchorElement).href))).text();
    check("Ledger exports to CSV", ledgerCsv.startsWith("seq,posted_at,entity_code,currency,account_code"), `${ledgerCsv.split(/\r\n/).filter(Boolean).length - 1} rows`);
    await page.$eval("[data-testid=sample-results] li a", (a) => (a as HTMLAnchorElement).click());
    await page.waitForSelector("[data-testid=pack-checks]");
    // Nine checks or more on a job invoice; eight on a contract fee invoice (23a/23b), one of them the planned visits.
    const packText = await text(page, "[data-testid=pack-checks]");
    const packChecks = (await page.$$("[data-testid=pack-checks] li")).length;
    check("Evidence pack assembled with checks", packChecks >= (/Planned maintenance delivered/.test(packText) ? 8 : 9), `${packChecks} checks`);
    await page.screenshot({ path: path.join(OUT, "08-evidence-pack.png"), fullPage: true });
    await noOverflow(page, "Evidence pack");

    // Phone width
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.goto(`${ORIGIN}/auditor`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-testid=trial-balance]");
    await noOverflow(page, "Auditor at 390 px");
    await page.screenshot({ path: path.join(OUT, "09-auditor-390.png"), fullPage: true });
    await page.goto(`${ORIGIN}/manager`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-testid=fraud-alerts]");
    await noOverflow(page, "Manager alerts at 390 px");
    check("No console errors", errors.length === 0, errors.join(" | ") || undefined);
  } catch (err) {
    await page?.screenshot({ path: path.join(OUT, "failure.png"), fullPage: true }).catch(() => undefined);
    throw err;
  } finally {
    await browser.close();
    detector.stop();
    await server.close();
    await live.stop();
    await db.close();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots in ${OUT}`);
  if (failed.length) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
