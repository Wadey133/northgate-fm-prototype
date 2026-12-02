// The books at the company's scale (Prompt 23b): the books seed step. The UK lands near £48m turnover a year with about
// 20% gross and 5% operating margin, the bank never goes overdrawn, customers take about 45 days to pay, and Ireland is
// in proportion. The database accepts every row on its codes, and the codes the step worked out are the ones the
// database made. Leaving the step out gives exactly the data from before.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generate } from "../server/src/seed/generate.js";
import { dayFromIso } from "../server/src/seed/util.js";
import { FEE_CUSTOMERS, SUBCONTRACTORS } from "../server/src/seed/books-reference.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

let db: Awaited<ReturnType<typeof freshDatabase>>;
const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
beforeAll(async () => { db = await freshDatabase("northgate_test_books", TODAY_FIXED); }, 300_000);
afterAll(async () => { await db?.close(); });

/** Income, cost of sales and overheads over the twelve complete months before the seeded day, in the company's currency. */
const year = (entity: string) => q(`
  SELECT sum(credit - debit) FILTER (WHERE account_type = 'income')::float AS income,
         sum(debit - credit) FILTER (WHERE account_type = 'expense' AND account LIKE '6%')::float AS direct,
         sum(debit - credit) FILTER (WHERE account_type = 'expense' AND account LIKE '7%')::float AS overheads
    FROM fm.ledger_lines l JOIN fm.legal_entities e ON e.id = l.entity_id
   WHERE e.code = $1 AND (posted_at AT TIME ZONE 'Europe/London') >= date_trunc('month', $2::date) - interval '12 months'
     AND (posted_at AT TIME ZONE 'Europe/London') < date_trunc('month', $2::date)`, [entity, TODAY_FIXED]).then((r) => r[0] as { income: number; direct: number; overheads: number });

describe("the figures", () => {
  it("put the UK near £48m a year, 20% gross margin and 5% operating margin", async () => {
    const y = await year("NGFM-UK");
    expect(y.income).toBeGreaterThan(46_000_000);
    expect(y.income).toBeLessThan(50_000_000);
    expect((y.income - y.direct) / y.income).toBeGreaterThan(0.18);
    expect((y.income - y.direct) / y.income).toBeLessThan(0.22);
    expect((y.income - y.direct - y.overheads) / y.income).toBeGreaterThan(0.04);
    expect((y.income - y.direct - y.overheads) / y.income).toBeLessThan(0.06);
  });

  it("put Ireland in proportion, in euro", async () => {
    const y = await year("NGFM-IE");
    expect(y.income).toBeGreaterThan(800_000);
    expect(y.income).toBeLessThan(1_200_000);
    expect((y.income - y.direct) / y.income).toBeGreaterThan(0.18);
    expect((y.income - y.direct - y.overheads) / y.income).toBeGreaterThan(0.02);
    expect((y.income - y.direct - y.overheads) / y.income).toBeLessThan(0.09);
  });

  it("never overdraw either bank", async () => {
    const r = await q(`SELECT account, min(balance)::float low FROM (
      SELECT account, sum(debit - credit) OVER (PARTITION BY account ORDER BY posted_at, seq) AS balance FROM fm.ledger_lines WHERE account IN ('2510','2520')) b GROUP BY account ORDER BY account`);
    expect(r.map((x) => x.account)).toEqual(["2510", "2520"]);
    for (const x of r) expect(x.low, x.account).toBeGreaterThanOrEqual(0);
  });

  it("have customers paying in about 45 days, a few of them late", async () => {
    const [d] = await q(`SELECT sum(b.outstanding)::float debtors,
        (SELECT sum(gross_total)::float FROM fm.invoices WHERE entity_id = (SELECT id FROM fm.legal_entities WHERE code = 'NGFM-UK') AND issue_date > $1::date - 365) AS billed
      FROM fm.invoice_balances b JOIN fm.invoices i ON i.id = b.invoice_id JOIN fm.legal_entities e ON e.id = i.entity_id WHERE e.code = 'NGFM-UK'`, [TODAY_FIXED]);
    const days = (d.debtors / d.billed) * 365;
    expect(days).toBeGreaterThan(30);
    expect(days).toBeLessThan(60);
    const [late] = await q(`SELECT count(DISTINCT i.customer_id)::int n FROM fm.invoices i JOIN fm.invoice_lines l ON l.invoice_id = i.id
      JOIN fm.invoice_balances b ON b.invoice_id = i.id WHERE l.line_type = 'contract_fee' AND b.outstanding > 0 AND i.due_date < $1::date`, [TODAY_FIXED]);
    expect(late.n).toBeGreaterThan(0);
    expect(late.n).toBeLessThanOrEqual(8);
  });

  it("show the Board about £4m of revenue in a month, cleaning and security included", async () => {
    const [m] = await q("SELECT total_revenue::float total, soft_fm_revenue::float soft FROM board.revenue_by_month WHERE entity_code = 'NGFM-UK' AND month = date_trunc('month', $1::date - 30)::date", [TODAY_FIXED]);
    expect(m.total).toBeGreaterThan(3_800_000);
    expect(m.total).toBeLessThan(4_200_000);
    expect(m.soft).toBeGreaterThan(1_000_000);
  });
});

