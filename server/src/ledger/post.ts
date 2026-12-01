// The one way the app posts to the ledger (part 3b): a balanced group of lines, each on a natural account (seg2). The
// database fills the segments the job, invoice and site answer, checks the account's rules, and balances the group at
// commit. A caller gives only what nothing else says: a supplier, a depot, a van, a cost centre.
import { randomUUID } from "node:crypto";
import type pg from "pg";

/** The natural accounts the app posts to (the chart is in migration 019). */
export const ACCOUNT = {
  vanStock: "2110", debtors: "2210", vatInput: "2420", creditors: "3110", vatOutput: "3310",
  plannedIncome: "5110", reactiveIncome: "5120", partsUsed: "6210", fuel: "6410", vehicleMaintenance: "6430",
} as const;
export const COST_CENTRE = { fleet: "2400" } as const;

/** What kind of posting it is (journal_types in migration 025). */
export type JournalType = "SAL" | "REC" | "PUR" | "PAY" | "FUE" | "STK" | "FLT" | "JNL";

export interface Line {
  account: string;
  debit?: number | string;
  credit?: number | string;
  jobId?: string | null;
  costCentre?: string | null;
  location?: string | null;
  serviceLine?: string | null;
  subAnalysis?: string | null;
  contractOrJob?: string | null;
  intercompany?: string | null;
}

export interface Posting {
  /** "as reversed": a reversal takes the type of what it reverses, filled by the database. */
  type: JournalType | "as reversed";
  lines: Line[];
  reason: string;
  userId: string;
  deviceId: string;
  entityId?: string | null;
  invoiceId?: string | null;
  jobId?: string | null;
  /** A reversal names the group it reverses, and its lines keep that group's segments. */
  reversesGroup?: string | null;
  /** Idempotency key stem, so a retried request cannot post twice. */
  key?: string;
}

const amount = (v: number | string | undefined) => (Math.round(Number(v ?? 0) * 100) / 100).toFixed(2);

/** Posts inside the caller's transaction. Lines of nothing are skipped. Returns the group. */
export async function post(c: pg.PoolClient, p: Posting): Promise<string> {
  const group = randomUUID();
  let n = 0;
  for (const l of p.lines) {
    const debit = amount(l.debit), credit = amount(l.credit);
    if (Number(debit) === 0 && Number(credit) === 0) continue;
    n++;
    await c.query(
      `INSERT INTO fm.ledger_entries (entry_group, seg2, seg3, seg4, seg5, seg6, seg7, seg8, debit, credit, job_id, invoice_id, entity_id, reverses_group, reason, posted_at, user_id, device_id, idempotency_key, journal_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, now(), $16, $17, $18, $19)`,
      [group, l.account, l.costCentre ?? null, l.location ?? null, l.serviceLine ?? null, l.subAnalysis ?? null, l.contractOrJob ?? null, l.intercompany ?? null, debit, credit,
        l.jobId ?? p.jobId ?? null, p.invoiceId ?? null, p.entityId ?? null, p.reversesGroup ?? null, p.reason, p.userId, p.deviceId,
        p.key ? `${p.key}:ledger:${n}` : `${p.deviceId}:${randomUUID()}`, p.type === "as reversed" ? null : p.type]);
  }
  return group;
}

/** The supplier code of the organisation that supplies parts or fuel to a company, or of a given organisation. */
export async function supplierCode(c: pg.PoolClient, o: { purpose: "parts" | "fuel"; entityId: string } | { organisationId: string | null }): Promise<string | null> {
  const r = "purpose" in o
    ? await c.query("SELECT fm.supplier_code(organisation_id) AS code FROM fm.posting_suppliers WHERE purpose = $1 AND entity_id = $2", [o.purpose, o.entityId])
    : await c.query("SELECT fm.supplier_code($1) AS code", [o.organisationId]);
  return (r.rows[0]?.code as string | null | undefined) ?? null;
}
