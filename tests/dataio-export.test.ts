// Data IO exports (Prompt 19d): the seeded export; who may export and for which company; each kind of file; the purpose, the
// SHA-256 and the file kept; spreadsheet safety; every download logged, including the Auditor's CSVs and a batch's file as
// received; the ninth chain; and the database's own rules.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { EXPORT_TYPES, safeCell } from "../server/src/dataio/exports.js";
import { parseCsv } from "../server/src/dataio/types.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const people: Record<string, string> = {};
const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_dataio_export", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  for (const u of await q("SELECT id, display_name FROM fm.users")) people[u.display_name] = u.id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const H = { "x-device-id": "laptop-test-01" };
const get = (url: string) => server.inject({ method: "GET", url, headers: H });
const post = (url: string, who: string, body: Record<string, unknown> = {}) => server.inject({ method: "POST", url, headers: H, payload: { actingUserId: people[who], ...body } });
const purpose = "Month-end review of the books";
const run = (who: string, type: string, extra: Record<string, unknown> = {}) => post("/api/exports", who, { type, purpose, ...extra });
const file = async (who: string, id: string) => (await post(`/api/exports/${id}/download`, who)).json() as { fileName: string; content: string };

describe("the seeded export", () => {
  it("has its file, matching its SHA-256, and two log entries", async () => {
    const [j] = await q("SELECT j.reference, j.row_count, encode(sha256(f.content), 'hex') = j.sha256 AS ok, f.content FROM export_jobs j JOIN export_files f ON f.job_id = j.id");
    expect(j).toMatchObject({ reference: "EXP-000001", ok: true });
    expect(parseCsv(j.content.toString("utf8")).rows).toHaveLength(j.row_count);
    expect(j.row_count).toBeGreaterThan(4);
    expect((await q("SELECT event_type FROM export_events ORDER BY seq")).map((e) => e.event_type)).toEqual(["run", "downloaded"]);
  });
});

describe("who may export", () => {
  it("needs export.run; a sample-limited person, and people without it, are refused", async () => {
    for (const who of ["Maya Thornton", "Daniel Ibbotson", "Paul Ormerod", "Sam Patel", "Fiona Ashworth"]) expect((await run(who, "segment_values")).statusCode, who).toBe(403);
    expect((await run("Oliver Pemberton", "ledger")).json().error).toMatch(/sample/);
    for (const who of ["Imran Sadiq", "Leanne Garside", "Helen Ackroyd", "Gareth Milburn", "Joanne Kettlewell", "Owen Bradshaw"]) expect((await run(who, "segment_values")).statusCode, who).toBe(201);
    await expect(db.app.query("INSERT INTO fm.export_jobs (reference, export_type, purpose, file_name, row_count, sha256, requested_by, requested_device) VALUES ('EXP-900000', 'ledger', 'By the back door', 'x.csv', 0, repeat('0', 64), $1, 'x')", [people["Oliver Pemberton"]])).rejects.toThrow(/export.run/);
  });

  it("is for their own company, or both if they work for both", async () => {
    expect((await run("Imran Sadiq", "ledger", { company: "NGFM-IE" })).statusCode).toBe(403);
    const uk = (await run("Imran Sadiq", "ledger")).json();
    expect(new Set(parseCsv((await file("Imran Sadiq", uk.id)).content).rows.map((r) => r.company))).toEqual(new Set(["NGFM-UK"]));
    const ie = (await run("Declan Moran", "trial_balance")).json();
    const rows = parseCsv((await file("Declan Moran", ie.id)).content).rows;
    expect(new Set(rows.map((r) => `${r.company} ${r.currency}`))).toEqual(new Set(["NGFM-IE EUR"]));
    expect((await post(`/api/exports/${ie.id}/download`, "Imran Sadiq")).statusCode).toBe(403);
    await expect(db.app.query("INSERT INTO fm.export_jobs (reference, export_type, purpose, file_name, row_count, sha256, requested_by, requested_device) VALUES ('EXP-900000', 'ledger', 'Both companies please', 'x.csv', 0, repeat('0', 64), $1, 'x')", [people["Imran Sadiq"]])).rejects.toThrow(/own company/);
  });

  it("needs a purpose and sensible dates", async () => {
    expect((await post("/api/exports", "Imran Sadiq", { type: "ledger", purpose: "audit" })).statusCode).toBe(422);
    expect((await run("Imran Sadiq", "ledger", { from: "2026-13-01" })).statusCode).toBe(422);
    expect((await run("Imran Sadiq", "ledger", { from: "2026-11-02", to: "2026-11-01" })).statusCode).toBe(422);
    expect((await run("Imran Sadiq", "everything")).statusCode).toBe(400);
  });
});

