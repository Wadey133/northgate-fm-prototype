// Contract fees (027): one draft invoice for a contract's fixed monthly fee, to be approved like any other. Its line cites
// the contract and the month; the database codes it (income by the contract's service line) and refuses a second fee for
// the same contract and month.
import type pg from "pg";
import { nextInvoiceNumber } from "./build.js";

const monthName = (m: string) => new Date(`${m}T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** month is the first of the month, YYYY-MM-01. Returns the new invoice's id and number. */
export async function buildFeeInvoice(client: pg.PoolClient, contractId: string, month: string, userId: string, deviceId: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(month)) throw new Error("A fee is for a month: YYYY-MM-01");
  const k = (await client.query(
    `SELECT c.id, c.customer_id, c.monthly_fee, c.entity_id, c.reference, v.name AS service, le.vat_rate,
            (SELECT s.id FROM fm.sites s WHERE s.customer_id = c.customer_id ORDER BY s.created_at, s.id LIMIT 1) AS site_id
       FROM fm.contracts c JOIN fm.seg5_values v ON v.code = c.service_line JOIN fm.legal_entities le ON le.id = c.entity_id WHERE c.id = $1`, [contractId])).rows[0];
  if (!k) throw new Error("Contract not found");
  if (!(Number(k.monthly_fee) > 0)) throw new Error(`Contract ${String(k.reference)} has no monthly fee`);
  if (!k.site_id) throw new Error(`Contract ${String(k.reference)}'s customer has no site`);
  const net = Number(k.monthly_fee), rate = Number(k.vat_rate), vat = Math.round(net * rate * 100) / 100;
  const number = await nextInvoiceNumber(client, k.entity_id as string);
  const inv = (await client.query(
    `INSERT INTO fm.invoices (invoice_number, customer_id, site_id, contract_id, status, net_total, vat_rate, vat_total, gross_total, created_at, created_by, updated_device)
     VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7, $8, now(), $9, $10) RETURNING id`,
    [number, k.customer_id, k.site_id, contractId, net.toFixed(2), rate.toFixed(4), vat.toFixed(2), (net + vat).toFixed(2), userId, deviceId])).rows[0].id as string;
  await client.query(
    `INSERT INTO fm.invoice_lines (invoice_id, line_no, line_type, description, quantity, unit_price, line_total, contract_id, period_month)
     VALUES ($1, 1, 'contract_fee', $2, 1, $3, $3, $4, $5)`,
    [inv, `${String(k.service)}: contract ${String(k.reference)}, ${monthName(month)}`, net.toFixed(2), contractId, month]);
  return { id: inv, number };
}
