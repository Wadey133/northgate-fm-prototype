// Module switches in the browser, at 390 px (phone) and 1440 px (laptop): the Modules section of the settings
// panel (no overflow, 44 px targets), switching Board and Building off hides their role tab, screens and links on
// every open screen without a refresh, and switching them back on restores them. Run with: npm run e2e:modules
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import puppeteer, { type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { LiveHub } from "../../server/src/live.js";
import { freshDatabase, withDb } from "../helpers.js";
import { chromePath } from "./drive.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3107;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.resolve("e2e-output/modules");
const DB = "northgate_e2e_modules";

const problems: string[] = [];
const check = (ok: boolean, what: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) problems.push(what); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function roleTabs(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="Role switcher"]');
    const visible = nav && getComputedStyle(nav).display !== "none";
    if (visible) return [...nav.querySelectorAll("a")].map((a) => a.textContent?.trim() ?? "");
    return [...document.querySelectorAll("header select option:not([disabled])")].map((o) => o.textContent?.trim() ?? "");
  });
}

async function panelAudit(page: Page, width: number) {
  return page.evaluate((w) => {
    const panel = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Settings"]');
    if (!panel) return { found: false, overflow: 0, small: [] as string[] };
    const r = panel.getBoundingClientRect();
    const small = [...panel.querySelectorAll<HTMLElement>('[role="switch"], button')]
      .map((el) => ({ el, b: el.getBoundingClientRect() }))
      .filter(({ b }) => b.width > 0 && (b.height < 43.5 || b.width < 43.5))
      .map(({ el, b }) => `${(el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 30)} ${Math.round(b.width)}x${Math.round(b.height)}`);
    return { found: true, overflow: Math.max(0, r.right - w, -r.left, document.documentElement.scrollWidth - w), small };
  }, width);
}

async function flip(page: Page, key: string) {
  await page.click(`[data-module="${key}"][role="switch"]`);
  await page.waitForFunction((k) => !document.querySelector(`[data-module="${k}"][role="switch"]`)?.hasAttribute("disabled"), {}, key);
}

async function main() {
  if (!existsSync(path.resolve("dist/web/index.html"))) throw new Error("Build the web app first (npm run build)");
  mkdirSync(OUT, { recursive: true });
  const db = await freshDatabase(DB);
  const live = new LiveHub(withDb(process.env.DATABASE_URL as string, DB));
  await live.start();
  const server = buildApp({ read: db.read, write: db.app, live, board: { pool: db.board, translator: null } });
  await server.listen({ port: PORT, host: "127.0.0.1" });
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, protocolTimeout: 30_000, args: ["--no-first-run"] });
  try {
    for (const vp of [{ name: "phone", width: 390, height: 844, touch: true }, { name: "laptop", width: 1440, height: 900, touch: false }]) {
      const presenter = await browser.newPage();
      const watcher = await browser.newPage(); // a second screen, to prove switches arrive live
      for (const p of [presenter, watcher]) {
        await p.setViewport({ width: vp.width, height: vp.height, isMobile: vp.touch, hasTouch: vp.touch, deviceScaleFactor: 1 });
        await p.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      }
      await presenter.goto(`${ORIGIN}/manager`, { waitUntil: "networkidle2" });
      await watcher.goto(`${ORIGIN}/manager`, { waitUntil: "networkidle2" });
      await presenter.bringToFront(); // clicks wait for animation frames, which a background page never draws
      check((await roleTabs(presenter)).includes("Board"), `${vp.name}: Board tab shown while on`);
      check(await presenter.$("[data-site]") !== null, `${vp.name}: building links shown on the manager home while on`);

      await presenter.click('[data-testid="settings"]');
      await presenter.waitForSelector('[data-testid="module-switches"]');
      const a = await panelAudit(presenter, vp.width);
      check(a.found && a.overflow <= 1, `${vp.name}: settings panel fits the screen (overflow ${Math.round(a.overflow)} px)`);
      check(a.small.length === 0, `${vp.name}: settings panel targets at least 44 px${a.small.length ? `: ${a.small.join("; ")}` : ""}`);
      await presenter.screenshot({ path: path.join(OUT, `${vp.name}-panel.png`) });

      await flip(presenter, "board");
      await flip(presenter, "building");
      await wait(800);
      check(!(await roleTabs(presenter)).includes("Board"), `${vp.name}: Board tab hidden after switching off`);
      check(!(await roleTabs(watcher)).includes("Board"), `${vp.name}: other open screen hides Board without a refresh`);
      check(await watcher.$("[data-site]") === null, `${vp.name}: other open screen hides building links without a refresh`);
      await presenter.screenshot({ path: path.join(OUT, `${vp.name}-panel-off.png`) });

      await presenter.goto(`${ORIGIN}/board`, { waitUntil: "networkidle2" });
      check(await presenter.$('[data-testid="module-off"][data-module="board"]') !== null, `${vp.name}: /board shows "switched off"`);
      await presenter.screenshot({ path: path.join(OUT, `${vp.name}-board-off.png`) });

      await presenter.click('[data-testid="settings"]');
      await presenter.waitForSelector('[data-testid="module-switches"]');
      await flip(presenter, "board");
      await flip(presenter, "building");
      await wait(800);
      check(await presenter.$('[data-testid="module-off"]') === null, `${vp.name}: /board comes back when switched on`);
      check((await roleTabs(watcher)).includes("Board"), `${vp.name}: other open screen shows Board again without a refresh`);
      check(await watcher.$("[data-site]") !== null, `${vp.name}: other open screen shows building links again`);
      await presenter.close();
      await watcher.close();
    }
  } finally {
    await browser.close();
    await server.close();
    await live.stop();
    await db.close();
  }
  console.log(problems.length ? `\n${problems.length} problem(s)` : `\nAll module checks passed. Screenshots in ${OUT}`);
  if (problems.length) process.exitCode = 1;
}

main().catch((err: unknown) => { console.error(err); process.exitCode = 1; });
