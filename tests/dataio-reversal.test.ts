// Data IO reversals and archive (Prompt 19d): reversing one purchase invoice, a journal and a whole fuel statement through
// stage, approve and load; the exact opposite posting; who may; once only; entering it again afterwards; "once unless
// reversed" holding when two loads happen at the same moment; archive and restore; and the database's own rules.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { runRules } from "../server/src/fraud/rules.js";
import { VAN_RULES } from "../server/src/fleet/misuse-rules.js";
import { importType, toCsv } from "../server/src/dataio/types.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const people: Record<string, string> = {};
let glazing = "";
const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_dataio_reversal", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  for (const u of await q("SELECT id, display_name FROM fm.users")) people[u.display_name] = u.id;
  glazing = (await q("SELECT company_number n FROM registry_organisations WHERE name LIKE 'Wharncliffe%'"))[0].n;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const H = { "x-device-id": "laptop-test-01" };
const get = async (url: string) => (await server.inject({ method: "GET", url, headers: H })).json();
const act = (url: string, who: string, body: Record<string, unknown> = {}) => server.inject({ method: "POST", url: `/api/imports${url}`, headers: H, payload: { actingUserId: people[who], ...body } });
const upload = async (type: string, rows: string[][], who: string) => (await act("", who, { type, fileName: `${type}.csv`, content: toCsv(importType(type)!.headers, rows) })).json();
const load = (term: string, who = "Daniel Ibbotson") => act("/load", who, { term });
const why = "Charged to the wrong company";
const inv = (ref: string, net: number) => ["NGFM-UK", glazing, ref, "2026-11-20", "2026-12-20", "Glass", "7210", "2100", "", "", "", "", net.toFixed(2), "20", (net * 0.2).toFixed(2), (net * 1.2).toFixed(2)];
const jnl = (ref: string) => [["NGFM-UK", ref, "2026-11-20", "Move a cost between accounts", "2410", "", "", "", "", "", "20.00", ""], ["NGFM-UK", ref, "2026-11-20", "Move a cost between accounts", "3210", "", "", "", "", "", "", "20.00"]];
const loaded = async (type: string, rows: string[][], who: string, approver = "Helen Ackroyd") => {
  const b = await upload(type, rows, who);
  expect((await act(`/${b.id}/approve`, approver)).statusCode).toBe(200);
  expect((await load(b.reference)).statusCode).toBe(200);
  return b as { id: string; reference: string };
};
const reversed = async (batchId: string, documents: string[] | "all", who: string, approver = "Helen Ackroyd") => {
  const r = (await act(`/${batchId}/reverse`, who, { documents, reason: why })).json();
  expect((await act(`/${r.id}/approve`, approver)).statusCode).toBe(200);
  expect((await load(r.reference)).statusCode).toBe(200);
  return r as { id: string; reference: string };
};
const net = async (groups: string[]) => (await q("SELECT code, sum(debit - credit)::float n FROM ledger_lines WHERE entry_group = ANY($1::uuid[]) GROUP BY 1 HAVING sum(debit - credit) <> 0", [groups]));
const books = async () => (await q("SELECT count(*)::int n, sum(debit - credit)::text bal FROM ledger_entries"))[0];

