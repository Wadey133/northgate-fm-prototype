// Contract fees (027): a monthly fee invoice with no job, approved like any other (two approvers over the limit), posted to
// income by the contract's service line on the contract's codes; its evidence is the contract and the month; the database
// keeps fees and work apart and allows one fee per contract a month; the evidence pack and the balances still agree.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { buildFeeInvoice } from "../server/src/billing/fees.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
let users: Record<string, string> = {};
const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const contract = async (ref: string) => (await q("SELECT id FROM contracts WHERE reference = $1", [ref]))[0].id as string;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_fees", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  users = Object.fromEntries((await q("SELECT display_name, id FROM users")).map((u) => [u.display_name, u.id]));
  // Fees on two of Hannah's contracts: hard FM above the approval limit, and a cleaning contract below it.
  await q("UPDATE contracts SET monthly_fee = 250000 WHERE reference = 'NGC-2401'");
  await q("UPDATE contracts SET monthly_fee = 4800, service_line = 'CLN' WHERE reference = 'NGC-2405'");
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const as = (name: string) => ({ "x-acting-user": users[name] as string, "x-device-id": `laptop-${name.split(" ")[0]!.toLowerCase()}-01` });
const get = (url: string, who = "Hannah Lowther") => server.inject({ method: "GET", url, headers: as(who) });
const post = (url: string, body: Record<string, unknown>, who = "Hannah Lowther") => server.inject({ method: "POST", url, headers: as(who), payload: body });
/** As the app does it: a transaction on the app's pool. */
async function build(ref: string, month: string) {
  const c = await db.app.connect();
  try {
    await c.query("BEGIN");
    const r = await buildFeeInvoice(c, await contract(ref), month, users["Hannah Lowther"]!, "laptop-hannah-01");
    await c.query("COMMIT");
    return r;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

describe("a monthly fee invoice", () => {
  let id = "", number = "";
  it("is a draft with one fee line and no job, evidenced by its contract and month", async () => {
    ({ id, number } = await build("NGC-2401", "2026-11-01"));
    const d = (await get(`/api/manager/invoices/${id}`)).json();
    expect(d.invoice).toMatchObject({ status: "draft", net: 250000, vat: 50000, gross: 300000, contract: { reference: "NGC-2401", monthlyFee: 250000, serviceLine: "Mechanical and electrical" } });
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]).toMatchObject({ type: "contract_fee", jobId: null, total: 250000, evidence: { eventIds: [], movementId: null, fee: { contract: "NGC-2401", month: "2026-11" } } });
    expect(d.lines[0].description).toBe("Mechanical and electrical: contract NGC-2401, November 2026");
    expect(d.jobs).toEqual([]);
    // The planned visits completed for the customer that month are listed, and only those.
    const [{ n }] = await q(`SELECT count(*)::int n FROM jobs j JOIN sites s ON s.id = j.site_id JOIN job_time_on_site t ON t.job_id = j.id JOIN contracts c ON c.customer_id = s.customer_id
                              WHERE c.reference = 'NGC-2401' AND j.job_type = 'planned' AND date_trunc('month', t.departed_at AT TIME ZONE 'Europe/London') = '2026-11-01'`);
    expect(d.lines[0].evidence.fee.visits).toHaveLength(n);
    const [line] = await q("SELECT seg2, seg3, seg4, seg5, seg6, seg7 FROM invoice_lines WHERE invoice_id = $1", [id]);
    const [codes] = await q(`SELECT v.code AS seg7, (SELECT location_code FROM sites WHERE id = i.site_id) AS seg4 FROM invoices i JOIN seg7_values v ON v.contract_id = i.contract_id WHERE i.id = $1`, [id]);
    expect(line).toMatchObject({ seg2: "5110", seg5: "MEC", seg7: codes.seg7, seg4: codes.seg4 });
    expect(line.seg3).toMatch(/^11[12]0$/);
    expect(line.seg6).toMatch(/^C\d{8}$/);
  });

  it("needs two approvers over the limit, then posts income on the contract's codes", async () => {
    expect((await post(`/api/manager/invoices/${id}/approve`, {})).json()).toMatchObject({ status: "pending_second_approval" });
    expect((await post(`/api/manager/invoices/${id}/approve`, {}, "Gareth Milburn")).json()).toMatchObject({ status: "approved" });
    const lines = await q("SELECT account, debit::float d, credit::float c, seg3, seg4, seg5, seg6, seg7, journal_type FROM ledger_lines WHERE invoice_id = $1 ORDER BY seq", [id]);
    const [fee] = await q("SELECT seg3, seg4, seg5, seg6, seg7 FROM invoice_lines WHERE invoice_id = $1", [id]);
    expect(lines.map((l) => [l.account, l.d, l.c])).toEqual([["2210", 300000, 0], ["5110", 0, 250000], ["3310", 0, 50000]]);
    expect(lines[1]).toMatchObject({ ...fee, journal_type: "SAL" });
    expect((await post(`/api/manager/invoices/${id}/send`, {})).statusCode).toBe(200);
  });

  it("has an evidence pack with no failed checks", async () => {
    const p = (await get(`/api/audit/packs/${number}`)).json();
    const checks = p.checks as { name: string; status: string; detail: string }[];
    expect(checks.filter((c) => c.status === "fail")).toEqual([]);
    expect(checks.map((c) => c.name)).toContain("Planned maintenance delivered");
    expect(checks.map((c) => c.name)).not.toContain("Engineer attended the site");
    expect(checks.find((c) => c.name === "Every line has evidence")!.detail).toMatch(/under contract NGC-2401: 2026-11/);
  });

  it("codes a cleaning contract's fee to cleaning income, and one under the limit needs one approver", async () => {
    const r = await build("NGC-2405", "2026-11-01");
    expect((await q("SELECT seg2, seg5 FROM invoice_lines WHERE invoice_id = $1", [r.id]))[0]).toEqual({ seg2: "5210", seg5: "CLN" });
    expect((await post(`/api/manager/invoices/${r.id}/approve`, {})).json()).toMatchObject({ status: "approved" });
    expect((await q("SELECT credit::float c FROM ledger_lines WHERE invoice_id = $1 AND account = '5210'", [r.id]))[0].c).toBe(4800);
  });
});

