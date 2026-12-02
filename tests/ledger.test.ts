// The segmented ledger (part 3b): every seeded posting coded and within its account's rules; account totals exactly what
// they were before re-coding; the database filling and refusing codes; approvals and their reversals; rows from before the
// segments still verifying and read through the account map; and the trial balance with its drill-down.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { generate } from "../server/src/seed/generate.js";
import { dayFromIso } from "../server/src/seed/util.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const id: Record<string, string> = {};
let UK = "", IE = "";

beforeAll(async () => {
  db = await freshDatabase("northgate_test_ledger", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, board: { pool: db.board, translator: null } });
  for (const u of (await db.owner.query("SELECT id, display_name FROM fm.users")).rows) id[u.display_name] = u.id;
  for (const e of (await db.owner.query("SELECT id, code FROM fm.legal_entities")).rows) if (e.code === "NGFM-UK") UK = e.id; else IE = e.id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const get = async (url: string) => (await server.inject({ method: "GET", url })).json();
const act = (url: string, name: string, payload: Record<string, unknown> = {}) => server.inject({ method: "POST", url, headers: { "x-device-id": "laptop-ledger-01", "x-acting-user": id[name]! }, payload });
/** One line posted straight to the table as the app, in a transaction that is rolled back: the reason it is refused, or "ok". */
async function tryLine(cols: Record<string, unknown>): Promise<string> {
  const row: Record<string, unknown> = { entry_group: "00000000-0000-4000-8000-00000000abcd", debit: 10, reason: "Direct posting", posted_at: new Date(), user_id: id["Gareth Milburn"], device_id: "laptop-ledger-01", idempotency_key: `direct:${Math.random()}`, entity_id: UK, journal_type: cols.reverses_group ? null : "JNL", ...cols };
  const keys = Object.keys(row);
  const c = await db.app.connect();
  try {
    await c.query("BEGIN");
    await c.query(`INSERT INTO fm.ledger_entries (${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")})`, Object.values(row));
    return "ok";
  } catch (err) {
    return (err as Error).message;
  } finally {
    await c.query("ROLLBACK");
    c.release();
  }
}
const MAP: Record<string, string> = { "1100": "2210", "1200": "2510", "1300": "2110", "1400": "2420", "2100": "3110", "2200": "3310", "4000": "5120", "4010": "5110", "5100": "6210", "5200": "6430", "5300": "6410" };

describe("re-coding the history", () => {
  it("leaves every company's account totals exactly as they were, on three different days", () => {
    for (const day of ["2026-11-25", "2026-11-30", "2027-01-04"]) {
      // Without the books step (23b), which adds its own postings on purpose (books.test.ts).
      const before = generate(dayFromIso(day), 20261124, { skip: ["ledger", "books"] }).tables.ledger_entries, after = generate(dayFromIso(day), 20261124, { skip: ["books"] }).tables.ledger_entries;
      const totals = (rows: Record<string, unknown>[], account: (r: Record<string, unknown>) => string) => {
        const m: Record<string, [number, number]> = {};
        for (const r of rows) {
          const v = (m[`${String(r.entity_id)} ${account(r)}`] ??= [0, 0]);
          v[0] += Math.round(Number(r.debit) * 100);
          v[1] += Math.round(Number(r.credit) * 100);
        }
        return m;
      };
      const was = totals(before, (r) => (r.account_code === "1200" && r.entity_id === IE ? "2520" : MAP[String(r.account_code)]!));
      expect(Object.keys(was)).toHaveLength(22);
      expect(totals(after, (r) => String(r.seg2))).toEqual(was);
    }
  });

  it("codes every row, within its account's rules, and balances every group", async () => {
    const [r] = await q(`SELECT count(*)::int n, count(*) FILTER (WHERE hash_version = 4 AND journal_type IS NOT NULL AND account_code IS NULL)::int coded,
      count(*) FILTER (WHERE fm.segment_problem(ARRAY[seg1,seg2,seg3,seg4,seg5,seg6,seg7,seg8]::text[]) IS NOT NULL)::int broken FROM ledger_entries`);
    expect(r.n).toBeGreaterThan(4000);
    expect([r.coded, r.broken]).toEqual([r.n, 0]);
    expect(await q("SELECT entry_group FROM ledger_entries GROUP BY entry_group HAVING sum(debit) <> sum(credit) OR count(DISTINCT seg1) > 1")).toEqual([]);
    expect((await q("SELECT * FROM fm.verify_chain('ledger_entries')"))[0].valid).toBe(true);
  });

  it("names a supplier on every creditor line, and never pays one more than it is owed", async () => {
    expect(await q("SELECT 1 FROM ledger_entries WHERE seg2 = '3110' AND seg6 !~ '^S'")).toEqual([]);
    expect(await q("SELECT seg1, seg6 FROM ledger_entries WHERE seg2 = '3110' GROUP BY 1, 2 HAVING sum(credit) < sum(debit)")).toEqual([]);
  });

  it("uses each company's own bank, and the depot or site for location", async () => {
    expect(await q("SELECT DISTINCT seg1, seg2 FROM ledger_entries WHERE seg2 IN ('2510','2520') ORDER BY 1")).toEqual([{ seg1: "NFMIE", seg2: "2520" }, { seg1: "NFMUK", seg2: "2510" }]);
    expect(await q("SELECT name, location_code FROM sites WHERE name IN ('Riverside Medical Centre','Glenvarra Primary Care Centre Tallaght') ORDER BY 1")).toEqual([
      { name: "Glenvarra Primary Care Centre Tallaght", location_code: "DU01" }, { name: "Riverside Medical Centre", location_code: "LE01" }]);
    expect(await q("SELECT DISTINCT seg3 FROM ledger_entries WHERE seg1 = 'NFMIE' AND seg2 IN ('5110','5120','6210')")).toEqual([{ seg3: "1130" }]);
  });
});

describe("posting", () => {
  it("is refused by the database when it breaks the account's rules", async () => {
    expect(await tryLine({ seg2: "2510" })).toBe("ok");
    expect(await tryLine({ account_code: "1200" })).toMatch(/four-digit account codes are closed/);
    expect(await tryLine({})).toMatch(/needs a natural account/);
    expect(await tryLine({ seg2: "2500" })).toMatch(/summary value/);
    expect(await tryLine({ seg2: "3110" })).toMatch(/needs a supplier/);
    expect(await tryLine({ seg2: "3110", seg6: "C00000001" })).toMatch(/takes a supplier/);
    expect(await tryLine({ seg2: "2110" })).toMatch(/needs a location/);
    expect(await tryLine({ seg2: "2510", seg3: "2100" })).toMatch(/does not use cost centre/);
    expect(await tryLine({ seg2: "2510", seg1: "NFMIE" })).toMatch(/own company/);
    expect(await tryLine({ seg2: "6430", seg3: "2400", seg4: "XX99" })).toMatch(/does not exist/);
  });

  it("fills what the job already says", async () => {
    const [job] = await q("SELECT j.id, v.code, c.code AS customer, s.location_code FROM jobs j JOIN seg7_values v ON v.job_id = j.id JOIN sites s ON s.id = j.site_id JOIN customers k ON k.id = s.customer_id JOIN seg6_values c ON c.organisation_id = k.organisation_id AND c.sub_type = 'C' JOIN legal_entities e ON e.id = k.entity_id WHERE e.code = 'NGFM-UK' AND j.job_type = 'reactive' LIMIT 1");
    const c = await db.app.connect();
    try {
      await c.query("BEGIN");
      const r = await c.query("INSERT INTO fm.ledger_entries (entry_group, seg2, credit, job_id, reason, posted_at, user_id, device_id, idempotency_key, journal_type) VALUES (gen_random_uuid(), '5120', 10, $1, 'Direct posting', now(), $2, 'laptop-ledger-01', 'direct:fill', 'SAL') RETURNING seg1, seg3, seg4, seg5, seg6, seg7, seg8", [job.id, id["Gareth Milburn"]]);
      expect(r.rows[0]).toEqual({ seg1: "NFMUK", seg3: "1110", seg4: job.location_code, seg5: "MEC", seg6: job.customer, seg7: job.code, seg8: null });
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});

describe("approving and withdrawing an invoice", () => {
  let inv = "";
  const net = async () => q("SELECT code, sum(debit - credit)::numeric AS bal FROM ledger_lines WHERE invoice_id = $1 GROUP BY code HAVING sum(debit - credit) <> 0 ORDER BY code", [inv]);
  it("posts debtors, income and VAT with their segments, and codes the invoice's lines the same way", async () => {
    const [d] = await q(`SELECT i.id FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.status = 'draft' AND c.client_manager_id = $1 AND i.net_total < 4900
      AND NOT EXISTS (SELECT 1 FROM invoice_lines l JOIN jobs j ON j.id = l.job_id WHERE l.invoice_id = i.id AND j.scheduled_by = $1) LIMIT 1`, [id["Hannah Lowther"]]);
    inv = d.id;
    const r = await act(`/api/manager/invoices/${inv}/approve`, "Hannah Lowther");
    expect(r.statusCode).toBe(200);
    const lines = await q("SELECT account, code FROM ledger_lines WHERE invoice_id = $1 ORDER BY seq", [inv]);
    expect(lines[0].account).toBe("2210");
    expect(lines[0].code).toMatch(/^NFMUK\.2210\.\.\.\.C\d{8}\.J-\d{9}\.$/);
    expect(lines[1].code).toMatch(/^NFMUK\.51[12]0\.1110\.[A-Z]{2}01\.MEC\.C\d{8}\.J-\d{9}\.$/);
    expect(lines[2].code).toBe("NFMUK.3310......");
    expect(await q("SELECT DISTINCT fm.account_code(seg1,seg2,seg3,seg4,seg5,seg6,seg7,seg8) c FROM invoice_lines WHERE invoice_id = $1", [inv])).toEqual([{ c: lines[1].code }]);
  });

  it("reverses with the original segments, even after one of them has been retired", async () => {
    expect((await act("/api/segments/5/values/MEC/retire", "Paul Ormerod", { reason: "Trying the rule on reversals" })).statusCode).toBe(200);
    const r = await act(`/api/manager/invoices/${inv}/withdraw`, "Hannah Lowther", { reason: "Wrong purchase order" });
    expect(r.statusCode).toBe(200);
    expect(await net()).toEqual([]);
    const [g] = await q("SELECT count(*)::int n, count(DISTINCT reverses_group)::int groups FROM ledger_entries WHERE invoice_id = $1 AND reverses_group IS NOT NULL", [inv]);
    expect(g).toEqual({ n: 3, groups: 1 });
    // A new posting may not use the retired value.
    const [job] = await q("SELECT job_id FROM invoice_lines WHERE invoice_id = $1 LIMIT 1", [inv]);
    expect(await tryLine({ seg2: "5120", job_id: job.job_id, entity_id: UK })).toMatch(/MEC is retired/);
  });

  it("refuses a reversal that does not match what it reverses", async () => {
    const [l] = await q("SELECT entry_group, seg2, seg6 FROM ledger_entries WHERE invoice_id = $1 AND seg2 = '2210' ORDER BY seq LIMIT 1", [inv]);
    expect(await tryLine({ seg2: "2210", seg6: "C00000002", invoice_id: inv, reverses_group: l.entry_group })).toMatch(/must carry the segments/);
    expect(await tryLine({ seg2: "2510", invoice_id: inv, reverses_group: l.entry_group })).toMatch(/must carry the segments/);
  });
});

describe("rows from before the segments", () => {
  it("still verify, are read through the account map, and cannot be added by the app", async () => {
    const c = await db.owner.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL timezone = 'UTC'");
      await c.query("ALTER TABLE fm.ledger_entries DISABLE TRIGGER USER");
      // Two rows as migration 012 would have written them: old accounts, version 2, hashed without the new columns.
      for (const [account, debit, credit] of [["2100", 25, 0], ["1200", 0, 25]] as const) {
        await c.query(`INSERT INTO fm.ledger_entries (entry_group, account_code, debit, credit, reason, posted_at, user_id, device_id, idempotency_key, entity_id, hash_version, seq, prev_hash, hash)
          SELECT '00000000-0000-4000-8000-00000000beef', $1, $2, $3, 'An old posting', now(), $4, 'old-device', $5, $6, 2, last_seq + 1, last_hash, '' FROM fm.chain_heads WHERE table_name = 'ledger_entries'`,
          [account, debit, credit, id["Declan Moran"], `old:${account}`, IE]);
        await c.query("UPDATE fm.ledger_entries t SET hash = encode(sha256(convert_to(fm.hash_input(to_jsonb(t))::text, 'UTF8')), 'hex') WHERE idempotency_key = $1", [`old:${account}`]);
        await c.query("UPDATE fm.chain_heads h SET last_seq = l.seq, last_hash = l.hash FROM fm.ledger_entries l WHERE h.table_name = 'ledger_entries' AND l.idempotency_key = $1", [`old:${account}`]);
      }
      expect((await c.query("SELECT valid, rows_checked FROM fm.verify_chain('ledger_entries')")).rows[0].valid).toBe(true);
      expect((await c.query("SELECT account, account_name, code FROM fm.ledger_lines WHERE reason = 'An old posting' ORDER BY seq")).rows).toEqual([
        { account: "3110", account_name: "Trade creditors control", code: "NFMIE.3110......" }, { account: "2520", account_name: "Bank current account EUR", code: "NFMIE.2520......" }]);
      // Giving an old row segments afterwards breaks the table's own rule.
      await expect(c.query("UPDATE fm.ledger_entries SET seg2 = '3110' WHERE idempotency_key = 'old:2100'")).rejects.toThrow(/ledger_entries_coded/);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});

describe("the trial balance", () => {
  for (const entity of ["NGFM-UK", "NGFM-IE", ""]) {
    it(`balances by natural account and drills down to the same figure (${entity || "group"})`, async () => {
      const d = await get(`/api/audit/overview${entity ? `?entity=${entity}` : ""}`);
      expect(d.totals.debit).toBe(d.totals.credit);
      const income = d.trialBalance.find((a: { code: string }) => a.code === "5120");
      for (const seg of [3, 4, 5, 6, 7]) {
        const x = await get(`/api/audit/drill?account=5120&seg=${seg}${entity ? `&entity=${entity}` : ""}`);
        expect(x.rows.length).toBeGreaterThan(0);
        expect(x.rows.every((r: { value: string | null; name: string | null }) => r.value && r.name)).toBe(true);
        // Rounded row by row, so the group's converted figure can be a few pence out.
        expect(Math.abs(x.rows.reduce((s: number, r: { balance: number }) => s + r.balance, 0) - income.balance)).toBeLessThan(entity ? 0.005 : 0.01 * x.rows.length);
      }
    });
  }

  it("filters the ledger by a segment and shows each line's code", async () => {
    const x = await get("/api/audit/drill?account=3110&seg=6&entity=NGFM-UK");
    const l = await get(`/api/audit/ledger?entity=NGFM-UK&account=3110&seg=6&value=${x.rows[0].value}&limit=500`);
    expect(l.total).toBe(x.rows[0].entries);
    expect(l.rows.every((r: { code: string }) => r.code === `NFMUK.3110....${x.rows[0].value}..` || r.code.startsWith(`NFMUK.3110....${x.rows[0].value}.J-`))).toBe(true);
    expect((await server.inject({ method: "GET", url: "/api/audit/drill?account=3110&seg=9" })).statusCode).toBe(400);
  });

  it("gives the Board the same revenue as the ledger", async () => {
    const [a] = await q("SELECT sum(credit - debit)::numeric r FROM ledger_lines WHERE account_type = 'income' AND company = 'NFMUK'");
    const b = (await db.board.query("SELECT sum(total_revenue)::numeric r FROM board.revenue_by_month WHERE entity_code = 'NGFM-UK'")).rows[0];
    expect(b.r).toBe(a.r);
  });
});
