// Live streams and the browser's limit of six connections to one site. Moving from page to page must not leave streams
// behind, the Back button must bring a live page back, hidden tabs must let go, and many tabs must still open pages.
// Run with: npm run e2e:streams
import puppeteer, { type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { LiveHub } from "../../server/src/live.js";
import { freshDatabase, withDb } from "../helpers.js";
import { chromePath } from "./drive.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3112;
const O = `http://localhost:${PORT}`;
let failed = 0, passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? `: ${detail}` : ""}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const open = (p: Page, path: string) => {
  const t = Date.now();
  return p.goto(O + path, { waitUntil: "domcontentloaded", timeout: 15_000 }).then(() => Date.now() - t, () => -1);
};

console.log("Seeding northgate_e2e…");
const db = await freshDatabase("northgate_e2e");
const live = new LiveHub(withDb(process.env.DATABASE_URL as string, "northgate_e2e"));
await live.start();
const server = buildApp({ read: db.read, write: db.app, live, demoOwner: db.owner, board: { pool: db.board, translator: null } });
await server.listen({ port: PORT, host: "127.0.0.1" });
const sam = (await db.owner.query("SELECT id FROM vans WHERE registration = 'YK73 NGF'")).rows[0].id as string;
const tyre = async () => ((await server.inject({ method: "GET", url: `/api/fleet/vans/${sam}/parts` })).json().parts as { id: string; tone: string }[]).find((x) => x.id === "tyre_fl")!.tone;
const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--no-first-run", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const errors: string[] = [];
try {
  console.log("One tab, many pages…");
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewport({ width: 1280, height: 900 });
  const seen: number[] = [];
  let stalls = 0;
  for (const p of ["/manager", "/board", "/auditor", "/data/access", "/data/registry", "/data/segments", "/fleet", `/fleet/vans/${sam}`, "/manager", "/board", "/fleet", "/auditor"]) {
    if ((await open(page, p)) < 0) stalls++;
    await wait(700);
    seen.push(live.size);
  }
  check("Never more than one stream for one tab", Math.max(...seen) <= 1, seen.join(" "));
  check("No page stalled", stalls === 0);

  console.log("Back button…");
  await open(page, `/fleet/vans/${sam}`);
  await page.waitForSelector("[data-testid=part-tyre_fl]");
  await wait(600);
  await open(page, "/data/segments");
  await wait(600);
  await page.goBack({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("[data-testid=part-tyre_fl]");
  await wait(1200);
  check("Back brings the page back with one live stream", live.size === 1, `${live.size} open`);
  const before = await tyre();
  await server.inject({ method: "POST", url: "/api/demo/van-tyre" });
  await page.waitForFunction(() => document.querySelector<HTMLElement>("[data-testid=part-tyre_fl]")?.dataset.tone === "amber", { timeout: 10_000, polling: 100 }).then(() => check("and it is live: the tyre turns amber without a refresh", before === "ok"), () => check("and it is live: the tyre turns amber without a refresh", false));

  console.log("Many tabs…");
  const tabs: Page[] = [];
  for (let i = 0; i < 5; i++) { const t = await browser.newPage(); await open(t, "/fleet"); await wait(400); tabs.push(t); }
  const hidden = await Promise.all([page, ...tabs.slice(0, -1)].map((t) => t.evaluate(() => document.hidden)));
  check("Tabs behind the front one are hidden, as in a real browser", hidden.every(Boolean), `${hidden.filter(Boolean).length} of ${hidden.length}`);
  const full = live.size;
  await wait(23_000);
  check("Hidden tabs let go of their streams", full > 1 && live.size === 1, `${full} open, then ${live.size}`);
  for (let i = 0; i < 3; i++) tabs.push(await browser.newPage());
  const times: number[] = [];
  for (const t of tabs.slice(-3)) times.push(await open(t, "/fleet"));
  check("Nine tabs in all, and the new ones still open", times.every((t) => t >= 0), times.map((t) => `${t} ms`).join(", "));
  // The hidden van page missed this change; coming back must show it.
  await db.owner.query("INSERT INTO fm.van_readings (van_id, metric, value, recorded_at) VALUES ($1, 'fuel_pct', 11, now() + interval '1 minute')", [sam]);
  await page.bringToFront();
  await page.waitForFunction(() => /11%/.test(document.querySelector<HTMLElement>("[data-testid=part-energy]")?.innerText ?? ""), { timeout: 10_000, polling: 100 }).then(() => check("A tab you come back to reloads what it missed", true), () => check("A tab you come back to reloads what it missed", false));
  check("No page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
  await wait(500);
  check("Closing the browser closes every stream", live.size === 0, `${live.size} left`);
  await server.close();
  await live.stop();
  await db.close();
}
console.log(`\n${passed}/${passed + failed} checks passed.`);
if (failed) process.exitCode = 1;
