// Slice 8: two companies, two currencies. Northgate FM Ltd (UK, GBP) and Northgate FM Ireland Ltd (Dublin, EUR):
// separate books that each balance, each company's VAT rate, approval limit and invoice numbers, approvers kept to
// their own company, the database refusing records that mix companies, and group figures converted to pounds.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { nextInvoiceNumber } from "../server/src/billing/build.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
let users: Record<string, string>;
let entity: Record<string, string>;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_entities", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, board: { pool: db.board, translator: null } });
  users = Object.fromEntries((await db.owner.query("SELECT display_name, id FROM users WHERE role <> 'engineer' OR display_name IN ('Sam Patel', 'Orla Keane')")).rows.map((u) => [u.display_name, u.id]));
  entity = Object.fromEntries((await db.owner.query("SELECT code, id FROM legal_entities")).rows.map((e) => [e.code, e.id]));
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const as = (name: string) => ({ "x-device-id": "laptop-test-01", "x-acting-user": users[name] as string });

describe("seeded companies", () => {
  it("keeps separate books that each balance, with every posting in one company", async () => {
    const rows = await q(`SELECT e.code, count(*)::int n, sum(l.debit - l.credit)::text bal FROM ledger_entries l JOIN legal_entities e ON e.id = l.entity_id GROUP BY 1 ORDER BY 1`);
    expect(rows.map((r) => r.code)).toEqual(["NGFM-IE", "NGFM-UK"]);
    for (const r of rows) expect(Number(r.bal)).toBe(0);
    const [mixed] = await q("SELECT count(*)::int n FROM (SELECT entry_group FROM ledger_entries GROUP BY 1 HAVING count(DISTINCT entity_id) > 1) g");
    expect(mixed.n).toBe(0);
  });

  it("bills each company's customers in its currency, at its VAT rate, with its own invoice numbers", async () => {
    const rows = await q(`SELECT e.code, i.currency, min(i.vat_rate)::text lo, max(i.vat_rate)::text hi, min(i.invoice_number) first, max(i.invoice_number) last
                            FROM invoices i JOIN legal_entities e ON e.id = i.entity_id GROUP BY 1, 2 ORDER BY 1`);
    expect(rows).toMatchObject([
      { code: "NGFM-IE", currency: "EUR", lo: "0.1350", hi: "0.1350" },
      { code: "NGFM-UK", currency: "GBP", lo: "0.2000", hi: "0.2000" },
    ]);
    expect(rows[0].first >= "INV-500001").toBe(true);
    expect(rows[1].last < "INV-500000").toBe(true);
  });

  it("has Irish sites with Eircodes and an Irish invoice waiting for a second approval over EUR 5,750", async () => {
    // The job customers' sites; the contract-only customers' (23b) are checked in books.test.ts.
    const sites = await q("SELECT l.postcode FROM sites s JOIN site_address_lookup l ON l.uprn = s.uprn WHERE l.country_code = 'IE' AND NOT EXISTS (SELECT 1 FROM contracts k WHERE k.customer_id = s.customer_id AND k.monthly_fee > 0) ORDER BY 1");
    expect((await q("SELECT count(*)::int n FROM site_address_lookup l JOIN sites s ON s.uprn = l.uprn WHERE l.country_code = 'IE' AND l.postcode !~ '^[A-Z][0-9][0-9W] [A-Z0-9]{4}$'"))[0].n).toBe(0);
    expect(sites.map((s) => s.postcode)).toEqual(["D15 W8P4", "D24 K7X2", "K67 T2R9", "W91 KX36"]);
    const [inv] = await q(`SELECT i.net_total::numeric n, u.display_name first FROM invoices i JOIN users u ON u.id = i.approved_by
                             WHERE i.status = 'pending_second_approval' AND i.currency = 'EUR'`);
    expect(Number(inv.n)).toBeGreaterThan(5750);
    expect(inv.first).toBe("Niamh Cassidy"); // the client manager's first approval; it waits for Declan (Finance director)
  });

  it("has a daily EUR to GBP rate for the whole history", async () => {
    const [r] = await q(`SELECT count(*)::int n, min(rate)::numeric lo, max(rate)::numeric hi,
                                (SELECT count(*)::int FROM ledger_entries l WHERE NOT EXISTS (SELECT 1 FROM fx_rates x WHERE x.rate_date = (l.posted_at AT TIME ZONE 'Europe/London')::date)) AS missing
                           FROM fx_rates`);
    expect(r.n).toBeGreaterThan(390);
    expect(Number(r.lo)).toBeGreaterThan(0.8);
    expect(Number(r.hi)).toBeLessThan(0.9);
    expect(r.missing).toBe(0);
  });

  it("keeps the ledger hash chain valid with the company on every row", async () => {
    const [v] = await q("SELECT * FROM verify_chain('ledger_entries')");
    expect(v.valid).toBe(true);
    const [r] = await q("SELECT count(*) FILTER (WHERE hash_version = 4)::int v2, count(*)::int n FROM ledger_entries");
    expect(r.v2).toBe(r.n);
  });
});