describe("what comes out", () => {
  it("each kind runs, is kept with its SHA-256, and downloads as kept", async () => {
    await server.inject({ method: "POST", url: "/api/imports/load", headers: H, payload: { actingUserId: people["Daniel Ibbotson"], term: "SUPPLIERS-WEEK" } });
    for (const t of EXPORT_TYPES) {
      const r = await run("Joanne Kettlewell", t.code);
      expect([t.code, r.statusCode]).toEqual([t.code, 201]);
      const f = await file("Joanne Kettlewell", r.json().id);
      expect(createHash("sha256").update(f.content, "utf8").digest("hex")).toBe(r.json().sha256);
      const csv = parseCsv(f.content);
      expect(csv.headers).toEqual(t.columns);
      expect(csv.rows).toHaveLength(r.json().rows);
      if (t.code !== "journals") expect(csv.rows.length, t.code).toBeGreaterThan(0);
    }
  });

  it("the ledger and trial balance agree with the books, and dates limit them", async () => {
    const tb = parseCsv((await file("Helen Ackroyd", (await run("Helen Ackroyd", "trial_balance")).json().id)).content).rows;
    expect(tb.reduce((s, r) => s + Math.round(Number(r.balance) * 100), 0)).toBe(0);
    const [n] = await q("SELECT count(*)::int n FROM ledger_entries l JOIN legal_entities e ON e.id = l.entity_id WHERE e.code = 'NGFM-UK' AND posted_at >= '2026-10-01 00:00 Europe/London' AND posted_at < '2026-11-01 00:00 Europe/London'");
    expect((await run("Helen Ackroyd", "ledger", { from: "2026-10-01", to: "2026-10-31" })).json().rows).toBe(n.n);
    const early = parseCsv((await file("Helen Ackroyd", (await run("Helen Ackroyd", "trial_balance", { to: "2026-06-30" })).json().id)).content).rows;
    expect(Number(early.find((r) => r.account === "6410")!.balance)).toBeLessThan(Number(tb.find((r) => r.account === "6410")!.balance));
  });

  it("never lets a cell run as a formula, and leaves numbers alone", () => {
    expect(["=1+1", "+44 20", "-cmd", "@SUM(A1)", "\tx"].map(safeCell)).toEqual(["'=1+1", "'+44 20", "'-cmd", "'@SUM(A1)", "'\tx"]);
    expect(["-12.50", -3, 0, "+7", "plain", null].map(safeCell)).toEqual(["-12.50", "-3", "0", "+7", "plain", ""]);
    expect(safeCell('=HYPERLINK("http://x","a,b")')).toBe('"\'=HYPERLINK(""http://x"",""a,b"")"');
  });
});

describe("every download is logged", () => {
  const last = async () => (await q("SELECT e.event_type, e.subject, e.device_id, u.display_name AS who FROM export_events e JOIN users u ON u.id = e.user_id ORDER BY seq DESC LIMIT 1"))[0];
  const count = async () => (await q("SELECT count(*)::int n FROM export_events"))[0].n;

  it("a batch's file as received, by someone who may view batches", async () => {
    const [b] = await q("SELECT id, reference, file_sha256 FROM import_batches WHERE reference = 'IMP-000003'");
    expect((await post(`/api/imports/${b.id}/file`, "Sam Patel")).statusCode).toBe(403);
    expect((await get(`/api/imports/${b.id}/file`)).statusCode).toBe(404); // the old, unlogged link is gone
    const r = await post(`/api/imports/${b.id}/file`, "Daniel Ibbotson");
    expect(createHash("sha256").update(r.json().content, "utf8").digest("hex")).toBe(b.file_sha256);
    expect(await last()).toEqual({ event_type: "import_file_downloaded", subject: b.reference, device_id: "laptop-test-01", who: "Daniel Ibbotson" });
  });

  it("the Auditor's two CSVs", async () => {
    const n = await count();
    expect((await get("/api/audit/ledger.csv?asAt=2026-11-24&entity=NGFM-UK")).statusCode).toBe(200);
    expect(await last()).toMatchObject({ event_type: "audit_exported", subject: "Ledger CSV", who: "Owen Bradshaw" });
    expect((await get("/api/audit/sample.csv?asAt=2026-11-24&seed=12345")).statusCode).toBe(200);
    expect(await last()).toMatchObject({ event_type: "audit_exported", subject: "Audit sample CSV" });
    expect(await count()).toBe(n + 2);
  });

  it("in an append-only, hash-chained log: the ninth chain, verified with the others", async () => {
    for (const t of ["export_events", "export_jobs", "export_files"]) {
      await expect(db.owner.query(`DELETE FROM fm.${t}`), t).rejects.toThrow(/append-only|not allowed|reject/i);
      await expect(db.app.query(`DELETE FROM fm.${t}`), t).rejects.toThrow(/permission denied/);
    }
    const chains = (await get("/api/integrity")).json().chains as { table_name: string; valid: boolean; rows_checked: string }[];
    expect(chains).toHaveLength(10);
    expect(chains.every((c) => c.valid)).toBe(true);
    expect(Number(chains.find((c) => c.table_name === "export_events")!.rows_checked)).toBe(await count());
    const [j] = await q("SELECT id FROM export_jobs LIMIT 1");
    await expect(db.app.query("INSERT INTO fm.export_files (job_id, mime_type, size_bytes, content) SELECT gen_random_uuid(), 'text/csv', 1, 'x'")).rejects.toThrow();
    await expect(db.owner.query("UPDATE fm.export_files SET content = 'x' WHERE job_id = $1", [j.id])).rejects.toThrow(/append-only|not allowed|reject/i);
  });
});
