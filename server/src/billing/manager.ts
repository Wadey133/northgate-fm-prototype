// Client manager and finance: dashboard, invoice evidence, adjustments with reasons, approval and ledger postings.
import { ACCOUNT, post } from "../ledger/post.js";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { progress } from "../engineer/journey.js";
import { nextInvoiceNumber, recalcTotals } from "./build.js";

export class ManagerError extends Error {
  constructor(message: string, public readonly status = 409) {
    super(message);
  }
}

export interface Approver {
  id: string;
  name: string;
  /** "finance" sees every customer of their company (sales_invoice.read for all); "client_manager" their own. */
  role: "client_manager" | "finance";
  /** From the access matrix: invoice.approve (all, own customers, or none) and invoice.approve_second (Finance director). */
  approveScope: "all" | "own" | null;
  approveSecond: boolean;
  device: string;
  /** The company this person works for: they approve only that company's invoices. */
  entityId: string | null;
  entityCode: string | null;
  currency: string | null;
}

const SYMBOL: Record<string, string> = { GBP: "£", EUR: "€" };
export const moneyText = (n: number, currency: string) => `${SYMBOL[currency] ?? ""}${n.toLocaleString("en-GB", { maximumFractionDigits: 0 })}`;

/**
 * May this person work on this customer's invoices? Client managers: their own customers. Finance: their company's.
 * A finance identity with no company is a read-only group viewer (auditor, records): it can read every company's
 * invoices, but approvalCheck and the database still refuse it any approval.
 */
function canManage(actor: Approver, row: { client_manager_id: unknown; entity_id: unknown }) {
  return actor.role === "finance" ? actor.entityId === null || row.entity_id === actor.entityId : row.client_manager_id === actor.id;
}

const APPROVER_SELECT = `SELECT u.id, u.display_name, u.role, u.entity_id, e.code AS entity_code, e.currency,
         fm.can(u.id, 'invoice.approve') AS approve_scope, fm.can(u.id, 'invoice.approve_second') IS NOT NULL AS approve_second,
         fm.can(u.id, 'sales_invoice.read') AS read_scope
  FROM fm.users u LEFT JOIN fm.legal_entities e ON e.id = u.entity_id`;
/** Anyone who can give a first or second approval appears in the "Acting as" list. */
const CAN_APPROVE = "(fm.can(u.id, 'invoice.approve') IS NOT NULL OR fm.can(u.id, 'invoice.approve_second') IS NOT NULL)";
const toApprover = (u: Record<string, unknown>, device: string): Approver => ({
  id: String(u.id), name: String(u.display_name), role: u.read_scope === "all" ? "finance" : "client_manager", device,
  approveScope: u.approve_scope === "all" || u.approve_scope === "own" ? u.approve_scope : null, approveSecond: u.approve_second === true,
  entityId: (u.entity_id as string | null) ?? null, entityCode: (u.entity_code as string | null) ?? null, currency: (u.currency as string | null) ?? null,
});

type Db = pg.Pool | pg.PoolClient;

export async function approvers(db: Db): Promise<Approver[]> {
  const r = await db.query(`${APPROVER_SELECT} WHERE ${CAN_APPROVE} AND u.is_active ORDER BY e.code DESC, u.role, u.display_name`);
  return r.rows.map((u) => toApprover(u, ""));
}

export async function resolveActor(db: Db, userId: string | undefined, device: string): Promise<Approver> {
  const fallback = process.env.DEMO_MANAGER ?? "Hannah Lowther";
  const r = userId && /^[0-9a-f-]{36}$/.test(userId)
    ? await db.query(`${APPROVER_SELECT} WHERE u.id = $1 AND ${CAN_APPROVE}`, [userId])
    : await db.query(`${APPROVER_SELECT} WHERE u.display_name = $1`, [fallback]);
  const u = r.rows[0];
  if (!u) throw new ManagerError("Unknown approver", 403);
  return toApprover(u, device);
}

// Client managers see their own customers; finance sees every customer of their own company.
const SCOPE = "(($1::text = 'finance' AND c.entity_id = $3::uuid) OR c.client_manager_id = $2::uuid)";

interface InvoiceRow {
  id: string;
  invoice_number: string;
  status: string;
  net_total: string;
  entity_id: string;
  entity_limit: string;
  currency: string;
  customer_id: string;
  client_manager_id: string;
  approved_by: string | null;
  schedulers: string[] | null;
  site_block: string | null;
  scheduler_names: string[] | null;
  job_refs: string[] | null;
}

