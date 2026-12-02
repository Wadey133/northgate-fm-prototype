// Data IO (Prompts 13 and 19a): seeded fuel cards and past statements; uploading a sample file (every row checked, nothing
// loaded yet); the two-person rule (in the service and in the database); excluding failed rows; approval; the load step,
// by batch number or load reference, whole or not at all, posting to the ledger in the right company; rejection; the other company's files; an exchange-rate import; the file
// kept exactly as received; and the import log, append-only and hash-chained.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";
process.env.DEMO_MODE = "true";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const people: Record<string, string> = {};

beforeAll(async () => {
  db = await freshDatabase("northgate_test_dataio", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  for (const u of (await db.owner.query("SELECT id, display_name FROM fm.users")).rows) people[u.display_name] = u.id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const H = { "x-device-id": "laptop-test-01" };
const post = (url: string, payload: Record<string, unknown> = {}) => server.inject({ method: "POST", url, headers: H, payload });
const get = (url: string) => server.inject({ method: "GET", url, headers: H });
const sample = async (type: string) => (await get(`/api/imports/samples/${type}`)).body;
const upload = (type: string, content: string, who: string, fileName = "statement.csv", loadReference = "") =>
  post("/api/imports", { type, fileName, content, loadReference, actingUserId: people[who] });
const act = (url: string, who: string, body: Record<string, unknown> = {}) => post(`/api/imports/${url}`, { actingUserId: people[who], ...body });

describe("seeded Data IO", () => {
  it("has one active fuel card per van, only the last four digits stored", async () => {
    const [r] = await q(`SELECT count(*)::int cards, count(DISTINCT van_id)::int vans, bool_and(card_last4 ~ '^[0-9]{4}$') last4 FROM fuel_cards WHERE status = 'active'`);
    expect(r.cards).toBe(r.vans);
    expect(r.cards).toBeGreaterThan(400);
    expect(r.last4).toBe(true);
  });

  it("has six months of statements per provider, each uploaded by one person and approved by another, balanced in the books", async () => {
    const rows = await q(`SELECT import_type, count(*)::int n, bool_and(uploaded_by <> decided_by) two FROM import_batches WHERE import_type LIKE 'fuel%' AND status = 'loaded' GROUP BY 1 ORDER BY 1`);
    expect(rows).toEqual([{ import_type: "fuel_card_ie", n: 6, two: true }, { import_type: "fuel_card_uk", n: 6, two: true }]);
    // Imported statements only: the books step (23b) adds monthly fuel totals for the months before Data IO, with no transactions.
    const [l] = await q(`SELECT sum(debit) FILTER (WHERE seg2 = '6410' AND reason LIKE 'Fuel card statement IMP-%')::numeric fuel, sum(debit - credit)::numeric bal FROM ledger_entries`);
    const [t] = await q("SELECT sum(net)::numeric net FROM fuel_card_transactions");
    expect(Number(l.bal)).toBe(0);
    expect(Number(l.fuel)).toBeCloseTo(Number(t.net), 2);
    const mixed = await q(`SELECT f.import_batch_id FROM fuel_card_transactions f JOIN import_batches b ON b.id = f.import_batch_id WHERE f.entity_id <> b.entity_id`);
    expect(mixed).toHaveLength(0);
  });

  it("records the exchange rates as a loaded import, and every rate points at it", async () => {
    const [r] = await q(`SELECT b.reference, b.status, (SELECT count(*)::int FROM fx_rates WHERE import_batch_id IS NULL) loose FROM import_batches b WHERE b.import_type = 'fx_rates'`);
    expect(r).toEqual({ reference: "IMP-000000", status: "loaded", loose: 0 });
  });

  it("keeps each file exactly as received", async () => {
    const [r] = await q(`SELECT count(*)::int n, bool_and(encode(sha256(f.content), 'hex') = b.file_sha256) ok FROM import_files f JOIN import_batches b ON b.id = f.batch_id`);
    expect(r.n).toBe(17);
    expect(r.ok).toBe(true);
  });
});

describe("the seeded batch waiting to load", () => {
  it("is the oldest in Waiting to load, with its failed rows excluded by the approver", async () => {
    const d = (await get("/api/imports")).json();
    expect(d.waiting.map((b: { loadReference: string }) => b.loadReference)).toEqual(["NORTHWAY-INTERIM", "SUPPLIERS-WEEK"]); // oldest approval first
    expect(d.waiting[0]).toMatchObject({ reference: "IMP-000013", loadReference: "NORTHWAY-INTERIM", status: "approved", uploadedBy: "Joanne Kettlewell", decidedBy: "Helen Ackroyd", rows: 16, ok: 14, errors: 2, excluded: 2, loadedBy: null });
  });

  it("was staged exactly as the checks would stage it today", async () => {
    const { importType } = await import("../server/src/dataio/types.js");
    const rows = await q("SELECT raw, mapped, outcome, messages FROM import_rows WHERE batch_id = (SELECT id FROM import_batches WHERE reference = 'IMP-000013') ORDER BY row_no");
    const again = await importType("fuel_card_uk")!.stage(db.read, rows.map((r) => r.raw));
    expect(again.map((r) => ({ outcome: r.outcome, messages: r.messages }))).toEqual(rows.map((r) => ({ outcome: r.outcome, messages: r.messages })));
    expect(again.map((r) => r.mapped)).toEqual(rows.map((r) => r.mapped));
  });

  it("is looked up before loading: rows, totals, exclusions and approver", async () => {
    const r = await get("/api/imports/lookup?term=northway-interim");
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ import: { reference: "IMP-000013" }, toLoad: 14, excluded: 2, currency: "GBP" });
    const [t] = await q("SELECT sum((mapped ->> 'gross')::numeric) g FROM import_rows WHERE batch_id = $1 AND outcome <> 'error'", [r.json().import.id]);
    expect(r.json().gross).toBeCloseTo(Number(t.g), 2);
  });

  it("shows past imports as loaded by their approver, and finds batches by search", async () => {
    const [r] = await q("SELECT bool_and(loaded_by = decided_by AND loaded_at = decided_at) same FROM import_batches WHERE status = 'loaded'");
    expect(r.same).toBe(true);
    expect((await get("/api/imports?q=interim")).json().imports.map((b: { reference: string }) => b.reference)).toEqual(["IMP-000013"]);
    expect((await get("/api/imports?q=IMP-000000")).json().imports).toHaveLength(1);
    expect((await get("/api/imports?q=%25")).json().imports).toHaveLength(0);
  });
});

describe("a UK fuel card statement", () => {
  let id = "";
  let checked = { rows: 0, ok: 0, warnings: 0, errors: 0 };

  it("is checked row by row when uploaded, and nothing is loaded yet", async () => {
    const before = (await q("SELECT count(*)::int n FROM fuel_card_transactions"))[0].n;
    const r = await upload("fuel_card_uk", await sample("fuel_card_uk"), "Joanne Kettlewell");
    expect(r.statusCode).toBe(201);
    id = r.json().id;
    checked = r.json();
    expect(r.json().reference).toMatch(/^IMP-\d{6}$/);
    expect(checked.errors).toBe(4); // unknown card, duplicate in the file, bad date, totals that don't add up
    expect(checked.warnings).toBe(1); // wrong registration and mileage going backwards, on one row
    expect(checked.ok).toBe(checked.rows - 5);
    expect((await q("SELECT count(*)::int n FROM fuel_card_transactions"))[0].n).toBe(before);
    const d = (await get(`/api/imports/${id}?filter=error`)).json();
    const messages = d.rows.flatMap((x: { messages: string[] }) => x.messages).join(" | ");
    expect(messages).toMatch(/card/i);
    expect(messages).toMatch(/twice|duplicate/i);
    expect(messages).toMatch(/date/i);
    expect(messages).toMatch(/add up|total/i);
    expect(d.import.status).toBe("staged");
  });

  it("refuses a file that isn't this kind", async () => {
    const r = await upload("fuel_card_uk", await sample("fuel_card_ie"), "Joanne Kettlewell");
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toMatch(/missing column/);
  });

  it("can't be approved by the person who uploaded it, or by the Irish company", async () => {
    expect((await post(`/api/imports/${id}/approve`, { actingUserId: people["Joanne Kettlewell"] })).statusCode).toBe(409);
    expect((await post(`/api/imports/${id}/approve`, { actingUserId: people["Declan Moran"] })).statusCode).toBe(403);
    expect((await post(`/api/imports/${id}/approve`, { actingUserId: people["Sam Patel"] })).statusCode).toBe(403);
  });

  it("is protected by the database too: the uploader can't be recorded as the approver", async () => {
    await db.app.query("UPDATE fm.import_rows SET excluded_by = $2, excluded_at = now(), excluded_reason = 'left out' WHERE batch_id = $1 AND outcome = 'error'", [id, people["Joanne Kettlewell"]])
      .then(() => { throw new Error("allowed"); }, (e: Error) => expect(e.message).toMatch(/uploaded a file cannot exclude/));
    await expect(db.app.query("UPDATE fm.import_batches SET status = 'rejected', decision_note = 'no good', decided_by = uploaded_by, decided_at = now() WHERE id = $1", [id]))
      .rejects.toThrow(/import_batches_two_people/);
  });

  it("can't be approved or loaded while it has failed rows, in the service or the database", async () => {
    const r = await act(`${id}/approve`, "Helen Ackroyd");
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/4 failed rows must be excluded/);
    const approve = "UPDATE fm.import_batches SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1";
    await expect(db.app.query(approve, [id, people["Helen Ackroyd"]])).rejects.toThrow(/has failed rows/);
    await expect(db.app.query(approve, [id, people["Daniel Ibbotson"]])).rejects.toThrow(/cannot decide on this batch/);
    await expect(db.app.query("UPDATE fm.import_batches SET status = 'loaded', loaded_rows = 1, loaded_by = $2, loaded_at = now(), decided_by = $2, decided_at = now() WHERE id = $1", [id, people["Daniel Ibbotson"]])).rejects.toThrow(/cannot become loaded/);
    await expect(db.app.query("UPDATE fm.import_batches SET row_count = 1 WHERE id = $1", [id])).rejects.toThrow(/cannot be changed/);
    await expect(db.app.query("UPDATE fm.import_rows SET raw = '{}' WHERE batch_id = $1", [id])).rejects.toThrow(/staged row cannot be changed/);
    await expect(db.app.query("UPDATE fm.import_rows SET loaded = true WHERE batch_id = $1 AND outcome = 'ok'", [id])).rejects.toThrow(/approved batch/);
  });

  it("has its failed rows excluded by an approver, with a reason: one, then the rest", async () => {
    const bad = (await q("SELECT row_no FROM import_rows WHERE batch_id = $1 AND outcome = 'error' ORDER BY row_no", [id])).map((x) => x.row_no);
    expect((await act(`${id}/exclude`, "Joanne Kettlewell", { rows: "all", reason: "Not needed" })).statusCode).toBe(409);
    expect((await act(`${id}/exclude`, "Daniel Ibbotson", { rows: "all", reason: "Not needed" })).statusCode).toBe(403);
    expect((await act(`${id}/exclude`, "Helen Ackroyd", { rows: "all", reason: "no" })).statusCode).toBe(422);
    expect((await act(`${id}/exclude`, "Helen Ackroyd", { rows: [], reason: "Not needed" })).statusCode).toBe(422);
    const one = await act(`${id}/exclude`, "Helen Ackroyd", { rows: [bad[0]], reason: "Card not ours: queried with the provider" });
    expect(one.json()).toMatchObject({ excluded: [bad[0]] });
    expect((await act(`${id}/exclude`, "Helen Ackroyd", { rows: "all", reason: "To be corrected by the provider" })).json()).toMatchObject({ excluded: bad.slice(1) });
    expect((await act(`${id}/exclude`, "Helen Ackroyd", { rows: "all", reason: "To be corrected by the provider" })).statusCode).toBe(409);
    const [good] = await q("SELECT row_no FROM import_rows WHERE batch_id = $1 AND outcome = 'ok' LIMIT 1", [id]);
    expect((await act(`${id}/exclude`, "Helen Ackroyd", { rows: [good.row_no], reason: "A good row stays in" })).statusCode).toBe(409);
    const d = (await get(`/api/imports/${id}?filter=error`)).json();
    expect(d.rows.map((x: { excludedBy: string }) => x.excludedBy)).toEqual(["Helen Ackroyd", "Helen Ackroyd", "Helen Ackroyd", "Helen Ackroyd"]);
  });

  it("can't be loaded until it is approved; approving loads nothing", async () => {
    const ref = (await q("SELECT reference FROM import_batches WHERE id = $1", [id]))[0].reference;
    expect((await act("load", "Daniel Ibbotson", { term: ref })).json().error).toMatch(/waiting for approval/);
    const before = (await q("SELECT count(*)::int n FROM fuel_card_transactions"))[0].n;
    const r = await act(`${id}/approve`, "Helen Ackroyd");
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ toLoad: checked.ok + checked.warnings, excluded: 4 });
    expect((await q("SELECT count(*)::int n FROM fuel_card_transactions"))[0].n).toBe(before);
    expect((await act(`${id}/approve`, "Gareth Milburn")).statusCode).toBe(409);
  });

  it("is loaded only by a loader who enters a term that matches exactly one batch", async () => {
    const ref = (await q("SELECT reference FROM import_batches WHERE id = $1", [id]))[0].reference;
    expect((await act("load", "Helen Ackroyd", { term: ref })).statusCode).toBe(403);
    expect((await act("load", "Daniel Ibbotson", { term: "IMP-999999" })).statusCode).toBe(404);
    expect((await act("load", "Daniel Ibbotson", { term: "IMP-0000" })).statusCode).toBe(404); // no partial matches
    expect((await act("load", "Daniel Ibbotson", { term: "" })).statusCode).toBe(422);
    await expect(db.app.query("UPDATE fm.import_batches SET status = 'loaded', loaded_rows = 1, loaded_by = $2, loaded_at = now() WHERE id = $1", [id, people["Helen Ackroyd"]])).rejects.toThrow(/cannot load this batch/);
    await expect(db.app.query("UPDATE fm.import_batches SET status = 'loaded', loaded_rows = 1, loaded_by = $2, loaded_at = now() WHERE id = $1", [id, people["Daniel Ibbotson"]])).rejects.toThrow(/must load whole/);
  });

  it("loads whole, posting to the UK books, and the second time changes nothing", async () => {
    const ref = (await q("SELECT reference FROM import_batches WHERE id = $1", [id]))[0].reference;
    const [before] = await q(`SELECT coalesce(sum(debit), 0)::numeric fuel FROM ledger_entries WHERE seg2 = '6410'`);
    const [first, second] = await Promise.all([act("load", "Daniel Ibbotson", { term: ref.toLowerCase() }), act("load", "Daniel Ibbotson", { term: ref })]); // both at once
    expect([first!.statusCode, second!.statusCode]).toEqual([200, 200]);
    expect([first!.json().already, second!.json().already].sort()).toEqual([false, true]);
    expect(first!.json().loaded).toBe(checked.ok + checked.warnings);
    const again = await act("load", "Daniel Ibbotson", { term: ref });
    expect(again.json()).toMatchObject({ already: true, loaded: checked.ok + checked.warnings });
    const [t] = await q(`SELECT count(*)::int n, sum(net)::numeric net, bool_and(e.code = 'NGFM-UK' AND f.currency = 'GBP') uk FROM fuel_card_transactions f JOIN legal_entities e ON e.id = f.entity_id WHERE import_batch_id = $1`, [id]);
    expect(t.n).toBe(checked.ok + checked.warnings);
    expect(t.uk).toBe(true);
    const [after] = await q(`SELECT sum(debit - credit)::numeric bal, sum(debit) FILTER (WHERE seg2 = '6410')::numeric fuel FROM ledger_entries`);
    expect(Number(after.bal)).toBe(0);
    expect(Number(after.fuel) - Number(before.fuel)).toBeCloseTo(Number(t.net), 2);
    const rows = await q("SELECT outcome, loaded FROM import_rows WHERE batch_id = $1", [id]);
    expect(rows.every((x) => x.loaded === (x.outcome !== "error"))).toBe(true);
    expect((await act(`${id}/reject`, "Helen Ackroyd", { note: "Too late for this" })).statusCode).toBe(409);
    const [by] = await q("SELECT DISTINCT user_id FROM ledger_entries WHERE reason LIKE $1", [`Fuel card statement ${ref} %`]);
    expect(by.user_id).toBe(people["Daniel Ibbotson"]);
  });

  it("logs every step in the sealed import log, with what the loader typed", async () => {
    const d = (await get(`/api/imports/${id}`)).json();
    expect(d.log.map((e: { type: string }) => e.type)).toEqual(["uploaded", "row_excluded", "row_excluded", "approved", "loaded"]);
    expect(d.log.map((e: { who: string }) => e.who)).toEqual(["Joanne Kettlewell", "Helen Ackroyd", "Helen Ackroyd", "Helen Ackroyd", "Daniel Ibbotson"]);
    expect(d.log[4].lookupTerm.toUpperCase()).toBe(d.import.reference);
    expect(d.import).toMatchObject({ status: "loaded", loadedBy: "Daniel Ibbotson", decidedBy: "Helen Ackroyd" });
    const [v] = await q("SELECT * FROM fm.verify_chain('import_events')");
    expect(v.valid).toBe(true);
    expect((await q("SELECT DISTINCT hash_version FROM import_events"))).toEqual([{ hash_version: 2 }]);
  });

  it("refuses the same transactions a second time", async () => {
    const r = await upload("fuel_card_uk", (await db.owner.query("SELECT convert_from(content, 'UTF8') c FROM fm.import_files WHERE batch_id = $1", [id])).rows[0].c, "Joanne Kettlewell");
    expect(r.statusCode).toBe(201);
    expect(r.json().ok).toBe(0);
    expect(r.json().warnings).toBe(0);
  });

  it("serves the file as received", async () => {
    const r = await act(`${id}/file`, "Joanne Kettlewell");
    expect(r.statusCode).toBe(200);
    const [f] = await q("SELECT file_sha256 FROM import_batches WHERE id = $1", [id]);
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(r.json().content, "utf8").digest("hex")).toBe(f.file_sha256);
  });
});

