// Invoicing seed step: a draft invoice for every signed-off job (call-out, labour from events, parts from stock
// movements at contract rates), approvals by the client manager (and Finance above the limit), sending, customer
// payments, and supplier payments for the parts bought. Every approval and payment posts to the shared ledger.

import { PARTS } from "./reference.js";
import { addMinutes, dayFromIso, isWorkingDay, isoFromDay, londonInstant, money, must, round2, type Day } from "./util.js";
import type { PlannedJob, Row, SeedContext } from "./model.js";

/**
 * What invoicing needs: the UK step builds one from the shared SeedContext; the Ireland step its own (euro prices,
 * Irish VAT, its own approvers, invoice numbers and ledger), so it never shifts UK data.
 */
export type BillingKit = Pick<SeedContext, "rng" | "t" | "now" | "today" | "U" | "D" | "P" | "customerId" | "contractId" | "customerDef" | "post" | "purchasesByMonth"> & {
  jobs: PlannedJob[];
  /** Net amount above which a second (finance) approval is needed, in the company's currency. */
  limit: number;
  vatRate: number;
  /** First invoice number (INV-nnnnnn). */
  numberStart: number;
  /** User key of the finance approver, who also records payments. */
  financeKey: string;
  /** The UK story plants exactly one invoice just under the limit; check that nothing else sits in that band. */
  plantedNearLimit: boolean;
};

export function seedInvoicing(ctx: SeedContext) {
  const k: BillingKit = { ...ctx, jobs: ctx.jobs, limit: 5000, vatRate: 0.2, numberStart: 100001, financeKey: "gareth", plantedNearLimit: true };
  ctx.facts.approvalLimitAnomalyInvoice = billJobs(k);
  paySuppliers(k);
}

const nextWorkingDay = (d: Day) => { let x = d; while (!isWorkingDay(x)) x++; return x; };