describe("the database", () => {
  it("took every fee customer, contract and site, each site at its intended location", async () => {
    const r = await q(`SELECT c.organisation_name AS name, k.monthly_fee::float fee, k.service_line, array_agg(s.location_code ORDER BY s.created_at, s.name) AS locations
      FROM fm.customers c JOIN fm.contracts k ON k.customer_id = c.id JOIN fm.sites s ON s.customer_id = c.id WHERE k.monthly_fee > 0 GROUP BY 1, 2, 3`);
    expect(r).toHaveLength(FEE_CUSTOMERS.length);
    for (const c of FEE_CUSTOMERS) {
      const x = r.find((y) => y.name === c.name);
      expect(x, c.name).toMatchObject({ fee: c.fee, service_line: c.line });
      expect([...x.locations].sort(), c.name).toEqual([...c.locations].sort());
    }
  });

  it("codes each fee's income exactly as its invoice line (the contract and customer codes were worked out right)", async () => {
    const [r] = await q(`SELECT count(*)::int n, count(*) FILTER (WHERE (g.seg3, g.seg4, g.seg5, g.seg6, g.seg7) IS DISTINCT FROM (il.seg3, il.seg4, il.seg5, il.seg6, il.seg7) OR g.account <> il.seg2)::int wrong
      FROM fm.ledger_lines g JOIN fm.invoice_lines il ON il.invoice_id = g.invoice_id AND il.line_type = 'contract_fee' WHERE g.account_type = 'income'`);
    expect(r.n).toBeGreaterThan(300);
    expect(r.wrong).toBe(0);
    // Debtors and receipts name the invoice's customer.
    const [d] = await q(`SELECT count(*) FILTER (WHERE g.seg6 IS DISTINCT FROM v.code)::int wrong FROM fm.ledger_lines g JOIN fm.invoices i ON i.id = g.invoice_id
      JOIN fm.customers c ON c.id = i.customer_id JOIN fm.seg6_values v ON v.organisation_id = c.organisation_id AND v.sub_type = 'C' WHERE g.account = '2210'`);
    expect(d.wrong).toBe(0);
  });

  it("puts engineers' wages on the hard FM fee contracts and subcontractors on their own codes", async () => {
    const [w] = await q(`SELECT count(*)::int n, count(*) FILTER (WHERE k.monthly_fee = 0 OR k.service_line <> 'MEC' OR k.entity_id <> l.entity_id)::int wrong
      FROM fm.ledger_lines l JOIN fm.seg7_values v ON v.code = l.seg7 JOIN fm.contracts k ON k.id = v.contract_id WHERE l.account = '6110'`);
    expect(w.n).toBeGreaterThan(100);
    expect(w.wrong).toBe(0);
    const subs = await q(`SELECT DISTINCT v.name FROM fm.ledger_lines l JOIN fm.seg6_values v ON v.code = l.seg6 WHERE l.account = '6310' ORDER BY 1`);
    expect(subs.map((s) => s.name)).toEqual(SUBCONTRACTORS.map((s) => s.name).sort());
  });

  it("balances every posting group within one company, and every check still verifies", async () => {
    const [g] = await q(`SELECT count(*)::int bad FROM (SELECT entry_group FROM fm.ledger_lines GROUP BY entry_group HAVING sum(debit) <> sum(credit) OR count(DISTINCT entity_id) > 1) x`);
    expect(g.bad).toBe(0);
    for (const t of ["ledger_entries", "registry_events"]) expect((await q("SELECT valid FROM fm.verify_chain($1)", [t]))[0].valid, t).toBe(true);
    expect((await q("SELECT valid FROM fm.verify_balances()"))[0].valid).toBe(true);
  });

  it("has no fee invoice in the band just under an approval limit, so no fraud alert is planted by accident", async () => {
    const [r] = await q(`SELECT count(*)::int n FROM fm.invoices i JOIN fm.invoice_lines l ON l.invoice_id = i.id AND l.line_type = 'contract_fee'
      WHERE i.net_total BETWEEN fm.approval_limit_for(i.entity_id) * 0.95 AND fm.approval_limit_for(i.entity_id)`);
    expect(r.n).toBe(0);
  });
});

describe("leaving the step out", () => {
  it("gives exactly the data from before: the step only adds rows", () => {
    const day = dayFromIso("2026-11-25");
    const without = generate(day, 20261124, { skip: ["books"] }), full = generate(day);
    const keyOf = (r: Record<string, unknown>) => String(r.id ?? r.key ?? r.uprn ?? r.code ?? r.company_number ?? JSON.stringify(r));
    for (const [t, rows] of Object.entries(without.tables)) {
      const after = new Map((full.tables as Record<string, Record<string, unknown>[]>)[t]!.map((r) => [keyOf(r), r]));
      for (const row of rows) {
        const now = after.get(keyOf(row));
        expect(now, `${t} row ${keyOf(row)} still there`).toBeDefined();
        // Rows may gain the new columns (a contract's fee of 0 and service line MEC, the defaults), never change a value.
        const trimmed = Object.fromEntries(Object.keys(row).map((k) => [k, now?.[k]]));
        if (JSON.stringify(trimmed) !== JSON.stringify(row)) expect(trimmed, `${t} row ${keyOf(row)} unchanged`).toEqual(row);
      }
    }
    // History keeps its order: the earlier rows appear in the same relative order.
    for (const t of ["ledger_entries", "registry_events"] as const) {
      const before = new Set(without.tables[t].map(keyOf));
      expect(full.tables[t].map(keyOf).filter((k) => before.has(k)), `${t} order`).toEqual(without.tables[t].map(keyOf));
    }
    expect(full.facts).toEqual(without.facts);
    expect(full.tables.contracts.filter((k) => Number(k.monthly_fee) === 0).every((k) => k.service_line === "MEC")).toBe(true);
  }, 120_000);
});
