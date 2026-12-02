// Left and right segment rules (Prompt 20c): the five seeded rules, kept by every line already posted; the database
// refusing a posting that breaks a live rule, with the rule's number; headings on either side; allow and deny; the
// built-in check that a contract or job belongs to the customer; reversals exempt; retiring a rule; rules never edited,
// numbered by the database with no gaps, each in the sealed segment log; who may change them; and a Data IO file of
// rules staged, approved by someone else and loaded. Leaving the seed step out changes no other data.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { importType, toCsv } from "../server/src/dataio/types.js";
import { generate } from "../server/src/seed/generate.js";
import { SEED_RULES } from "../server/src/seed/segment-rules.js";
import { dayFromIso } from "../server/src/seed/util.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const id: Record<string, string> = {};

beforeAll(async () => {
  db = await freshDatabase("northgate_test_segment_rules", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  for (const u of (await db.owner.query("SELECT id, display_name FROM fm.users")).rows) id[u.display_name] = u.id;
}, 300_000);
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const H = { "x-device-id": "laptop-steward-01" };
const post = (url: string, who: string, payload: Record<string, unknown> = {}) => server.inject({ method: "POST", url, headers: { ...H, "x-acting-user": id[who]! }, payload });
const get = async (url: string) => (await server.inject({ method: "GET", url, headers: H })).json();
const problem = async (code: string) => (await get(`/api/segments/check?code=${encodeURIComponent(code)}`)).problem as string | null;
const PAUL = "Paul Ormerod";
interface Rule { number: string; leftSlot: number; left: { code: string }; mode: string; values: { code: string }[]; breaks: number | null; retired: unknown }
const rules = async () => (await get("/api/segments/rules")).rules as Rule[];
/** An existing ledger line's dotted code, with some segments swapped. */
const codeOf = (l: Record<string, string | null>, swap: Record<number, string> = {}) =>
  [l.company, l.account, l.seg3, l.seg4, l.seg5, l.seg6, l.seg7, l.seg8].map((v, i) => swap[i + 1] ?? v ?? "").join(".");

describe("the seeded rules", () => {
  it("are the five the data steward made, each in the sealed log, and every line already posted keeps them", async () => {
    const r = await rules();
    expect(r.map((x) => [x.number, x.leftSlot, x.left.code, x.mode, x.values.map((v) => v.code)])).toEqual(
      SEED_RULES.map((s, i) => [`SR-${String(i + 1).padStart(4, "0")}`, s.leftSlot, s.left, s.mode, [...s.values].sort()]));
    for (const x of r) expect(x.breaks, x.number).toBe(0);
    const log = await q("SELECT code, user_id FROM segment_events WHERE event_type = 'rule_added' ORDER BY seq");
    expect(log.map((e) => e.code)).toEqual(r.map((x) => x.number));
    expect(log.every((e) => e.user_id === id[PAUL])).toBe(true);
    expect((await q("SELECT valid FROM verify_chain('segment_events')"))[0].valid).toBe(true);
    // The built-in check holds for every line too: a contract or job is its own customer's.
    const [c] = await q(`SELECT count(*)::int bad FROM ledger_lines l JOIN seg6_values v6 ON v6.code = l.seg6 AND v6.sub_type = 'C'
      JOIN seg7_values j ON j.code = l.seg7 LEFT JOIN seg7_values k ON k.code = j.parent_code JOIN contracts ct ON ct.id = coalesce(j.contract_id, k.contract_id)
      JOIN customers cu ON cu.id = ct.customer_id WHERE cu.organisation_id <> v6.organisation_id`);
    expect(c.bad).toBe(0);
  });

  it("refuse a code that breaks one, naming the rule; allow under a heading; deny a value", async () => {
    const [ie] = await q("SELECT * FROM ledger_lines WHERE seg3 = '1130' AND seg4 = 'DU01' LIMIT 1");
    expect(await problem(codeOf(ie))).toBeNull(); // DU01 is under the heading IE00
    expect(await problem(codeOf(ie, { 4: "LE01" }))).toMatch(/^Rule SR-0005: cost centre 1130 Engineering Ireland takes a location under IE00 Ireland, not LE01/);
    expect(await problem("NFMUK.2520......")).toMatch(/^Rule SR-0001: company NFMUK Northgate FM Ltd does not take natural account 2520/);
    expect(await problem("NFMUK.2510......")).toBeNull();
    expect(await problem("NFMIE.2510......")).toMatch(/^Rule SR-0002/);
  });

  it("refuse, in the database, a ledger posting that breaks one", async () => {
    const g = randomUUID(), c = await db.app.connect();
    try {
      await c.query("BEGIN");
      const ins = (seg2: string, seg3: string | null, seg4: string | null, debit: number, credit: number) => c.query(
        `INSERT INTO fm.ledger_entries (entry_group, seg2, seg3, seg4, debit, credit, reason, posted_at, user_id, device_id, idempotency_key, entity_id, journal_type)
         VALUES ($1, $2, $3, $4, $5, $6, 'Rent journal', now(), $7, 'laptop-test-01', $8, (SELECT id FROM fm.legal_entities WHERE code = 'NGFM-IE'), 'JNL')`,
        [g, seg2, seg3, seg4, debit, credit, id["Declan Moran"], randomUUID()]);
      await expect(ins("7210", "1130", "LE01", 100, 0)).rejects.toThrow(/Rule SR-0005/);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("include the built-in check that a contract or job belongs to the customer", async () => {
    const [l] = await q("SELECT * FROM ledger_lines WHERE seg6 LIKE 'C%' AND seg7 LIKE 'J-%' LIMIT 1");
    expect(await problem(codeOf(l))).toBeNull();
    const [other] = await q("SELECT code FROM seg6_values WHERE sub_type = 'C' AND posting AND code <> $1 ORDER BY code LIMIT 1", [l.seg6]);
    expect(await problem(codeOf(l, { 6: other.code }))).toBe(`Contract or job ${l.seg7} belongs to another customer, not ${other.code}`);
  });
});

describe("adding and retiring", () => {
  it("adds a rule with a heading on the left, numbered next, and retiring it stops it applying", async () => {
    const [sc] = await q("SELECT * FROM ledger_lines l JOIN seg4_values v ON v.code = l.seg4 WHERE v.parent_code = 'SCO0' AND l.seg5 = 'MEC' AND l.seg6 IS NOT NULL LIMIT 1");
    const sec = codeOf(sc, { 5: "SEC" });
    const before = await problem(sec);
    const body = { leftSlot: 4, leftCode: "SCO0", mode: "allow", values: ["MEC", "CLN"], reason: "Security is not offered in Scotland" };
    const preview = (await post("/api/segments/rules/preview", PAUL, body)).json();
    expect(preview.ok).toBe(true);
    const r = await post("/api/segments/rules", PAUL, body);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ number: "SR-0006", breaks: preview.breaks });
    expect(await problem(codeOf(sc))).toBeNull();
    expect(await problem(sec)).toMatch(/^Rule SR-0006: location SCO0 Scotland takes a service line under CLN .*, MEC .*, not SEC/);
    expect((await post("/api/segments/rules/SR-0006/retire", PAUL, { reason: "no" })).statusCode).toBe(422);
    expect((await post("/api/segments/rules/SR-0006/retire", PAUL, { reason: "Security now offered in Scotland" })).json()).toEqual({ number: "SR-0006", status: "retired" });
    expect(await problem(sec)).toBe(before);
    expect((await post("/api/segments/rules/SR-0006/retire", PAUL, { reason: "Security now offered in Scotland" })).statusCode).toBe(409);
    const log = await q("SELECT event_type, payload FROM segment_events WHERE code = 'SR-0006' ORDER BY seq");
    expect(log.map((e) => e.event_type)).toEqual(["rule_added", "rule_retired"]);
    expect(log[0].payload).toMatchObject({ left: "SCO0", right_slot: 5, mode: "allow", values: ["MEC", "CLN"], earlier_lines_it_would_refuse: preview.breaks });
  });

  it("counts the earlier lines a rule would refuse, and leaves them as posted", async () => {
    const [n] = await q("SELECT count(*)::int n FROM ledger_lines WHERE seg3 = '1130' AND seg4 IS NOT NULL");
    const p = (await post("/api/segments/rules/preview", PAUL, { leftSlot: 3, leftCode: "1130", mode: "allow", values: ["NTH0"], reason: "Only to count the lines" })).json();
    expect(p).toEqual({ ok: true, problem: null, breaks: n.n });
    expect(n.n).toBeGreaterThan(100);
  });

  it("refuses a rule that is not between neighbours, names nothing, or names a value that doesn't exist", async () => {
    const add = (b: Record<string, unknown>) => post("/api/segments/rules", PAUL, { leftSlot: 3, leftCode: "1110", mode: "allow", values: ["NTH0"], reason: "Test of the checks", ...b });
    expect((await add({ leftSlot: 8 })).json().error).toMatch(/next one/);
    expect((await add({ values: [] })).json().error).toMatch(/at least one value/);
    expect((await add({ leftCode: "9999" })).json().error).toBe("No cost centre has the code 9999");
    expect((await add({ values: ["ZZ01"] })).json().error).toBe("No location has the code ZZ01");
    expect((await add({ mode: "maybe" })).statusCode).toBe(422);
    expect((await add({ reason: "x" })).statusCode).toBe(422);
    // In the database: the right is always the next segment.
    await expect(q(`INSERT INTO segment_rules (rule_no, left_slot, left_code, right_slot, mode, reason, created_by, created_device) VALUES ('SR-0000', 3, '1110', 5, 'allow', 'Skips a segment', $1, 'x')`, [id[PAUL]])).rejects.toThrow(/check/);
    // Nothing was numbered by the refusals: the next rule is SR-0007.
    expect((await q("SELECT max(rule_no) m FROM segment_rules"))[0].m).toBe("SR-0006");
  });

  it("lets only a data steward add or retire a rule", async () => {
    const body = { leftSlot: 3, leftCode: "1110", mode: "allow", values: ["NTH0"], reason: "Not allowed to add" };
    for (const who of ["Sam Patel", "Imran Sadiq", "Gareth Milburn"]) {
      expect((await post("/api/segments/rules", who, body)).statusCode, who).toBe(403);
      expect((await post("/api/segments/rules/SR-0001/retire", who, { reason: "Not allowed to retire" })).statusCode, who).toBe(403);
    }
  });

  it("never edits or deletes a rule, and fixes its values when it is made", async () => {
    await expect(db.app.query("UPDATE fm.segment_rules SET mode = 'deny' WHERE rule_no = 'SR-0003'")).rejects.toThrow(/permission denied/);
    await expect(q("UPDATE segment_rules SET reason = 'Something else entirely' WHERE rule_no = 'SR-0003'")).rejects.toThrow(/only retired/);
    await expect(db.app.query("DELETE FROM fm.segment_rules WHERE rule_no = 'SR-0003'")).rejects.toThrow(/permission denied/);
    await expect(q("DELETE FROM segment_rules WHERE rule_no = 'SR-0003'")).rejects.toThrow(/never deleted/);
    await expect(q("DELETE FROM segment_rule_values")).rejects.toThrow(/append-only/);
    await expect(db.app.query("INSERT INTO fm.segment_rule_values (rule_id, code) SELECT id, 'MID0' FROM fm.segment_rules WHERE rule_no = 'SR-0003'")).rejects.toThrow(/fixed when it was made/);
  });
});

describe("reversals", () => {
  it("keep their original codes, even when a rule made since would refuse them", async () => {
    const [l] = await q(`SELECT entry_group FROM ledger_lines WHERE seg3 = '1120' AND seg4 = 'LO01' AND journal_type = 'JNL' AND invoice_id IS NULL ORDER BY seq DESC LIMIT 1`);
    expect((await post("/api/segments/rules", PAUL, { leftSlot: 3, leftCode: "1120", mode: "deny", values: ["LO01"], reason: "Test: London North moves to another team" })).statusCode).toBe(201);
    const lines = await q("SELECT * FROM ledger_entries WHERE entry_group = $1", [l.entry_group]);
    const g = randomUUID(), c = await db.app.connect();
    try {
      await c.query("BEGIN");
      for (const x of lines) {
        await c.query(
          `INSERT INTO fm.ledger_entries (entry_group, seg2, seg3, seg4, seg5, seg6, seg7, seg8, debit, credit, reason, posted_at, user_id, device_id, idempotency_key, entity_id, journal_type, reverses_group)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'Reversal of a payroll journal', now(), $11, 'laptop-test-01', $12, $13, 'JNL', $14)`,
          [g, x.seg2, x.seg3, x.seg4, x.seg5, x.seg6, x.seg7, x.seg8, x.credit, x.debit, id["Gareth Milburn"], randomUUID(), x.entity_id, l.entry_group]);
      }
      await c.query("COMMIT");
    } finally {
      c.release();
    }
    expect((await q("SELECT count(*)::int n FROM ledger_entries WHERE entry_group = $1", [g]))[0].n).toBe(lines.length);
    const [n] = await q("SELECT rule_no FROM segment_rules WHERE retired_at IS NULL ORDER BY rule_no DESC LIMIT 1");
    expect((await post(`/api/segments/rules/${n.rule_no}/retire`, PAUL, { reason: "End of the reversal test" })).statusCode).toBe(200);
  });
});

describe("Data IO", () => {
  const act = (url: string, who: string, body: Record<string, unknown> = {}) => server.inject({ method: "POST", url: `/api/imports${url}`, headers: H, payload: { actingUserId: id[who], ...body } });

  it("stages a rules file, approved by someone else and loaded, each row traced to its rule", async () => {
    const t = importType("segment_rules")!;
    const csv = await t.sample!(db.app);
    const up = await act("", "Joanne Kettlewell", { type: "segment_rules", fileName: "rules.csv", content: csv, loadReference: "RULES-TEST" });
    expect(up.statusCode).toBe(201);
    const b = up.json();
    const rows = ((await get(`/api/imports/${b.id}?actingUserId=${id["Joanne Kettlewell"]}`)).rows as { rowNo: number; outcome: string; messages: string[] }[]).sort((x, y) => x.rowNo - y.rowNo);
    expect(rows.map((r) => r.outcome === "error")).toEqual([false, false, true, true, true]);
    expect(rows[2]!.messages).toEqual(["No cost centre has the code 9999"]);
    expect(rows[3]!.messages[0]).toMatch(/allow .* or deny/);
    expect(rows[4]!.messages).toEqual(["Missing Reason"]);
    // Nothing was made by staging, and no rule number was used up.
    expect((await q("SELECT count(*)::int n FROM segment_rules"))[0].n).toBe(7);
    expect((await act(`/${b.id}/approve`, "Joanne Kettlewell")).statusCode).toBe(409);
    expect((await act(`/${b.id}/exclude`, "Paul Ormerod", { rows: [3, 4, 5], reason: "Sample rows that fail" })).statusCode).toBe(200);
    expect((await act(`/${b.id}/approve`, "Paul Ormerod")).statusCode).toBe(200);
    expect((await act("/load", "Rebecca Lund", { term: "RULES-TEST" })).json()).toMatchObject({ loaded: 2, already: false });
    const loaded = await q("SELECT row_no, effect, record_type, record_key FROM import_rows WHERE batch_id = $1 AND loaded ORDER BY row_no", [b.id]);
    expect(loaded).toEqual([
      { row_no: 1, effect: "added", record_type: "segment_rule", record_key: "SR-0008" },
      { row_no: 2, effect: "added", record_type: "segment_rule", record_key: "SR-0009" },
    ]);
    const ev = await q("SELECT user_id, payload FROM segment_events WHERE code IN ('SR-0008','SR-0009') ORDER BY seq");
    expect(ev.every((e) => e.user_id === id["Rebecca Lund"] && e.payload.approved_by === "Paul Ormerod" && e.payload.batch === b.reference)).toBe(true);
    expect((await q("SELECT valid FROM verify_chain('segment_events')"))[0].valid).toBe(true);
  });
});

describe("the seed step", () => {
  it("only adds rows: leaving it out gives exactly the same other data", () => {
    const day = dayFromIso("2026-11-25");
    const without = generate(day, 20261124, { skip: ["segment_rules"] }), full = generate(day);
    for (const [t, rows] of Object.entries(without.tables)) {
      const after = (full.tables as Record<string, unknown[]>)[t]!;
      if (t === "segment_rules" || t === "segment_rule_values") continue; // the step's own tables
      if (t === "segment_events") expect(after.slice(0, rows.length), t).toEqual(rows);
      else expect(after, t).toEqual(rows);
    }
    expect(full.tables.segment_rules).toHaveLength(SEED_RULES.length);
    expect(full.facts).toEqual(without.facts);
  }, 120_000);
});