describe("an Irish statement", () => {
  it("is handled by the Irish company, rejected with a reason, and nothing loaded", async () => {
    expect((await upload("fuel_card_ie", await sample("fuel_card_ie"), "Joanne Kettlewell")).statusCode).toBe(403);
    const up = await upload("fuel_card_ie", await sample("fuel_card_ie"), "Ciara Dunne");
    expect(up.statusCode).toBe(201);
    const id = up.json().id;
    expect((await post(`/api/imports/${id}/reject`, { actingUserId: people["Declan Moran"], note: "no" })).statusCode).toBe(422);
    const r = await post(`/api/imports/${id}/reject`, { actingUserId: people["Declan Moran"], note: "Statement is for the wrong month" });
    expect(r.statusCode).toBe(200);
    expect((await q("SELECT count(*)::int n FROM fuel_card_transactions WHERE import_batch_id = $1", [id]))[0].n).toBe(0);
    const d = (await get(`/api/imports/${id}`)).json();
    expect(d.import).toMatchObject({ status: "rejected", decidedBy: "Declan Moran", decisionNote: "Statement is for the wrong month" });
    expect(d.log.map((e: { type: string }) => e.type)).toEqual(["uploaded", "rejected"]);
  });
});

describe("exchange rates", () => {
  it("loads new days, refusing the day already held and an impossible date", async () => {
    const up = await upload("fx_rates", await sample("fx_rates"), "Joanne Kettlewell", "rates.csv", "RATES-WEEK"); // a Data IO operator stages
    expect(up.statusCode).toBe(201);
    expect(up.json()).toMatchObject({ rows: 7, ok: 5, errors: 2, loadReference: "RATES-WEEK" });
    const before = (await q("SELECT count(*)::int n FROM fx_rates"))[0].n;
    expect((await act(`${up.json().id}/exclude`, "Declan Moran", { rows: "all", reason: "Held already, and a bad date" })).statusCode).toBe(200);
    expect((await act(`${up.json().id}/approve`, "Declan Moran")).statusCode).toBe(200);
    expect((await act("load", "Daniel Ibbotson", { term: "rates-week" })).json()).toMatchObject({ loaded: 5, already: false });
    expect((await q("SELECT count(*)::int n FROM fx_rates"))[0].n).toBe(before + 5);
  });
});

