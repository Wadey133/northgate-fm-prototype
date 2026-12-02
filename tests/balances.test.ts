// Account balances (Prompt 20a): every seeded posting typed as the database would type it from its wording; balances equal to
// the ledger and kept by each kind of live posting; the rules on types; nobody writes balances; two postings at once; a
// direct change to the ledger caught by both checks; old-format rows; London months; the API and the export.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { importType, parseCsv, toCsv } from "../server/src/dataio/types.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";
process.env.DEMO_MODE = "true";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const people: Record<string, string> = {};
let UK = "", IE = "";
const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const check = async () => (await q("SELECT valid, differences::int d, rows_checked::int n, problem FROM fm.verify_balances()"))[0];

beforeAll(async () => {
  db = await freshDatabase("northgate_test_balances", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  for (const u of await q("SELECT id, display_name FROM fm.users")) people[u.display_name] = u.id;
  for (const e of await q("SELECT id, code FROM legal_entities")) if (e.code === "NGFM-UK") UK = e.id; else IE = e.id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const H = { "x-device-id": "laptop-test-01" };
const get = (url: string) => server.inject({ method: "GET", url, headers: H });
const act = (url: string, who: string, body: Record<string, unknown> = {}) => server.inject({ method: "POST", url: `/api/imports${url}`, headers: H, payload: { actingUserId: people[who], ...body } });
const balances = async (who: string, extra: Record<string, string> = {}) => get(`/api/balances?${new URLSearchParams({ actingUserId: people[who]!, ...extra })}`);
/** A balanced pair straight to the table, as the app. */
const pair = (c: { query: (s: string, p: unknown[]) => Promise<unknown> }, o: { group?: string; type?: string | null; types?: (string | null)[]; amount?: number; at?: string; entity?: string; reverses?: string | null } = {}) => (async () => {
  const g = o.group ?? randomUUID(); // not from the pool: the posters below may hold every connection
  for (const [i, [acc, dr, cr]] of ([["2410", o.amount ?? 10, 0], ["3210", 0, o.amount ?? 10]] as const).entries()) {
    await c.query(`INSERT INTO fm.ledger_entries (entry_group, seg2, debit, credit, reason, posted_at, user_id, device_id, idempotency_key, entity_id, journal_type, reverses_group)
      VALUES ($1, $2, $3, $4, 'Direct posting', $5, $6, 'x', gen_random_uuid()::text, $7, $8, $9)`,
      [g, acc, o.reverses ? cr : dr, o.reverses ? dr : cr, o.at ?? new Date().toISOString(), people["Gareth Milburn"], o.entity ?? UK, o.types ? o.types[i] : o.type === undefined ? "JNL" : o.type, o.reverses ?? null]);
  }
  return g as string;
})();

describe("the seeded ledger", () => {
  it("has a type on every row, the same as the database works out from the wording", async () => {
    // The books step (23b) gives its payroll, purchase, payment and opening postings their type directly: their wording is new.
    const [r] = await q(`SELECT count(*)::int n, count(*) FILTER (WHERE journal_type = fm.old_journal_type(reason)
      OR (fm.old_journal_type(reason) = 'UNK' AND journal_type IN ('JNL','PUR','PAY','REC')))::int same, bool_and(hash_version = 4) v FROM ledger_entries`);
    expect(r.same).toBe(r.n);
    expect(r.v).toBe(true);
    expect((await q("SELECT DISTINCT journal_type t FROM ledger_entries ORDER BY 1")).map((x) => x.t)).toEqual(["FLT", "FUE", "JNL", "PAY", "PUR", "REC", "SAL", "STK"]);
  });

  it("equals its balances, and they are fewer rows, balanced per company", async () => {
    const c = await check();
    expect(c).toMatchObject({ valid: true, d: 0, problem: null });
    const [l] = await q("SELECT count(*)::int n, sum(debit)::text dr, sum(credit)::text cr FROM ledger_entries"), [b] = await q("SELECT count(*)::int n, sum(debit)::text dr, sum(credit)::text cr, sum(lines)::int lines FROM account_balances");
    expect([b.dr, b.cr, b.lines]).toEqual([l.dr, l.cr, l.n]);
    expect(b.n).toBe(c.n);
    expect(b.n).toBeLessThan(l.n);
    expect((await q("SELECT sum(debit - credit)::text x FROM account_balances GROUP BY entity_id")).map((x) => x.x)).toEqual(["0.00", "0.00"]);
  });
});

describe("every kind of live posting keeps the balances", () => {
  const types = async () => (await q("SELECT DISTINCT journal_type t FROM ledger_entries ORDER BY 1")).map((x) => x.t);
  it("fuel, purchase invoices, journals and reversals", async () => {
    for (const term of ["NORTHWAY-INTERIM", "SUPPLIERS-WEEK"]) expect((await act("/load", "Daniel Ibbotson", { term })).statusCode).toBe(200);
    const b = (await act("", "Leanne Garside", { type: "journals", fileName: "j.csv", content: toCsv(importType("journals")!.headers, [["NGFM-UK", "B-1", "2026-11-20", "Move a cost between accounts", "2410", "", "", "", "", "", "20.00", ""], ["NGFM-UK", "B-1", "2026-11-20", "Move a cost between accounts", "3210", "", "", "", "", "", "", "20.00"]]) })).json();
    await act(`/${b.id}/approve`, "Helen Ackroyd");
    expect((await act("/load", "Daniel Ibbotson", { term: b.reference })).statusCode).toBe(200);
    const p = (await q("SELECT id FROM import_batches WHERE load_reference = 'SUPPLIERS-WEEK'"))[0].id;
    const r = (await act(`/${p}/reverse`, "Maya Thornton", { documents: ["NGP-000001"], reason: "Charged to the wrong company" })).json();
    await act(`/${r.id}/approve`, "Helen Ackroyd");
    expect((await act("/load", "Daniel Ibbotson", { term: r.reference })).statusCode).toBe(200);
    expect(await types()).toEqual(["FLT", "FUE", "JNL", "PAY", "PUR", "REC", "SAL", "STK"]);
    // The reversal cancels within its own type.
    const [x] = await q("SELECT sum(l.debit - l.credit)::text n, count(DISTINCT l.journal_type)::int t FROM ledger_entries l JOIN document_reversals d ON l.entry_group IN (d.original_group, d.entry_group) WHERE l.seg2 = '3110'");
    expect(x).toEqual({ n: "0.00", t: 1 });
    expect(await check()).toMatchObject({ valid: true });
  });
});

describe("the rules on types", () => {
  const attempt = async (fn: (c: import("pg").PoolClient) => Promise<unknown>) => {
    const c = await db.app.connect();
    try { await c.query("BEGIN"); await fn(c); await c.query("SET CONSTRAINTS ALL IMMEDIATE"); return "ok"; } catch (e) { return (e as Error).message; } finally { await c.query("ROLLBACK"); c.release(); }
  };
  it("a new line needs a real type, a posting has one, and a reversal takes the original's", async () => {
    expect(await attempt((c) => pair(c))).toBe("ok");
    expect(await attempt((c) => pair(c, { type: null }))).toMatch(/needs a journal type/);
    expect(await attempt((c) => pair(c, { type: "UNK" }))).toMatch(/ledger_entries_typed/);
    expect(await attempt((c) => pair(c, { type: "ABC" }))).toMatch(/foreign key/);
    expect(await attempt((c) => pair(c, { types: ["JNL", "SAL"] }))).toMatch(/one journal type/);
    const [orig] = await q("SELECT entry_group g FROM journals LIMIT 1");
    expect(await attempt((c) => pair(c, { reverses: orig.g, type: null, amount: 20 }))).toBe("ok");
    expect(await attempt((c) => pair(c, { reverses: orig.g, type: "SAL", amount: 20 }))).toMatch(/takes the journal type/);
  });

  it("types cannot be changed afterwards", async () => {
    await expect(db.owner.query("UPDATE fm.ledger_entries SET journal_type = 'SAL' WHERE journal_type = 'JNL'")).rejects.toThrow(/append-only|not allowed|reject/i);
    await expect(db.owner.query("UPDATE fm.journal_types SET name = 'x'")).rejects.toThrow(/append-only|not allowed|reject/i);
  });
});

describe("nobody writes balances", () => {
  it("not the app, not the owner, and only the owner may rebuild", async () => {
    for (const sql of ["UPDATE fm.account_balances SET debit = debit + 1", "DELETE FROM fm.account_balances", "TRUNCATE fm.account_balances"]) {
      await expect(db.app.query(sql), sql).rejects.toThrow(/permission denied/);
      await expect(db.owner.query(sql), sql).rejects.toThrow(/cannot be written directly/);
    }
    await expect(db.app.query("SELECT fm.rebuild_balances()")).rejects.toThrow(/permission denied/);
    await expect(db.read.query("SELECT fm.rebuild_balances()")).rejects.toThrow(/permission denied|read-only/);
    const before = await q("SELECT md5(string_agg(b::text, ',' ORDER BY b::text)) h FROM account_balances b");
    expect((await q("SELECT fm.rebuild_balances() n"))[0].n).toBe((await check()).n);
    expect(await q("SELECT md5(string_agg(b::text, ',' ORDER BY b::text)) h FROM account_balances b")).toEqual(before); // the same, row for row
  });

  it("the door closes again after a posting, in the same transaction", async () => {
    const c = await db.owner.connect();
    try {
      await c.query("BEGIN");
      await pair(c);
      await expect(c.query("DELETE FROM fm.account_balances")).rejects.toThrow(/cannot be written directly/);
    } finally { await c.query("ROLLBACK"); c.release(); }
  });

  it("a posting that is undone leaves no balance", async () => {
    const n = (await check()).n;
    const c = await db.app.connect();
    try { await c.query("BEGIN"); await pair(c, { at: "2025-01-15T12:00:00Z" }); await c.query("ROLLBACK"); } finally { c.release(); }
    expect(await check()).toMatchObject({ valid: true, n });
  });
});

describe("at the same moment, and at midnight", () => {
  it("twenty postings at once, to the same balance, all count", async () => {
    const at = "2026-02-10T12:00:00Z";
    const one = async () => {
      const c = await db.owner.connect();
      try { await c.query("BEGIN"); await pair(c, { amount: 1.01, at }); await c.query("COMMIT"); } finally { c.release(); }
    };
    await Promise.all(Array.from({ length: 20 }, one));
    const [b] = await q("SELECT debit::text d, lines FROM account_balances WHERE month = '2026-02-01' AND seg2 = '2410' AND journal_type = 'JNL' AND entity_id = $1", [UK]);
    expect(b).toEqual({ d: "20.20", lines: 20 });
    expect(await check()).toMatchObject({ valid: true });
  });

  it("the month is London's, summer time included", async () => {
    const c = await db.owner.connect();
    try { await c.query("BEGIN"); await pair(c, { at: "2026-06-30T23:30:00Z", amount: 3 }); await c.query("COMMIT"); } finally { c.release(); } // 00:30 on 1 July in London
    expect((await q("SELECT to_char(month, 'YYYY-MM') m FROM account_balances WHERE seg2 = '2410' AND journal_type = 'JNL' AND debit = 3")).map((x) => x.m)).toEqual(["2026-07"]);
  });
});

describe("a change made directly in the ledger", () => {
  it("is caught by the hash chain and, separately, by the balances; and both clear when it is restored", async () => {
    expect((await get("/api/audit/verify")).json()).toMatchObject({ valid: true, balances: { valid: true } });
    expect((await server.inject({ method: "POST", url: "/api/demo/tamper", headers: H })).statusCode).toBe(200);
    const v = (await get("/api/audit/verify")).json();
    expect(v.valid).toBe(false);
    expect(v.chains.find((c: { table: string }) => c.table === "ledger_entries").valid).toBe(false);
    expect(v.balances).toMatchObject({ valid: false, differences: 1 });
    expect(v.balances.problem).toMatch(/NFM(UK|IE)\.51[12]0.*the ledger says.*the balance says/);
    expect((await get("/api/integrity")).json().balances.valid).toBe(false);
    expect((await server.inject({ method: "POST", url: "/api/demo/restore", headers: H })).statusCode).toBe(200);
    expect((await get("/api/audit/verify")).json()).toMatchObject({ valid: true, balances: { valid: true } });
  });

  it("a row removed, or a balance altered behind the trigger, is caught too", async () => {
    const c = await db.owner.connect();
    try {
      await c.query("BEGIN");
      await c.query("ALTER TABLE fm.account_balances DISABLE TRIGGER balances_guard");
      await c.query("UPDATE fm.account_balances SET credit = credit + 1 WHERE ctid = (SELECT ctid FROM fm.account_balances LIMIT 1)");
      expect((await c.query("SELECT valid, differences::int d FROM fm.verify_balances()")).rows[0]).toEqual({ valid: false, d: 1 });
      await c.query("ROLLBACK; BEGIN");
      await c.query("ALTER TABLE fm.ledger_entries DISABLE TRIGGER USER");
      await c.query("DELETE FROM fm.ledger_entries WHERE seq = (SELECT max(seq) FROM fm.ledger_entries)");
      expect((await c.query("SELECT valid FROM fm.verify_balances()")).rows[0].valid).toBe(false);
    } finally { await c.query("ROLLBACK"); c.release(); }
  });
});

describe("rows from before types", () => {
  it("verify with their old fingerprint, get their type from their wording, and balance", async () => {
    const c = await db.owner.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL timezone = 'UTC'");
      await c.query("ALTER TABLE fm.ledger_entries DISABLE TRIGGER USER");
      for (const [reason, acc, dr, cr] of [["Payment received for INV-100001 (BACS)", "2510", 25, 0], ["Payment received for INV-100001 (BACS)", "3210", 0, 25]] as const) {
        const key = `old:${acc}`;
        await c.query(`INSERT INTO fm.ledger_entries (entry_group, seg1, seg2, debit, credit, reason, posted_at, user_id, device_id, idempotency_key, entity_id, hash_version, seq, prev_hash, hash)
          SELECT '00000000-0000-4000-8000-00000000beef', 'NFMUK', $1, $2, $3, $4, now(), $5, 'old-device', $6, $7, 3, last_seq + 1, last_hash, '' FROM fm.chain_heads WHERE table_name = 'ledger_entries'`, [acc, dr, cr, reason, people["Gareth Milburn"], key, UK]);
        await c.query("UPDATE fm.ledger_entries t SET hash = encode(sha256(convert_to((to_jsonb(t) - 'hash' - 'journal_type')::text, 'UTF8')), 'hex') WHERE idempotency_key = $1", [key]); // exactly what version 3 hashed
        await c.query("UPDATE fm.chain_heads h SET last_seq = l.seq, last_hash = l.hash FROM fm.ledger_entries l WHERE h.table_name = 'ledger_entries' AND l.idempotency_key = $1", [key]);
      }
      expect((await c.query("SELECT valid FROM fm.verify_chain('ledger_entries')")).rows[0].valid).toBe(true);
      expect((await c.query("SELECT DISTINCT journal_type t FROM fm.ledger_lines WHERE idempotency_key LIKE 'old:%'")).rows).toEqual([{ t: "REC" }]);
      await c.query("SELECT fm.rebuild_balances()");
      expect((await c.query("SELECT valid FROM fm.verify_balances()")).rows[0].valid).toBe(true);
      await expect(c.query("UPDATE fm.ledger_entries SET journal_type = 'REC' WHERE idempotency_key = 'old:2510'")).rejects.toThrow(/ledger_entries_typed/);
    } finally { await c.query("ROLLBACK"); c.release(); }
  });

  it("know the wording of every kind of posting", async () => {
    const t = async (r: string) => (await q("SELECT fm.old_journal_type($1) t", [r]))[0].t;
    const want: [string, string][] = [["Invoice INV-100394 approved", "SAL"], ["Reversal: approval of INV-100394 withdrawn (wrong)", "SAL"], ["Payment received for INV-1 (BACS)", "REC"], ["Purchase invoice NGP-000001: x", "PUR"], ["Reversal of NGP-000001: x", "PUR"],
      ["Journal JNL-000001: x", "JNL"], ["Reversal of JNL-000001: x", "JNL"], ["Fuel card statement IMP-000001 (x)", "FUE"], ["Reversal of IMP-000001: x", "FUE"], ["Northway Fuel Services paid: statement IMP-000001", "PAY"], ["Supplier payment: parts purchased 2026-10", "PAY"],
      ["Fleet suppliers paid: work in 2026-10", "PAY"], ["Fleet repairs and servicing 2026-10: 3 work orders", "FLT"], ["WO-000012 New tyre, van YK73 NGF", "FLT"], ["Materials used on job", "STK"], ["Trade counter collection, van YK73 NGF", "STK"], ["Something else", "UNK"]];
    for (const [r, w] of want) expect([r, await t(r)]).toEqual([r, w]);
  });
});

describe("the balances page", () => {
  it("is for people with ledger.read for every record, at their own company", async () => {
    for (const who of ["Sam Patel", "Maya Thornton", "Fiona Ashworth", "Oliver Pemberton", "Daniel Ibbotson"]) expect((await balances(who)).statusCode, who).toBe(403);
    for (const who of ["Imran Sadiq", "Leanne Garside", "Helen Ackroyd", "Owen Bradshaw"]) expect((await balances(who)).statusCode, who).toBe(200);
    expect((await balances("Imran Sadiq", { entity: "NGFM-IE" })).statusCode).toBe(403);
    expect((await balances("Declan Moran")).json().company).toMatchObject({ code: "NGFM-IE", currency: "EUR" });
    expect((await balances("Owen Bradshaw", { entity: "NGFM-IE" })).json().company.currency).toBe("EUR");
    const people2 = (await get("/api/balances/setup")).json().people.map((p: { name: string }) => p.name);
    expect(people2).toContain("Imran Sadiq");
    expect(people2).not.toContain("Oliver Pemberton");
  });

  it("agrees with the auditor's trial balance, month by month and by segment", async () => {
    const all = (await balances("Owen Bradshaw", { entity: "NGFM-UK", from: "2025-01", to: "2027-01" })).json();
    const tb = (await get("/api/audit/overview?entity=NGFM-UK&asAt=2027-01-31")).json().trialBalance as { code: string; balance: number }[];
    expect(all.accounts.map((a: { account: string; closing: number }) => [a.account, a.closing])).toEqual(tb.map((t) => [t.code, t.balance]));
    expect(all.check.valid).toBe(true);
    const fuel = (await balances("Owen Bradshaw", { entity: "NGFM-UK", from: "2026-08", to: "2026-10", account: "6410", by: "4" })).json();
    const acc = fuel.accounts.find((a: { account: string }) => a.account === "6410");
    expect(fuel.months.at(-1).closing).toBeCloseTo(acc.closing, 2);
    expect(acc.opening + acc.debit - acc.credit).toBeCloseTo(acc.closing, 2);
    expect(fuel.parts.reduce((s: number, p: { closing: number }) => s + p.closing, 0)).toBeCloseTo(acc.closing, 2);
    const pay = (await balances("Owen Bradshaw", { entity: "NGFM-UK", from: "2025-01", to: "2027-01", type: "PAY" })).json();
    expect(pay.accounts.reduce((s: number, a: { closing: number }) => s + Math.round(a.closing * 100), 0)).toBe(0);
  });

  it("drills to exactly the ledger lines behind a figure", async () => {
    const base = { actingUserId: people["Owen Bradshaw"]!, entity: "NGFM-UK", from: "2026-08", to: "2026-10", account: "6410", by: "4" };
    const d = (await balances("Owen Bradshaw", base)).json();
    const part = d.parts[0], month = d.months[0];
    const byPart = (await get(`/api/balances/lines?${new URLSearchParams({ ...base, value: part.value })}`)).json();
    expect([byPart.total, byPart.debit, byPart.credit]).toEqual([part.lines, part.debit, part.credit]);
    const byMonth = (await get(`/api/balances/lines?${new URLSearchParams({ ...base, by: "", month: month.month })}`)).json();
    expect([byMonth.total, byMonth.debit]).toEqual([month.lines, month.debit]);
    expect((await get(`/api/balances/lines?${new URLSearchParams({ ...base, actingUserId: people["Sam Patel"]! })}`)).statusCode).toBe(403);
    expect((await balances("Owen Bradshaw", { from: "2026-10", to: "2026-08" })).statusCode).toBe(422);
  });

  it("exports, each company in its own currency", async () => {
    const x = (await server.inject({ method: "POST", url: "/api/exports", headers: H, payload: { actingUserId: people["Owen Bradshaw"], type: "balances", purpose: "Year-end audit work" } })).json();
    const f = (await server.inject({ method: "POST", url: `/api/exports/${x.id}/download`, headers: H, payload: { actingUserId: people["Owen Bradshaw"] } })).json();
    const rows = parseCsv(f.content).rows;
    expect(rows).toHaveLength((await check()).n);
    expect(new Set(rows.map((r) => `${r.company} ${r.currency}`))).toEqual(new Set(["NGFM-UK GBP", "NGFM-IE EUR"]));
    void IE;
  });
});