describe("reversing one purchase invoice of a batch", () => {
  let batch = "", rev = { id: "", reference: "" };
  it("is staged by AP, not by anyone else, with a reason, and posts nothing yet", async () => {
    await load("SUPPLIERS-WEEK");
    batch = (await q("SELECT id FROM import_batches WHERE load_reference = 'SUPPLIERS-WEEK'"))[0].id;
    for (const who of ["Leanne Garside", "Helen Ackroyd", "Daniel Ibbotson", "Paul Ormerod", "Jordan Pennington"]) expect((await act(`/${batch}/reverse`, who, { documents: ["NGP-000002"], reason: why })).statusCode, who).toBe(403);
    expect((await act(`/${batch}/reverse`, "Maya Thornton", { documents: ["NGP-000002"], reason: "no" })).statusCode).toBe(422);
    expect((await act(`/${batch}/reverse`, "Maya Thornton", { documents: ["NGP-000099"], reason: why })).statusCode).toBe(422);
    const before = await books();
    const r = await act(`/${batch}/reverse`, "Maya Thornton", { documents: ["NGP-000002"], reason: why });
    expect(r.statusCode).toBe(201);
    rev = r.json();
    expect(r.json().documents).toEqual(["NGP-000002"]);
    expect(await books()).toEqual(before);
    const d = await get(`/api/imports/${rev.id}`);
    expect(d.import).toMatchObject({ type: "reversal", status: "staged", entityCode: "NGFM-UK", reverses: { type: "purchase_invoices" } });
    expect(d.documents).toMatchObject({ noun: "reversal", n: 1, total: 498 });
    expect((await get(`/api/imports/${batch}`)).reversible.map((x: { number: string; pending: string | null }) => [x.number, x.pending])).toEqual([["NGP-000001", null], ["NGP-000002", rev.reference], ["NGP-000003", null]]);
    expect((await act(`/${batch}/reverse`, "Joanne Kettlewell", { documents: ["NGP-000002"], reason: why })).statusCode).toBe(409); // already waiting
  });

  it("is approved by someone else and loaded, posting the exact opposite", async () => {
    expect((await act(`/${rev.id}/approve`, "Maya Thornton")).statusCode).toBe(409);
    expect((await act(`/${rev.id}/approve`, "Helen Ackroyd")).statusCode).toBe(200);
    expect((await load(rev.reference, "Helen Ackroyd")).statusCode).toBe(403);
    expect((await load(rev.reference)).json()).toMatchObject({ loaded: 1, already: false });
    const [r] = await q("SELECT original_group, entry_group, reason FROM document_reversals");
    expect(r.reason).toBe(why);
    expect(await net([r.original_group, r.entry_group])).toEqual([]);
    const lines = await q("SELECT account, debit::float d, credit::float c, reverses_group FROM ledger_lines WHERE entry_group = $1 ORDER BY seq", [r.entry_group]);
    expect(lines.map((l) => [l.account, l.d, l.c])).toEqual([["7210", 0, 415], ["2420", 0, 83], ["3110", 498, 0]]);
    expect(lines.every((l) => l.reverses_group === r.original_group)).toBe(true);
    expect((await books()).bal).toBe("0.00");
    expect((await get("/api/records/purchase-invoices/NGP-000002")).reversal).toMatchObject({ batch: rev.reference, reason: why, by: "Daniel Ibbotson" });
    expect((await get("/api/records/purchase-invoices/NGP-000001")).reversal).toBeNull();
    expect((await get(`/api/imports/${batch}`)).import.reversedBy).toBe(rev.reference);
  });

  it("happens once, and a reversal can't itself be reversed", async () => {
    expect((await act(`/${batch}/reverse`, "Maya Thornton", { documents: ["NGP-000002"], reason: why })).json().error).toMatch(/already reversed/);
    expect((await act(`/${rev.id}/reverse`, "Joanne Kettlewell", { documents: "all", reason: why })).statusCode).toBe(409);
    expect((await load(rev.reference)).json()).toMatchObject({ already: true });
  });

  it("lets the invoice be entered again, correctly, and not a third time", async () => {
    await loaded("purchase_invoices", [inv("WBG-1184", 400)], "Maya Thornton");
    expect((await q("SELECT count(*)::int n FROM purchase_invoices WHERE supplier_ref = 'WBG-1184'"))[0].n).toBe(2);
    expect(await upload("purchase_invoices", [inv("WBG-1184", 400)], "Maya Thornton")).toMatchObject({ ok: 0, errors: 1 });
  });

  it("the rest of the batch can go later, and an invoice above the limit needs a Finance director again", async () => {
    const r = await reversed(batch, "all", "Joanne Kettlewell"); // an operator may too
    expect((await get(`/api/imports/${r.id}`)).rows.map((x: { recordKey: string }) => x.recordKey).sort()).toEqual(["NGP-000001", "NGP-000003"]);
    expect((await act(`/${batch}/reverse`, "Maya Thornton", { documents: "all", reason: why })).json().error).toMatch(/Nothing is left/);
    const big = await loaded("purchase_invoices", [inv("BIG", 6000)], "Maya Thornton", "Gareth Milburn");
    const b = (await act(`/${big.id}/reverse`, "Maya Thornton", { documents: "all", reason: why })).json();
    expect((await act(`/${b.id}/approve`, "Helen Ackroyd")).statusCode).toBe(403);
    await expect(db.app.query("UPDATE fm.import_batches SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1", [b.id, people["Helen Ackroyd"]])).rejects.toThrow(/above the approval limit/);
    expect((await act(`/${b.id}/approve`, "Gareth Milburn")).statusCode).toBe(200);
    expect((await load(b.reference)).statusCode).toBe(200);
  });
});