describe("a load that fails", () => {
  it("loads nothing, marks the batch failed, and frees its load reference", async () => {
    const csv = (await sample("fx_rates")).split("\n").slice(0, 6).join("\n"); // five good days
    const a = (await upload("fx_rates", csv, "Joanne Kettlewell", "a.csv", "RATES-A")).json(), b = (await upload("fx_rates", csv, "Joanne Kettlewell", "b.csv", "RATES-B")).json();
    for (const x of [a, b]) expect((await act(`${x.id}/approve`, "Declan Moran")).statusCode).toBe(200);
    expect((await act("load", "Daniel Ibbotson", { term: "RATES-A" })).statusCode).toBe(200);
    const n = (await q("SELECT count(*)::int n FROM fx_rates"))[0].n;
    const r = await act("load", "Daniel Ibbotson", { term: "RATES-B" });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/was not loaded.*5 rows no longer pass/);
    expect((await q("SELECT count(*)::int n FROM fx_rates"))[0].n).toBe(n);
    const d = (await get(`/api/imports/${b.id}`)).json();
    expect(d.import).toMatchObject({ status: "failed", loadedBy: null });
    expect(d.import.failureReason).toMatch(/already loaded/);
    expect(d.log.at(-1)).toMatchObject({ type: "failed", who: "Daniel Ibbotson", lookupTerm: "RATES-B" });
    expect(d.rows.some((x: { loaded: boolean }) => x.loaded)).toBe(false);
    expect((await act("load", "Daniel Ibbotson", { term: "RATES-B" })).statusCode).toBe(404);
    expect((await upload("fx_rates", csv, "Joanne Kettlewell", "c.csv", "rates-b")).statusCode).toBe(201);
    expect((await upload("fx_rates", csv, "Joanne Kettlewell", "d.csv", "RATES-B")).statusCode).toBe(409); // now in use again
    expect((await upload("fx_rates", csv, "Joanne Kettlewell", "e.csv", "IMP-000001")).statusCode).toBe(422);
  });

  it("an approved batch can still be rejected by an approver before it is loaded", async () => {
    const x = (await upload("fx_rates", (await sample("fx_rates")).split("\n").slice(0, 6).join("\n"), "Joanne Kettlewell")).json();
    await act(`${x.id}/approve`, "Declan Moran");
    expect((await act(`${x.id}/reject`, "Daniel Ibbotson", { note: "Not this one" })).statusCode).toBe(403);
    expect((await act(`${x.id}/reject`, "Declan Moran", { note: "The wrong week" })).statusCode).toBe(200);
    expect((await act("load", "Daniel Ibbotson", { term: x.reference })).json().error).toMatch(/was rejected/);
  });

  it("loading needs the role now, not in the past", async () => {
    const [role] = await q("SELECT 1 FROM person_roles WHERE user_id = $1 AND role_code = 'transaction_loader' AND ends_at IS NULL", [people["Helen Ackroyd"]]);
    expect(role).toBeUndefined(); // her cover ended, so she cannot load now
    expect((await act("load", "Helen Ackroyd", { term: "NORTHWAY-INTERIM" })).statusCode).toBe(403);
  });

  it("the seeded batch loads by its load reference", async () => {
    const r = await act("load", "Daniel Ibbotson", { term: "Northway-Interim" });
    expect(r.json()).toMatchObject({ reference: "IMP-000013", loaded: 14, already: false });
    expect((await get("/api/imports")).json().waiting.map((x: { reference: string }) => x.reference)).not.toContain("IMP-000013");
    const [v] = await q("SELECT * FROM fm.verify_chain('import_events')");
    expect(v.valid).toBe(true);
  });
});

