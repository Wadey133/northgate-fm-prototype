// Data IO in the browser (Prompt 19a), at 390 px and 1440 px, with a second page watching live: upload a statement with a
// load reference, exclude its failed rows, approve, look it up and load it; wrong people are stopped; loading again
// changes nothing; the watching page follows without a refresh; no overflow or small touch targets.
// Then a master data file (Prompt 19b): the seeded segment values on the phone, an organisations sample on the laptop.
// Then finance files (Prompt 19c): the seeded purchase invoices on the phone, a journal sample on the laptop, and the record
// page each one makes.
// Then reversals, exports and archive (Prompt 19d): reverse one document from its record page, export and download, archive
// and restore.
// Then segment rules (Prompt 20c): a code that breaks a rule refused, a rule added on the phone and retired on the laptop.
// Run with: npm run e2e:data-io
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import puppeteer, { type Page } from "puppeteer-core";
import { buildApp } from "../../server/src/app.js";
import { LiveHub } from "../../server/src/live.js";
import { freshDatabase, withDb } from "../helpers.js";
import { chromePath } from "./drive.js";

process.env.LOG_LEVEL = "warn";
const PORT = 3114;
const ORIGIN = `http://localhost:${PORT}`;
const OUT = path.resolve("e2e-output/data-io");
const DB = "northgate_e2e_dataio";

