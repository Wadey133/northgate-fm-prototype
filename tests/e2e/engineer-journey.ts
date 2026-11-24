// End-to-end: Sam Patel's first job on a 390 px phone, from "Start next job" to "Job complete".
// Uses its own database (northgate_e2e) and serves the built app on port 3101, so dev data is untouched.
// Run with: npm run e2e:engineer   (builds first). Screenshots land in e2e-output/.
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import puppeteer, { type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { freshDatabase } from "../helpers.js";
import { button, chromePath, clickWhenEnabled, driveJob, type JobPoints } from "./drive.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3101;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.resolve("e2e-output");

const results: { step: string; ok: boolean; detail?: string }[] = [];
function check(step: string, ok: boolean, detail?: string) {
  results.push({ step, ok, detail });
  console.log(`${ok ? "  ✓" : "  ✗"} ${step}${detail ? `: ${detail}` : ""}`);
}

async function shot(page: Page, name: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`${name}: no horizontal overflow`, overflow <= 0, overflow > 0 ? `${overflow}px too wide` : undefined);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (!existsSync(path.resolve("dist/web/index.html"))) throw new Error("Run `npm run build` first");
  console.log("Seeding northgate_e2e…");
  const db = await freshDatabase("northgate_e2e");
  const server = buildApp({ read: db.read, write: db.app });
  await server.listen({ port: PORT, host: "127.0.0.1" });
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--no-first-run"] });
  const errors: string[] = [];
  let current: Page | undefined;
  try {
    await browser.defaultBrowserContext().overridePermissions(ORIGIN, ["geolocation"]);
    const page = await browser.newPage();
    current = page;
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    const today = (await (await fetch(`${ORIGIN}/api/engineer/today`)).json()) as { jobs: { id: string; site: string }[] };
    const first = today.jobs[0];
    if (!first) throw new Error("No jobs today");
    const points = (await (await fetch(`${ORIGIN}/api/engineer/jobs/${first.id}`)).json()) as JobPoints;
    await page.setGeolocation({ latitude: points.travel.origin.lat, longitude: points.travel.origin.lng, accuracy: 12 });

    console.log("Driving the journey at 390 px…");
    await page.goto(`${ORIGIN}/engineer`, { waitUntil: "networkidle0" });
    await page.waitForSelector(button("Start next job"));
    check("Today shows 5 jobs, Riverside first", (await page.$$("ol > li a")).length === 5 && first.site === "Riverside Medical Centre");
    await shot(page, "01-today");
    await page.locator(button("Start next job")).click();
    await driveJob(page, points, { outDir: OUT, challengeGeofence: true, shot: (n) => shot(page, n) });
    check("Arrival away from site was challenged by the geofence", true);

    await page.locator(button("Event trail")).click();
    await clickWhenEnabled(page, "Verify chain");
    await page.waitForSelector("::-p-text(Chain intact)");
    check("Event trail verifies the hash chain", true);
    await page.screenshot({ path: path.join(OUT, "11-event-trail.png") });

    const job = (await db.owner.query("SELECT status FROM jobs WHERE id = $1", [first.id])).rows[0];
    check("Job is completed in the database", job?.status === "completed");
    const t = (await db.owner.query("SELECT arrived_at, departed_at, work_hours FROM job_time_on_site WHERE job_id = $1", [first.id])).rows[0];
    check("Time on site derived from events", !!t?.arrived_at && !!t?.departed_at, `${t?.work_hours} h of work`);
    const ev = (await db.owner.query("SELECT event_type, payload->>'location_method' m FROM job_events WHERE job_id = $1 ORDER BY seq", [first.id])).rows;
    check("Every step wrote an event", ["checklist_done", "travel_start", "arrived", "work_start", "reading_recorded", "part_used", "note_added", "photo_added", "work_end", "signed_off", "departed"].every((x) => ev.some((e) => e.event_type === x)), `${ev.length} events`);
    check("Events used device GPS", ev.every((e) => e.m === "gps"));
    const att = (await db.owner.query("SELECT kind FROM job_attachments WHERE job_id = $1 ORDER BY kind", [first.id])).rows.map((r) => r.kind);
    check("Photos and signature stored", att.join(",") === "photo_after,photo_before,signature");
    const docs = (await db.owner.query("SELECT doc_type FROM documents WHERE job_id = $1", [first.id])).rows;
    check("Certificate filed at sign-off", docs.length === 1 && docs[0]?.doc_type === "boiler_service_record");
    const inv = (await db.owner.query("SELECT i.status FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id WHERE l.job_id = $1 LIMIT 1", [first.id])).rows[0];
    check("Draft invoice built at sign-off", inv?.status === "draft");
    const chain = (await db.owner.query("SELECT bool_and(valid) ok FROM (SELECT valid FROM verify_chain('job_events') UNION ALL SELECT valid FROM verify_chain('stock_movements') UNION ALL SELECT valid FROM verify_chain('ledger_entries')) v")).rows[0];
    check("All hash chains valid", chain?.ok === true);
    const rec = (await db.owner.query("SELECT count(*)::int n FROM van_stock_reconciliation WHERE recorded_quantity <> movement_quantity")).rows[0];
    check("Van stock reconciles", rec?.n === 0);

    await page.setViewport({ width: 1440, height: 900, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
    await page.goto(`${ORIGIN}/engineer`, { waitUntil: "networkidle0" });
    await page.waitForSelector(button("Start next job"));
    await shot(page, "12-today-1440");
    await page.goto(`${ORIGIN}/engineer/jobs/${today.jobs[1]?.id}`, { waitUntil: "networkidle0" });
    await page.waitForSelector(button("Complete pre-journey check"));
    await shot(page, "13-prepare-1440");

    // The geofence challenge is a deliberate 409; Chrome logs every non-2xx response as a console error.
    const unexpected = errors.filter((e) => !e.includes("409"));
    check("No unexpected console errors", unexpected.length === 0 && errors.length - unexpected.length === 1, unexpected.join(" | ") || undefined);
  } catch (err) {
    await current?.screenshot({ path: path.join(OUT, "failure.png"), fullPage: true }).catch(() => undefined);
    throw err;
  } finally {
    await browser.close();
    await server.close();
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