describe("database rules across companies", () => {
  it("refuses an invoice in a different currency from its contract", async () => {
    await expect(db.app.query(`
      INSERT INTO invoices (invoice_number, customer_id, site_id, contract_id, status, net_total, vat_total, gross_total, created_at, entity_id, currency)
      SELECT 'INV-499999', c.customer_id, s.id, c.id, 'draft', 0, 0, 0, now(), c.entity_id, 'EUR'
        FROM contracts c JOIN sites s ON s.customer_id = c.customer_id WHERE c.currency = 'GBP' LIMIT 1`)).rejects.toThrow();
  });

  it("refuses a ledger posting for a different company from its invoice", async () => {
    const [inv] = await q("SELECT id FROM invoices WHERE currency = 'EUR' LIMIT 1");
    await expect(db.app.query(`
      INSERT INTO ledger_entries (entry_group, seg2, debit, invoice_id, reason, posted_at, user_id, device_id, idempotency_key, entity_id, journal_type)
      VALUES (gen_random_uuid(), '2510', 1, $1, 'test', now(), $2, 'test-device', 'test:' || gen_random_uuid(), $3, 'JNL')`,
      [inv.id, users["Gareth Milburn"], entity["NGFM-UK"]])).rejects.toThrow(/different company/);
  });

  it("refuses a posting group that mixes companies, at commit", async () => {
    const c = await db.app.connect();
    try {
      await c.query("BEGIN");
      const g = (await c.query("SELECT gen_random_uuid() AS g")).rows[0].g;
      const ins = (code: string, debit: number, credit: number) => c.query(
        `INSERT INTO ledger_entries (entry_group, seg2, debit, credit, reason, posted_at, user_id, device_id, idempotency_key, entity_id, journal_type)
         VALUES ($1, $6, $2, $3, 'test', now(), $4, 'test-device', 'test:' || gen_random_uuid(), $5, 'JNL')`,
        // each company's own bank account (rules SR-0001 and SR-0002 refuse the other's)
        [g, debit, credit, users["Gareth Milburn"], entity[code], code === "NGFM-IE" ? "2520" : "2510"]);
      await ins("NGFM-UK", 10, 0);
      await ins("NGFM-IE", 0, 10);
      await expect(c.query("COMMIT")).rejects.toThrow(/mixes companies/);
    } finally {
      await c.query("ROLLBACK").catch(() => undefined);
      c.release();
    }
  });

  it("refuses an approver from another company, even with direct SQL", async () => {
    const [inv] = await q("SELECT id FROM invoices WHERE currency = 'EUR' AND status = 'pending_second_approval'");
    await expect(db.app.query("UPDATE invoices SET status = 'approved', second_approved_by = $2, second_approved_at = now(), issue_date = current_date, due_date = current_date + 30 WHERE id = $1",
      [inv.id, users["Gareth Milburn"]])).rejects.toThrow(/own company/);
  });

  it("numbers each company's invoices separately", async () => {
    const c = await db.app.connect();
    try {
      await c.query("BEGIN");
      const uk = await nextInvoiceNumber(c, entity["NGFM-UK"] as string);
      const ie = await nextInvoiceNumber(c, entity["NGFM-IE"] as string);
      const [maxUk] = (await c.query("SELECT max(invoice_number) m FROM invoices WHERE currency = 'GBP'")).rows;
      expect(uk > maxUk.m && uk < "INV-500000").toBe(true);
      expect(ie > "INV-500001").toBe(true);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});

describe("client managers and finance by company", () => {
  it("shows Niamh her Irish customers in euro, and Gareth only UK customers", async () => {
    const niamh = (await server.inject({ method: "GET", url: "/api/manager/dashboard", headers: as("Niamh Cassidy") })).json();
    expect(niamh.currency).toBe("EUR");
    expect(niamh.limit).toBe(5750);
    expect(niamh.customers.map((c: { name: string }) => c.name).sort()).toEqual(["Ardmoyle Healthcare Group DAC", "Corrán Logistics Ireland Ltd", "Glenvarra Health Partnership DAC", "Kilbrannon Retail Parks Ltd", "Rathcorran Data Services Ltd"]);
    const gareth = (await server.inject({ method: "GET", url: "/api/manager/dashboard", headers: as("Gareth Milburn") })).json();
    expect(gareth.currency).toBe("GBP");
    expect(gareth.customers.some((c: { currency: string }) => c.currency === "EUR")).toBe(false);
  });

  it("lets Declan (Irish Finance director) give the second approval after Niamh's first, posting to the Irish books in euro", async () => {
    const [inv] = await q("SELECT id, gross_total::text g FROM invoices WHERE currency = 'EUR' AND status = 'pending_second_approval'");
    const gareth = await server.inject({ method: "POST", url: `/api/manager/invoices/${inv.id}/approve`, headers: as("Gareth Milburn"), payload: {} });
    expect(gareth.statusCode).toBe(409);
    expect(gareth.json().error).toMatch(/another company/);
    const niamh = await server.inject({ method: "POST", url: `/api/manager/invoices/${inv.id}/approve`, headers: as("Niamh Cassidy"), payload: {} });
    expect(niamh.statusCode).toBe(409); // she gave the first approval
    const r = await server.inject({ method: "POST", url: `/api/manager/invoices/${inv.id}/approve`, headers: as("Declan Moran"), payload: {} });
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe("approved");
    const posted = await q(`SELECT e.code, l.seg2, l.debit::text d FROM ledger_entries l JOIN legal_entities e ON e.id = l.entity_id
                              WHERE l.invoice_id = $1 AND l.seg2 = '2210'`, [inv.id]);
    expect(posted).toEqual([{ code: "NGFM-IE", seg2: "2210", d: inv.g }]);
  });
});

describe("auditor and board by company", () => {
  it("gives each company's trial balance in its currency, and the group's in pounds, all balanced", async () => {
    for (const [code, currency] of [["NGFM-UK", "GBP"], ["NGFM-IE", "EUR"], ["", "GBP"]]) {
      const o = (await server.inject({ method: "GET", url: `/api/audit/overview?entity=${code}` })).json();
      expect(o.currency).toBe(currency);
      expect(o.totals.debit).toBeCloseTo(o.totals.credit, 2);
      expect(o.converted).toBe(code === "");
    }
    const ie = (await server.inject({ method: "GET", url: "/api/audit/ledger?entity=NGFM-IE&limit=5" })).json();
    expect(ie.rows.every((r: { currency: string }) => r.currency === "EUR")).toBe(true);
  });

  it("gives the board views the company and pounds conversions, without opening the fm schema", async () => {
    const r = await db.board.query("SELECT entity_code, currency, sum(total_revenue_gbp) g FROM revenue_by_month GROUP BY 1, 2 ORDER BY 1");
    expect(r.rows.map((x) => [x.entity_code, x.currency])).toEqual([["NGFM-IE", "EUR"], ["NGFM-UK", "GBP"]]);
    await expect(db.board.query("SELECT count(*) FROM fm.fx_rates")).rejects.toThrow(/permission denied/);
  });
});
