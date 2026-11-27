// Data IO (Prompt 13): seeded fuel cards and past statements; uploading a sample file (every row checked, nothing
// loaded yet); the two-person rule (in the service and in the database); approval loading the good rows and posting
// them to the ledger in the right company; rejection; the other company's files; an exchange-rate import; the file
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
const upload = (type: string, content: string, who: string, fileName = "statement.csv") =>
  post("/api/imports", { type, fileName, content, actingUserId: people[who] });

describe("seeded Data IO", () => {
  it("has one active fuel card per van, only the last four digits stored", async () => {
    const [r] = await q(`SELECT count(*)::int cards, count(DISTINCT van_id)::int vans, bool_and(card_last4 ~ '^[0-9]{4}$') last4 FROM fuel_cards WHERE status = 'active'`);
    expect(r.cards).toBe(r.vans);
    expect(r.cards).toBeGreaterThan(400);
    expect(r.last4).toBe(true);
  });

  it("has six months of statements per provider, each uploaded by one person and approved by another, balanced in the books", async () => {
    const rows = await q(`SELECT import_type, count(*)::int n, bool_and(uploaded_by <> decided_by) two FROM import_batches WHERE import_type LIKE 'fuel%' GROUP BY 1 ORDER BY 1`);
    expect(rows).toEqual([{ import_type: "fuel_card_ie", n: 6, two: true }, { import_type: "fuel_card_uk", n: 6, two: true }]);
    const [l] = await q(`SELECT sum(debit) FILTER (WHERE account_code = '5300')::numeric fuel, sum(debit - credit)::numeric bal FROM ledger_entries`);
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
    expect(r.n).toBe(13);
    expect(r.ok).toBe(true);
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
    await expect(db.app.query("UPDATE fm.import_batches SET status = 'loaded', loaded_rows = 0, decided_by = uploaded_by, decided_at = now() WHERE id = $1", [id]))
      .rejects.toThrow(/import_batches_two_people/);
  });

  it("loads the good rows when someone else approves, posting them to the UK books", async () => {
    const [before] = await q(`SELECT coalesce(sum(debit), 0)::numeric fuel FROM ledger_entries WHERE account_code = '5300'`);
    const r = await post(`/api/imports/${id}/approve`, { actingUserId: people["Gareth Milburn"] });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ loaded: checked.ok + checked.warnings, rejected: 4 });
    const [t] = await q(`SELECT count(*)::int n, sum(net)::numeric net, bool_and(e.code = 'NGFM-UK' AND f.currency = 'GBP') uk FROM fuel_card_transactions f JOIN legal_entities e ON e.id = f.entity_id WHERE import_batch_id = $1`, [id]);
    expect(t.n).toBe(checked.ok + checked.warnings);
    expect(t.uk).toBe(true);
    const [after] = await q(`SELECT sum(debit - credit)::numeric bal FROM ledger_entries`);
    expect(Number(after.bal)).toBe(0);
    const [fuel] = await q(`SELECT sum(debit)::numeric fuel FROM ledger_entries WHERE account_code = '5300'`);
    expect(Number(fuel.fuel) - Number(before.fuel)).toBeCloseTo(Number(t.net), 2);
    const rows = await q("SELECT outcome, loaded FROM import_rows WHERE batch_id = $1", [id]);
    expect(rows.every((x) => x.loaded === (x.outcome !== "error"))).toBe(true);
    expect((await post(`/api/imports/${id}/approve`, { actingUserId: people["Gareth Milburn"] })).statusCode).toBe(409);
  });

  it("logs every step in the sealed import log", async () => {
    const d = (await get(`/api/imports/${id}`)).json();
    expect(d.log.map((e: { type: string }) => e.type)).toEqual(["uploaded", "approved", "loaded"]);
    expect(d.log.map((e: { who: string }) => e.who)).toEqual(["Joanne Kettlewell", "Gareth Milburn", "Gareth Milburn"]);
    const [v] = await q("SELECT * FROM fm.verify_chain('import_events')");
    expect(v.valid).toBe(true);
  });

  it("refuses the same transactions a second time", async () => {
    const r = await upload("fuel_card_uk", (await db.owner.query("SELECT convert_from(content, 'UTF8') c FROM fm.import_files WHERE batch_id = $1", [id])).rows[0].c, "Joanne Kettlewell");
    expect(r.statusCode).toBe(201);
    expect(r.json().ok).toBe(0);
    expect(r.json().warnings).toBe(0);
  });

  it("serves the file as received", async () => {
    const r = await get(`/api/imports/${id}/file`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/csv/);
    const [f] = await q("SELECT file_sha256 FROM import_batches WHERE id = $1", [id]);
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(r.rawPayload).digest("hex")).toBe(f.file_sha256);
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
    const up = await upload("fx_rates", await sample("fx_rates"), "Joanne Kettlewell", "rates.csv"); // a Data IO operator stages
    expect(up.statusCode).toBe(201);
    expect(up.json()).toMatchObject({ rows: 7, ok: 5, errors: 2 });
    const before = (await q("SELECT count(*)::int n FROM fx_rates"))[0].n;
    expect((await post(`/api/imports/${up.json().id}/approve`, { actingUserId: people["Declan Moran"] })).statusCode).toBe(200);
    expect((await q("SELECT count(*)::int n FROM fx_rates"))[0].n).toBe(before + 5);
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
