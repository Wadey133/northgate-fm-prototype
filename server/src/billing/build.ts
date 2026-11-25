// Builds the draft invoice for a signed-off job from recorded evidence only:
//  labour from the work_start/work_end events, call-out from the arrival event (reactive jobs),
//  parts from the job's stock movements, and every rate from the customer's contract.
import { randomUUID } from "node:crypto";
import type pg from "pg";

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export async function platformUser(client: pg.PoolClient | pg.Pool): Promise<string> {
  const r = await client.query("SELECT id FROM fm.users WHERE email = 'northgate.platform@northgatefm.example'");
  if (!r.rows[0]) throw new Error("Platform user missing");
  return r.rows[0].id as string;
}

/** Each company numbers its own invoices: Northgate FM Ltd from INV-100001, Northgate FM Ireland from INV-500001. */
export async function nextInvoiceNumber(client: pg.PoolClient, entityId: string): Promise<string> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('fm.invoice_number'))");
  const r = await client.query(
    `WITH s AS (SELECT CASE code WHEN 'NGFM-IE' THEN 500000 ELSE 100000 END AS base FROM fm.legal_entities WHERE id = $1)
     SELECT coalesce(max(substr(i.invoice_number, 5)::int), s.base) + 1 AS n
       FROM s LEFT JOIN fm.invoices i ON i.entity_id = $1 AND substr(i.invoice_number, 5)::int BETWEEN s.base + 1 AND s.base + 399999
      GROUP BY s.base`, [entityId]);
  if (!r.rows[0]) throw new Error("Unknown company for invoice numbering");
  return `INV-${String(r.rows[0].n).padStart(6, "0")}`;
}

export async function recalcTotals(client: pg.PoolClient, invoiceId: string) {
  await client.query(
    `UPDATE fm.invoices i SET net_total = t.net, vat_total = round(t.net * i.vat_rate, 2), gross_total = t.net + round(t.net * i.vat_rate, 2)
       FROM (SELECT coalesce(sum(line_total), 0) AS net FROM fm.invoice_lines WHERE invoice_id = $1) t
      WHERE i.id = $1`, [invoiceId]);
}

export async function buildDraftInvoice(client: pg.PoolClient, jobId: string, deviceId: string) {
  const existing = await client.query("SELECT DISTINCT invoice_id FROM fm.invoice_lines WHERE job_id = $1", [jobId]);
  if (existing.rows[0]) return { invoiceId: existing.rows[0].invoice_id as string, created: false };

  const j = (await client.query(
    `SELECT j.id, j.reference, j.job_type, j.site_id, s.customer_id, s.name AS site_name,
            c.id AS contract_id, c.hourly_rate, c.callout_fee, c.parts_markup_pct, c.entity_id, le.vat_rate
       FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id
       JOIN fm.contracts c ON c.customer_id = s.customer_id AND current_date BETWEEN c.starts_on AND c.ends_on
       JOIN fm.legal_entities le ON le.id = c.entity_id
      WHERE j.id = $1`, [jobId])).rows[0];
  if (!j) throw new Error("No active contract for this job's customer");

  const ev = (await client.query(
    `SELECT DISTINCT ON (event_type) id, event_type, occurred_at FROM fm.job_events
      WHERE job_id = $1 AND event_type IN ('arrived','work_start','work_end') ORDER BY event_type, seq`, [jobId])).rows;
  const byType = Object.fromEntries(ev.map((e) => [e.event_type, e])) as Record<string, { id: string; occurred_at: Date } | undefined>;
  const start = byType.work_start;
  const end = byType.work_end;
  if (!start || !end) throw new Error("Cannot invoice without work start and end events");

  const vatRate = Number(j.vat_rate); // the company's rate: UK 20%, Ireland 13.5% on repair and maintenance
  const markup = 1 + Number(j.parts_markup_pct) / 100;
  const rate = Number(j.hourly_rate);
  const invoiceId = randomUUID();
  const lines: { type: string; desc: string; qty: number; price: number; eventId?: string; movementId?: string }[] = [];

  if (j.job_type === "reactive" && byType.arrived) {
    lines.push({ type: "callout", desc: "Call-out (reactive attendance)", qty: 1, price: Number(j.callout_fee), eventId: byType.arrived.id });
  }
  const workedHours = (new Date(end.occurred_at).getTime() - new Date(start.occurred_at).getTime()) / 3_600_000;
  const hours = Math.max(0.5, Math.ceil(workedHours * 4) / 4);
  lines.push({ type: "labour", desc: `Labour: ${hours.toFixed(2)} h (from work start and work end events)`, qty: hours, price: rate, eventId: end.id });

  const parts = await client.query(
    `SELECT m.id, m.quantity, m.unit_cost, p.description FROM fm.stock_movements m JOIN fm.parts p ON p.id = m.part_id
      WHERE m.job_id = $1 AND m.to_type = 'site' ORDER BY m.seq`, [jobId]);
  for (const m of parts.rows) {
    lines.push({ type: "parts", desc: m.description, qty: Number(m.quantity), price: round2(Number(m.unit_cost) * markup), movementId: m.id });
  }

  const net = round2(lines.reduce((s, l) => s + round2(l.qty * l.price), 0));
  const vat = round2(net * vatRate);
  const number = await nextInvoiceNumber(client, j.entity_id);
  const platform = await platformUser(client);
  await client.query(
    `INSERT INTO fm.invoices (id, invoice_number, customer_id, site_id, contract_id, status, net_total, vat_rate, vat_total, gross_total, created_at, created_by, updated_device)
     VALUES ($1, $2, $3, $4, $5, 'draft', $6, $7, $8, $9, now(), $10, $11)`,
    [invoiceId, number, j.customer_id, j.site_id, j.contract_id, net.toFixed(2), vatRate.toFixed(4), vat.toFixed(2), round2(net + vat).toFixed(2), platform, deviceId]);
  let n = 0;
  for (const l of lines) {
    await client.query(
      `INSERT INTO fm.invoice_lines (invoice_id, line_no, job_id, line_type, description, quantity, unit_price, line_total, job_event_id, stock_movement_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [invoiceId, ++n, jobId, l.type, l.desc, l.qty.toFixed(2), l.price.toFixed(2), round2(l.qty * l.price).toFixed(2), l.eventId ?? null, l.movementId ?? null]);
  }
  return { invoiceId, number, created: true };
}
