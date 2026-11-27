// Client manager invoicing: auto-built drafts, certificates, live push, adjustments, approval rules and the ledger.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { LiveHub } from "../server/src/live.js";
import { freshDatabase, withDb } from "./helpers.js";
import { completeJob } from "./journey.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
let live: LiveHub;
let users: Record<string, string>;
let todayJobs: { id: string; asset: { type: string } }[];

beforeAll(async () => {
  db = await freshDatabase("northgate_test_billing");
  live = new LiveHub(withDb(process.env.DATABASE_URL as string, "northgate_test_billing"));
  await live.start();
  server = buildApp({ read: db.read, write: db.app, live });
  await server.listen({ port: 0, host: "127.0.0.1" });
  users = Object.fromEntries((await db.owner.query("SELECT display_name, id FROM users")).rows.map((u) => [u.display_name, u.id]));
  todayJobs = (await server.inject({ method: "GET", url: "/api/engineer/today" })).json().jobs;
});
afterAll(async () => {
  await server?.close();
  await live?.stop();
  await db?.close();
});

const as = (name: string) => ({ "x-acting-user": users[name] as string, "x-device-id": `laptop-${name.split(" ")[0]?.toLowerCase()}-01` });
const get = async (url: string, who = "Hannah Lowther") => server.inject({ method: "GET", url, headers: as(who) });
const post = async (url: string, body: Record<string, unknown>, who = "Hannah Lowther") => server.inject({ method: "POST", url, headers: as(who), payload: body });
const invoiceForJob = async (jobId: string) => (await db.owner.query("SELECT DISTINCT invoice_id FROM invoice_lines WHERE job_id = $1", [jobId])).rows[0]?.invoice_id as string;