export function approvalCheck(inv: InvoiceRow, actor: Approver): { allowed: boolean; reason: string | null; outcome: string | null } {
  const net = Number(inv.net_total);
  const limit = Number(inv.entity_limit);
  const isScheduler = (inv.schedulers ?? []).includes(actor.id);
  if (actor.entityId !== inv.entity_id) return { allowed: false, reason: "This invoice belongs to another company in the group.", outcome: null };
  if (!canManage(actor, inv)) return { allowed: false, reason: "This customer is managed by another client manager.", outcome: null };
  if (inv.status === "approved" || inv.status === "sent") return { allowed: false, reason: `Already ${inv.status}.`, outcome: null };
  if (inv.site_block) return { allowed: false, reason: inv.site_block, outcome: null };
  if (isScheduler) return { allowed: false, reason: `You scheduled ${(inv.job_refs ?? []).join(", ")}, so someone else must approve this invoice.`, outcome: null };
  if (inv.status === "pending_second_approval") {
    if (inv.approved_by === actor.id) return { allowed: false, reason: "You gave the first approval. A different person must give the second.", outcome: null };
    if (!actor.approveSecond) return { allowed: false, reason: "The second approval above the limit is the Finance director's.", outcome: null };
    return { allowed: true, reason: null, outcome: "Second approval: the invoice is approved and posted to the ledger." };
  }
  if (!actor.approveScope) return { allowed: false, reason: "The first approval is the client manager's or a Finance supervisor's; you give the second approval above the limit.", outcome: null };
  if (net > limit) return { allowed: true, reason: null, outcome: `Over the ${moneyText(limit, inv.currency)} limit: your approval is the first of two.` };
  return { allowed: true, reason: null, outcome: "Approves the invoice and posts it to the ledger." };
}

const INVOICE_SELECT = `
  SELECT i.*, fm.site_invoice_block(i.site_id) AS site_block, c.organisation_name AS customer, c.client_manager_id, s.name AS site_name, s.id AS site_id,
         le.code AS entity_code, le.name AS entity_name, le.approval_limit AS entity_limit, le.vat_note,
         ct.reference AS contract_ref, ct.hourly_rate, ct.callout_fee, ct.parts_markup_pct, ct.payment_terms_days, ct.monthly_fee, ct.service_line,
         (SELECT name FROM fm.seg5_values WHERE code = ct.service_line) AS service_line_name,
         ua.display_name AS approved_by_name, us.display_name AS second_approved_by_name,
         (SELECT array_agg(DISTINCT j.scheduled_by) FROM fm.invoice_lines l JOIN fm.jobs j ON j.id = l.job_id WHERE l.invoice_id = i.id) AS schedulers,
         (SELECT array_agg(DISTINCT u.display_name) FROM fm.invoice_lines l JOIN fm.jobs j ON j.id = l.job_id JOIN fm.users u ON u.id = j.scheduled_by WHERE l.invoice_id = i.id) AS scheduler_names,
         (SELECT array_agg(DISTINCT j.reference) FROM fm.invoice_lines l JOIN fm.jobs j ON j.id = l.job_id WHERE l.invoice_id = i.id) AS job_refs,
         (SELECT array_agg(DISTINCT j.title) FROM fm.invoice_lines l JOIN fm.jobs j ON j.id = l.job_id WHERE l.invoice_id = i.id) AS job_titles
    FROM fm.invoices i JOIN fm.customers c ON c.id = i.customer_id JOIN fm.sites s ON s.id = i.site_id
    JOIN fm.contracts ct ON ct.id = i.contract_id JOIN fm.legal_entities le ON le.id = i.entity_id
    LEFT JOIN fm.users ua ON ua.id = i.approved_by LEFT JOIN fm.users us ON us.id = i.second_approved_by`;

async function limitOf(db: Db, entityId: string | null): Promise<number> {
  return Number((await db.query("SELECT coalesce(fm.approval_limit_for($1), fm.approval_limit()) AS l", [entityId])).rows[0].l);
}

