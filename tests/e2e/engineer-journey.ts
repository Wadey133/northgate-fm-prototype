// End-to-end: Sam Patel's first job on a 390 px phone, from "Start next job" to "Job complete".
// Uses its own database (northgate_e2e) and serves the built app on port 3101, so dev data is untouched.
// Run with: npm run e2e:engineer   (builds first). Screenshots land in e2e-output/.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer, { type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { freshDatabase } from "../helpers.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3101;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.resolve("e2e-output");

function chromePath(): string {
  const candidates = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter((p): p is string => !!p);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("Chrome not found. Set CHROME_PATH.");
  return found;
}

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
const button = (label: string) => `button::-p-text(${label})`;
async function clickWhenEnabled(page: Page, label: string) {
  await page.waitForFunction((l) => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes(l) && !b.disabled), { timeout: 15_000 }, label);
  await page.locator(button(label)).click();
}
async function tickAll(page: Page) {
  const boxes = await page.$$("label:has(input[type=checkbox]:not(:checked))");
  for (const b of boxes) await b.click();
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
    const ctx = browser.defaultBrowserContext();
    await ctx.overridePermissions(ORIGIN, ["geolocation"]);
    const page = await browser.newPage();
    current = page;
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    const today = (await (await fetch(`${ORIGIN}/api/engineer/today`)).json()) as { jobs: { id: string; site: string }[] };
    const first = today.jobs[0];
    if (!first) throw new Error("No jobs today");
    const detail = (await (await fetch(`${ORIGIN}/api/engineer/jobs/${first.id}`)).json()) as { accessPoint: { lat: number; lng: number }; travel: { origin: { lat: number; lng: number } } };
    await page.setGeolocation({ latitude: detail.travel.origin.lat, longitude: detail.travel.origin.lng, accuracy: 12 });

    console.log("Driving the journey at 390 px…");
    await page.goto(`${ORIGIN}/engineer`, { waitUntil: "networkidle0" });
    await page.waitForSelector(button("Start next job"));
    check("Today shows 5 jobs, Riverside first", (await page.$$("ol > li a")).length === 5 && first.site === "Riverside Medical Centre");
    await shot(page, "01-today");

    await page.locator(button("Start next job")).click();
    await page.waitForSelector("::-p-text(Collect from trade counter), ::-p-text(on van)");
    await page.waitForSelector(button("Complete pre-journey check"));
    await shot(page, "02-prepare");
    await tickAll(page);
    await clickWhenEnabled(page, "Complete pre-journey check");

    await page.waitForSelector(button("Start travel"));
    await shot(page, "03-travel");
    await clickWhenEnabled(page, "Start travel");

    await page.waitForSelector(button("Confirm arrival"));
    await clickWhenEnabled(page, "Confirm arrival"); // still at home: should be challenged
    await page.waitForSelector("::-p-text(Record anyway (flagged))");
    check("Arrival away from site is challenged by the geofence", true);
    await shot(page, "04-arrive-outside-geofence");
    await page.setGeolocation({ latitude: detail.accessPoint.lat, longitude: detail.accessPoint.lng, accuracy: 6 });
    await clickWhenEnabled(page, "Confirm arrival");

    await page.waitForSelector("::-p-text(checks to go)");
    await shot(page, "05-checklist-locked");
    await tickAll(page);
    await clickWhenEnabled(page, "Confirm safety checks");

    await page.waitForSelector(button("Start work"));
    await shot(page, "06-work-asset-library");
    await clickWhenEnabled(page, "Start work");
    await page.waitForSelector(button("Finish work"));

    await page.type("#r-system_pressure_bar", "1.5");
    await page.evaluate(() => {
      const row = document.querySelector("#r-system_pressure_bar")?.parentElement;
      (row?.querySelector("button") as HTMLButtonElement | null)?.click();
    });
    await page.waitForSelector("::-p-text(Recorded 1.5)");
    await page.select("select[aria-label=Part]", "NG-BLR-0101");
    await clickWhenEnabled(page, "Use part");
    await page.waitForSelector("::-p-text(left)");
    await page.type("textarea[aria-label=Note]", "Pressure sensor failed open. Replaced, re-pressurised to 1.5 bar, lockout cleared.");
    await clickWhenEnabled(page, "Add note");
    await page.waitForFunction(() => !(document.querySelector("textarea[aria-label=Note]") as HTMLTextAreaElement).value);

    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKklEQVR42mNkYPhfz0AEYBxVSF+FjIyMDAzEKmZkZCRe8aiCUQWjCoaoAgD4rgkRtcqgQgAAAABJRU5ErkJggg==", "base64");
    const photoPath = path.join(OUT, "test-photo.png");
    writeFileSync(photoPath, png);
    for (const kind of ["before", "after"]) {
      const input = await page.$(`input[data-testid=photo-${kind}]`);
      if (!input) throw new Error(`no ${kind} input`);
      await (input as unknown as { uploadFile: (p: string) => Promise<void> }).uploadFile(photoPath);
      await page.waitForSelector(`img[alt="${kind} photo"]`);
    }
    await shot(page, "07-work-recorded");
    await clickWhenEnabled(page, "Finish work");

    await page.waitForSelector("#customer-name");
    await tickAll(page);
    await page.type("#customer-name", "Julie Thwaite");
    const pad = await page.$("[data-testid=signature-pad]");
    const box = await pad?.boundingBox();
    if (!box) throw new Error("no signature pad");
    await page.mouse.move(box.x + 30, box.y + 110);
    await page.mouse.down();
    for (let i = 0; i <= 30; i++) await page.mouse.move(box.x + 30 + i * 9, box.y + 110 - Math.sin(i / 3) * 35);
    await page.mouse.up();
    await shot(page, "08-sign-off");
    await clickWhenEnabled(page, "Sign off");

    await page.waitForSelector(button("Confirm departure"));
    await shot(page, "09-leave");
    await clickWhenEnabled(page, "Confirm departure");
    await page.waitForSelector("::-p-text(Job complete)");
    await shot(page, "10-complete");

    await page.locator(button("Event trail")).click();
    await clickWhenEnabled(page, "Verify chain");
    await page.waitForSelector("::-p-text(Chain intact)");
    check("Event trail verifies the hash chain", true);
    await page.screenshot({ path: path.join(OUT, "11-event-trail.png") });

    // Database confirms what the screen showed
    const job = (await db.owner.query("SELECT status FROM jobs WHERE id = $1", [first.id])).rows[0];
    check("Job is completed in the database", job?.status === "completed");
    const t = (await db.owner.query("SELECT arrived_at, departed_at, work_hours FROM job_time_on_site WHERE job_id = $1", [first.id])).rows[0];
    check("Time on site derived from events", !!t?.arrived_at && !!t?.departed_at, `${t?.work_hours} h of work`);
    const ev = (await db.owner.query("SELECT event_type, payload->>'location_method' m FROM job_events WHERE job_id = $1 ORDER BY seq", [first.id])).rows;
    check("Every step wrote an event", ["checklist_done", "travel_start", "arrived", "work_start", "reading_recorded", "part_used", "note_added", "photo_added", "work_end", "signed_off", "departed"].every((x) => ev.some((e) => e.event_type === x)), `${ev.length} events`);
    check("Events used device GPS", ev.every((e) => e.m === "gps"));
    const att = (await db.owner.query("SELECT kind FROM job_attachments WHERE job_id = $1 ORDER BY kind", [first.id])).rows.map((r) => r.kind);
    check("Photos and signature stored", att.join(",") === "photo_after,photo_before,signature");
    const chain = (await db.owner.query("SELECT bool_and(valid) ok FROM (SELECT valid FROM verify_chain('job_events') UNION ALL SELECT valid FROM verify_chain('stock_movements') UNION ALL SELECT valid FROM verify_chain('ledger_entries')) v")).rows[0];
    check("All hash chains valid", chain?.ok === true);
    const rec = (await db.owner.query("SELECT count(*)::int n FROM van_stock_reconciliation WHERE recorded_quantity <> movement_quantity")).rows[0];
    check("Van stock reconciles", rec?.n === 0);

    // Laptop width
    await page.setViewport({ width: 1440, height: 900, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
    await page.goto(`${ORIGIN}/engineer`, { waitUntil: "networkidle0" });
    await page.waitForSelector(button("Start next job"));
    await shot(page, "12-today-1440");
    await page.goto(`${ORIGIN}/engineer/jobs/${today.jobs[1]?.id}`, { waitUntil: "networkidle0" });
    await page.waitForSelector(button("Complete pre-journey check"));
    await shot(page, "13-prepare-1440");

    // The geofence challenge is a deliberate 409; Chrome logs every non-2xx response as a console error.
    const expected = errors.filter((e) => e.includes("409"));
    const unexpected = errors.filter((e) => !e.includes("409"));
    check("No unexpected console errors", unexpected.length === 0 && expected.length === 1, unexpected.join(" | ") || undefined);
  } catch (err) {
    await current?.screenshot({ path: path.join(OUT, "failure.png"), fullPage: true }).catch(() => undefined);
    const shown = await current?.evaluate(() => document.querySelector("[role=alert]")?.textContent).catch(() => null);
    if (shown) console.error("Screen showed:", shown);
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