const problems: string[] = [];
const check = (ok: boolean, what: string) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) problems.push(what); };
const id = (t: string) => `[data-testid=${t}]`;
const text = (p: Page, sel: string) => p.$eval(sel, (e) => (e as HTMLElement).innerText).catch(() => "");
const has = (p: Page, sel: string, words: string) => p.waitForFunction((s, w) => (document.querySelector(s) as HTMLElement | null)?.innerText.includes(w), { timeout: 15_000 }, sel, words).then(() => true, () => false);
async function tap(p: Page, sel: string) {
  await p.waitForSelector(`${sel}:not([disabled])`, { timeout: 15_000 });
  await p.$eval(sel, (e) => { e.scrollIntoView({ block: "center" }); (e as HTMLElement).click(); });
}
async function actAs(p: Page, name: string) {
  await p.waitForSelector(`${id("import-acting-as")} option`);
  const v = await p.$eval(id("import-acting-as"), (e, n) => [...(e as HTMLSelectElement).options].find((o) => o.text.startsWith(n))?.value ?? "", name);
  if (!v) throw new Error(`${name} is not in the picker`);
  await p.select(id("import-acting-as"), v);
}
async function audit(p: Page, what: string, width: number) {
  const r = await p.evaluate((w) => ({
    over: document.documentElement.scrollWidth - w,
    small: [...document.querySelectorAll<HTMLElement>("[data-testid=imports] button, [data-testid=imports] select, [data-testid=imports] input:not(.sr-only), [data-testid=imports] a")]
      .map((e) => ({ t: (e.innerText || e.getAttribute("data-testid") || "").slice(0, 25), b: (e.matches("[type=checkbox]") ? e.closest("label") ?? e : e).getBoundingClientRect() })).filter(({ b }) => b.width > 0 && b.height < 43.5).map((x) => x.t),
  }), width);
  check(r.over <= 0 && r.small.length === 0, `${what}: no overflow, no small targets${r.over > 0 ? ` (over by ${r.over})` : ""}${r.small.length ? ` (${r.small.join(", ")})` : ""}`);
  await p.screenshot({ path: path.join(OUT, `${what.replace(/\W+/g, "-")}.png`), fullPage: true });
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
      const tag = `${vp.name}`;
      const ref = `NORTHWAY-${vp.name.toUpperCase()}`;
      const csv = path.join(OUT, `${tag}.csv`);
      writeFileSync(csv, (await server.inject({ method: "GET", url: "/api/imports/samples/fuel_card_uk" })).body);
      const p = await browser.newPage(), watch = await browser.newPage();
      const errors: string[] = [];
      for (const x of [p, watch]) x.on("pageerror", (e) => errors.push(String(e)));
      await p.setViewport({ width: vp.width, height: vp.height, hasTouch: vp.touch, isMobile: vp.touch });
      await watch.setViewport({ width: 1440, height: 900 });
      await watch.goto(`${ORIGIN}/data/imports`);
      await watch.waitForSelector(id("waiting-to-load"));
      await p.bringToFront();
      await p.goto(`${ORIGIN}/data/imports`);
      await p.waitForSelector(id("import-list"));
      await audit(p, `${tag} imports`, vp.width);
      check((await text(p, id("waiting-to-load"))).includes("NORTHWAY-INTERIM") === (vp.name === "phone"), `${tag}: the seeded batch is ${vp.name === "phone" ? "waiting" : "no longer waiting"}`);
      await p.type(id("import-search"), "IMP-000000");
      check(await p.waitForFunction(() => document.querySelectorAll("[data-testid=import-list] li").length === 1, { timeout: 8000 }).then(() => true, () => false), `${tag}: search finds one batch`);

      // Stage.
      await p.goto(`${ORIGIN}/data/imports`);
      await actAs(p, "Joanne Kettlewell");
      await p.type(id("load-reference"), ref);
      await (await p.$(id("import-file")) as unknown as { uploadFile: (f: string) => Promise<void> }).uploadFile(csv);
      await p.waitForSelector(id("import-reference"), { timeout: 15_000 });
      const batch = (await text(p, id("import-reference"))).trim();
      check(await has(p, id("own-import"), "someone else"), `${tag}: the uploader is told someone else decides`);
      await audit(p, `${tag} staged own`, vp.width);

      // Exclude one, then the rest, then approve.
      await actAs(p, "Daniel Ibbotson");
      check(await has(p, id("cannot-approve"), "can't approve"), `${tag}: the loader can't approve`);
      await actAs(p, "Helen Ackroyd");
      await tap(p, id("exclude-row"));
      await p.type(id("reason"), "Queried with the provider");
      await audit(p, `${tag} exclude form`, vp.width);
      await tap(p, id("reason-save"));
      check(await has(p, id("decision-text"), "3 failed rows"), `${tag}: three failed rows left`);
      await tap(p, id("exclude-all"));
      await p.waitForSelector(id("reason"));
      await p.type(id("reason"), "To be corrected next month");
      await tap(p, id("reason-save"));
      check(await has(p, id("decision-text"), "Nothing is loaded yet"), `${tag}: ready to approve`);
      await audit(p, `${tag} ready to approve`, vp.width);
      await tap(p, id("approve-import"));
      check(await has(p, id("imports"), "Waiting to load"), `${tag}: waiting to load`);
      await audit(p, `${tag} approved`, vp.width);
      await watch.bringToFront();
      check(await has(watch, id("waiting-to-load"), batch), `${tag}: the watching page shows it waiting, without a refresh`);

      // Load by the load reference.
      await p.bringToFront();
      await p.goto(`${ORIGIN}/data/imports`);
      await p.waitForSelector(id("load-term"));
      await p.type(id("load-term"), "IMP-999999");
      await tap(p, id("load-lookup"));
      check(await has(p, id("load-error"), "Nothing matches"), `${tag}: an unknown number loads nothing`);
      await p.$eval(id("load-term"), (e) => (e as HTMLInputElement).select());
      await p.type(id("load-term"), ref.toLowerCase());
      await tap(p, id("load-lookup"));
      check(await has(p, id("load-summary"), batch) && (await text(p, id("load-summary"))).includes("Helen Ackroyd"), `${tag}: the summary names the batch and its approver`);
      check(await has(p, id("cannot-load"), "can't load"), `${tag}: the approver can't load`);
      await actAs(p, "Daniel Ibbotson");
      await audit(p, `${tag} load summary`, vp.width);
      await tap(p, id("load-confirm"));
      check(await has(p, id("load-done"), `${batch} loaded: 25 rows`), `${tag}: loaded, 25 rows`);
      await watch.bringToFront();
      check(await watch.waitForFunction((s, b) => !(document.querySelector(s) as HTMLElement).innerText.includes(b), { timeout: 15_000 }, id("waiting-to-load"), batch).then(() => true, () => false), `${tag}: the watching page drops it from the list`);
      await p.bringToFront();
      await p.type(id("load-term"), batch);
      await tap(p, id("load-lookup"));
      check(await has(p, id("load-summary"), "Already loaded"), `${tag}: looking it up again says it is loaded`);
      if (vp.name === "phone") {
        await p.$eval(id("load-term"), (e) => (e as HTMLInputElement).select());
        await p.type(id("load-term"), "northway-interim");
        await tap(p, id("load-lookup"));
        await tap(p, id("load-confirm"));
        check(await has(p, id("load-done"), "loaded: 14 rows"), `${tag}: the seeded batch loads`);
      }
      const bid = (await db.owner.query("SELECT id FROM fm.import_batches WHERE reference = $1", [batch])).rows[0].id;
      await p.goto(`${ORIGIN}/data/imports/${bid}`);
      check(await has(p, id("import-log"), `Loaded as ${ref.toLowerCase()}`), `${tag}: the log says what the loader typed`);
      await audit(p, `${tag} loaded`, vp.width);
      // Master data: excluded and approved by the data steward, loaded by the Master data loader.
      let mid = (await db.owner.query("SELECT id FROM fm.import_batches WHERE load_reference = 'SEGMENTS-NEXT-YEAR'")).rows[0].id as string;
      const phone = vp.name === "phone";
      if (!phone) {
        const orgs = path.join(OUT, "organisations.csv");
        writeFileSync(orgs, (await server.inject({ method: "GET", url: "/api/imports/samples/organisations" })).body);
        await p.goto(`${ORIGIN}/data/imports`);
        await actAs(p, "Rebecca Lund");
        check(await has(p, id("cannot-stage"), "doesn't stage files"), `${tag}: the Master data loader can't stage`);
        await actAs(p, "Paul Ormerod");
        check((await p.$$eval(`${id("import-type")} option`, (o) => o.length)) === 6, `${tag}: a data steward is offered only the six master data files`);
        await actAs(p, "Joanne Kettlewell");
        check((await p.$$eval(`${id("import-type")} option`, (o) => o.length)) === 11, `${tag}: an operator is offered all eleven`);
        await p.select(id("import-type"), "organisations");
        await audit(p, `${tag} master upload`, vp.width);
        await (await p.$(id("import-file")) as unknown as { uploadFile: (f: string) => Promise<void> }).uploadFile(orgs);
        await p.waitForSelector(id("import-reference"), { timeout: 15_000 });
        mid = p.url().split("/").pop()!;
      } else await p.goto(`${ORIGIN}/data/imports/${mid}`);
      await actAs(p, "Helen Ackroyd");
      check(await has(p, id("cannot-approve"), "a data steward decides"), `${tag}: a finance supervisor can't approve master data`);
      await actAs(p, "Paul Ormerod");
      check(await has(p, id("changes"), phone ? "4 added, 1 renamed" : "2 added, 1 already held"), `${tag}: shows what would change`);
      await audit(p, `${tag} master staged`, vp.width);
      await tap(p, id("exclude-all"));
      await p.waitForSelector(id("reason"));
      await p.type(id("reason"), "Not to be added");
      await tap(p, id("reason-save"));
      await tap(p, id("approve-import"));
      check(await has(p, id("imports"), "Waiting to load"), `${tag}: master data waits to load`);
      const mref = (await text(p, id("import-reference"))).trim();
      await p.goto(`${ORIGIN}/data/imports`);
      await actAs(p, "Daniel Ibbotson");
      await p.type(id("load-term"), mref);
      await tap(p, id("load-lookup"));
      check(await has(p, id("cannot-load"), "Master data loader"), `${tag}: the Transaction loader can't load it`);
      await actAs(p, "Rebecca Lund");
      check(await has(p, id("load-changes"), phone ? "4 added, 1 renamed" : "2 added"), `${tag}: the loader sees what changes`);
      await audit(p, `${tag} master load`, vp.width);
      await tap(p, id("load-confirm"));
      check(await has(p, id("load-done"), phone ? "loaded: 5 rows" : "loaded: 3 rows"), `${tag}: master data loaded`);
      await p.goto(`${ORIGIN}/data/imports/${mid}`);
      await p.waitForSelector(`${id("import-rows")} li a`);
      await audit(p, `${tag} master loaded`, vp.width);
      if (phone) {
        check((await p.$$eval(`${id("import-rows")} li a`, (l) => l.map((x) => (x as HTMLElement).innerText))).includes("2610"), `${tag}: each row links to what it made`);
        await p.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-testid=import-rows] li a")].find((x) => x.innerText === "2610")!.click());
        check(await has(p, "main, body", "Health and safety"), `${tag}: the link opens the new cost centre`);
      }
      // Finance: purchase invoices and journals.
      await p.goto(`${ORIGIN}/data/imports`);
      let term = "SUPPLIERS-WEEK";
      if (!phone) {
        const csvJ = path.join(OUT, "journals.csv");
        writeFileSync(csvJ, (await server.inject({ method: "GET", url: "/api/imports/samples/journals" })).body);
        await actAs(p, "Maya Thornton");
        check((await p.$$eval(`${id("import-type")} option`, (o) => o.map((x) => (x as HTMLOptionElement).value))).includes("journals") === false, `${tag}: an AP clerk is not offered journals`);
        await actAs(p, "Leanne Garside");
        await p.select(id("import-type"), "journals");
        await (await p.$(id("import-file")) as unknown as { uploadFile: (f: string) => Promise<void> }).uploadFile(csvJ);
        await p.waitForSelector(id("import-reference"), { timeout: 15_000 });
        term = (await text(p, id("import-reference"))).trim();
        await actAs(p, "Helen Ackroyd");
        check(await has(p, id("documents"), "2 journals, £2,212.50"), `${tag}: shows what would be posted`);
        await audit(p, `${tag} finance staged`, vp.width);
        await tap(p, id("exclude-all"));
        await p.waitForSelector(id("reason"));
        await p.type(id("reason"), "To be redone");
        await tap(p, id("reason-save"));
        await tap(p, id("approve-import"));
        check(await has(p, id("imports"), "Waiting to load"), `${tag}: journals wait to load`);
        await p.goto(`${ORIGIN}/data/imports`);
      }
      await actAs(p, "Daniel Ibbotson");
      await p.type(id("load-term"), term);
      await tap(p, id("load-lookup"));
      check(await has(p, id("load-documents"), phone ? "3 invoices, £2,984.50 with VAT" : "2 journals"), `${tag}: the loader sees documents and their total`);
      await audit(p, `${tag} finance load`, vp.width);
      await tap(p, id("load-confirm"));
      check(await has(p, id("load-done"), "loaded: 4 rows"), `${tag}: finance batch loaded`);
      const doc = phone ? "NGP-000001" : "JNL-000001";
      await p.goto(`${ORIGIN}/data/imports/${(await db.owner.query(`SELECT batch_id FROM fm.${phone ? "purchase_invoices" : "journals"} WHERE number = $1`, [doc])).rows[0].batch_id}`);
      await p.waitForSelector(`${id("import-rows")} li a`);
      await p.evaluate((d) => [...document.querySelectorAll<HTMLElement>("[data-testid=import-rows] li a")].find((x) => x.innerText === d)!.click(), doc);
      check(await has(p, id("finance-record"), phone ? "Overflow parts storage" : "Accrue the audit fee"), `${tag}: the row opens ${doc}`);
      check(await has(p, id("finance-posting"), phone ? "£998.50 credit" : "£1,800.00 debit"), `${tag}: the record shows its posting`);
      const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      check(over <= 0, `${tag}: the record page has no overflow`);
      await p.screenshot({ path: path.join(OUT, `${tag}-finance-record.png`), fullPage: true });
      // Reverse the document from its record page.
      await tap(p, id("record-reverse"));
      await p.waitForSelector(id("reversible"));
      await actAs(p, phone ? "Leanne Garside" : "Maya Thornton");
      check(await has(p, id("cannot-reverse"), "can't reverse this"), `${tag}: the other side's clerk can't reverse it`);
      await actAs(p, phone ? "Maya Thornton" : "Leanne Garside");
      check((await p.$$eval(id("reverse-pick"), (l) => l.filter((x) => (x as HTMLInputElement).checked).length)) === 1, `${tag}: only the chosen document is ticked`);
      await p.type(id("reason"), "Charged to the wrong company");
      await audit(p, `${tag} reverse form`, vp.width);
      await tap(p, id("reason-save"));
      check(await has(p, id("imports"), "Reverses"), `${tag}: the reversal is staged`);
      const rref = (await text(p, id("import-reference"))).trim();
      await actAs(p, "Helen Ackroyd");
      check(await has(p, id("documents"), phone ? "1 reversal, £998.50" : "1 reversal, £1,800.00"), `${tag}: shows what would be reversed`);
      await audit(p, `${tag} reversal staged`, vp.width);
      await tap(p, id("approve-import"));
      check(await has(p, id("imports"), "Waiting to load"), `${tag}: the reversal waits to load`);
      await p.goto(`${ORIGIN}/data/imports`);
      await actAs(p, "Daniel Ibbotson");
      await p.type(id("load-term"), rref);
      await tap(p, id("load-lookup"));
      await tap(p, id("load-confirm"));
      check(await has(p, id("load-done"), "loaded: 1 row."), `${tag}: the reversal loads`);
      await p.goto(`${ORIGIN}/records/${phone ? "purchase-invoices" : "journals"}/${doc}`);
      check(await has(p, id("record-reversed"), "Charged to the wrong company"), `${tag}: the record says it is reversed`);
      await p.screenshot({ path: path.join(OUT, `${tag}-reversed-record.png`), fullPage: true });

      // Archive a batch, find it, restore it.
      const oldId = (await db.owner.query("SELECT id FROM fm.import_batches WHERE reference = 'IMP-000003'")).rows[0].id;
      await p.goto(`${ORIGIN}/data/imports/${oldId}`);
      await actAs(p, "Helen Ackroyd");
      await tap(p, id("archive"));
      await p.waitForSelector(id("reason"));
      await p.type(id("reason"), "Old and settled");
      await tap(p, id("reason-save"));
      check(await has(p, id("imports"), "Archived"), `${tag}: archived`);
      await p.goto(`${ORIGIN}/data/imports`);
      await p.waitForSelector(id("import-list"));
      check(!(await text(p, id("import-list"))).includes("IMP-000003"), `${tag}: an archived batch is not in the list`);
      await tap(p, id("show-archived"));
      check(await has(p, id("import-list"), "IMP-000003"), `${tag}: and is under Archived`);
      await audit(p, `${tag} archived list`, vp.width);
      await p.goto(`${ORIGIN}/data/imports/${oldId}`);
      await actAs(p, "Helen Ackroyd");
      await tap(p, id("archive"));
      await p.waitForSelector(id("reason"));
      await p.type(id("reason"), "Needed again");
      await tap(p, id("reason-save"));
      check(await has(p, id("import-log"), "Restored: Needed again"), `${tag}: restored, and in the log`);

      // Export.
      await watch.bringToFront();
      await watch.goto(`${ORIGIN}/data/exports`);
      await watch.waitForSelector(id("export-log"));
      await p.bringToFront();
      await p.goto(`${ORIGIN}/data/exports`);
      await p.waitForSelector(id("export-run"));
      const exportAs = async (name: string) => p.select(id("export-acting-as"), await p.$eval(id("export-acting-as"), (e, n) => [...(e as HTMLSelectElement).options].find((o) => o.text.startsWith(n))!.value, name));
      await exportAs("Oliver Pemberton");
      check(await has(p, id("cannot-export"), "limited to a sample"), `${tag}: the External auditor can't export`);
      await exportAs("Imran Sadiq");
      await p.type(id("export-purpose"), "Month-end review");
      const overX = await p.evaluate(() => ({ o: document.documentElement.scrollWidth - innerWidth, small: [...document.querySelectorAll<HTMLElement>("[data-testid=exports] button, [data-testid=exports] select, [data-testid=exports] input, [data-testid=exports] a")].filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height < 43.5; }).length }));
      check(overX.o <= 0 && overX.small === 0, `${tag} exports: no overflow, no small targets`);
      await p.screenshot({ path: path.join(OUT, `${tag}-exports.png`), fullPage: true });
      await tap(p, id("export-run"));
      check(await has(p, id("export-done"), "is ready"), `${tag}: the export is made`);
      const exp = (await text(p, id("export-done"))).slice(0, 10);
      await tap(p, id("export-download"));
      check(await has(p, id("export-done"), "downloaded"), `${tag}: and downloaded`);
      await watch.bringToFront();
      check(await has(watch, id("export-log"), `Downloaded ${exp}`), `${tag}: the watching page's log follows, without a refresh`);
      await p.bringToFront();

      // Segment rules (Prompt 20c): a code that breaks a seeded rule is refused, naming it; the phone adds a rule and the
      // laptop retires it, each followed live by the watching page.
      await watch.bringToFront();
      await watch.goto(`${ORIGIN}/data/segments`);
      await watch.waitForSelector(id("rules-live"));
      await p.bringToFront();
      await p.goto(`${ORIGIN}/data/segments`);
      await p.waitForSelector(`${id("rules-live")} [data-rule='SR-0005']`);
      check((await text(p, id("rules-live"))).includes("every earlier line keeps it"), `${tag}: the seeded rules, kept by every earlier line`);
      const paul = await p.$eval(id("segments-acting-as"), (e) => [...(e as HTMLSelectElement).options].find((o) => o.text.startsWith("Paul Ormerod"))!.value);
      await p.select(id("segments-acting-as"), paul);
      await p.$eval(id("segment-code"), (e) => { (e as HTMLInputElement).select(); });
      await p.type(id("segment-code"), "NFMUK.7210.1110.LO01....");
      await tap(p, id("segment-check"));
      check(await has(p, id("segment-check-result"), "Rule SR-0003"), `${tag}: a code that breaks a rule is refused, naming the rule`);
      if (vp.name === "phone") {
        await p.waitForSelector(id("rule-form"));
        await p.select(id("rule-left-slot"), "3");
        await p.type(id("rule-left-code"), "2400");
        await p.type(id("rule-values"), "NTH0 MID0 STH0 SCO0 WAL0 IE00");
        await p.type(id("rule-reason"), "Fleet management works at every depot");
        await tap(p, id("rule-check"));
        check(await has(p, id("rule-preview"), "Every earlier line keeps it"), `${tag}: a new rule is checked against the ledger first`);
        await tap(p, id("rule-add"));
        check(await has(p, id("rules-notice"), "SR-0006 added"), `${tag}: the rule is added, numbered by the database`);
      } else {
        p.once("dialog", (dlg) => void dlg.accept("Fleet costs are coded by depot now"));
        await p.$eval(`[data-rule='SR-0006'] ${id("rule-retire")}`, (e) => { e.scrollIntoView({ block: "center" }); (e as HTMLElement).click(); });
        check(await has(p, id("rules-notice"), "SR-0006 retired"), `${tag}: the rule is retired, with a reason`);
      }
      const rules = await p.evaluate((w) => ({
        over: document.documentElement.scrollWidth - w,
        small: [...document.querySelectorAll<HTMLElement>("[data-testid=segment-rules] button, [data-testid=segment-rules] select, [data-testid=segment-rules] input, [data-testid=segment-rules] summary")]
          .filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height < 43.5; }).map((e) => e.innerText || e.getAttribute("data-testid") || e.tagName),
      }), vp.width);
      check(rules.over <= 0 && rules.small.length === 0, `${tag} segment rules: no overflow, no small targets${rules.small.length ? ` (${rules.small.join(", ")})` : ""}`);
      await p.screenshot({ path: path.join(OUT, `${tag}-segment-rules.png`), fullPage: true });
      await watch.bringToFront();
      check(await has(watch, id("segment-rules"), vp.name === "phone" ? "SR-0006" : "Retired rules (1)"), `${tag}: the watching page follows the rules, without a refresh`);
      await watch.screenshot({ path: path.join(OUT, `${tag}-segment-rules-watching.png`), fullPage: true });
      await p.bringToFront();
      check(errors.length === 0, `${tag}: no script errors ${errors.join(" | ")}`);
      await p.close();
      await watch.close();
    }
    const v = (await db.owner.query("SELECT valid FROM fm.verify_chain('import_events') UNION ALL SELECT valid FROM fm.verify_chain('segment_events') UNION ALL SELECT valid FROM fm.verify_chain('registry_events') UNION ALL SELECT valid FROM fm.verify_chain('export_events') UNION ALL SELECT valid FROM fm.verify_chain('ledger_entries')")).rows;
    check(v.every((x) => x.valid), "the import, segment, registry and export logs and the ledger verify");
  } finally {
    await browser.close();
    await server.close();
    await live.stop?.();
    await db.close();
  }
  if (problems.length) { console.error(`\n${problems.length} problem(s)`); process.exit(1); }
  console.log("\nData IO: all checks passed");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