export async function dashboard(db: Db, actor: Approver) {
  const p = [actor.role, actor.id, actor.entityId];
  const limit = await limitOf(db, actor.entityId);
  const [customers, invoices, overdue, jobs, events] = await Promise.all([
    db.query(
      `SELECT c.id, c.organisation_name AS name, c.sector, (SELECT currency FROM fm.legal_entities e WHERE e.id = c.entity_id) AS currency,
              (SELECT count(*)::int FROM fm.sites s WHERE s.customer_id = c.id) AS sites,
              (SELECT count(*)::int FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id WHERE s.customer_id = c.id AND j.status NOT IN ('completed','cancelled')) AS open_jobs,
              (SELECT coalesce(sum(outstanding), 0) FROM fm.invoice_balances b WHERE b.customer_id = c.id) AS outstanding,
              (SELECT count(*)::int FROM fm.invoice_balances b WHERE b.customer_id = c.id AND b.is_overdue) AS overdue
         FROM fm.customers c WHERE ${SCOPE} ORDER BY c.organisation_name`, p),
    db.query(`${INVOICE_SELECT} WHERE i.status IN ('draft','pending_second_approval') AND ${SCOPE} ORDER BY i.created_at DESC`, p),
    db.query(
      `SELECT b.invoice_id AS id, b.invoice_number, c.organisation_name AS customer, s.name AS site_name, b.due_date, b.outstanding, i.currency,
              (current_date - b.due_date) AS days_overdue
         FROM fm.invoice_balances b JOIN fm.customers c ON c.id = b.customer_id JOIN fm.invoices i ON i.id = b.invoice_id JOIN fm.sites s ON s.id = i.site_id
        WHERE b.is_overdue AND ${SCOPE} ORDER BY b.due_date`, p),
    db.query(
      `SELECT j.id, j.reference, j.title, j.priority, j.job_type, j.status, j.scheduled_start, s.name AS site_name, s.id AS site_id,
              c.organisation_name AS customer, u.display_name AS engineer, a.tag AS asset_tag,
              (SELECT max(occurred_at) FROM fm.job_events e WHERE e.job_id = j.id) AS last_event_at
         FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.customers c ON c.id = s.customer_id
         JOIN fm.engineers e ON e.id = j.scheduled_engineer_id JOIN fm.users u ON u.id = e.user_id JOIN fm.assets a ON a.id = j.asset_id
        WHERE j.scheduled_start::date = current_date AND j.status <> 'cancelled' AND ${SCOPE}
        ORDER BY j.scheduled_start`, p),
    db.query(
      `SELECT e.id, e.seq, e.job_id, e.event_type, e.occurred_at, e.payload, j.reference, s.name AS site_name, u.display_name AS engineer
         FROM fm.job_events e JOIN fm.jobs j ON j.id = e.job_id JOIN fm.sites s ON s.id = j.site_id JOIN fm.customers c ON c.id = s.customer_id
         JOIN fm.users u ON u.id = e.user_id
        WHERE e.occurred_at >= current_date AND ${SCOPE}
        ORDER BY e.seq DESC LIMIT 25`, p),
  ]);

  const jobIds = jobs.rows.map((j) => j.id);
  const jobEvents = jobIds.length
    ? (await db.query("SELECT job_id, event_type, payload FROM fm.job_events WHERE job_id = ANY($1::uuid[])", [jobIds])).rows
    : [];
  const shapeInvoice = (i: InvoiceRow & Record<string, unknown>) => {
    const check = approvalCheck(i, actor);
    return {
      id: i.id, number: i.invoice_number, status: i.status, net: Number(i.net_total), gross: Number(i.gross_total), currency: i.currency,
      customer: i.customer, site: i.site_name, jobRefs: i.job_refs ?? [], jobTitles: i.job_titles ?? [], createdAt: i.created_at,
      approvedBy: i.approved_by_name, canApprove: check.allowed, blockedReason: check.reason, overLimit: Number(i.net_total) > Number(i.entity_limit),
    };
  };
  const rows = invoices.rows as (InvoiceRow & Record<string, unknown>)[];
  const readyToBill = rows.filter((i) => i.status === "draft").map(shapeInvoice);
  const awaiting = rows
    .filter((i) => {
      if (i.status === "pending_second_approval") return approvalCheck(i, actor).allowed;
      // Finance also picks up drafts the client manager is barred from approving (they scheduled the work).
      return actor.approveScope === "all" && (i.schedulers ?? []).includes(i.client_manager_id);
    })
    .map(shapeInvoice);

  return {
    me: { id: actor.id, name: actor.name, role: actor.role, entityCode: actor.entityCode, currency: actor.currency },
    limit,
    currency: actor.currency ?? "GBP",
    customers: customers.rows.map((c) => ({ id: c.id, name: c.name, sector: c.sector, sites: c.sites, openJobs: c.open_jobs, outstanding: Number(c.outstanding), overdue: c.overdue, currency: c.currency })),
    readyToBill,
    awaitingMyApproval: awaiting,
    overdue: overdue.rows.map((o) => ({ id: o.id, number: o.invoice_number, customer: o.customer, site: o.site_name, dueDate: o.due_date, daysOverdue: o.days_overdue, outstanding: Number(o.outstanding), currency: o.currency })),
    activity: jobs.rows.map((j) => {
      const pr = progress(jobEvents.filter((e) => e.job_id === j.id));
      return {
        id: j.id, reference: j.reference, title: j.title, priority: j.priority, jobType: j.job_type, status: j.status,
        scheduledStart: j.scheduled_start, site: j.site_name, siteId: j.site_id, customer: j.customer, engineer: j.engineer, asset: j.asset_tag,
        lastEventAt: j.last_event_at, step: pr.current,
      };
    }),
    events: events.rows.map((e) => ({ id: e.id, seq: e.seq, jobId: e.job_id, type: e.event_type, at: e.occurred_at, reference: e.reference, site: e.site_name, engineer: e.engineer, payload: e.payload })),
  };
}

