// The van view (Prompt 22) in a real browser: the 3D drawing on the laptop (it draws, turns and stops when off screen), a
// van fault turning the front left tyre amber live, the repair beside it, damage marks after an inspection, the flat
// drawing when reduced motion is on or the graphics are lost, the phone view, and the 3D code staying off other screens.
// Then the photo check (Prompt 21a): the phone finds a fresh scrape with the stand-in AI, the engineer agrees, and the
// laptop shows the new damage live, before and after.
// Run with: npm run e2e:van-view
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import puppeteer, { type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { LiveHub } from "../../server/src/live.js";
import { StandInDamageAnalyser } from "../../server/src/fleet/damage.js";
import { freshDatabase, withDb } from "../helpers.js";
import { chromePath } from "./drive.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3109;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.resolve("e2e-output/van-view");
let failed = 0, passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? `: ${detail}` : ""}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (!existsSync(path.resolve("dist/web/index.html"))) throw new Error("Run `npm run build` first");
  console.log("Seeding northgate_e2e…");
  const db = await freshDatabase("northgate_e2e");
  const live = new LiveHub(withDb(process.env.DATABASE_URL as string, "northgate_e2e"));
  await live.start();
  const server = buildApp({ read: db.read, write: db.app, live, demoOwner: db.owner, board: { pool: db.board, translator: null }, damage: new StandInDamageAnalyser() });
  await server.listen({ port: PORT, host: "127.0.0.1" });
  const van = async (reg: string) => (await db.owner.query("SELECT id FROM vans WHERE registration = $1", [reg])).rows[0].id as string;
  const sam = await van("YK73 NGF");
  const electric = (await db.owner.query("SELECT v.id FROM vans v JOIN vehicle_models m ON m.id = v.model_id WHERE m.powertrain = 'electric' AND m.model LIKE '%L3%' LIMIT 1")).rows[0].id as string;
  const large = (await db.owner.query("SELECT v.id FROM vans v JOIN vehicle_models m ON m.id = v.model_id WHERE m.model LIKE '%L3H2%' LIMIT 1")).rows[0].id as string;

  // Software rendering, so the 3D runs on any machine; the frame rate measured here is a floor, not the real thing.
  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--no-first-run", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  const errors: string[] = [];
  const watch = (p: Page) => p.on("pageerror", (e) => errors.push(String(e)));
  const overflow = (p: Page) => p.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
  const tone = (p: Page, part: string) => p.$eval(`[data-testid=part-${part}]`, (e) => (e as HTMLElement).dataset.tone);
  const text = (p: Page, sel: string) => p.$eval(sel, (e) => (e as HTMLElement).innerText.replace(/\s+/g, " "));
  try {
    console.log("Laptop, 3D…");
    const page = await browser.newPage();
    watch(page);
    const loaded: string[] = [];
    page.on("request", (r) => { if (/VanScene/.test(r.url())) loaded.push(r.url()); });
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(`${ORIGIN}/fleet`);
    await page.waitForSelector("h1");
    await wait(1500);
    check("The 3D code is not loaded on the fleet home screen", loaded.length === 0);
    await page.goto(`${ORIGIN}/fleet/vans/${sam}`);
    await page.waitForSelector("[data-testid=van-3d] canvas", { timeout: 20_000 });
    check("The van page loads it and draws in 3D", loaded.length > 0 && (await page.$eval("[data-testid=van-view]", (e) => (e as HTMLElement).dataset.mode)) === "3d");
    await wait(4500);
    const fps = Number(await page.$eval("[data-testid=van-3d]", (e) => (e as HTMLElement).dataset.fps ?? "0"));
    check("It keeps drawing", fps > 0, `${fps} frames a second in software`);
    const lit = await page.evaluate(() => new Promise<number>((res) => requestAnimationFrame(() => {
      const c = document.querySelector<HTMLCanvasElement>("[data-testid=van-3d] canvas")!;
      const o = document.createElement("canvas");
      o.width = 300; o.height = 200;
      // Read in the same frame as the drawing.
      requestAnimationFrame(() => { const x = o.getContext("2d")!; x.drawImage(c, 0, 0, 300, 200); const d = x.getImageData(0, 0, 300, 200).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 1]! > 90 && d[i + 1]! > d[i]!) n++; res(n); });
    })));
    check("Teal lines are on the canvas", lit > 150, `${lit} bright points`);
    check("All ten parts have a label", (await page.$$("[data-testid^=part-]")).length === 10);
    const wires = () => page.$$eval("[data-testid=van-view] polyline", (l) => l.map((x) => x.getAttribute("points") ?? "").join("|"));
    const before = await wires();
    check("Every label has a line to its part", before.split("|").length === 10 && before.split("|").every((x) => x.split(" ").length === 3));
    const box = (await (await page.$("[data-testid=van-3d]"))!.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 160, box.y + box.height / 2, { steps: 6 });
    await page.mouse.up();
    await wait(600);
    check("Dragging turns the van and moves the lines", (await wires()) !== before);
    check("No horizontal overflow at 1440", (await overflow(page)) <= 0);
    await page.screenshot({ path: path.join(OUT, "1-laptop-3d.png") });

    console.log("Live fault…");
    check("The front left tyre starts in order", (await tone(page, "tyre_fl")) === "ok", await text(page, "[data-testid=part-tyre_fl]"));
    const r = await server.inject({ method: "POST", url: "/api/demo/van-tyre" });
    const t0 = Date.now();
    await page.waitForFunction(() => document.querySelector<HTMLElement>("[data-testid=part-tyre_fl]")?.dataset.tone !== "ok", { timeout: 10_000, polling: 50 });
    check("It turns amber on screen without a refresh", r.statusCode === 200 && (await tone(page, "tyre_fl")) === "amber", `${Date.now() - t0} ms after the fault`);
    check("The repair shows beside it", /WO-\d{6}/.test(await text(page, "[data-testid=part-tyre_fl]")), await text(page, "[data-testid=part-tyre_fl]"));
    check("The other tyres are unchanged", (await Promise.all(["tyre_fr", "tyre_rl", "tyre_rr"].map((p) => tone(page, p)))).every((x) => x === "ok"));
    await page.click("[data-testid=part-tyre_fl]");
    await page.waitForSelector("[data-testid=part-detail]");
    check("Pressing the part opens its detail", /psi of 55/.test(await text(page, "[data-testid=part-detail]")));
    await wait(500);
    await page.screenshot({ path: path.join(OUT, "2-laptop-fault.png") });
    const lane = await server.inject({ method: "POST", url: "/api/demo/inspection-lane" });
    await page.waitForFunction(() => document.querySelector<HTMLElement>("[data-testid=part-body]")?.dataset.tone === "amber", { timeout: 10_000, polling: 50 });
    check("Damage found at the inspection marks the body, live", lane.statusCode === 200, await text(page, "[data-testid=part-body]"));
    check("The worn tyre is marked too", (await tone(page, "tyre_rr")) !== "ok" || (await tone(page, "tyre_rl")) !== "ok", await text(page, "[data-testid=part-tyre_rl]"));
    await page.click("[data-testid=part-body]");
    await wait(500);
    check("The detail says the spot is not recorded", /exact spot is not recorded/.test(await text(page, "[data-testid=part-detail]")));
    await page.screenshot({ path: path.join(OUT, "3-laptop-damage.png") });

    console.log("Resting and losing the graphics…");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await wait(800);
    check("It stops drawing when off screen", (await page.$eval("[data-testid=van-3d]", (e) => (e as HTMLElement).dataset.drawing)) === "false");
    const still = await wires();
    await wait(700);
    check("Nothing moves while off screen", (await wires()) === still);
    await page.evaluate(() => window.scrollTo(0, 0));
    await wait(800);
    await page.evaluate(() => document.querySelector<HTMLCanvasElement>("[data-testid=van-3d] canvas")!.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
    await page.waitForSelector("[data-testid=van-flat]", { timeout: 5000 });
    check("If the graphics are lost it shows the flat drawing", true);
    for (let i = 0; i < 14; i++) { await page.goto(`${ORIGIN}/fleet/vans/${i % 2 ? electric : sam}`); await page.waitForSelector("[data-testid=van-3d] canvas", { timeout: 20_000 }); }
    check("Opening van pages 14 times over still draws in 3D", (await page.$("[data-testid=van-3d] canvas")) !== null);
    for (const [name, id] of [["electric", electric], ["large", large]] as const) {
      await page.goto(`${ORIGIN}/fleet/vans/${id}`);
      await page.waitForSelector("[data-testid=van-3d] canvas", { timeout: 20_000 });
      await wait(1500);
      await page.screenshot({ path: path.join(OUT, `4-${name}.png`) });
    }
    check("An electric van shows its battery", (await (async () => { await page.goto(`${ORIGIN}/fleet/vans/${electric}`); await page.waitForSelector("[data-testid=part-energy]"); return text(page, "[data-testid=part-energy]"); })()).startsWith("Battery"));

    console.log("Reduced motion and light theme…");
    await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: "light" }]);
    const n = loaded.length;
    await page.goto(`${ORIGIN}/fleet/vans/${sam}`);
    await page.waitForSelector("[data-testid=van-flat]");
    await wait(600);
    check("Reduced motion shows the flat drawing and never loads the 3D code", loaded.length === n && (await page.$("[data-testid=van-3d]")) === null);
    check("The flat drawing has the same labels, lines and amber tyre", (await page.$$("[data-testid^=part-]")).length === 10 && (await page.$$eval("[data-testid=van-flat] path[data-part=tyre_fl]", (l) => l.every((x) => x.getAttribute("data-tone") === "amber"))));
    await page.screenshot({ path: path.join(OUT, "5-laptop-flat-light.png") });
    await page.close();

    console.log("Phone…");
    const phone = await browser.newPage();
    watch(phone);
    await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await phone.goto(`${ORIGIN}/engineer/van`);
    await phone.waitForSelector("[data-testid=van-3d] canvas", { timeout: 20_000 });
    await wait(1200);
    check("The engineer's own van, at 390 px, with no overflow", (await overflow(phone)) <= 0);
    const small = await phone.$$eval("[data-testid=van-view] button", (l) => l.map((b) => b.getBoundingClientRect()).filter((b) => b.height < 43.5 || b.width < 43.5).length);
    check("Every button is at least 44 px", small === 0);
    check("The engineer sees the repair on the tyre", /WO-\d{6}/.test(await text(phone, "[data-testid=part-tyre_fl]")), await text(phone, "[data-testid=part-tyre_fl]"));
    const body = JSON.stringify((await server.inject({ method: "GET", url: "/api/fleet/my-van/parts" })).json());
    check("The phone does not claim there is no damage", !/no damage/i.test(body) && (await text(phone, "[data-testid=part-body]")).includes("Nothing reported"));
    check("The phone gets no readings, door events, camera or private-mile count", !/psi|tread|private this tax year|Opened out of hours|tagged tool|"clipId":"/i.test(body.replace(/"title":"[^"]*"/g, "")));
    await (await phone.$("[data-testid=van-view]"))!.evaluate((e) => e.scrollIntoView());
    await wait(500);
    await phone.screenshot({ path: path.join(OUT, "6-phone.png") });
    await phone.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
    await phone.goto(`${ORIGIN}/engineer/van`);
    await phone.waitForSelector("[data-testid=van-flat]");
    check("The phone has the flat drawing too", (await overflow(phone)) <= 0);

    console.log("Photo check: the phone finds a fresh scrape, the laptop sees it live…");
    const fleet = await browser.newPage();
    watch(fleet);
    await fleet.setViewport({ width: 1440, height: 900 });
    await fleet.goto(`${ORIGIN}/fleet`);
    await fleet.waitForSelector("[data-testid=new-damage]");
    const items = () => fleet.$$eval("[data-testid=new-damage-item]", (l) => l.length);
    const shown = await items();
    const press = (p: Page, label: RegExp) => p.$$eval("button", (l, src) => { const b = l.find((x) => new RegExp(src).test(x.textContent ?? "")); (b as HTMLButtonElement | undefined)?.click(); return !!b; }, label.source);
    await phone.bringToFront();
    await phone.goto(`${ORIGIN}/engineer/van/photos`);
    await phone.waitForSelector("[data-testid=photo-check]");
    await phone.click("[data-testid=sample-photos]");
    await phone.waitForFunction(() => document.querySelectorAll("[data-testid=photo-check] label img").length === 4);
    check("The photo check, with the sample photos, at 390 px with no overflow", (await overflow(phone)) <= 0);
    await press(phone, /Check for damage/);
    await phone.waitForSelector("[data-testid=ai-finding]", { timeout: 10_000 });
    const finding = await text(phone, "[data-testid=ai-finding]");
    check("The AI finds the new scrape on the nearside, before and after side by side", (await phone.$$("[data-testid=ai-finding]")).length === 1 && /Scrape on the nearside/.test(finding) && /New/.test(finding)
      && (await phone.$$("[data-testid=ai-finding] img")).length === 2, finding.slice(0, 90));
    check("Saving waits for the engineer's decision", await phone.$$eval("button", (l) => l.some((b) => /Decide on 1 more mark/.test(b.textContent ?? "") && (b as HTMLButtonElement).disabled)));
    const tiny = await phone.$$eval("[data-testid=damage-review] button", (l) => l.map((b) => b.getBoundingClientRect()).filter((b) => b.height < 43.5).length);
    check("The review's buttons are at least 44 px high", tiny === 0);
    await phone.screenshot({ path: path.join(OUT, "7-phone-ai-finding.png"), fullPage: true });
    await phone.click("[data-testid=finding-agreed]");
    await press(phone, /Save the photo check/);
    await phone.waitForSelector("[data-testid=photo-check-saved]", { timeout: 10_000 });
    check("The phone says the new damage is on record", /Scrape on the nearside/.test(await text(phone, "[data-testid=new-damage-saved]")));
    const t1 = Date.now();
    await fleet.bringToFront();
    await fleet.waitForFunction((n) => document.querySelectorAll("[data-testid=new-damage-item]").length > n, { timeout: 8000 }, shown).catch(() => undefined);
    const first = await text(fleet, "[data-testid=new-damage-item]");
    check("The fleet home shows it live, with who and what the AI said", (await items()) === shown + 1 && /YK73 NGF/.test(first) && /Sam Patel/.test(first) && /engineer agreed/.test(first), `${Date.now() - t1} ms · ${first.slice(0, 80)}`);
    check("No horizontal overflow on the fleet home", (await overflow(fleet)) <= 0);
    await (await fleet.$("[data-testid=new-damage]"))!.evaluate((e) => e.scrollIntoView());
    await fleet.screenshot({ path: path.join(OUT, "8-laptop-new-damage.png") });
    await fleet.goto(`${ORIGIN}/fleet/vans/${sam}`);
    await fleet.waitForSelector("[data-testid=photo-checks]");
    check("The van page keeps the check with the AI's suggestion and the decision", /AI found it, engineer agreed/.test(await text(fleet, "[data-testid=photo-checks]")));
    check("The damage register lists the scrape", /Scrape on the nearside/.test(await text(fleet, "[data-testid=damage-register]")));
    await (await fleet.$("[data-testid=van-damage]"))!.evaluate((e) => e.scrollIntoView());
    await fleet.screenshot({ path: path.join(OUT, "9-laptop-van-damage.png") });

    // Prompt 21b: the fleet manager decides how Sam's scrape is recovered, and downloads the evidence pack.
    const cases = ((await (await fetch(`${ORIGIN}/api/fleet/recovery`)).json()) as { cases: { findingId: string; registration: string; status: string }[] }).cases;
    const samCase = cases.find((c) => c.registration === "YK73 NGF" && c.status === "to_decide");
    check("Sam's confirmed scrape is a case to decide", !!samCase);
    await fleet.goto(`${ORIGIN}/fleet/recovery/${samCase?.findingId}`);
    await fleet.waitForSelector("[data-testid=recovery-page]", { timeout: 10_000 }).catch(async () => { await fleet.screenshot({ path: path.join(OUT, "10-recovery-failed.png") }); });
    check("The case shows who had the van", /Sam Patel/.test(await text(fleet, "[data-testid=recovery-page]").catch(() => "")));
    await fleet.click("[data-testid=route-recharge]");
    if (await fleet.$("[data-testid=recovery-driver]")) await fleet.select("[data-testid=recovery-driver]", await fleet.$eval("[data-testid=recovery-driver] option:nth-child(2)", (o) => (o as HTMLOptionElement).value));
    await fleet.type("[data-testid=recovery-reason]", "Not reported at the time: recharge to the Leeds depot");
    await fleet.click("[data-testid=recovery-decide]");
    await fleet.waitForSelector("[data-testid=recovery-log]", { timeout: 8000 }).catch(() => undefined);
    check("The decision is on the case's chained log", /Decided · Internal recharge/.test(await text(fleet, "[data-testid=recovery-page]")));
    await fleet.type("[data-testid=pack-purpose]", "For the Leeds depot manager");
    await press(fleet, /Download the evidence pack/);
    await fleet.waitForFunction(() => /Evidence pack downloaded/.test(document.body.innerText), { timeout: 8000 }).catch(() => undefined);
    check("The evidence pack download is logged", /Evidence pack downloaded/.test(await text(fleet, "[data-testid=recovery-log]")));
    check("No horizontal overflow on the case page", (await overflow(fleet)) <= 0);
    await fleet.screenshot({ path: path.join(OUT, "10-laptop-recovery.png"), fullPage: true });

    // The camera gate: the seeded plate that matched no van, held with its photos.
    await fleet.goto(`${ORIGIN}/fleet`);
    await fleet.waitForSelector("[data-testid=gate-exceptions] a", { timeout: 8000 });
    await fleet.click("[data-testid=gate-exceptions] a");
    await fleet.waitForSelector("[data-testid=gate-angles] img");
    check("A held gate pass shows every angle and asks which van it was", (await fleet.$$("[data-testid=gate-angles] img")).length === 8 && !!(await fleet.$("[data-testid=gate-match]")));
    check("No horizontal overflow on the gate pass page", (await overflow(fleet)) <= 0);
    await fleet.screenshot({ path: path.join(OUT, "11-laptop-gate-pass.png"), fullPage: true });
    check("No page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    await browser.close();
    await server.close();
    await live.stop();
    await db.close();
  }
  console.log(`\n${passed}/${passed + failed} checks passed. Screenshots in ${OUT}`);
  if (failed) process.exitCode = 1;
}
await main();
