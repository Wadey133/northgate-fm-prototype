// End-to-end: the Building view. Laptop (Hannah) watches Riverside's live schematic: B-01 pulses red, linked to Sam's
// job. Sam completes the job on a 390 px phone; the laptop's B-01 returns to normal by itself. Then a fault at another
// site is used to raise a job, and the schematic is pinch-zoomed on the phone.
// Run with: npm run e2e:building   (builds first). Screenshots land in e2e-output/building/.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { LiveHub } from "../../server/src/live.js";
import { FraudDetector } from "../../server/src/fraud/detector.js";
import { SensorSimulator } from "../../server/src/building/simulator.js";
import { freshDatabase, withDb } from "../helpers.js";
import { chromePath, driveJob, type JobPoints } from "./drive.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3105;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.resolve("e2e-output/building");

const results: { step: string; ok: boolean; detail?: string }[] = [];
function check(step: string, ok: boolean, detail?: string) {
  results.push({ step, ok, detail });
  console.log(`${ok ? "  ✓" : "  ✗"} ${step}${detail ? `: ${detail}` : ""}`);
}
async function noOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`${label}: no horizontal overflow`, overflow <= 0, overflow > 0 ? `${overflow}px too wide` : undefined);
}
const stateOf = (page: Page, tag: string) => page.$eval(`[data-testid=schematic] g[data-tag="${tag}"]`, (g) => g.getAttribute("data-state"));