/** Draft, approve, send and get paid for every signed-off job. Returns the planted near-limit invoice's number. */
export function billJobs(k: BillingKit): string {
  const { rng, t, now, today, U, D, P, customerId, contractId, customerDef, post, limit } = k;
  const jobs = k.jobs;
  const fin = k.financeKey;
  const invoiceDrafts: { job: PlannedJob; created: Date; row: Row; lines: Row[] }[] = [];
  for (const job of jobs) {
    if (!job.signedOffAt || !job.workStart || !job.workEnd) continue;
    const cust = customerDef(job.site.customerKey);
    const rate = cust.contract.hourlyRate;
    const markup = 1 + cust.contract.markupPct / 100;
    const invoiceId = rng.uuid();
    const lines: Row[] = [];
    const add = (l: { type: string; desc: string; qty: number; price: number; eventId?: string; movementId?: string }) => {
      lines.push({ id: rng.uuid(), invoice_id: invoiceId, line_no: lines.length + 1, job_id: job.id, line_type: l.type, description: l.desc, quantity: money(l.qty), unit_price: money(l.price), line_total: money(round2(l.qty * l.price)), job_event_id: l.eventId ?? null, stock_movement_id: l.movementId ?? null });
    };
    if (job.jobType === "reactive") add({ type: "callout", desc: "Call-out (reactive attendance)", qty: 1, price: cust.contract.callout, eventId: job.arrivedEventId });
    const hours = Math.max(0.5, Math.ceil(((job.workEnd.getTime() - job.workStart.getTime()) / 3_600_000) * 4) / 4);
    add({ type: "labour", desc: `Labour: ${hours.toFixed(2)} h (from work start and work end events)`, qty: hours, price: rate, eventId: job.workEndEventId });
    for (const m of job.movements) {
      const code = must(PARTS.find((p) => P(p.code) === m.part_id), "part").code;
      add({ type: "parts", desc: must(PARTS.find((p) => p.code === code), code).description, qty: Number(m.quantity), price: round2(Number(m.unit_cost) * markup), movementId: String(m.id) });
    }
    const net = round2(lines.reduce((s, l) => s + Number(l.line_total), 0));
    if (job.special === "approval_limit" && net !== 4985) throw new Error(`approval-limit anomaly invoice is ${net}, expected 4985.00`);
    const vat = round2(net * k.vatRate);
    const created = addMinutes(job.signedOffAt, rng.int(1, 4));
    const row: Row = { id: invoiceId, customer_id: must(customerId.get(job.site.customerKey), "customer"), site_id: job.site.id, contract_id: must(contractId.get(job.site.customerKey), "contract"), status: "draft", issue_date: null, due_date: null, net_total: money(net), vat_rate: k.vatRate.toFixed(4), vat_total: money(vat), gross_total: money(round2(net + vat)), approved_by: null, approved_at: null, second_approved_by: null, second_approved_at: null, sent_at: null, created_at: created, created_by: U("platform"), updated_at: created };
    invoiceDrafts.push({ job, created, row, lines });
  }

  invoiceDrafts.sort((a, b) => a.created.getTime() - b.created.getTime());
  let limitInvoiceNumber = "";
  invoiceDrafts.forEach(({ job, row, lines }, i) => {
    const number = `INV-${String(k.numberStart + i)}`;
    row.invoice_number = number;
    t.invoice_lines.push(...lines);
    const cust = customerDef(job.site.customerKey);
    const cm = cust.clientManager;
    const net = Number(row.net_total);
    const gross = Number(row.gross_total);
    const signedDay = Math.floor((job.signedOffAt as Date).getTime() / 86_400_000);
    let approveDay = signedDay + rng.int(2, 6);
    while (!isWorkingDay(approveDay)) approveDay++;
    if (job.special === "approval_limit") approveDay = nextWorkingDay(signedDay + 2);
    // The false time claim must already be billed, or the auditor's evidence has nothing to show.
    if (job.special === "fake_arrival" && approveDay >= Math.floor(now.getTime() / 86_400_000)) approveDay = nextWorkingDay(signedDay + 2);
    const approvedAt = londonInstant(approveDay, rng.int(9 * 60, 16 * 60 + 30));
    if (job.special === "approval_limit") limitInvoiceNumber = number;
    const logAction = (action: string, user: string, at: Date) =>
      t.invoice_adjustments.push({ id: rng.uuid(), invoice_id: row.id, line_id: null, action, field: "status", old_value: null, new_value: null, reason: null, user_id: U(user), device_id: D(user), created_at: at });
    if (job.special === "pending_second") {
      const at = londonInstant(nextWorkingDay(signedDay + 1), 11 * 60 + 20);
      // The client manager gave the first approval; it waits for the Finance director's second (the access matrix).
      Object.assign(row, { status: "pending_second_approval", approved_by: U(cm), approved_at: at, updated_at: at, updated_by: U(cm), updated_device: D(cm) });
      logAction("approved", cm, at);
      t.invoices.push(row);
      return;
    }
    if (approvedAt >= now) { t.invoices.push(row); return; }
    row.status = "approved";
    row.approved_by = U(cm);
    row.approved_at = approvedAt;
    row.issue_date = isoFromDay(approveDay);
    row.due_date = isoFromDay(approveDay + cust.contract.termsDays);
    row.updated_at = approvedAt;
    row.updated_by = U(cm);
    row.updated_device = D(cm);
    let postAt = approvedAt;
    if (net > limit) {
      const second = addMinutes(approvedAt, rng.int(40, 300));
      if (second >= now) { row.status = "draft"; row.approved_by = null; row.approved_at = null; row.issue_date = null; row.due_date = null; t.invoices.push(row); return; }
      row.second_approved_by = U(fin);
      row.second_approved_at = second;
      logAction("second_approved", fin, second);
      row.updated_at = second;
      postAt = second;
    }
    logAction("approved", cm, approvedAt);
    const sentAt = addMinutes(postAt, rng.int(10, 26 * 60));
    if (sentAt < now) {
      row.status = "sent";
      row.sent_at = sentAt;
      row.updated_at = sentAt;
      logAction("sent", cm, sentAt);
    }
    post([
      { account: "1100", debit: gross },
      { account: job.jobType === "reactive" ? "4000" : "4010", credit: net },
      { account: "2200", credit: Number(row.vat_total) },
    ], { at: postAt, user: net > limit ? U(fin) : U(cm), device: net > limit ? D(fin) : D(cm), reason: `Invoice ${number} approved`, jobId: job.id, invoiceId: String(row.id) });
    if (row.status === "sent") {
      const due = approveDay + cust.contract.termsDays;
      const payDay = due + (cust.slowPayer ? rng.int(12, 55) : rng.int(-14, 6));
      const payAt = londonInstant(payDay, 10 * 60 + rng.int(0, 300));
      // A slow payer's invoices that fell due 31 to 45 days before the demo day are still held in their accounts
      // payable, so "overdue more than 30 days" always has an answer. A held payment still makes the draws posting
      // it would have made (a group id, then an id and an idempotency key per line: 5), so nothing after it moves.
      const held = cust.slowPayer && due <= today - 31 && due >= today - 45;
      if (payAt < now && job.special !== "approval_limit") {
        if (held) for (let n = 0; n < 5; n++) rng.uuid();
        else post([{ account: "1200", debit: gross }, { account: "1100", credit: gross }], { at: payAt, user: U(fin), device: D(fin), reason: `Payment received for ${number} (BACS)`, jobId: job.id, invoiceId: String(row.id) });
      }
    }
    t.invoices.push(row);
  });

  // No other invoice may sit in the GBP 4,900-5,000 band, so the anomaly is the only one there.
  if (k.plantedNearLimit) {
    const nearLimit = t.invoices.filter((r) => Number(r.net_total) >= 4900 && Number(r.net_total) <= limit);
    if (nearLimit.length !== 1) throw new Error(`Expected exactly one near-limit invoice, found ${nearLimit.length}. Change the seed.`);
  }
  return limitInvoiceNumber;
}

/** Supplier payments: each month's purchases are paid on the 28th of the next month. */
export function paySuppliers(k: BillingKit) {
  const { now, U, D, post, purchasesByMonth } = k;
  const fin = k.financeKey;
  for (const [month, total] of purchasesByMonth) {
    const [y, m] = month.split("-").map(Number) as [number, number];
    const payDay = dayFromIso(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-28`);
    const at = londonInstant(payDay, 11 * 60);
    if (at < now) post([{ account: "2100", debit: total }, { account: "1200", credit: total }], { at, user: U(fin), device: D(fin), reason: `Supplier payment: parts purchased ${month}` });
  }
}
