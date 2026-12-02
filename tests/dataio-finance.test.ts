// Data IO finance files (Prompt 19c): the seeded batches; who may stage, approve and load; purchase invoices (checks, whole
// documents, the approval limit, numbering, posting, no duplicates); journals (balance, the accounts they can't touch);
// Ireland in euro; the record pages; and the database's own rules.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { importType, parseCsv, toCsv } from "../server/src/dataio/types.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const people: Record<string, string> = {};
let calder = "", glazing = "", irish = "";

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
beforeAll(async () => {
  db = await freshDatabase("northgate_test_dataio_finance", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  for (const u of await q("SELECT id, display_name FROM fm.users")) people[u.display_name] = u.id;
  const number = async (like: string) => (await q("SELECT company_number n FROM registry_organisations WHERE name LIKE $1", [like]))[0].n as string;
  calder = await number("Calder Logistics%"); glazing = await number("Wharncliffe%"); irish = await number("Hallowmere Trade Supplies Ireland%");
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const H = { "x-device-id": "laptop-test-01" };
const get = async (url: string) => (await server.inject({ method: "GET", url, headers: H })).json();
const act = (url: string, who: string, body: Record<string, unknown> = {}) => server.inject({ method: "POST", url: `/api/imports${url}`, headers: H, payload: { actingUserId: people[who], ...body } });
const upload = (type: string, rows: string[][], who: string, loadReference = "") => act("", who, { type, fileName: `${type}.csv`, content: toCsv(importType(type)!.headers, rows), loadReference });
const load = (term: string, who = "Daniel Ibbotson") => act("/load", who, { term });
interface Inv { co?: string; on?: string; due?: string; seg?: string[]; vat?: string; total?: string; rate?: string }
const inv = (s: string, ref: string, acc: string, net: number, o: Inv = {}) => {
  const rate = o.rate ?? "20", vat = o.vat ?? (Math.round(net * Number(rate)) / 100).toFixed(2);
  return [o.co ?? "NGFM-UK", s, ref, o.on ?? "2026-11-20", o.due ?? "2026-12-20", "Something bought", acc, ...[...(o.seg ?? ["2100"]), "", "", "", "", ""].slice(0, 5), net.toFixed(2), rate, vat, o.total ?? (net + Number(vat)).toFixed(2)];
};
const jnl = (ref: string, acc: string, centre: string, dr: string, cr: string, o: { reason?: string; on?: string; co?: string } = {}) =>
  [o.co ?? "NGFM-UK", ref, o.on ?? "2026-11-20", o.reason ?? "A reason long enough to read", acc, centre, "", "", "", "", dr, cr];
const messages = async (id: string) => (await get(`/api/imports/${id}?filter=error`)).rows.map((r: { rowNo: number; messages: string[] }) => `${r.rowNo}: ${r.messages.join("; ")}`) as string[];
const books = async () => (await q("SELECT count(*)::int n, sum(debit)::text dr, sum(debit - credit)::text bal FROM ledger_entries"))[0];

describe("the seeded batches", () => {
  it("were staged exactly as the checks would stage them today, and posted nothing", async () => {
    for (const [ref, status, rows, bad] of [["SUPPLIERS-WEEK", "approved", 5, 1], ["MONTH-END", "staged", 4, 2]] as const) {
      const [b] = await q("SELECT * FROM import_batches WHERE load_reference = $1", [ref]);
      expect(b).toMatchObject({ status, row_count: rows, error_rows: bad });
      const kept = await q("SELECT raw, mapped, outcome, messages FROM import_rows WHERE batch_id = $1 ORDER BY row_no", [b.id]);
      const again = await importType(b.import_type)!.stage(db.read, kept.map((r) => r.raw));
      expect(again.map(({ outcome, messages: m, mapped }) => ({ outcome, messages: m, mapped }))).toEqual(kept.map(({ outcome, messages: m, mapped }) => ({ outcome, messages: m, mapped })));
    }
    expect(await q("SELECT (SELECT count(*)::int FROM purchase_invoices) p, (SELECT count(*)::int FROM journals) j")).toEqual([{ p: 0, j: 0 }]);
  });

  it("the purchase invoices load: numbered, posted to the UK books in the loader's name, and traced", async () => {
    const look = await get("/api/imports/lookup?term=suppliers-week");
    expect(look).toMatchObject({ toLoad: 4, excluded: 1, currency: "GBP", documents: { noun: "invoice", n: 3, total: 936 + 62.5 + 498 + 1488, overLimit: false } });
    const before = await books();
    expect((await load("SUPPLIERS-WEEK", "Helen Ackroyd")).statusCode).toBe(403);
    expect((await load("SUPPLIERS-WEEK")).json()).toMatchObject({ loaded: 4, already: false });
    const list = await q("SELECT number, supplier_ref, net::float, vat::float, gross::float, created_by FROM purchase_invoices ORDER BY number");
    expect(list.map((x) => [x.number, x.supplier_ref, x.net, x.vat, x.gross])).toEqual([["NGP-000001", "CLG-20871", 842.5, 156, 998.5], ["NGP-000002", "WBG-1184", 415, 83, 498], ["NGP-000003", "HTS-55230", 1240, 248, 1488]]);
    expect(list.every((x) => x.created_by === people["Daniel Ibbotson"])).toBe(true);
    const after = await books();
    expect(after.bal).toBe("0.00");
    expect(Number(after.dr) - Number(before.dr)).toBeCloseTo(998.5 + 498 + 1488, 2);
    const rec = await get("/api/records/purchase-invoices/NGP-000001");
    expect(rec).toMatchObject({ number: "NGP-000001", currency: "GBP", total: 998.5, supplier: { reference: "CLG-20871" }, batch: { stagedBy: "Maya Thornton", approvedBy: "Helen Ackroyd", loadedBy: "Daniel Ibbotson" } });
    expect(rec.lines).toHaveLength(2);
    expect(rec.posting.map((l: { account: string; debit: number; credit: number }) => [l.account, l.debit, l.credit])).toEqual([["7210", 780, 0], ["7210", 62.5, 0], ["2420", 156, 0], ["3110", 0, 998.5]]);
    expect(rec.posting[3].code).toBe(`NFMUK.3110....${rec.supplier.code}..`);
    const rows = await q("SELECT row_no, effect, record_type, record_key FROM import_rows WHERE batch_id = $1 AND loaded ORDER BY row_no", [look.import.id]);
    expect(rows.map((r) => r.record_key)).toEqual(["NGP-000001", "NGP-000001", "NGP-000002", "NGP-000003"]);
    expect((await load("SUPPLIERS-WEEK")).json()).toMatchObject({ already: true });
    expect((await q("SELECT count(*)::int n FROM purchase_invoices"))[0].n).toBe(3);
  });

  it("the journals are excluded, approved and loaded", async () => {
    const [b] = await q("SELECT id FROM import_batches WHERE load_reference = 'MONTH-END'");
    expect((await act(`/${b.id}/approve`, "Leanne Garside")).statusCode).toBe(409);
    expect((await act(`/${b.id}/exclude`, "Helen Ackroyd", { rows: "all", reason: "Does not balance: to be redone" })).statusCode).toBe(200);
    expect((await act(`/${b.id}/approve`, "Helen Ackroyd")).statusCode).toBe(200);
    expect((await load("month-end")).json()).toMatchObject({ loaded: 2 });
    const rec = await get("/api/records/journals/JNL-000001");
    expect(rec).toMatchObject({ reference: "ACC-AUDIT", total: 950, currency: "GBP", supplier: null, batch: { stagedBy: "Leanne Garside" } });
    expect(rec.posting.map((l: { account: string; debit: number; credit: number }) => [l.account, l.debit, l.credit])).toEqual([["7410", 950, 0], ["3210", 0, 950]]);
    expect((await books()).bal).toBe("0.00");
  });
});

describe("who may take each step", () => {
  it("AP stages purchase invoices, GL stages journals, an operator stages both, and nobody else either", async () => {
    const p = [inv(calder, "W-1", "7210", 100)], j = [jnl("W-1", "7410", "2100", "10.00", ""), jnl("W-1", "3210", "", "", "10.00")];
    for (const who of ["Leanne Garside", "Jordan Pennington", "Helen Ackroyd", "Daniel Ibbotson", "Paul Ormerod"]) expect((await upload("purchase_invoices", p, who)).statusCode, who).toBe(403);
    for (const who of ["Maya Thornton", "Jordan Pennington", "Helen Ackroyd", "Daniel Ibbotson", "Paul Ormerod"]) expect((await upload("journals", j, who)).statusCode, who).toBe(403);
    expect((await upload("purchase_invoices", p, "Joanne Kettlewell")).statusCode).toBe(201);
    expect((await upload("journals", j, "Joanne Kettlewell")).statusCode).toBe(201);
    const list = (await get("/api/imports")).people as { name: string; stageTypes: string[] }[];
    const types = (n: string) => list.find((x) => x.name === n)!.stageTypes;
    expect(types("Maya Thornton")).toEqual(["fuel_card_uk", "fuel_card_ie", "fx_rates", "purchase_invoices"]);
    expect(types("Leanne Garside")).toEqual(["fuel_card_uk", "fuel_card_ie", "fx_rates", "journals"]);
    expect(types("Joanne Kettlewell")).toHaveLength(11); // with segment rules (20c)
    expect(types("Daniel Ibbotson")).toEqual([]);
  });

  it("keeps to one company per file, handled by that company's people", async () => {
    expect((await upload("purchase_invoices", [inv(calder, "C-1", "7210", 10), inv(irish, "C-2", "7210", 10, { co: "NGFM-IE", rate: "23" })], "Maya Thornton")).json().error).toMatch(/One company per file/);
    expect((await upload("purchase_invoices", [inv(calder, "C-1", "7210", 10, { co: "Acme" })], "Maya Thornton")).json().error).toMatch(/not recognised/);
    expect((await upload("purchase_invoices", [inv(irish, "C-2", "7210", 10, { co: "NGFM-IE", rate: "23" })], "Maya Thornton")).statusCode).toBe(403);
    const b = (await upload("purchase_invoices", [inv(irish, "C-2", "7210", 200, { co: "NGFM-IE", rate: "23", seg: ["2100", "DU01"] })], "Ciara Dunne", "IRISH-1")).json();
    expect(b).toMatchObject({ ok: 1, errors: 0 });
    expect((await act(`/${b.id}/approve`, "Helen Ackroyd")).statusCode).toBe(403);
    expect((await act(`/${b.id}/approve`, "Sinéad Kavanagh")).statusCode).toBe(200);
    expect((await get("/api/imports/lookup?term=irish-1")).currency).toBe("EUR");
    expect((await load("IRISH-1")).statusCode).toBe(200);
    const [x] = await q("SELECT p.currency, p.gross::float, e.code, bool_and(l.entity_id = p.entity_id) own FROM purchase_invoices p JOIN legal_entities e ON e.id = p.entity_id JOIN ledger_entries l ON l.entry_group = p.entry_group WHERE p.supplier_ref = 'C-2' GROUP BY 1, 2, 3");
    expect(x).toEqual({ currency: "EUR", gross: 246, code: "NGFM-IE", own: true });
    expect((await get("/api/records/purchase-invoices/NGP-000004")).currency).toBe("EUR"); // one run of numbers, no gap
  });

  it("an invoice above the limit needs a Finance director, in the service and in the database", async () => {
    const b = (await upload("purchase_invoices", [inv(calder, "BIG-1", "1120", 3000, { seg: [] }), inv(calder, "BIG-1", "1120", 2500, { seg: [] })], "Maya Thornton", "BIG")).json(); // 5,500 together, over 5,000
    expect(b.ok).toBe(2);
    expect((await get(`/api/imports/${b.id}`)).documents.overLimit).toBe(true);
    const r = await act(`/${b.id}/approve`, "Helen Ackroyd");
    expect([r.statusCode, r.json().error]).toEqual([403, expect.stringMatching(/Finance director/)]);
    await expect(db.app.query("UPDATE fm.import_batches SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1", [b.id, people["Helen Ackroyd"]])).rejects.toThrow(/above the approval limit/);
    expect((await act(`/${b.id}/approve`, "Gareth Milburn")).statusCode).toBe(200);
    expect((await load("BIG")).statusCode).toBe(200);
  });
});

describe("purchase invoice checks", () => {
  it("says what is wrong, and fails every row of an invoice with a bad row", async () => {
    const b = (await upload("purchase_invoices", [
      inv(calder, "OK-1", "7210", 50), inv(calder, "MIX-1", "7210", 50), inv(calder, "MIX-1", "7210", 60, { vat: "1.00" }),
      inv("99999999", "X-1", "7210", 10), inv(calder, "X-2", "6410", 10), inv(calder, "X-3", "3110", 10), inv(calder, "X-4", "2510", 10), inv(calder, "X-5", "7210", 10, { rate: "13.5" }),
      inv(calder, "X-6", "7210", 10, { total: "13.00" }), inv(calder, "X-7", "7210", 10, { on: "2099-01-01", due: "2099-02-01" }), inv(calder, "X-8", "7210", 10, { due: "2026-11-01" }), inv(calder, "X-9", "7210", 10, { on: "20/11/2026" }),
      inv(calder, "X-10", "7210", 10, { seg: [] }), inv(calder, "X-11", "7210", 10, { seg: ["2000"] }), inv(calder, "X-12", "7210", 0), inv(calder, "clg-20871", "7210", 10), inv(calder, "X-13", "7210", 10), inv(calder, "X-13", "7210", 10, { due: "2026-12-31" }), inv(calder, "X-14", "5110", 10),
    ], "Maya Thornton")).json();
    expect(b).toMatchObject({ rows: 19, ok: 1, errors: 18 });
    const text = (await messages(b.id)).sort((a, z) => parseInt(a) - parseInt(z));
    const want = [/another row of this invoice/i, /not 20% of 60/, /not in the registry/, /fuel card files/, /can't take a purchase/, /can't take a purchase/, /not used in this company's country/, /does not equal the total/, /in the future/, /before the invoice date/, /not understood/, /needs a cost centre/, /summary value/, /more than 0/, /already entered/, /different dates/, /different dates/, /can't take a purchase/];
    want.forEach((w, i) => expect(text[i]).toMatch(w));
  });

  it("refuses a supplier who is only a customer, and codes a subcontractor's line to the supplier itself", async () => {
    const [cust] = await q("SELECT o.company_number n FROM registry_organisations o JOIN organisation_roles r ON r.organisation_id = o.id WHERE o.company_number IS NOT NULL GROUP BY o.id HAVING bool_and(r.role = 'customer') LIMIT 1");
    const job = (await q("SELECT v.code FROM seg7_values v JOIN jobs j ON j.id = v.job_id LIMIT 1"))[0].code;
    const b = (await upload("purchase_invoices", [inv(cust.n, "S-1", "7210", 10), inv(glazing, "S-2", "6310", 900, { seg: ["1110", "LE01", "MEC", "", job] })], "Maya Thornton", "SUBS")).json();
    expect(b).toMatchObject({ ok: 1, errors: 1 });
    expect((await messages(b.id))[0]).toMatch(/not a supplier/);
    await act(`/${b.id}/exclude`, "Helen Ackroyd", { rows: "all", reason: "Not a supplier of ours" });
    await act(`/${b.id}/approve`, "Helen Ackroyd");
    expect((await load("SUBS")).statusCode).toBe(200);
    const [l] = await q("SELECT l.seg6, p.supplier_code FROM purchase_invoices p JOIN ledger_entries l ON l.entry_group = p.entry_group AND l.seg2 = '6310' WHERE p.supplier_ref = 'S-2'");
    expect(l.seg6).toBe(l.supplier_code);
  });

  it("the same invoice in two approved batches loads once: the second batch fails and posts nothing", async () => {
    const mk = async (ref: string) => {
      const b = (await upload("purchase_invoices", [inv(glazing, "TWICE-1", "7210", 75)], "Maya Thornton", ref)).json();
      expect((await act(`/${b.id}/approve`, "Helen Ackroyd")).statusCode).toBe(200);
      return b;
    };
    await mk("TWICE-A");
    const second = await mk("TWICE-B");
    expect((await load("TWICE-A")).statusCode).toBe(200);
    const before = await books();
    const r = await load("TWICE-B");
    expect([r.statusCode, r.json().error]).toEqual([409, expect.stringMatching(/already entered/)]);
    expect(await books()).toEqual(before);
    expect((await get(`/api/imports/${second.id}`)).import.status).toBe("failed");
  });
});

describe("journal checks", () => {
  it("balances, gives a reason, and keeps off the accounts other processes own", async () => {
    const pair = (ref: string, acc: string, o = {}) => [jnl(ref, acc, "", "10.00", "", o), jnl(ref, "3210", "", "", "10.00", o)];
    const rows = [...pair("P-1", "2210"), ...pair("P-2", "3110"), ...pair("P-3", "2510"), ...pair("P-4", "2420"), ...pair("P-5", "2440"), ...pair("P-6", "5110"), ...pair("P-7", "2110"),
      jnl("P-8", "2410", "", "10.00", ""), jnl("P-8", "3210", "", "", "9.00"), ...pair("P-9", "2410", { reason: "short" }), ...pair("P-10", "2410", { on: "2099-01-01" }), jnl("P-11", "2410", "", "10.00", "10.00"), jnl("P-12", "7410", "", "10.00", ""), jnl("P-12", "3210", "", "", "10.00"), ...pair("acc-audit", "2410"), ...pair("OK", "2410")];
    const b = (await upload("journals", rows, "Leanne Garside")).json();
    expect(b).toMatchObject({ rows: rows.length, ok: 2, errors: rows.length - 2 });
    const all = (await get(`/api/imports/${b.id}`)).rows as { raw: Record<string, string>; messages: string[] }[];
    const says = (ref: string) => all.filter((r) => r.raw.Journal === ref).flatMap((r) => r.messages).join(" | ");
    const want: [string, RegExp][] = [["P-1", /control account/], ["P-2", /control account/], ["P-3", /bank or cash/], ["P-4", /is VAT/], ["P-5", /intercompany/], ["P-6", /backed by jobs/], ["P-7", /stock movements/], ["P-8", /debits 10.00, credits 9.00/], ["P-9", /Give a reason/], ["P-10", /future/], ["P-11", /either a debit or a credit/], ["P-12", /needs a cost centre/], ["acc-audit", /already entered/]];
    for (const [ref, w] of want) expect(says(ref), ref).toMatch(w);
  });

  it("the samples have good and bad documents, and the good ones load", async () => {
    for (const [type, who, ok] of [["purchase_invoices", "Maya Thornton", 3], ["journals", "Leanne Garside", 4]] as const) {
      const csv = (await server.inject({ method: "GET", url: `/api/imports/samples/${type}` })).body;
      const b = (await act("", who, { type, fileName: "s.csv", content: csv })).json();
      expect([type, b.ok, b.errors]).toEqual([type, ok, parseCsv(csv).rows.length - ok]);
      await act(`/${b.id}/exclude`, "Helen Ackroyd", { rows: "all", reason: "Sample rows that fail" });
      expect((await act(`/${b.id}/approve`, "Helen Ackroyd")).statusCode).toBe(200);
      expect((await load(b.reference)).json()).toMatchObject({ loaded: ok });
    }
    expect((await books()).bal).toBe("0.00");
  });
});

describe("the database's own rules", () => {
  it("documents are write-once, only made by loading, and must equal their lines and posting", async () => {
    for (const t of ["purchase_invoices", "purchase_invoice_lines", "journals"]) {
      await expect(db.owner.query(`DELETE FROM fm.${t}`), t).rejects.toThrow(/append-only|not allowed|reject/i);
      await expect(db.app.query(`DELETE FROM fm.${t}`), t).rejects.toThrow(/permission denied/);
    }
    await expect(db.owner.query("UPDATE fm.purchase_invoices SET due_date = due_date + 1")).rejects.toThrow(/append-only|not allowed|reject/i);
    const copy = (batch: string, over: string) => `INSERT INTO fm.journals (number, entity_id, reference, journal_date, reason, currency, total, entry_group, batch_id, created_by, created_device)
      SELECT 'JNL-999999', entity_id, 'COPY', journal_date, reason, currency, ${over}, gen_random_uuid(), ${batch}, created_by, 'x' FROM fm.journals WHERE number = 'JNL-000001'`;
    await expect(db.app.query(copy("batch_id", "total"))).rejects.toThrow(/only made by loading an approved batch/);
    const b = (await upload("journals", [jnl("DB-1", "2410", "", "10.00", ""), jnl("DB-1", "3210", "", "", "10.00")], "Leanne Garside")).json();
    await act(`/${b.id}/approve`, "Helen Ackroyd");
    await expect(db.app.query(copy(`'${b.id}'`, "total"))).rejects.toThrow(/has no posting in its company/);
    const [line] = await q("SELECT invoice_id FROM purchase_invoice_lines LIMIT 1");
    await expect(db.app.query("INSERT INTO fm.purchase_invoice_lines (invoice_id, line_no, description, seg2, net, vat_rate, vat) VALUES ($1, 99, 'Added later', '7210', 1, 0, 0)", [line.invoice_id])).rejects.toThrow(/already loaded/);
    await expect(db.owner.query("INSERT INTO fm.import_batches (reference, import_type, file_name, file_sha256, row_count, ok_rows, warning_rows, error_rows, uploaded_by, uploaded_device, status) SELECT 'IMP-900000', 'journals', 'x', repeat('0', 64), 0, 0, 0, 0, $1, 'x', 'staged'", [people["Leanne Garside"]])).rejects.toThrow(/import_batches_company/);
  });

  it("numbers have no gaps, and every chain verifies", async () => {
    for (const t of ["purchase_invoices", "journals"]) {
      const n = (await q(`SELECT substr(number, 5)::int n FROM ${t} ORDER BY 1`)).map((x) => x.n);
      expect(n).toEqual(n.map((_, i) => i + 1));
    }
    for (const t of ["import_events", "ledger_entries"]) expect((await q("SELECT valid FROM fm.verify_chain($1)", [t]))[0].valid).toBe(true);
    const [x] = await q(`SELECT (SELECT sum(gross) FROM purchase_invoices)::text a, (SELECT sum(l.credit) FROM ledger_entries l JOIN purchase_invoices p ON p.entry_group = l.entry_group WHERE l.seg2 = '3110')::text b`);
    expect(x.a).toBe(x.b);
  });
});