describe("sign-off builds the draft invoice and certificate, and pushes live", () => {
  let invoiceId = "";

  it("pushes a live change to subscribers within seconds of the sign-off", async () => {
    const address = server.server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/stream`, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    const seen: string[] = [];
    const reading = (async () => {
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        seen.push(dec.decode(value));
        if (seen.join("").includes('"invoices"')) break;
      }
    })();
    const started = Date.now();
    await completeJob(server, todayJobs[0]!.id, { parts: [{ code: "NG-BLR-0101", qty: 1 }] });
    await Promise.race([reading, new Promise((r) => setTimeout(r, 5000))]);
    ctrl.abort();
    const text = seen.join("");
    expect(text).toContain("event: change");
    expect(text).toContain('"table":"invoices"');
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("builds the invoice from events, stock movements and contract rates", async () => {
    invoiceId = await invoiceForJob(todayJobs[0]!.id);
    const d = (await get(`/api/manager/invoices/${invoiceId}`)).json();
    expect(d.invoice.status).toBe("draft");
    const types = d.lines.map((l: { type: string }) => l.type);
    expect(types).toEqual(["callout", "labour", "parts"]);
    const callout = d.lines[0];
    expect(callout.unitPrice).toBe(d.invoice.contract.callout);
    expect(d.lines[1].unitPrice).toBe(d.invoice.contract.hourlyRate);
    expect(d.lines[1].evidence.eventIds).toHaveLength(2);
    expect(d.lines[2].evidence.movementId).toBeTruthy();
    expect(Math.abs(d.lines[2].unitPrice - 38.5 * (1 + d.invoice.contract.markupPct / 100))).toBeLessThanOrEqual(0.005 + 1e-9);
    expect(d.attachments.map((a: { kind: string }) => a.kind).sort()).toEqual(["photo_after", "photo_before", "signature"]);
  });

  it("files a PDF certificate to the site record", async () => {
    const d = (await get(`/api/manager/invoices/${invoiceId}`)).json();
    expect(d.documents).toHaveLength(1);
    expect(d.documents[0].doc_type).toBe("boiler_service_record");
    const pdf = await server.inject({ method: "GET", url: `/api/documents/${d.documents[0].id}` });
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    const site = (await get(`/api/manager/sites/${d.invoice.siteId}`)).json();
    expect(site.documents.some((x: { id: string }) => x.id === d.documents[0].id)).toBe(true);
  });

  it("shows the draft in Hannah's Ready to bill, overdue items, and the over-limit invoice she approved waiting for the Finance director", async () => {
    const dash = (await get("/api/manager/dashboard")).json();
    expect(dash.me.name).toBe("Hannah Lowther");
    expect(dash.readyToBill.some((i: { id: string }) => i.id === invoiceId)).toBe(true);
    expect(dash.awaitingMyApproval.some((i: { overLimit: boolean }) => i.overLimit)).toBe(false); // the second approval isn't hers
    const gareth = (await get("/api/manager/dashboard", "Gareth Milburn")).json();
    expect(gareth.awaitingMyApproval.some((i: { overLimit: boolean; approvedBy: string }) => i.overLimit && i.approvedBy === "Hannah Lowther")).toBe(true);
    expect(dash.overdue.length).toBeGreaterThan(0);
    expect(dash.activity.find((a: { id: string }) => a.id === todayJobs[0]!.id).step).toBe("complete");
  });

  it("only adjusts a line with a recorded reason", async () => {
    const d = (await get(`/api/manager/invoices/${invoiceId}`)).json();
    const labour = d.lines[1];
    expect((await post(`/api/manager/invoices/${invoiceId}/lines/${labour.id}/adjust`, { quantity: 1 })).statusCode).toBe(422);
    const ok = await post(`/api/manager/invoices/${invoiceId}/lines/${labour.id}/adjust`, { quantity: 1, reason: "Contract minimum charge of one hour applies" });
    expect(ok.statusCode).toBe(200);
    const after = (await get(`/api/manager/invoices/${invoiceId}`)).json();
    expect(after.lines[1].total).toBeCloseTo(after.invoice.contract.hourlyRate, 2);
    expect(after.invoice.net).toBeCloseTo(after.lines.reduce((s: number, l: { total: number }) => s + l.total, 0), 2);
    expect(after.adjustments.find((a: { action: string }) => a.action === "line_adjusted")).toMatchObject({ field: "quantity", reason: "Contract minimum charge of one hour applies", user: "Hannah Lowther" });
  });

  it("bills partially: approves the chosen lines and moves the rest to a follow-on draft", async () => {
    const d = (await get(`/api/manager/invoices/${invoiceId}`)).json();
    const parts = d.lines.find((l: { type: string }) => l.type === "parts");
    const res = await post(`/api/manager/invoices/${invoiceId}/approve`, { deferLineIds: [parts.id], deferReason: "Part under manufacturer warranty claim" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "approved" });
    const after = (await get(`/api/manager/invoices/${invoiceId}`)).json();
    expect(after.invoice.billingMode).toBe("partial");
    expect(after.lines.map((l: { type: string }) => l.type)).toEqual(["callout", "labour"]);
    const follow = after.related.find((r: { relation: string }) => r.relation === "follow-on");
    expect(follow.status).toBe("draft");
    const debit = after.ledger.reduce((s: number, l: { debit: number }) => s + l.debit, 0);
    const credit = after.ledger.reduce((s: number, l: { credit: number }) => s + l.credit, 0);
    expect(debit).toBeCloseTo(after.invoice.gross, 2);
    expect(credit).toBeCloseTo(after.invoice.gross, 2);
    expect(after.ledger.find((l: { account: string }) => l.account === "2200").credit).toBeCloseTo(after.invoice.vat, 2);
  });

  it("freezes lines of an approved invoice, in the database too", async () => {
    const d = (await get(`/api/manager/invoices/${invoiceId}`)).json();
    expect((await post(`/api/manager/invoices/${invoiceId}/lines/${d.lines[0].id}/adjust`, { quantity: 2, reason: "Trying to change after approval" })).statusCode).toBe(409);
    await expect(db.app.query("UPDATE invoice_lines SET quantity = 9, line_total = round(9 * unit_price, 2) WHERE invoice_id = $1", [invoiceId])).rejects.toThrow(/can no longer change/);
  });

  it("withdraws an approval by posting reversing entries, never by editing", async () => {
    const before = (await db.owner.query("SELECT count(*)::int n FROM ledger_entries WHERE invoice_id = $1", [invoiceId])).rows[0].n;
    expect((await post(`/api/manager/invoices/${invoiceId}/withdraw`, { reason: "short" })).statusCode).toBe(422);
    const res = await post(`/api/manager/invoices/${invoiceId}/withdraw`, { reason: "Customer purchase order number missing" });
    expect(res.json()).toMatchObject({ status: "draft", reversed: true });
    const after = (await db.owner.query("SELECT count(*)::int n, sum(debit - credit) FILTER (WHERE account_code = '1100') debtors FROM ledger_entries WHERE invoice_id = $1", [invoiceId])).rows[0];
    expect(after.n).toBe(before * 2);
    expect(Number(after.debtors)).toBe(0);
    expect((await post(`/api/manager/invoices/${invoiceId}/approve`, {})).json()).toMatchObject({ status: "approved" });
    expect((await post(`/api/manager/invoices/${invoiceId}/send`, {})).json()).toMatchObject({ status: "sent" });
  });
});

describe("approval rules", () => {
  it("needs the Finance director's second approval above GBP 5,000, after the client manager's first", async () => {
    // The seeded over-limit invoice: Hannah gave the first approval; it waits for the Finance director.
    const dash = (await get("/api/manager/dashboard", "Gareth Milburn")).json();
    const pending = dash.awaitingMyApproval.find((i: { overLimit: boolean }) => i.overLimit);
    expect(pending).toBeTruthy();
    const byHannah = await post(`/api/manager/invoices/${pending.id}/approve`, {});
    expect(byHannah.statusCode).toBe(409);
    expect(byHannah.json().error).toMatch(/first approval/);
    const byHelen = await post(`/api/manager/invoices/${pending.id}/approve`, {}, "Helen Ackroyd"); // Finance supervisor: first approvals only
    expect(byHelen.statusCode).toBe(409);
    expect(byHelen.json().error).toMatch(/Finance director/);
    const byGareth = await post(`/api/manager/invoices/${pending.id}/approve`, {}, "Gareth Milburn");
    expect(byGareth.json()).toMatchObject({ status: "approved" });
    const d = (await get(`/api/manager/invoices/${pending.id}`, "Gareth Milburn")).json();
    expect(d.invoice).toMatchObject({ approvedBy: "Hannah Lowther", secondApprovedBy: "Gareth Milburn" });
  });

  it("refuses a second approval from anyone without the Finance director capability, even with direct SQL", async () => {
    const id = (await db.owner.query("SELECT id FROM invoices WHERE status = 'pending_second_approval' AND currency = 'GBP' LIMIT 1")).rows[0]?.id
      ?? (await db.owner.query("SELECT id FROM invoices WHERE status = 'sent' AND net_total > 5000 LIMIT 1")).rows[0].id;
    await expect(db.app.query("UPDATE invoices SET second_approved_by = $2, second_approved_at = now() WHERE id = $1", [id, users["Priya Raman"]])).rejects.toThrow(/Finance director/);
  });

  it("sends an over-limit draft to pending, and the database refuses a single-approver shortcut", async () => {
    const id = (await db.owner.query("SELECT id FROM invoices WHERE status = 'sent' AND net_total > 5000 LIMIT 1")).rows[0]?.id;
    expect(id).toBeTruthy();
    await expect(db.owner.query("UPDATE invoices SET second_approved_by = NULL, second_approved_at = NULL WHERE id = $1", [id])).rejects.toThrow(/second approver/);
  });

  it("stops the person who scheduled the work from approving it, and routes it to finance", async () => {
    const pumpJob = todayJobs.find((j) => j.asset.type === "pump")!;
    await completeJob(server, pumpJob.id, { parts: [{ code: "NG-PMP-0202", qty: 1 }] });
    const id = await invoiceForJob(pumpJob.id);
    const hannahView = (await get(`/api/manager/invoices/${id}`)).json();
    expect(hannahView.approval).toMatchObject({ allowed: false });
    expect(hannahView.approval.reason).toMatch(/You scheduled/);
    expect((await post(`/api/manager/invoices/${id}/approve`, {})).statusCode).toBe(409);
    await expect(db.owner.query("UPDATE invoices SET status = 'approved', approved_by = $2, approved_at = now(), issue_date = current_date, due_date = current_date + 30 WHERE id = $1", [id, users["Hannah Lowther"]])).rejects.toThrow(/scheduled the work/);
    // A Finance supervisor (first approvals for every customer) picks it up.
    const finance = (await get("/api/manager/dashboard", "Helen Ackroyd")).json();
    expect(finance.awaitingMyApproval.some((i: { id: string }) => i.id === id)).toBe(true);
    expect((await post(`/api/manager/invoices/${id}/approve`, {}, "Helen Ackroyd")).json()).toMatchObject({ status: "approved" });
  });

  it("refuses another client manager's customer", async () => {
    const id = await invoiceForJob(todayJobs[0]!.id);
    expect((await get(`/api/manager/invoices/${id}`, "Priya Raman")).statusCode).toBe(403);
  });

  it("leaves the ledger balanced and every chain valid", async () => {
    expect((await db.owner.query("SELECT (sum(debit) - sum(credit))::text d FROM ledger_entries")).rows[0].d).toBe("0.00");
    const unbalanced = (await db.owner.query("SELECT count(*)::int n FROM (SELECT entry_group FROM ledger_entries GROUP BY 1 HAVING sum(debit) <> sum(credit)) g")).rows[0].n;
    expect(unbalanced).toBe(0);
    const chains = await db.owner.query("SELECT bool_and(valid) ok FROM (SELECT valid FROM verify_chain('job_events') UNION ALL SELECT valid FROM verify_chain('ledger_entries') UNION ALL SELECT valid FROM verify_chain('stock_movements')) v");
    expect(chains.rows[0].ok).toBe(true);
    await expect(db.app.query("UPDATE documents SET title = 'x'")).rejects.toThrow();
  });
});
