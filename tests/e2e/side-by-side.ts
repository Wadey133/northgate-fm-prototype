// End-to-end: the two-device demo. An engineer tab at 390 px completes Sam's first job while a client manager tab
// at 1440 px watches. The draft invoice must appear on the laptop by itself (SSE fed by Postgres LISTEN/NOTIFY),
// with no reload, and the invoice must show its evidence, certificate and ledger postings on approval.
// Run with: npm run e2e:side-by-side   (builds first). Screenshots land in e2e-output/side-by-side/.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { LiveHub } from "../../server/src/live.js";
import { freshDatabase, withDb } from "../helpers.js";
import { button, chromePath, clickWhenEnabled, driveJob, type JobPoints } from "./drive.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3102;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.resolve("e2e-output/side-by-side");

const results: { step: string; ok: boolean; detail?: string }[] = [];
function check(step: string, ok: boolean, detail?: string) {
  results.push({ step, ok, detail });
  console.log(`${ok ? "  ✓" : "  ✗"} ${step}${detail ? `: ${detail}` : ""}`);
}

async function noOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`${label}: no horizontal overflow`, overflow <= 0, overflow > 0 ? `${overflow}px too wide` : undefined);
}

async function composite(browser: Browser, phonePng: string, laptopPng: string, caption: string, file: string) {
  const b64 = (p: string) => readFileSync(p).toString("base64");
  const page = await browser.newPage();
  await page.setViewport({ width: 1960, height: 1040 });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:#05080c;font-family:system-ui,sans-serif;color:#b6c2d1">
    <div style="display:flex;gap:32px;align-items:flex-start;padding:28px 32px">
      <div><div style="margin-bottom:10px;font-size:14px">Phone · Engineer · 390 px</div>
        <img src="data:image/png;base64,${b64(phonePng)}" style="width:390px;border:1px solid #243041;border-radius:28px"></div>
      <div><div style="margin-bottom:10px;font-size:14px">Laptop · Client manager · 1440 px</div>
        <img src="data:image/png;base64,${b64(laptopPng)}" style="width:1440px;border:1px solid #243041;border-radius:12px"></div>
    </div>
    <div style="padding:0 32px 24px;font-size:15px;color:#14e0c8">${caption}</div></body></html>`);
  await page.screenshot({ path: file, fullPage: true });
  await page.close();
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (!existsSync(path.resolve("dist/web/index.html"))) throw new Error("Run `npm run build` first");
  console.log("Seeding northgate_e2e…");
  const db = await freshDatabase("northgate_e2e");
  const live = new LiveHub(withDb(process.env.DATABASE_URL as string, "northgate_e2e"));
  await live.start();
  const server = buildApp({ read: db.read, write: db.app, live });
  await server.listen({ port: PORT, host: "127.0.0.1" });
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--no-first-run"] });
  const errors: string[] = [];
  let phone: Page | undefined;
  let laptop: Page | undefined;
  try {
    await browser.defaultBrowserContext().overridePermissions(ORIGIN, ["geolocation"]);
    laptop = await browser.newPage();
    phone = await browser.newPage();
    for (const p of [laptop, phone]) {
      p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      p.on("pageerror", (e) => errors.push(String(e)));
    }
    await laptop.setViewport({ width: 1440, height: 900 });
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    const today = (await (await fetch(`${ORIGIN}/api/engineer/today`)).json()) as { jobs: { id: string; reference: string }[] };
    const first = today.jobs[0];
    if (!first) throw new Error("No jobs today");
    const points = (await (await fetch(`${ORIGIN}/api/engineer/jobs/${first.id}`)).json()) as JobPoints;

    console.log("Laptop: client manager dashboard…");
    await laptop.goto(`${ORIGIN}/manager`, { waitUntil: "domcontentloaded" });
    await laptop.waitForSelector("[data-testid=live-indicator]::-p-text(Live)");
    await laptop.evaluate(() => { (window as unknown as { __noReload: boolean }).__noReload = true; });
    const readyBefore = await laptop.$$eval("[data-testid=ready-to-bill] [data-invoice]", (els) => els.map((e) => e.getAttribute("data-invoice")));
    await noOverflow(laptop, "Laptop dashboard");
    await laptop.screenshot({ path: path.join(OUT, "laptop-1-before.png") });

    console.log("Phone: Sam completes the boiler job…");
    await phone.bringToFront();
    await phone.goto(`${ORIGIN}/engineer/jobs/${first.id}`, { waitUntil: "networkidle0" });
    let signOffAt = 0;
    await driveJob(phone, points, {
      outDir: OUT,
      onWorking: async () => {
        await laptop!.waitForSelector(`[data-job="${first.reference}"]::-p-text(Work)`, { timeout: 10_000 });
        check("Laptop activity feed shows Sam working, live", true);
        await laptop!.screenshot({ path: path.join(OUT, "laptop-2-in-progress.png") });
        await phone!.screenshot({ path: path.join(OUT, "phone-2-working.png") });
        await phone!.bringToFront(); // screenshots activate a tab; keep the phone in front while driving it
      },
      beforeSignOff: async () => {
        await phone!.screenshot({ path: path.join(OUT, "phone-3-sign-off.png") });
        signOffAt = Date.now();
      },
    });

    await laptop.waitForFunction((before) => {
      const now = [...document.querySelectorAll("[data-testid=ready-to-bill] [data-invoice]")].map((e) => e.getAttribute("data-invoice"));
      return now.some((n) => !(before as string[]).includes(n as string));
    }, { timeout: 15_000, polling: 100 }, readyBefore);
    const latency = Date.now() - signOffAt;
    check("Draft invoice appeared in Ready to bill without a refresh", true, `${(latency / 1000).toFixed(1)} s after tapping Sign off`);
    check("Invoice appeared within 5 seconds", latency < 5000);
    check("Laptop page was never reloaded", await laptop.evaluate(() => (window as unknown as { __noReload?: boolean }).__noReload === true));
    await laptop.waitForSelector(`[data-job="${first.reference}"]::-p-text(Complete)`, { timeout: 10_000 });
    check("Activity feed moved the job to complete", true);
    await new Promise((r) => setTimeout(r, 400));
    await laptop.screenshot({ path: path.join(OUT, "laptop-3-invoice-arrived.png") });
    await phone.screenshot({ path: path.join(OUT, "phone-4-complete.png") });
    await composite(browser, path.join(OUT, "phone-2-working.png"), path.join(OUT, "laptop-2-in-progress.png"),
      "Sam is working on the phone; the laptop's live feed shows it without a refresh.", path.join(OUT, "side-by-side-1-working.png"));
    await composite(browser, path.join(OUT, "phone-4-complete.png"), path.join(OUT, "laptop-3-invoice-arrived.png"),
      `Sign-off on the phone; the draft invoice appeared in Ready to bill ${(latency / 1000).toFixed(1)} s later, built from the job's events, stock movements and contract rates.`,
      path.join(OUT, "side-by-side-2-invoice.png"));

    console.log("Laptop: open the invoice, check evidence, approve…");
    await laptop.bringToFront(); // background tabs don't run animation frames, which clicks wait on
    const newNumber = (await laptop.$$eval("[data-testid=ready-to-bill] [data-invoice]", (els) => els.map((e) => e.getAttribute("data-invoice")))).find((n) => !readyBefore.includes(n));
    await laptop.$eval(`[data-invoice="${newNumber}"]`, (a) => (a as HTMLAnchorElement).click());
    await laptop.waitForSelector("[data-testid=invoice-number]");
    const lineTypes = await laptop.$$eval("[data-line]", (els) => els.map((e) => e.getAttribute("data-line")));
    check("Invoice lines: call-out, labour, parts", lineTypes.join(",") === "callout,labour,parts", lineTypes.join(","));
    await laptop.$eval("[data-line=labour] button", (b) => (b as HTMLButtonElement).click());
    await laptop.waitForSelector("[data-testid=evidence]::-p-text(Work finished)");
    check("Labour line shows its work start and end events", (await laptop.$$("[data-testid=evidence] .font-mono.text-teal-400")).length >= 2);
    check("Certificate filed and linked", (await laptop.$("[data-testid=certificate]")) !== null);
    await laptop.screenshot({ path: path.join(OUT, "laptop-4-invoice-evidence.png"), fullPage: true });
    await noOverflow(laptop, "Laptop invoice");
    const certHref = await laptop.$eval("[data-testid=certificate]", (a) => (a as HTMLAnchorElement).href);
    const certRes = await fetch(certHref);
    check("Certificate is a PDF", certRes.headers.get("content-type") === "application/pdf");

    await clickWhenEnabled(laptop, "Approve");
    await laptop.waitForSelector("[data-testid=ledger] li");
    const ledger = await laptop.$$eval("[data-testid=ledger] li", (els) => els.map((e) => e.textContent ?? ""));
    check("Approval posted ledger entries (debtors, sales, VAT)", ledger.length === 3, ledger.map((l) => l.slice(0, 30)).join(" | "));
    await laptop.screenshot({ path: path.join(OUT, "laptop-5-approved.png"), fullPage: true });
    const bal = (await db.owner.query("SELECT (sum(debit) - sum(credit))::text d FROM ledger_entries")).rows[0];
    check("Ledger still balances", bal?.d === "0.00");

    // Phone width for the manager screens
    await laptop.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await laptop.goto(`${ORIGIN}/manager`, { waitUntil: "domcontentloaded" });
    await laptop.waitForSelector("[data-testid=ready-to-bill]");
    await noOverflow(laptop, "Manager dashboard at 390 px");
    await laptop.screenshot({ path: path.join(OUT, "manager-390.png"), fullPage: true });
    check("No console errors", errors.length === 0, errors.join(" | ") || undefined);
  } catch (err) {
    await laptop?.screenshot({ path: path.join(OUT, "failure-laptop.png"), fullPage: true }).catch(() => undefined);
    await phone?.screenshot({ path: path.join(OUT, "failure-phone.png"), fullPage: true }).catch(() => undefined);
    throw err;
  } finally {
    await browser.close();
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
