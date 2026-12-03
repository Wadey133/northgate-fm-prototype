// Responsive and touch-target sweep: every screen at 390 px (phone), 820 px (tablet) and 1440 px (laptop), in dark and
// light mode. Flags horizontal overflow, and tap targets under 44 px on phone and tablet (inline text links excepted,
// as WCAG allows). Saves a screenshot of every combination. Run with: npm run e2e:responsive
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer, { type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { LiveHub } from "../../server/src/live.js";
import { SensorSimulator } from "../../server/src/building/simulator.js";
import { FraudDetector } from "../../server/src/fraud/detector.js";
import { freshDatabase, withDb } from "../helpers.js";
import { chromePath } from "./drive.js";
import { completeJob } from "../journey.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3106;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.resolve("e2e-output/responsive");
const VIEWPORTS = [
  { name: "phone", width: 390, height: 844, touch: true },
  { name: "tablet", width: 820, height: 1180, touch: true },
  { name: "laptop", width: 1440, height: 900, touch: false },
] as const;

interface Problem { screen: string; viewport: string; theme: string; kind: "overflow" | "target"; detail: string }

async function audit(page: Page, touch: boolean, width: number) {
  return page.evaluate((checkTargets, deviceWidth) => {
    const out: string[] = [];
    // Measure against the device width: mobile browsers zoom out to fit wide content, which hides overflow from innerWidth.
    const overflow = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - deviceWidth;
    let culprit = "";
    if (overflow > 0) {
      let worst = 0;
      for (const el of document.querySelectorAll<HTMLElement>("body *")) {
        const r = el.getBoundingClientRect();
        if (r.right > deviceWidth + 1 && r.width > 0 && (el.children.length === 0 || r.right > worst)) {
          if (r.right >= worst) { worst = r.right; culprit = `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} "${(el.innerText || "").slice(0, 30).replace(/s+/g, " ")}" right=${Math.round(r.right)}`; }
        }
      }
    }
    if (!checkTargets) return { overflow, culprit, targets: out };
    const els = document.querySelectorAll<HTMLElement>("a[href], button, select, input:not([type=hidden]):not(.sr-only), textarea, summary, [role=button], [role=radio]");
    for (const el of els) {
      if (el.closest("svg, [aria-hidden=true], .sr-only, [hidden]")) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      // Inline text links inside a sentence or table cell are exempt (WCAG 2.5.8 inline exception).
      const inline = el.tagName === "A" && style.display === "inline";
      if (inline) continue;
      // A checkbox inside a large label is fine: the label is the target.
      const label = el.closest("label");
      const box = label && (el as HTMLInputElement).type === "checkbox" ? label.getBoundingClientRect() : r;
      if (box.height < 44 - 0.5 || box.width < 44 - 0.5) {
        const text = (el.innerText || el.getAttribute("aria-label") || (el as HTMLInputElement).placeholder || el.tagName).trim().replace(/\s+/g, " ").slice(0, 40);
        out.push(`${el.tagName.toLowerCase()} "${text}" ${Math.round(box.width)}x${Math.round(box.height)}`);
      }
    }
    return { overflow, culprit, targets: [...new Set(out)] };
  }, touch, width);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  if (!existsSync(path.resolve("dist/web/index.html"))) throw new Error("Run `npm run build` first");
  console.log("Seeding northgate_e2e…");
  const db = await freshDatabase("northgate_e2e");
  const live = new LiveHub(withDb(process.env.DATABASE_URL as string, "northgate_e2e"));
  await live.start();
  const simulator = new SensorSimulator(db.app);
  await simulator.start(live);
  const detector = new FraudDetector(db.app);
  await detector.start(live);
  const server = buildApp({ read: db.read, write: db.app, live, simulator, detector, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  await server.listen({ port: PORT, host: "127.0.0.1" });

  // Give every screen real content: one finished job (invoice, certificate, attachments).
  const today = (await server.inject({ method: "GET", url: "/api/engineer/today" })).json().jobs as { id: string; reference: string }[];
  await completeJob(server, today[0]!.id, { parts: [{ code: "NG-BLR-0101", qty: 1 }] });
  const q = async (sql: string) => (await db.owner.query(sql)).rows[0];
  const invoice = await q(`SELECT i.id, i.invoice_number FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id WHERE l.job_id = '${today[0]!.id}' LIMIT 1`);
  const sent = await q("SELECT invoice_number FROM invoices WHERE status = 'sent' ORDER BY invoice_number DESC LIMIT 1");
  const riverside = await q("SELECT id FROM sites WHERE name = 'Riverside Medical Centre'");
  const offRoadVan = await q("SELECT id FROM vans WHERE status = 'off_road' ORDER BY registration LIMIT 1");
  const irishInvoice = await q("SELECT invoice_number FROM invoices WHERE currency = 'EUR' AND status = 'sent' ORDER BY invoice_number DESC LIMIT 1");
  const niamh = await q("SELECT id FROM users WHERE display_name = 'Niamh Cassidy'");
  // Fleet F2: a low tyre on Sam's van, so the screens show a repair to approve with its options.
  const tyre = await server.inject({ method: "POST", url: "/api/demo/van-tyre" });
  if (tyre.statusCode !== 200) throw new Error(`Van fault trigger failed: ${tyre.body}`);
  // Fleet F3a: a break-in on Sam's van overnight, so his phone asks for a van check.
  const breakIn = await server.inject({ method: "POST", url: "/api/demo/van-break-in" });
  if (breakIn.statusCode !== 200) throw new Error(`Break-in trigger failed: ${breakIn.body}`);
  // Fleet F3b: Sam's van through the inspection lane (an unreported scrape and a low tyre).
  const lane = await server.inject({ method: "POST", url: "/api/demo/inspection-lane" });
  if (lane.statusCode !== 200) throw new Error(`Inspection lane trigger failed: ${lane.body}`);
  const samVan = await q("SELECT v.id FROM vans v WHERE v.registration = 'YK73 NGF'");
  const aishaVan = await q("SELECT v.id FROM vans v WHERE v.registration = 'YK72 NGB'");
  // Data IO: a staged fuel card statement (the sample file, with its bad rows), waiting for approval.
  const joanne = await q("SELECT id FROM users WHERE display_name = 'Joanne Kettlewell'");
  const gareth = await q("SELECT id FROM users WHERE display_name = 'Gareth Milburn'");
  const sampleCsv = (await server.inject({ method: "GET", url: "/api/imports/samples/fuel_card_uk" })).body;
  const staged = await server.inject({ method: "POST", url: "/api/imports", headers: { "x-device-id": "desktop-helpdesk-02" }, payload: { type: "fuel_card_uk", fileName: "northway-statement.csv", content: sampleCsv, actingUserId: joanne.id } });
  if (staged.statusCode !== 201) throw new Error(`Import upload failed: ${staged.body}`);
  const waitingImport = await q("SELECT id FROM import_batches WHERE status = 'approved' LIMIT 1");
  const masterImport = await q("SELECT id FROM import_batches WHERE import_type = 'segment_values' LIMIT 1");
  // Data IO finance: load the seeded purchase invoices, so a record page has something to show.
  const daniel = await q("SELECT id FROM users WHERE display_name = 'Daniel Ibbotson'");
  const helen = await q("SELECT id FROM users WHERE display_name = 'Helen Ackroyd'");
  const bought = await server.inject({ method: "POST", url: "/api/imports/load", headers: { "x-device-id": "desktop-data-02" }, payload: { term: "SUPPLIERS-WEEK", actingUserId: daniel.id } });
  if (bought.statusCode !== 200) throw new Error(`Purchase invoices did not load: ${bought.body}`);
  const journalImport = await q("SELECT id FROM import_batches WHERE import_type = 'journals' LIMIT 1");
  // A reversal waiting for approval.
  const maya = await q("SELECT id FROM users WHERE display_name = 'Maya Thornton'");
  const boughtBatch = await q("SELECT id FROM import_batches WHERE load_reference = 'SUPPLIERS-WEEK'");
  const back = await server.inject({ method: "POST", url: `/api/imports/${boughtBatch.id}/reverse`, headers: { "x-device-id": "desktop-finance-03" }, payload: { documents: ["NGP-000002"], reason: "Charged to the wrong company", actingUserId: maya.id } });
  if (back.statusCode !== 201) throw new Error(`Reversal was not staged: ${back.body}`);
  const paul = await q("SELECT id FROM users WHERE display_name = 'Paul Ormerod'");
  const seededImport = await q("SELECT id FROM import_batches WHERE import_type = 'fuel_card_uk' AND status = 'loaded' ORDER BY uploaded_at DESC LIMIT 1");

  // Prompt 21b: a recovery case and the gate pass held for an unknown plate.
  const recoveryCase = await q("SELECT id FROM damage_findings WHERE is_new AND decision <> 'rejected' ORDER BY created_at LIMIT 1");
  const heldPass = await q("SELECT id FROM gate_passes ORDER BY received_at LIMIT 1");
  const bethany = await q("SELECT id FROM users WHERE display_name = 'Bethany Croft'"); // the fleet manager: earlier screens leave Sam acting

  // storage: set in the browser before the screen loads (the company switcher and "Acting as" live there).
  const screens: { name: string; url: string; ready?: string; storage?: Record<string, string> }[] = [
    { name: "engineer-today", url: "/engineer", ready: "[data-testid=van-card]" },
    // The job screen has no heading or landmark once loaded, so wait for the screen itself (not its brief skeleton).
    { name: "engineer-job-prepare", url: `/engineer/jobs/${today[1]!.id}`, ready: "[data-testid=job-flow]" },
    { name: "engineer-job-complete", url: `/engineer/jobs/${today[0]!.id}`, ready: "[data-testid=job-flow]" },
    { name: "manager-home", url: "/manager", ready: "[data-testid=ready-to-bill]" },
    { name: "manager-invoice", url: `/manager/invoices/${invoice.id}`, ready: "[data-testid=invoice-number]" },
    { name: "manager-site-record", url: `/manager/sites/${riverside.id}` },
    { name: "building", url: `/sites/${riverside.id}`, ready: "[data-testid=schematic]" },
    { name: "building-engineer", url: `/sites/${riverside.id}?as=engineer`, ready: "[data-testid=schematic]" },
    { name: "board", url: "/board", ready: "[data-testid=sunburst-total]" },
    { name: "record-job", url: `/records/jobs/${today[0]!.reference}` },
    { name: "record-invoice", url: `/records/invoices/${sent.invoice_number}` },
    { name: "auditor", url: "/auditor", ready: "[data-testid=trial-balance]" },
    { name: "evidence-pack", url: `/auditor/packs/${invoice.invoice_number}`, ready: "[data-testid=pack-checks]" },
    { name: "data-browser", url: "/data" },
    { name: "access", url: "/data/access", ready: "[data-testid=access-matrix]" },
    { name: "registry", url: "/data/registry", ready: "[data-testid=registry-log]" },
    { name: "segments", url: "/data/segments", ready: "[data-testid=segment-log]" },
    { name: "brand", url: "/brand" },
    { name: "fleet", url: "/fleet", ready: "[data-testid=misuse-alerts]" },
    { name: "fleet-van", url: `/fleet/vans/${offRoadVan.id}`, ready: "[data-testid=van-view]" },
    { name: "engineer-my-van", url: "/engineer/van", ready: "[data-testid=my-van]" },
    { name: "engineer-van-check", url: "/engineer/van/check", ready: "[data-testid=van-check]" },
    { name: "engineer-handover", url: "/engineer/van/handover", ready: "[data-testid=handover]" },
    { name: "engineer-photo-check", url: "/engineer/van/photos", ready: "[data-testid=photo-check]" },
    { name: "fleet-recovery", url: `/fleet/recovery/${recoveryCase.id}`, ready: "[data-testid=recovery-page]", storage: { "ngfm.actingUser": bethany.id } },
    { name: "fleet-gate-pass", url: `/fleet/gate/${heldPass.id}`, ready: "[data-testid=gate-angles] img", storage: { "ngfm.actingUser": bethany.id } },
    { name: "fleet-van-inspected", url: `/fleet/vans/${samVan.id}`, ready: "[data-testid=van-inspections]" },
    { name: "fleet-van-misuse", url: `/fleet/vans/${aishaVan.id}`, ready: "[data-testid=van-misuse]" },
    { name: "imports", url: "/data/imports", ready: "[data-testid=import-list]", storage: { "ngfm.importUser": joanne.id } },
    { name: "import-staged", url: `/data/imports/${staged.json().id}`, ready: "[data-testid=import-reference]", storage: { "ngfm.importUser": gareth.id } },
    { name: "import-staged-own", url: `/data/imports/${staged.json().id}`, ready: "[data-testid=own-import]", storage: { "ngfm.importUser": joanne.id } },
    { name: "import-waiting", url: `/data/imports/${waitingImport.id}`, ready: "[data-testid=import-reference]" },
    { name: "import-master", url: `/data/imports/${masterImport.id}`, ready: "[data-testid=import-reference]", storage: { "ngfm.importUser": paul.id } },
    { name: "import-journals", url: `/data/imports/${journalImport.id}`, ready: "[data-testid=import-reference]", storage: { "ngfm.importUser": helen.id } },
    { name: "record-purchase-invoice", url: "/records/purchase-invoices/NGP-000001", ready: "[data-testid=finance-record]" },
    { name: "import-reversal", url: `/data/imports/${back.json().id}`, ready: "[data-testid=import-reference]", storage: { "ngfm.importUser": helen.id } },
    { name: "import-reversible", url: `/data/imports/${boughtBatch.id}?reverse=NGP-000001`, ready: "[data-testid=reversible]", storage: { "ngfm.importUser": maya.id } },
    { name: "balances", url: "/data/balances", ready: "[data-testid=sunburst-total]" },
    { name: "exports", url: "/data/exports", ready: "[data-testid=export-log]" },
    { name: "import-loaded", url: `/data/imports/${seededImport.id}`, ready: "[data-testid=import-reference]" },
    // Slice 8: the Irish company. Last, because they change the stored company and acting user.
    { name: "record-invoice-ie", url: `/records/invoices/${irishInvoice.invoice_number}` },
    { name: "evidence-pack-ie", url: `/auditor/packs/${irishInvoice.invoice_number}`, ready: "[data-testid=pack-checks]" },
    { name: "board-group", url: "/board", ready: "[data-testid=sunburst-total]", storage: { "ngfm.entity": "group" } },
    { name: "auditor-ie", url: "/auditor", ready: "[data-testid=trial-balance]", storage: { "ngfm.entity": "NGFM-IE" } },
    { name: "manager-home-ie", url: "/manager", ready: "[data-testid=ready-to-bill]", storage: { "ngfm.entity": "NGFM-IE", "ngfm.actingUser": niamh.id } },
  ];

  const browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ["--no-first-run"] });
  const problems: Problem[] = [];
  const errors: string[] = [];
  try {
    const page = await browser.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    for (const theme of ["dark", "light"] as const) {
      await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: theme }, { name: "prefers-reduced-motion", value: "reduce" }]);
      for (const vp of VIEWPORTS) {
        await page.setViewport({ width: vp.width, height: vp.height, isMobile: vp.touch && vp.width < 600, hasTouch: vp.touch, deviceScaleFactor: 1 });
        await page.goto(`${ORIGIN}/data`, { waitUntil: "domcontentloaded" });
        await page.evaluate(() => { localStorage.removeItem("ngfm.entity"); localStorage.removeItem("ngfm.actingUser"); });
        for (const s of screens) {
          if (s.storage) await page.evaluate((kv) => { for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v); }, s.storage);
          process.stdout.write(`    ${s.name}…`);
          const tGo = Date.now();
          try {
            await page.goto(`${ORIGIN}${s.url}`, { waitUntil: "domcontentloaded" });
          } catch (err) {
            // Page loads stalled on 30 November 2026 when old pages held all six connections (fixed in web/src/live.ts; e2e:streams).
            // If one ever stalls again, say what was stuck; never retry.
            const t0 = Date.now();
            const probe = await fetch(`${ORIGIN}${s.url}`, { signal: AbortSignal.timeout(5000) }).then((r) => `${r.status} in ${Date.now() - t0} ms`, (e: unknown) => `failed: ${String(e)}`);
            const connections = await new Promise((r) => server.server.getConnections((_e, n) => r(n)));
            console.log(`
STALL ${theme} ${vp.name} ${s.name}, started ${new Date(tGo).toISOString()}: server answered directly ${probe}; ${String(connections)} connections, ${live.size} live streams`);
            throw err;
          }
          process.stdout.write(` ${Date.now() - tGo} ms
`);
          try {
            await page.waitForSelector(s.ready ?? "main, h1, [role=status]", { timeout: 20_000 });
          } catch (err) {
            await page.screenshot({ path: path.join(OUT, `FAILED-${theme}-${vp.name}-${s.name}.png`) });
            throw new Error(`${theme} ${vp.name} ${s.name} (${s.url}) did not render: ${String(err)}`);
          }
          await page.waitForFunction(() => !document.querySelector(".skeleton"), { timeout: 20_000, polling: 100 });
          await new Promise((r) => setTimeout(r, 350));
          const a = await audit(page, vp.touch, vp.width);
          if (a.overflow > 0) problems.push({ screen: s.name, viewport: vp.name, theme, kind: "overflow", detail: `${a.overflow}px wider than the screen; widest: ${a.culprit}` });
          for (const t of a.targets) problems.push({ screen: s.name, viewport: vp.name, theme, kind: "target", detail: t });
          await page.screenshot({ path: path.join(OUT, `${theme}-${vp.name}-${s.name}.png`), fullPage: true });
        }
        process.stdout.write(`  ${theme} ${vp.name}: ${screens.length} screens\n`);
      }
    }
  } finally {
    await browser.close();
    simulator.stop();
    detector.stop();
    await server.close();
    await live.stop();
    await db.close();
  }
  // Touch-target findings are the same in both themes; report each once.
  const unique = problems.filter((p, i) => p.theme === "dark" || !problems.some((o, j) => j < i && o.screen === p.screen && o.viewport === p.viewport && o.detail === p.detail));
  writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ problems: unique, errors }, null, 2));
  const overflow = unique.filter((p) => p.kind === "overflow");
  const targets = unique.filter((p) => p.kind === "target");
  console.log(`\nOverflow: ${overflow.length}`);
  for (const p of overflow) console.log(`  ✗ ${p.theme} ${p.viewport} ${p.screen}: ${p.detail}`);
  console.log(`Small tap targets (phone/tablet): ${targets.length}`);
  for (const p of targets.slice(0, 60)) console.log(`  ✗ ${p.viewport} ${p.screen}: ${p.detail}`);
  console.log(`Page errors: ${errors.length}${errors.length ? ` (${errors.slice(0, 3).join(" | ")})` : ""}`);
  console.log(`\n${unique.length === 0 && errors.length === 0 ? "ALL CLEAN" : "ISSUES FOUND"}. ${screens.length * 6} screenshots in ${OUT}`);
  if (unique.length || errors.length) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