async function composite(browser: Browser, phonePng: string, laptopPng: string, caption: string, file: string) {
  const b64 = (p: string) => readFileSync(p).toString("base64");
  const page = await browser.newPage();
  await page.setViewport({ width: 1960, height: 1040 });
  await page.setContent(`<!doctype html><body style="margin:0;background:#05080c;font-family:system-ui;color:#b6c2d1"><div style="display:flex;gap:32px;padding:28px 32px">
    <div><div style="margin-bottom:10px;font-size:14px">Phone · Sam Patel · 390 px</div><img src="data:image/png;base64,${b64(phonePng)}" style="width:390px;border:1px solid #243041;border-radius:28px"></div>
    <div><div style="margin-bottom:10px;font-size:14px">Laptop · Building view · 1440 px</div><img src="data:image/png;base64,${b64(laptopPng)}" style="width:1440px;border:1px solid #243041;border-radius:12px"></div>
    </div><div style="padding:0 32px 24px;font-size:15px;color:#14e0c8">${caption}</div></body>`);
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
  const detector = new FraudDetector(db.app);
  await detector.start(live);
  const simulator = new SensorSimulator(db.app, { fastMs: 1500 });
  await simulator.start(live);
  const server = buildApp({ read: db.read, write: db.app, live, simulator, board: { pool: db.board, translator: null } });
  await server.listen({ port: PORT, host: "127.0.0.1" });
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--no-first-run"] });
  const errors: string[] = [];
  let laptop: Page | undefined;
  let phone: Page | undefined;
  try {
    await browser.defaultBrowserContext().overridePermissions(ORIGIN, ["geolocation"]);
    laptop = await browser.newPage();
    phone = await browser.newPage();
    for (const p of [laptop, phone]) {
      p.on("console", (m) => { if (m.type() === "error" && !m.text().startsWith("Failed to load resource")) errors.push(m.text()); });
      p.on("response", (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
      p.on("pageerror", (e) => errors.push(String(e)));
    }
    await laptop.setViewport({ width: 1440, height: 1000 });
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

    // Laptop: Hannah opens Riverside from her customer card
    await laptop.bringToFront();
    await laptop.goto(`${ORIGIN}/manager`, { waitUntil: "domcontentloaded" });
    await laptop.waitForSelector("a[data-site='Riverside Medical Centre']");
    await laptop.$eval("a[data-site='Riverside Medical Centre']", (a) => (a as HTMLAnchorElement).click());
    await laptop.waitForSelector("[data-testid=schematic] g[data-tag='B-01']");
    await laptop.waitForSelector("[data-testid=health]");
    const riversideUrl = laptop.url();
    check("Schematic generated from assets and pipework", (await laptop.$$("[data-testid=schematic] g[data-tag]")).length >= 12 && (await laptop.$$("[data-testid=schematic] g[data-medium]")).length >= 15);
    check("B-01 pulses red (out of range)", (await stateOf(laptop, "B-01")) === "alarm");
    const issue = await laptop.$eval("[data-issue='B-01']", (e) => (e as HTMLElement).innerText);
    check("B-01 is linked to Sam's job, not a new one", /NG-\d{6}/.test(issue) && issue.includes("Sam Patel"), issue.split("\n").pop());
    check("B-02's low pressure points at the same job", (await laptop.$eval("[data-issue='B-02']", (e) => (e as HTMLElement).innerText)).includes("fault on B-01"));
    check("Heating zones are cool while one boiler is down", (await stateOf(laptop, "Z-01")) === "warning");
    check("Cool rooms point at the boiler job instead of offering a duplicate", (await laptop.$eval("[data-issue='Z-01']", (e) => (e as HTMLElement).innerText)).includes("fault on B-01") && (await laptop.$("[data-testid=raise-Z-01]")) === null);
    const score = await laptop.$eval("[data-testid=health] svg[role=img]", (s) => s.getAttribute("aria-label"));
    check("Health score shown", /Building health \d+ out of 100/.test(score ?? ""), score ?? "");
    await noOverflow(laptop, "Building view at 1440 px");
    await laptop.screenshot({ path: path.join(OUT, "01-riverside-fault.png") });
    await laptop.screenshot({ path: path.join(OUT, "02-riverside-health.png"), fullPage: true });

    // Phone: Sam completes the boiler job; the laptop's schematic recovers by itself
    const today = (await (await fetch(`${ORIGIN}/api/engineer/today`)).json()) as { jobs: { id: string }[] };
    const points = (await (await fetch(`${ORIGIN}/api/engineer/jobs/${today.jobs[0]!.id}`)).json()) as JobPoints;
    await phone.bringToFront();
    await phone.goto(`${ORIGIN}/engineer/jobs/${today.jobs[0]!.id}`, { waitUntil: "networkidle0" });
    let workEndAt = 0;
    await driveJob(phone, points, {
      outDir: OUT,
      beforeSignOff: async () => {
        workEndAt = Date.now();
        await phone!.screenshot({ path: path.join(OUT, "03-phone-signing-off.png") });
      },
    });
    await laptop.bringToFront();
    await laptop.waitForFunction(() => document.querySelector("[data-testid=schematic] g[data-tag='B-01']")?.getAttribute("data-state") !== "alarm", { timeout: 20_000, polling: 200 });
    check("After Sam finished work, B-01 returned to normal on the laptop without a reload", true, `${((Date.now() - workEndAt) / 1000).toFixed(1)} s after sign-off began`);
    await laptop.waitForFunction(() => document.querySelector("[data-testid=schematic] g[data-tag='B-02']")?.getAttribute("data-state") !== "alarm", { timeout: 20_000, polling: 200 });
    check("Shared system pressure recovered too", true);
    await laptop.screenshot({ path: path.join(OUT, "04-riverside-recovered.png") });
    await phone.bringToFront();
    await phone.screenshot({ path: path.join(OUT, "05-phone-complete.png") });
    await composite(browser, path.join(OUT, "05-phone-complete.png"), path.join(OUT, "04-riverside-recovered.png"),
      "Sam finished the boiler repair on his phone; Riverside's schematic cleared the fault by itself and the zones warm up.", path.join(OUT, "side-by-side-recovered.png"));

    // Raise a job from a live fault at another site (Northcliffe Lodge, Priya's customer)
    await laptop.bringToFront();
    const approvers = (await (await fetch(`${ORIGIN}/api/manager/approvers`)).json()) as { approvers: { id: string; name: string }[] };
    const priya = approvers.approvers.find((a) => a.name === "Priya Raman")!.id;
    // Leave Riverside first: a live update there after the switch would rightly be refused (it isn't Priya's site).
    await laptop.goto(`${ORIGIN}/data`, { waitUntil: "domcontentloaded" });
    await laptop.evaluate((id) => localStorage.setItem("ngfm.actingUser", id), priya);
    const sites = (await (await fetch(`${ORIGIN}/api/sites`, { headers: { "x-acting-user": priya } })).json()) as { sites: { id: string; name: string }[] };
    const nlc = sites.sites.find((s) => s.name === "Northcliffe Lodge Care Home")!;
    await laptop.goto(`${ORIGIN}/sites/${nlc.id}`, { waitUntil: "domcontentloaded" });
    await laptop.waitForSelector("[data-testid=raise-WH-01]");
    check("Out-of-range calorifier with no job offers Raise job", (await stateOf(laptop, "WH-01")) === "alarm");
    await laptop.$eval("[data-testid=raise-WH-01]", (b) => (b as HTMLButtonElement).click());
    await laptop.waitForSelector("[data-testid=raised]");
    const raised = await laptop.$eval("[data-testid=raised]", (e) => (e as HTMLElement).innerText);
    const ref = raised.match(/NG-\d{6}/)?.[0];
    check("Raise job created a job", !!ref, raised);
    const attached = (await db.owner.query("SELECT r.metric, r.state FROM job_source_readings r JOIN jobs j ON j.id = r.job_id WHERE j.reference = $1", [ref])).rows;
    check("The readings are attached to the job", attached.some((a) => a.metric === "stored_temp_c" && a.state === "alarm"), attached.map((a) => `${a.metric}:${a.state}`).join(" "));
    await laptop.waitForFunction((r) => document.querySelector("[data-issue='WH-01']")?.textContent?.includes(r as string), { timeout: 10_000, polling: 200 }, ref);
    check("Raise job is replaced by the new job's reference", (await laptop.$("[data-testid=raise-WH-01]")) === null);
    await laptop.screenshot({ path: path.join(OUT, "06-raised-job.png") });

    // Phone: Building view from the job flow, compact health card, pinch-zoom
    await phone.bringToFront();
    await phone.goto(`${ORIGIN}/engineer/jobs/${today.jobs[2]!.id}`, { waitUntil: "networkidle0" });
    await phone.$eval("[data-testid=building-link]", (a) => (a as HTMLAnchorElement).click());
    await phone.waitForSelector("[data-testid=schematic] svg");
    await phone.waitForSelector("[data-testid=health-compact]");
    check("Engineer reaches the Building view from the job; health shown as a compact card", true);
    await noOverflow(phone, "Building view at 390 px");
    await phone.screenshot({ path: path.join(OUT, "07-phone-building.png"), fullPage: true });
    const before = await phone.$eval("[data-testid=schematic] svg", (s) => s.getAttribute("viewBox"));
    const box = (await (await phone.$("[data-testid=schematic] svg"))!.boundingBox())!;
    const cdp = await phone.createCDPSession();
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", d: number) => cdp.send("Input.dispatchTouchEvent", {
      type, touchPoints: type === "touchEnd" ? [] : [{ x: cx - d, y: cy, id: 1 }, { x: cx + d, y: cy, id: 2 }],
    });
    await touch("touchStart", 20);
    for (let d = 24; d <= 90; d += 6) await touch("touchMove", d);
    await touch("touchEnd", 90);
    await new Promise((r) => setTimeout(r, 300));
    const after = await phone.$eval("[data-testid=schematic] svg", (s) => s.getAttribute("viewBox"));
    const w = (vb: string | null) => Number(vb?.split(" ")[2]);
    check("Pinch zooms the schematic", w(after) < w(before) * 0.7, `viewBox width ${Math.round(w(before))} → ${Math.round(w(after))}`);
    await phone.screenshot({ path: path.join(OUT, "08-phone-pinched.png") });
    await phone.$eval("[data-testid=health-compact]", (b) => (b as HTMLButtonElement).click());
    await phone.waitForSelector("[data-testid=actions]");
    await noOverflow(phone, "Health details at 390 px");
    await phone.screenshot({ path: path.join(OUT, "09-phone-health.png"), fullPage: true });
    void riversideUrl;
    check("No console errors", errors.length === 0, errors.join(" | ") || undefined);
  } catch (err) {
    await laptop?.screenshot({ path: path.join(OUT, "failure-laptop.png"), fullPage: true }).catch(() => undefined);
    await phone?.screenshot({ path: path.join(OUT, "failure-phone.png"), fullPage: true }).catch(() => undefined);
    throw err;
  } finally {
    await browser.close();
    simulator.stop();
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