export async function invoiceDetail(db: Db, invoiceId: string, actor: Approver) {
  const inv = (await db.query(`${INVOICE_SELECT} WHERE i.id = $1`, [invoiceId])).rows[0];
  if (!inv) throw new ManagerError("Invoice not found", 404);
  if (!canManage(actor, inv)) throw new ManagerError("This customer is managed by another client manager", 403);
  const limit = Number(inv.entity_limit);
  const [lines, adjustments, ledger, related] = await Promise.all([
    db.query("SELECT *, to_char(period_month, 'YYYY-MM-DD') AS period FROM fm.invoice_lines WHERE invoice_id = $1 ORDER BY line_no", [invoiceId]),
    db.query(
      `SELECT a.*, u.display_name AS user_name FROM fm.invoice_adjustments a JOIN fm.users u ON u.id = a.user_id
        WHERE a.invoice_id = $1 ORDER BY a.created_at, a.id`, [invoiceId]),
    db.query(
      `SELECT l.seq, l.entry_group, l.account AS account_code, l.account_name, l.code, l.debit, l.credit, l.reason, l.posted_at, l.hash, l.prev_hash, u.display_name AS user_name
         FROM fm.ledger_lines l JOIN fm.users u ON u.id = l.user_id
        WHERE l.invoice_id = $1 ORDER BY l.seq`, [invoiceId]),
    db.query("SELECT id, invoice_number, status, net_total FROM fm.invoices WHERE parent_invoice_id = $1 OR id = $2", [invoiceId, inv.parent_invoice_id]),
  ]);
  const jobIds = [...new Set(lines.rows.flatMap((l) => (l.job_id ? [l.job_id as string] : [])))];
  // A contract fee's evidence (027): the contract and its month, and the planned visits completed for the customer that month.
  const months = [...new Set(lines.rows.flatMap((l) => (l.line_type === "contract_fee" ? [l.period as string] : [])))];
  const visits = months.length ? (await db.query(
    `SELECT to_char(date_trunc('month', t.departed_at AT TIME ZONE 'Europe/London'), 'YYYY-MM-DD') AS month, j.reference, j.title, t.departed_at
       FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.job_time_on_site t ON t.job_id = j.id
      WHERE s.customer_id = $1 AND j.job_type = 'planned' AND t.departed_at IS NOT NULL
        AND to_char(date_trunc('month', t.departed_at AT TIME ZONE 'Europe/London'), 'YYYY-MM-DD') = ANY($2) ORDER BY t.departed_at`, [inv.customer_id, months])).rows : [];
  const [jobs, events, movements, attachments, checklists, documents] = await Promise.all([
    db.query(
      `SELECT j.id, j.reference, j.title, j.job_type, j.priority, u.display_name AS engineer, a.tag, a.name AS asset_name, a.asset_type,
              t.arrived_at, t.work_start_at, t.work_end_at, t.departed_at, t.work_hours, us.display_name AS scheduled_by
         FROM fm.jobs j JOIN fm.engineers e ON e.id = j.scheduled_engineer_id JOIN fm.users u ON u.id = e.user_id
         JOIN fm.assets a ON a.id = j.asset_id JOIN fm.job_time_on_site t ON t.job_id = j.id LEFT JOIN fm.users us ON us.id = j.scheduled_by
        WHERE j.id = ANY($1::uuid[])`, [jobIds]),
    db.query(
      `SELECT id, seq, job_id, event_type, occurred_at, latitude, longitude, location_accuracy_m, device_id, payload, hash, prev_hash
         FROM fm.job_events WHERE job_id = ANY($1::uuid[]) ORDER BY seq`, [jobIds]),
    db.query(
      `SELECT m.id, m.seq, m.job_id, m.quantity, m.unit_cost, m.from_type, m.to_type, m.occurred_at, m.reason, m.hash, p.catalogue_code, p.description, v.registration
         FROM fm.stock_movements m JOIN fm.parts p ON p.id = m.part_id LEFT JOIN fm.vans v ON v.id = m.from_van_id
        WHERE m.job_id = ANY($1::uuid[]) ORDER BY m.seq`, [jobIds]),
    db.query("SELECT id, job_id, job_event_id, kind, sha256, size_bytes FROM fm.job_attachments WHERE job_id = ANY($1::uuid[]) ORDER BY created_at", [jobIds]),
    db.query(
      `SELECT r.job_id, t.name, t.phase, t.items, r.answers, r.completed_at FROM fm.checklist_responses r JOIN fm.checklist_templates t ON t.id = r.template_id
        WHERE r.job_id = ANY($1::uuid[]) ORDER BY r.completed_at`, [jobIds]),
    db.query("SELECT id, job_id, reference, title, doc_type, sha256, size_bytes, created_at FROM fm.documents WHERE job_id = ANY($1::uuid[]) ORDER BY created_at", [jobIds]),
  ]);

  const evRows = events.rows;
  const evidenceFor = (l: Record<string, unknown>) => {
    if (l.line_type === "contract_fee") {
      const month = l.period as string;
      const done = visits.filter((v) => v.month === month);
      return { eventIds: [], movementId: null, fee: { contract: inv.contract_ref as string, month: month.slice(0, 7), serviceLine: inv.service_line_name as string, visits: done.map((v) => ({ reference: v.reference as string, title: v.title as string, at: v.departed_at as Date })) } };
    }
    if (l.line_type === "labour") {
      const end = evRows.find((e) => e.id === l.job_event_id);
      const start = evRows.find((e) => e.job_id === l.job_id && e.event_type === "work_start");
      return { eventIds: [start?.id, end?.id].filter(Boolean), movementId: null };
    }
    if (l.line_type === "parts") {
      const used = evRows.find((e) => e.event_type === "part_used" && e.payload.stock_movement_id === l.stock_movement_id);
      return { eventIds: used ? [used.id] : [], movementId: l.stock_movement_id };
    }
    return { eventIds: [l.job_event_id].filter(Boolean), movementId: null };
  };

  const check = approvalCheck(inv, actor);
  return {
    me: { id: actor.id, name: actor.name, role: actor.role },
    limit,
    invoice: {
      id: inv.id, number: inv.invoice_number, status: inv.status, billingMode: inv.billing_mode, customer: inv.customer, site: inv.site_name, siteId: inv.site_id,
      currency: inv.currency, entity: { code: inv.entity_code, name: inv.entity_name, vatNote: inv.vat_note },
      contract: { reference: inv.contract_ref, hourlyRate: Number(inv.hourly_rate), callout: Number(inv.callout_fee), markupPct: Number(inv.parts_markup_pct), termsDays: inv.payment_terms_days, monthlyFee: Number(inv.monthly_fee), serviceLine: inv.service_line_name as string },
      net: Number(inv.net_total), vat: Number(inv.vat_total), gross: Number(inv.gross_total), vatRate: Number(inv.vat_rate),
      issueDate: inv.issue_date, dueDate: inv.due_date, createdAt: inv.created_at, sentAt: inv.sent_at,
      approvedBy: inv.approved_by_name, approvedAt: inv.approved_at, secondApprovedBy: inv.second_approved_by_name, secondApprovedAt: inv.second_approved_at,
      schedulers: inv.scheduler_names ?? [], parentId: inv.parent_invoice_id,
    },
    approval: { ...check, overLimit: Number(inv.net_total) > limit, canEdit: inv.status === "draft" && canManage(actor, inv), canSend: inv.status === "approved", canWithdraw: inv.status === "approved" || inv.status === "pending_second_approval" },
    lines: lines.rows.map((l) => ({
      id: l.id, lineNo: l.line_no, jobId: l.job_id, type: l.line_type, description: l.description,
      quantity: Number(l.quantity), unitPrice: Number(l.unit_price), total: Number(l.line_total), evidence: evidenceFor(l),
    })),
    jobs: jobs.rows,
    events: evRows.map((e) => ({ id: e.id, seq: e.seq, jobId: e.job_id, type: e.event_type, at: e.occurred_at, lat: e.latitude === null ? null : Number(e.latitude), lng: e.longitude === null ? null : Number(e.longitude), accuracy: e.location_accuracy_m === null ? null : Number(e.location_accuracy_m), deviceId: e.device_id, payload: e.payload, hash: e.hash, prevHash: e.prev_hash })),
    movements: movements.rows.map((m) => ({ id: m.id, seq: m.seq, jobId: m.job_id, code: m.catalogue_code, description: m.description, quantity: m.quantity, unitCost: Number(m.unit_cost), from: m.from_type === "van" ? `Van ${m.registration}` : m.from_type, to: m.to_type, at: m.occurred_at, hash: m.hash })),
    attachments: attachments.rows,
    checklists: checklists.rows,
    documents: documents.rows,
    adjustments: adjustments.rows.map((a) => ({ id: a.id, action: a.action, lineId: a.line_id, field: a.field, oldValue: a.old_value, newValue: a.new_value, reason: a.reason, user: a.user_name, at: a.created_at })),
    ledger: ledger.rows.map((l) => ({ seq: l.seq, group: l.entry_group, account: l.account_code, accountName: l.account_name, code: l.code, debit: Number(l.debit), credit: Number(l.credit), reason: l.reason, at: l.posted_at, user: l.user_name, hash: l.hash })),
    related: related.rows.filter((r) => r.id !== inv.id).map((r) => ({ id: r.id, number: r.invoice_number, status: r.status, net: Number(r.net_total), relation: r.id === inv.parent_invoice_id ? "parent" : "follow-on" })),
  };
}