describe("reversing a journal and a fuel statement", () => {
  it("a journal is reversed by GL, not AP", async () => {
    const j = await loaded("journals", jnl("J-1"), "Leanne Garside");
    expect((await act(`/${j.id}/reverse`, "Maya Thornton", { documents: "all", reason: why })).statusCode).toBe(403);
    await reversed(j.id, "all", "Leanne Garside");
    await loaded("journals", jnl("J-1"), "Leanne Garside"); // its reference can be used again
    expect((await upload("journals", jnl("J-1"), "Leanne Garside")).errors).toBe(2);
  });

  it("a fuel statement goes whole: its purchases stop counting, and it can be loaded again", async () => {
    await load("NORTHWAY-INTERIM");
    const [b] = await q("SELECT id, reference, posting_group FROM import_batches WHERE load_reference = 'NORTHWAY-INTERIM'");
    expect(b.posting_group).toBeTruthy();
    const live = async () => (await q("SELECT count(*)::int n FROM fuel_card_live WHERE import_batch_id = $1", [b.id]))[0].n;
    expect(await live()).toBe(14);
    await reversed(b.id, [b.reference], "Maya Thornton");
    expect(await live()).toBe(0);
    expect((await q("SELECT count(*)::int n FROM fuel_card_transactions WHERE import_batch_id = $1", [b.id]))[0].n).toBe(14); // nothing is deleted
    const [r] = await q("SELECT original_group, entry_group FROM document_reversals WHERE kind = 'fuel_statement'");
    expect(await net([r.original_group, r.entry_group])).toEqual([]);
    // The same statement again, from its own file.
    const csv = (await q("SELECT convert_from(content, 'UTF8') c FROM import_files WHERE batch_id = $1", [b.id]))[0].c;
    const again = (await act("", "Joanne Kettlewell", { type: "fuel_card_uk", fileName: "again.csv", content: csv })).json();
    expect([again.ok, again.errors]).toEqual([14, 2]);
    await act(`/${again.id}/exclude`, "Helen Ackroyd", { rows: "all", reason: "As before" });
    await act(`/${again.id}/approve`, "Helen Ackroyd");
    expect((await load(again.reference)).json()).toMatchObject({ loaded: 14 });
    expect((await q("SELECT count(*)::int n FROM fuel_card_live WHERE import_batch_id = $1", [again.id]))[0].n).toBe(14);
    expect((await books()).bal).toBe("0.00");
  });

  it("reversed fuel raises no new misuse check", async () => {
    const csv = (await server.inject({ method: "GET", url: "/api/imports/samples/fuel_card_uk" })).body.replace(/,Diesel,/, ",Shop,");
    const b = (await act("", "Joanne Kettlewell", { type: "fuel_card_uk", fileName: "shop.csv", content: csv })).json();
    await act(`/${b.id}/exclude`, "Helen Ackroyd", { rows: "all", reason: "Bad rows" });
    await act(`/${b.id}/approve`, "Helen Ackroyd");
    expect((await load(b.reference)).statusCode).toBe(200);
    await reversed(b.id, "all", "Maya Thornton");
    const alerts = async () => (await q("SELECT count(*)::int n FROM alerts a JOIN fuel_card_transactions t ON a.dedupe_key = 'van_fuel:' || t.id WHERE t.import_batch_id = $1", [b.id]))[0].n;
    await runRules(db.app, null, VAN_RULES);
    expect(await alerts()).toBe(0);
  });

  it("rates, master data, unloaded batches and the past statements can't be reversed", async () => {
    const past = (await q("SELECT id FROM import_batches WHERE import_type = 'fuel_card_uk' AND status = 'loaded' AND posting_group IS NULL ORDER BY reference LIMIT 1"))[0].id;
    expect((await act(`/${past}/reverse`, "Joanne Kettlewell", { documents: "all", reason: why })).json().error).toMatch(/already paid/);
    const fx = (await q("SELECT id FROM import_batches WHERE import_type = 'fx_rates' LIMIT 1"))[0].id, seg = (await q("SELECT id FROM import_batches WHERE import_type = 'segment_values' LIMIT 1"))[0].id, staged = (await q("SELECT id FROM import_batches WHERE load_reference = 'MONTH-END'"))[0].id;
    for (const id of [fx, seg]) expect((await act(`/${id}/reverse`, "Joanne Kettlewell", { documents: "all", reason: why })).json().error).toMatch(/can't be reversed/);
    expect((await act(`/${staged}/reverse`, "Joanne Kettlewell", { documents: "all", reason: why })).json().error).toMatch(/Only a loaded batch/);
    expect((await act("", "Joanne Kettlewell", { type: "reversal", fileName: "r.csv", content: "Document,Batch,Reason\r\nNGP-000001,IMP-000013,Typed by hand\r\n" })).statusCode).toBe(400); // never uploaded
    expect((await get("/api/imports")).types.map((t: { code: string }) => t.code)).not.toContain("reversal");
  });
});

describe("once unless reversed, when two loads happen at the same moment", () => {
  // Straight to the database, so the service's own checks can't be what stops the second.
  const race = async (what: string, insert: (c: import("pg").PoolClient, n: number) => Promise<unknown>) => {
    const a = await db.owner.connect(), b = await db.owner.connect();
    try {
      await a.query("BEGIN"); await b.query("BEGIN");
      await insert(a, 1);
      const second = insert(b, 2).then(() => "added", (e: Error) => e.message);
      await new Promise((r) => setTimeout(r, 250)); // the second is now waiting for the first
      await a.query("COMMIT");
      expect(await second, what).toMatch(/already entered/);
      await b.query("ROLLBACK");
    } finally { a.release(); b.release(); }
  };

  it("a fuel transaction", async () => {
    const [f] = await q("SELECT * FROM fuel_card_live LIMIT 1");
    await race("fuel", (c, n) => c.query(
      `INSERT INTO fm.fuel_card_transactions (provider, provider_ref, card_id, van_id, entity_id, currency, transacted_at, site_name, product, quantity, unit, unit_price, net, vat, gross, import_batch_id, row_no)
       SELECT provider, 'NWF-RACE', card_id, van_id, entity_id, currency, transacted_at, site_name, product, quantity, unit, unit_price, net, vat, gross, import_batch_id, ${9000 + n} FROM fm.fuel_card_transactions WHERE id = '${f.id}'`));
  });

  it("a supplier's invoice and a journal", async () => {
    for (const table of ["purchase_invoices", "journals"] as const) {
      // Only this trigger is under test, so the documents' own rules are set aside in this throwaway database.
      await db.owner.query(`ALTER TABLE fm.${table} DISABLE TRIGGER imported_document_rules`);
      await db.owner.query(`ALTER TABLE fm.${table} DISABLE TRIGGER adds_up`);
      const cols = table === "journals" ? "entity_id, reference, journal_date, reason, currency, total" : "entity_id, organisation_id, supplier_code, supplier_ref, invoice_date, due_date, currency, net, vat, gross";
      const vals = table === "journals" ? "entity_id, 'RACE', journal_date, reason, currency, total" : "entity_id, organisation_id, supplier_code, 'RACE', invoice_date, due_date, currency, net, vat, gross";
      await race(table, (c, n) => c.query(
        `INSERT INTO fm.${table} (number, ${cols}, entry_group, batch_id, created_by, created_device) SELECT '${table === "journals" ? "JNL" : "NGP"}-99000${n}', ${vals}, gen_random_uuid(), batch_id, created_by, 'race' FROM fm.${table} LIMIT 1`));
      await db.owner.query(`ALTER TABLE fm.${table} ENABLE TRIGGER imported_document_rules`);
      await db.owner.query(`ALTER TABLE fm.${table} ENABLE TRIGGER adds_up`);
    }
  });

  it("two approved batches with the same invoice, loaded together through the app: one loads, one fails", async () => {
    const mk = async () => { const b = await upload("purchase_invoices", [inv("TOGETHER", 50)], "Maya Thornton"); await act(`/${b.id}/approve`, "Helen Ackroyd"); return b.reference as string; };
    const [x, y] = [await mk(), await mk()];
    const codes = (await Promise.all([load(x), load(y)])).map((r) => r.statusCode).sort();
    expect(codes).toEqual([200, 409]);
    expect((await q("SELECT count(*)::int n FROM purchase_invoices WHERE supplier_ref = 'TOGETHER'"))[0].n).toBe(1);
  });

  it("again and again: never two, never a server error, and the loser is marked failed", async () => {
    for (let i = 0; i < 6; i++) {
      const mk = async () => { const b = await upload("purchase_invoices", [inv(`AGAIN-${i}`, 50)], "Maya Thornton"); await act(`/${b.id}/approve`, "Helen Ackroyd"); return b as { id: string; reference: string }; };
      const pair = [await mk(), await mk(), await mk()];
      const codes = (await Promise.all(pair.map((b) => load(b.reference)))).map((r) => r.statusCode).sort();
      expect(codes).toEqual([200, 409, 409]);
      expect((await q("SELECT status, count(*)::int n FROM import_batches WHERE id = ANY($1::uuid[]) GROUP BY 1 ORDER BY 1", [pair.map((b) => b.id)]))).toEqual([{ status: "failed", n: 2 }, { status: "loaded", n: 1 }]);
    }
  });

  it("a clash with something entered outside a load is refused clearly too", async () => {
    const b = await upload("purchase_invoices", [inv("OUTSIDE", 50)], "Maya Thornton");
    await act(`/${b.id}/approve`, "Helen Ackroyd");
    const before = await books();
    const c = await db.owner.connect();
    let r: Awaited<ReturnType<typeof load>>;
    try {
      // Another transaction enters the same invoice and has not committed when the load's own check runs.
      await db.owner.query("ALTER TABLE fm.purchase_invoices DISABLE TRIGGER imported_document_rules");
      await db.owner.query("ALTER TABLE fm.purchase_invoices DISABLE TRIGGER adds_up");
      await c.query("BEGIN");
      await c.query("INSERT INTO fm.purchase_invoices (number, entity_id, organisation_id, supplier_code, supplier_ref, invoice_date, due_date, currency, net, vat, gross, entry_group, batch_id, created_by, created_device) SELECT 'NGP-980001', entity_id, organisation_id, supplier_code, 'OUTSIDE', invoice_date, due_date, currency, net, vat, gross, gen_random_uuid(), batch_id, created_by, 'x' FROM fm.purchase_invoices WHERE supplier_ref = 'WBG-1184' LIMIT 1");
      const going = load(b.reference);
      await new Promise((ok) => setTimeout(ok, 600));
      await c.query("COMMIT");
      r = await going;
    } finally {
      c.release();
      await db.owner.query("ALTER TABLE fm.purchase_invoices ENABLE TRIGGER imported_document_rules");
      await db.owner.query("ALTER TABLE fm.purchase_invoices ENABLE TRIGGER adds_up");
    }
    expect([r.statusCode, r.json().error]).toEqual([409, expect.stringMatching(/entered at the same moment/)]);
    expect(await books()).toEqual(before); // nothing posted
    expect((await get(`/api/imports/${b.id}`)).import).toMatchObject({ status: "failed" });
  });

  it("two reversals of the same invoice, loaded together: one loads", async () => {
    const b = await loaded("purchase_invoices", [inv("REV-RACE", 50)], "Maya Thornton");
    const one = (await act(`/${b.id}/reverse`, "Maya Thornton", { documents: "all", reason: why })).json();
    await act(`/${one.id}/approve`, "Helen Ackroyd");
    const codes = (await Promise.all([load(one.reference), load(one.reference)])).map((r) => r.json().already).sort();
    expect(codes).toEqual([false, true]);
    expect((await q("SELECT count(*)::int n FROM document_reversals d JOIN purchase_invoices p ON p.id = d.purchase_invoice_id WHERE p.supplier_ref = 'REV-RACE'"))[0].n).toBe(1);
  });
});

describe("archive", () => {
  it("the two oldest statements are archived, and found only when asked for", async () => {
    const main = await get("/api/imports"), old = await get("/api/imports?archived=1");
    expect(old.imports.map((b: { reference: string }) => b.reference).sort()).toEqual(["IMP-000001", "IMP-000002"]);
    expect(main.imports.map((b: { reference: string }) => b.reference)).not.toContain("IMP-000001");
    expect((await get(`/api/imports/${old.imports[0].id}`)).import.archived).toBe(true); // still there to open
  });

  it("hides a settled batch with a reason and restores it, in the sealed log; only by those who may", async () => {
    const [b] = await q("SELECT id, reference FROM import_batches WHERE reference = 'IMP-000003'"), [open] = await q("SELECT id FROM import_batches WHERE load_reference = 'MONTH-END'");
    for (const who of ["Maya Thornton", "Daniel Ibbotson", "Joanne Kettlewell"]) expect((await act(`/${b.id}/archive`, who, { reason: "Old and settled" })).statusCode, who).toBe(403);
    expect((await act(`/${b.id}/archive`, "Helen Ackroyd", { reason: "x" })).statusCode).toBe(422);
    expect((await act(`/${open.id}/archive`, "Helen Ackroyd", { reason: "Not settled yet" })).statusCode).toBe(409);
    const rows = (await q("SELECT count(*)::int n FROM fuel_card_transactions"))[0].n;
    expect((await act(`/${b.id}/archive`, "Helen Ackroyd", { reason: "Old and settled" })).json()).toEqual({ reference: "IMP-000003", archived: true });
    expect((await act(`/${b.id}/archive`, "Gareth Milburn", { reason: "Old and settled" })).statusCode).toBe(409);
    expect((await act(`/${b.id}/restore`, "Gareth Milburn", { reason: "Needed for the audit" })).json().archived).toBe(false);
    expect((await get(`/api/imports/${b.id}`)).log.slice(-2).map((e: { type: string; who: string }) => [e.type, e.who])).toEqual([["archived", "Helen Ackroyd"], ["restored", "Gareth Milburn"]]);
    expect((await q("SELECT count(*)::int n FROM fuel_card_transactions"))[0].n).toBe(rows); // nothing is purged
    await expect(db.app.query("INSERT INTO fm.import_archive_actions (batch_id, action, reason, acted_by, device_id) VALUES ($1, 'archived', 'By the back door', $2, 'x')", [b.id, people["Daniel Ibbotson"]])).rejects.toThrow(/batch.archive/);
    await expect(db.app.query("INSERT INTO fm.import_archive_actions (batch_id, action, reason, acted_by, device_id) VALUES ($1, 'archived', 'Still open', $2, 'x')", [open.id, people["Helen Ackroyd"]])).rejects.toThrow(/only a settled batch/);
  });
});

describe("the database's own rules", () => {
  it("reversals are write-once, only from an approved reversal of that batch, and exactly opposite", async () => {
    await expect(db.owner.query("DELETE FROM fm.document_reversals")).rejects.toThrow(/append-only|not allowed|reject/i);
    await expect(db.app.query("DELETE FROM fm.document_reversals")).rejects.toThrow(/permission denied/);
    const j = await loaded("journals", jnl("DB-1"), "Leanne Garside");
    const [doc] = await q("SELECT id, entry_group FROM journals WHERE batch_id = $1", [j.id]);
    const add = (batch: string, group: string) => db.app.query("INSERT INTO fm.document_reversals (kind, journal_id, original_group, entry_group, batch_id, reason, created_by, created_device) VALUES ('journal', $1, $2, $3, $4, 'Because of a test', $5, 'x')", [doc.id, doc.entry_group, group, batch, people["Daniel Ibbotson"]]);
    await expect(add(j.id, "11111111-1111-4111-8111-111111111111")).rejects.toThrow(/approved reversal batch/);
    const r = (await act(`/${j.id}/reverse`, "Leanne Garside", { documents: "all", reason: why })).json();
    await act(`/${r.id}/approve`, "Helen Ackroyd");
    await expect(add(r.id, "11111111-1111-4111-8111-111111111111")).rejects.toThrow(/exact opposite/);
    const other = (await q("SELECT b.id FROM import_batches b WHERE b.import_type = 'reversal' AND b.status = 'loaded' LIMIT 1"))[0].id;
    await expect(add(other, "11111111-1111-4111-8111-111111111111")).rejects.toThrow(/approved reversal batch/);
    await expect(db.app.query("INSERT INTO fm.import_batches (reference, import_type, entity_id, file_name, file_sha256, row_count, ok_rows, warning_rows, error_rows, uploaded_by, uploaded_device, reverses_batch, status) SELECT 'IMP-900001', 'reversal', entity_id, 'x', repeat('0', 64), 1, 1, 0, 0, $2, 'x', id, 'staged' FROM fm.import_batches WHERE id = $1", [j.id, people["Daniel Ibbotson"]])).rejects.toThrow(/batch.stage_reversal/);
  });

  it("every chain verifies and the ledger balances", async () => {
    for (const t of ["import_events", "ledger_entries", "export_events"]) expect((await q("SELECT valid FROM fm.verify_chain($1)", [t]))[0].valid).toBe(true);
    expect((await books()).bal).toBe("0.00");
  });
});
