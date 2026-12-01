// Data IO reversals (Prompt 19d): a reversal batch names documents of one loaded batch, and loading it posts the exact
// opposite of each, with the original's segments, on the day it is loaded. It is staged, approved and loaded like any
// batch, but made by the app rather than uploaded. Each document is reversed once; afterwards its number can be used
// again. The database checks all of it (024).
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { post } from "../ledger/post.js";
import type { LoadContext, Loaded, LoadRow } from "./finance.js";
import type { ImportType, StagedRow } from "./types.js";

export const REVERSIBLE = ["purchase_invoices", "journals", "fuel_card_uk", "fuel_card_ie"];
export const REVERSAL_HEADERS = ["Document", "Batch", "Reason"];
type Kind = "purchase_invoice" | "journal" | "fuel_statement";
export interface Reversible { kind: Kind; id: string; number: string; label: string; net: number; total: number; group: string; batchId: string; reversedBy: string | null; pending: string | null }

/** The documents a loaded batch made, whether each is reversed, and by which batch one is waiting to be. */
export async function reversibleOf(db: pg.Pool | pg.PoolClient, batchIds: string[]): Promise<Reversible[]> {
  if (!batchIds.length) return [];
  const r = await db.query(
    `SELECT x.*, rb.reference AS reversed_by,
            (SELECT p.reference FROM fm.import_batches p JOIN fm.import_rows q ON q.batch_id = p.id AND q.outcome <> 'error'
              WHERE p.import_type = 'reversal' AND p.status IN ('staged','approved') AND p.reverses_batch = x.batch_id AND q.raw ->> 'Document' = x.number LIMIT 1) AS pending
       FROM (SELECT 'purchase_invoice' AS kind, i.id, i.number, o.name || ' ' || i.supplier_ref AS label, i.net, i.gross AS total, i.entry_group AS grp, i.batch_id, d.batch_id AS rev
               FROM fm.purchase_invoices i JOIN fm.registry_organisations o ON o.id = i.organisation_id LEFT JOIN fm.document_reversals d ON d.purchase_invoice_id = i.id WHERE i.batch_id = ANY($1::uuid[])
             UNION ALL
             SELECT 'journal', j.id, j.number, j.reference || ': ' || j.reason, j.total, j.total, j.entry_group, j.batch_id, d.batch_id
               FROM fm.journals j LEFT JOIN fm.document_reversals d ON d.journal_id = j.id WHERE j.batch_id = ANY($1::uuid[])
             UNION ALL
             SELECT 'fuel_statement', b.id, b.reference, b.file_name, (SELECT sum(t.net) FROM fm.fuel_card_transactions t WHERE t.import_batch_id = b.id), (SELECT sum(t.gross) FROM fm.fuel_card_transactions t WHERE t.import_batch_id = b.id), b.posting_group, b.id, d.batch_id
               FROM fm.import_batches b LEFT JOIN fm.document_reversals d ON d.fuel_batch_id = b.id WHERE b.id = ANY($1::uuid[]) AND b.status = 'loaded' AND b.import_type LIKE 'fuel_card%' AND b.posting_group IS NOT NULL) x
       LEFT JOIN fm.import_batches rb ON rb.id = x.rev ORDER BY x.number`, [batchIds]);
  return r.rows.map((x) => ({ kind: x.kind, id: x.id, number: x.number, label: x.label, net: Number(x.net), total: Number(x.total), group: x.grp, batchId: x.batch_id, reversedBy: x.reversed_by ?? null, pending: x.pending ?? null }) as Reversible);
}

async function batchIdsOf(db: pg.Pool | pg.PoolClient, rows: Record<string, string>[]) {
  const refs = [...new Set(rows.map((r) => r.Batch ?? ""))];
  return (await db.query("SELECT id FROM fm.import_batches WHERE reference = ANY($1::text[])", [refs])).rows.map((x) => x.id as string);
}

export const reversalType = (): ImportType => ({
  code: "reversal", label: "Reversal", description: "The opposite of a loaded batch, or of some of its documents.", subject: "transaction", entityCode: null, provider: null, headers: REVERSAL_HEADERS,
  internal: true, documents: "reversal",
  async stage(db, rows): Promise<StagedRow[]> {
    const docs = new Map((await reversibleOf(db, await batchIdsOf(db, rows))).map((d) => [d.number, d]));
    const seen = new Set<string>();
    return rows.map((raw, i) => {
      const d = docs.get(raw.Document ?? "");
      const errors: string[] = [];
      if (!d) errors.push(`${raw.Document || "This"} is not a document of ${raw.Batch}`);
      else if (d.reversedBy) errors.push(`${d.number} is already reversed (${d.reversedBy})`);
      else if (seen.has(d.number)) errors.push(`${d.number} appears twice`);
      if (!raw.Reason || raw.Reason.trim().length < 10) errors.push("Give a reason (at least a few words)");
      if (d) seen.add(d.number);
      return { rowNo: i + 1, raw, outcome: errors.length ? "error" : "ok", messages: errors,
        mapped: errors.length || !d ? null : { doc: d.number, label: `${d.number} ${d.label}`, effect: "reversed", record_type: d.kind, net: d.net.toFixed(2), total: d.total.toFixed(2) } };
    });
  },
  async load(c, ctx: LoadContext, rows: LoadRow[]): Promise<Loaded> {
    const docs = new Map((await reversibleOf(c, await batchIdsOf(c, rows.map((r) => r.raw)))).map((d) => [d.number, d]));
    const out: Loaded = { rows: new Map(), totals: { reversed: 0, total: 0 } };
    for (const r of rows) {
      const d = docs.get(r.raw.Document!);
      if (!d) throw new JourneyError(`${r.raw.Document} cannot be found`, 409);
      const lines = (await c.query("SELECT seg2, seg3, seg4, seg5, seg6, seg7, seg8, job_id, debit, credit FROM fm.ledger_entries WHERE entry_group = $1 ORDER BY seq", [d.group])).rows;
      const entryGroup = await post(c, {
        type: "as reversed", reason: `Reversal of ${d.number}: ${r.raw.Reason}`, userId: ctx.id, deviceId: ctx.device, entityId: ctx.entityId, reversesGroup: d.group,
        lines: lines.map((l) => ({ account: l.seg2, debit: l.credit, credit: l.debit, costCentre: l.seg3, location: l.seg4, serviceLine: l.seg5, subAnalysis: l.seg6, contractOrJob: l.seg7, intercompany: l.seg8, jobId: l.job_id })),
      });
      await c.query(
        `INSERT INTO fm.document_reversals (kind, purchase_invoice_id, journal_id, fuel_batch_id, original_group, entry_group, batch_id, reason, created_by, created_device)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [d.kind, d.kind === "purchase_invoice" ? d.id : null, d.kind === "journal" ? d.id : null, d.kind === "fuel_statement" ? d.id : null, d.group, entryGroup, ctx.batchId, r.raw.Reason, ctx.id, ctx.device]);
      out.rows.set(r.row_no, { effect: "reversed", recordType: d.kind, recordKey: d.number, label: d.label });
      out.totals.reversed! += 1;
      out.totals.total = Math.round((out.totals.total! + d.total) * 100) / 100;
    }
    return out;
  },
});