describe("the import log's versioned fingerprint", () => {
  it("verifies entries written before the new columns, and a new entry can't claim the old format", async () => {
    const [r] = await q(`SELECT fm.hash_input(j || '{"hash_version": null, "lookup_term": null}') = j - 'hash' AS same FROM (SELECT to_jsonb(e) - 'hash_version' - 'lookup_term' j FROM import_events e LIMIT 1) x`);
    expect(r.same).toBe(true);
    const [b] = await q("SELECT batch_id, user_id FROM import_events LIMIT 1");
    const [e] = await q("INSERT INTO import_events (batch_id, event_type, occurred_at, user_id, device_id, idempotency_key, payload, hash_version) VALUES ($1, 'uploaded', now(), $2, 'x', 'x:1', '{}', NULL) RETURNING hash_version", [b.batch_id, b.user_id]);
    expect(e.hash_version).toBe(2);
  });
});

describe("the import log and the loaded data can't be changed", () => {
  it("rejects UPDATE and DELETE, even for the owner", async () => {
    await expect(db.owner.query("UPDATE fm.import_events SET payload = '{}'")).rejects.toThrow(/append-only|not allowed|reject/i);
    await expect(db.owner.query("DELETE FROM fm.fuel_card_transactions")).rejects.toThrow(/append-only|not allowed|reject/i);
    await expect(db.owner.query("UPDATE fm.import_files SET mime_type = 'text/csv'")).rejects.toThrow(/append-only|not allowed|reject/i);
  });
  it("the app's role has no UPDATE or DELETE on them", async () => {
    await expect(db.app.query("DELETE FROM fm.import_events")).rejects.toThrow(/permission denied/);
  });
});