describe("the database", () => {
  it("allows one fee per contract a month", async () => {
    await expect(build("NGC-2401", "2026-11-01")).rejects.toThrow(/invoice_lines_one_fee_a_month/);
    await expect(build("NGC-2401", "2026-12-01")).resolves.toBeTruthy();
  });

  it("refuses a fee with a job, work without one, fees and work together, and another contract's fee", async () => {
    const [inv] = await q("SELECT i.id, i.contract_id FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id WHERE l.line_type = 'contract_fee' AND i.status = 'draft' LIMIT 1");
    const [work] = await q("SELECT invoice_id, job_id, job_event_id FROM invoice_lines WHERE line_type = 'labour' AND invoice_id IN (SELECT id FROM invoices WHERE status = 'draft') LIMIT 1");
    const other = await contract("NGC-2402");
    /** One line on invoice $1 of type $2, with the given extra columns. */
    const fee = (extra: string, vals: unknown[]) => db.owner.query(
      `INSERT INTO invoice_lines (invoice_id, line_no, line_type, description, quantity, unit_price, line_total${extra}) VALUES ($1, 9, $2, 'x', 1, 10, 10${vals.slice(2).map((_, i) => `, $${i + 3}`).join("")})`, vals);
    await expect(fee(", contract_id, period_month, job_id", [inv.id, "contract_fee", inv.contract_id, "2026-01-01", work.job_id])).rejects.toThrow(/invoice_lines_evidence/);
    await expect(fee(", job_event_id", [inv.id, "labour", work.job_event_id])).rejects.toThrow(/invoice_lines_evidence|not both/);
    await expect(fee(", contract_id, period_month", [work.invoice_id, "contract_fee", inv.contract_id, "2026-01-01"])).rejects.toThrow(/not both|same contract/);
    await expect(fee(", contract_id, period_month", [inv.id, "contract_fee", other, "2026-01-01"])).rejects.toThrow(/same contract/);
    await expect(db.owner.query("INSERT INTO invoice_lines (invoice_id, line_no, line_type, description, quantity, unit_price, line_total, contract_id, period_month) VALUES ($1, 9, 'contract_fee', 'x', 1, 10, 10, $2, '2026-01-15')", [inv.id, inv.contract_id])).rejects.toThrow(/period_month/);
  });

  it("leaves every check valid", async () => {
    expect((await q("SELECT valid FROM fm.verify_balances()"))[0].valid).toBe(true);
    for (const t of ["ledger_entries", "job_events"]) expect((await q("SELECT valid FROM fm.verify_chain($1)", [t]))[0].valid).toBe(true);
  });
});