// ------------------------------------------------------------------ writes

async function inTx<T>(pool: pg.Pool, actor: Approver, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.user_id', $1, true), set_config('app.device_id', $2, true)", [actor.id, actor.device]);
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    const e = err as { code?: string; message: string };
    if (e.code === "23514" || e.code === "42501") throw new ManagerError(e.message, 409);
    throw err;
  } finally {
    c.release();
  }
}

async function lockInvoice(c: pg.PoolClient, invoiceId: string) {
  await c.query("SELECT id FROM fm.invoices WHERE id = $1 FOR UPDATE", [invoiceId]);
  const inv = (await c.query(`${INVOICE_SELECT} WHERE i.id = $1`, [invoiceId])).rows[0];
  if (!inv) throw new ManagerError("Invoice not found", 404);
  return inv;
}

const log = (c: pg.PoolClient, a: { invoiceId: string; lineId?: string | null; action: string; field?: string | null; oldValue?: string | null; newValue?: string | null; reason?: string | null }, actor: Approver) =>
  c.query(
    `INSERT INTO fm.invoice_adjustments (invoice_id, line_id, action, field, old_value, new_value, reason, user_id, device_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [a.invoiceId, a.lineId ?? null, a.action, a.field ?? null, a.oldValue ?? null, a.newValue ?? null, a.reason ?? null, actor.id, actor.device]);

function requireReason(reason: unknown): string {
  const r = typeof reason === "string" ? reason.trim() : "";
  if (r.length < 10) throw new ManagerError("Give a reason of at least 10 characters", 422);
  return r.slice(0, 500);
}

export async function adjustLine(pool: pg.Pool, actor: Approver, invoiceId: string, lineId: string, body: { quantity?: number; unitPrice?: number; reason?: string }) {
  const reason = requireReason(body.reason);
  return inTx(pool, actor, async (c) => {
    const inv = await lockInvoice(c, invoiceId);
    if (!canManage(actor, inv)) throw new ManagerError("This customer is managed by another client manager", 403);
    if (inv.status !== "draft") throw new ManagerError("Only draft invoices can be adjusted. Withdraw the approval first.");
    const line = (await c.query("SELECT * FROM fm.invoice_lines WHERE id = $1 AND invoice_id = $2", [lineId, invoiceId])).rows[0];
    if (!line) throw new ManagerError("Line not found", 404);
    const qty = body.quantity === undefined ? Number(line.quantity) : Number(body.quantity);
    const price = body.unitPrice === undefined ? Number(line.unit_price) : Number(body.unitPrice);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 10_000) throw new ManagerError("Quantity must be more than 0", 422);
    if (!Number.isFinite(price) || price < 0 || price > 100_000) throw new ManagerError("Unit price must be 0 or more", 422);
    const changes: [string, string, string][] = [];
    if (qty.toFixed(2) !== Number(line.quantity).toFixed(2)) changes.push(["quantity", Number(line.quantity).toFixed(2), qty.toFixed(2)]);
    if (price.toFixed(2) !== Number(line.unit_price).toFixed(2)) changes.push(["unit_price", Number(line.unit_price).toFixed(2), price.toFixed(2)]);
    if (!changes.length) throw new ManagerError("Nothing changed", 422);
    await c.query("UPDATE fm.invoice_lines SET quantity = $2, unit_price = $3, line_total = round($2::numeric * $3::numeric, 2) WHERE id = $1",
      [lineId, qty.toFixed(2), price.toFixed(2)]);
    for (const [field, oldValue, newValue] of changes) await log(c, { invoiceId, lineId, action: "line_adjusted", field, oldValue, newValue, reason }, actor);
    await recalcTotals(c, invoiceId);
    return { ok: true };
  });
}

async function postApproval(c: pg.PoolClient, inv: Record<string, unknown>, actor: Approver) {
  const byJob = (await c.query(
    `SELECT l.job_id, j.job_type, sum(l.line_total) AS net FROM fm.invoice_lines l JOIN fm.jobs j ON j.id = l.job_id WHERE l.invoice_id = $1 GROUP BY l.job_id, j.job_type ORDER BY min(l.line_no)`,
    [inv.id])).rows;
  // Contract fees (027): income on the codes the line already carries (account by service line, site, customer, contract).
  const fees = (await c.query(
    `SELECT seg2, seg3, seg4, seg5, seg6, seg7, seg8, sum(line_total) AS net FROM fm.invoice_lines WHERE invoice_id = $1 AND line_type = 'contract_fee'
      GROUP BY seg2, seg3, seg4, seg5, seg6, seg7, seg8 ORDER BY min(line_no)`, [inv.id])).rows;
  const totals = (await c.query("SELECT net_total, vat_total, gross_total FROM fm.invoices WHERE id = $1", [inv.id])).rows[0];
  const first = (byJob[0]?.job_id as string | undefined) ?? null;
  await post(c, {
    type: "SAL", reason: `Invoice ${String(inv.invoice_number)} approved`, userId: actor.id, deviceId: actor.device, invoiceId: String(inv.id), jobId: first,
    lines: [
      { account: ACCOUNT.debtors, debit: totals.gross_total },
      ...byJob.map((t) => ({ account: t.job_type === "reactive" ? ACCOUNT.reactiveIncome : ACCOUNT.plannedIncome, credit: t.net as string, jobId: t.job_id as string })),
      ...fees.map((f) => ({ account: f.seg2 as string, credit: f.net as string, costCentre: f.seg3, location: f.seg4, serviceLine: f.seg5, subAnalysis: f.seg6, contractOrJob: f.seg7, intercompany: f.seg8 })),
      { account: ACCOUNT.vatOutput, credit: totals.vat_total },
    ],
  });
}

export async function approve(pool: pg.Pool, actor: Approver, invoiceId: string, body: { deferLineIds?: string[]; deferReason?: string }) {
  return inTx(pool, actor, async (c) => {
    let inv = await lockInvoice(c, invoiceId);
    const limit = Number(inv.entity_limit);
    let followOn: string | null = null;

    const defer = Array.isArray(body.deferLineIds) ? body.deferLineIds.filter((x) => typeof x === "string") : [];
    if (defer.length) {
      if (inv.status !== "draft") throw new ManagerError("Partial billing is chosen before the first approval");
      const reason = requireReason(body.deferReason);
      const all = (await c.query("SELECT id FROM fm.invoice_lines WHERE invoice_id = $1", [invoiceId])).rows.map((r) => r.id as string);
      if (!defer.every((d) => all.includes(d))) throw new ManagerError("Unknown line", 422);
      if (defer.length >= all.length) throw new ManagerError("Bill at least one line now", 422);
      const check = approvalCheck(inv, actor);
      if (!check.allowed) throw new ManagerError(check.reason ?? "Not allowed");
      const newId = randomUUID();
      const number = await nextInvoiceNumber(c, inv.entity_id);
      await c.query(
        `INSERT INTO fm.invoices (id, invoice_number, customer_id, site_id, contract_id, status, net_total, vat_rate, vat_total, gross_total, created_at, created_by, parent_invoice_id, updated_device)
         SELECT $2, $3, customer_id, site_id, contract_id, 'draft', 0, vat_rate, 0, 0, now(), $4, id, $5 FROM fm.invoices WHERE id = $1`,
        [invoiceId, newId, number, actor.id, actor.device]);
      for (const lineId of defer) {
        await log(c, { invoiceId, lineId, action: "line_deferred", field: "invoice", oldValue: String(inv.invoice_number), newValue: number, reason }, actor);
        await c.query("UPDATE fm.invoice_lines SET invoice_id = $2 WHERE id = $1", [lineId, newId]);
      }
      await log(c, { invoiceId: newId, action: "created_from_partial", field: "parent", oldValue: null, newValue: String(inv.invoice_number), reason }, actor);
      await recalcTotals(c, invoiceId);
      await recalcTotals(c, newId);
      await c.query("UPDATE fm.invoices SET billing_mode = 'partial' WHERE id = $1", [invoiceId]);
      followOn = number;
      inv = await lockInvoice(c, invoiceId);
    }

    const check = approvalCheck(inv, actor);
    if (!check.allowed) throw new ManagerError(check.reason ?? "Not allowed");
    const terms = Number(inv.payment_terms_days);
    if (inv.status === "draft" && Number(inv.net_total) > limit) {
      await c.query("UPDATE fm.invoices SET status = 'pending_second_approval', approved_by = $2, approved_at = now() WHERE id = $1", [invoiceId, actor.id]);
      await log(c, { invoiceId, action: "approved", field: "status", oldValue: "draft", newValue: "pending_second_approval" }, actor);
      return { status: "pending_second_approval", followOn };
    }
    if (inv.status === "draft") {
      await c.query(
        "UPDATE fm.invoices SET status = 'approved', approved_by = $2, approved_at = now(), issue_date = current_date, due_date = current_date + $3::int WHERE id = $1",
        [invoiceId, actor.id, terms]);
      await log(c, { invoiceId, action: "approved", field: "status", oldValue: "draft", newValue: "approved" }, actor);
    } else {
      await c.query(
        "UPDATE fm.invoices SET status = 'approved', second_approved_by = $2, second_approved_at = now(), issue_date = current_date, due_date = current_date + $3::int WHERE id = $1",
        [invoiceId, actor.id, terms]);
      await log(c, { invoiceId, action: "second_approved", field: "status", oldValue: "pending_second_approval", newValue: "approved" }, actor);
    }
    await postApproval(c, inv, actor);
    return { status: "approved", followOn };
  });
}

export async function send(pool: pg.Pool, actor: Approver, invoiceId: string) {
  return inTx(pool, actor, async (c) => {
    const inv = await lockInvoice(c, invoiceId);
    if (!canManage(actor, inv)) throw new ManagerError("This customer is managed by another client manager", 403);
    if (inv.status !== "approved") throw new ManagerError("Only approved invoices can be sent");
    await c.query("UPDATE fm.invoices SET status = 'sent', sent_at = now() WHERE id = $1", [invoiceId]);
    await log(c, { invoiceId, action: "sent", field: "status", oldValue: "approved", newValue: "sent" }, actor);
    return { status: "sent" };
  });
}

/** Withdraws an approval that has not been sent. Ledger postings are reversed by new entries, never edited. */
export async function withdraw(pool: pg.Pool, actor: Approver, invoiceId: string, body: { reason?: string }) {
  const reason = requireReason(body.reason);
  return inTx(pool, actor, async (c) => {
    const inv = await lockInvoice(c, invoiceId);
    if (!canManage(actor, inv)) throw new ManagerError("This customer is managed by another client manager", 403);
    if (inv.status !== "approved" && inv.status !== "pending_second_approval") throw new ManagerError(inv.status === "sent" ? "Sent invoices need a credit note, not a withdrawal" : "Nothing to withdraw");
    // Reversed line by line with the original segments, group by group.
    const balances = (await c.query(
      `SELECT account, seg3, seg4, seg5, seg6, seg7, seg8, job_id, sum(debit) - sum(credit) AS bal, (array_agg(entry_group ORDER BY seq DESC))[1] AS entry_group
         FROM fm.ledger_lines WHERE invoice_id = $1 AND account IN ('2210','3310','5110','5120')
        GROUP BY account, seg3, seg4, seg5, seg6, seg7, seg8, job_id HAVING sum(debit) - sum(credit) <> 0`, [invoiceId])).rows;
    if (balances.length) {
      const of = [...new Set(balances.map((b) => b.entry_group as string))];
      if (of.length !== 1) throw new ManagerError("This approval was posted in more than one group and cannot be reversed automatically");
      await post(c, {
        type: "as reversed", reason: `Reversal: approval of ${String(inv.invoice_number)} withdrawn (${reason})`, userId: actor.id, deviceId: actor.device, invoiceId, reversesGroup: of[0]!,
        lines: balances.map((b) => {
          const bal = Number(b.bal);
          return { account: b.account as string, costCentre: b.seg3, location: b.seg4, serviceLine: b.seg5, subAnalysis: b.seg6, contractOrJob: b.seg7, intercompany: b.seg8, jobId: b.job_id as string | null,
            debit: bal < 0 ? -bal : 0, credit: bal > 0 ? bal : 0 };
        }),
      });
    }
    await c.query(
      `UPDATE fm.invoices SET status = 'draft', approved_by = NULL, approved_at = NULL, second_approved_by = NULL, second_approved_at = NULL,
              issue_date = NULL, due_date = NULL WHERE id = $1`, [invoiceId]);
    await log(c, { invoiceId, action: "approval_withdrawn", field: "status", oldValue: String(inv.status), newValue: "draft", reason }, actor);
    return { status: "draft", reversed: balances.length > 0 };
  });
}

export async function siteRecord(db: Db, siteId: string, actor: Approver) {
  const site = (await db.query(
    `SELECT s.id, s.name, s.site_type, s.uprn, (SELECT x.reference FROM fm.registry_exceptions x WHERE x.id = s.exception_id AND s.uprn IS NULL) AS exception_ref, s.latitude, s.longitude, c.organisation_name AS customer, c.client_manager_id, c.entity_id,
            l.building_name, l.street, l.locality, l.town, l.county, l.postcode
       FROM fm.sites s JOIN fm.customers c ON c.id = s.customer_id LEFT JOIN fm.site_address_lookup l ON l.uprn = s.uprn WHERE s.id = $1`, [siteId])).rows[0];
  if (!site) throw new ManagerError("Site not found", 404);
  if (!canManage(actor, site)) throw new ManagerError("This site belongs to another client manager's customer", 403);
  const [documents, assets, jobs, aps] = await Promise.all([
    db.query(
      `SELECT d.id, d.reference, d.title, d.doc_type, d.version, d.sha256, d.size_bytes, d.created_at, j.reference AS job_reference, a.tag AS asset_tag
         FROM fm.documents d LEFT JOIN fm.jobs j ON j.id = d.job_id LEFT JOIN fm.assets a ON a.id = d.asset_id
        WHERE d.site_id = $1 ORDER BY d.created_at DESC`, [siteId]),
    db.query("SELECT id, tag, name, asset_type, make, model, condition_grade FROM fm.assets WHERE site_id = $1 ORDER BY tag", [siteId]),
    db.query(
      `SELECT j.id, j.reference, j.title, j.job_type, j.status, j.scheduled_start, a.tag FROM fm.jobs j JOIN fm.assets a ON a.id = j.asset_id
        WHERE j.site_id = $1 ORDER BY j.scheduled_start DESC LIMIT 12`, [siteId]),
    db.query("SELECT label, three_word_label, instructions FROM fm.access_points WHERE site_id = $1 ORDER BY is_primary DESC", [siteId]),
  ]);
  return {
    site: { id: site.id, name: site.name, type: site.site_type, customer: site.customer, uprn: site.uprn ?? `not verified (${site.exception_ref})`, address: site.uprn ? [site.building_name, site.street, site.locality, site.town, site.county, site.postcode].filter(Boolean).join(", ") : "Address not verified yet: use the map pin" },
    accessPoints: aps.rows, documents: documents.rows, assets: assets.rows, jobs: jobs.rows,
  };
}
