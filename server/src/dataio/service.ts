// Data IO version 3: one person stages a file and every row is checked; another excludes any failed rows with a reason,
// then approves or rejects; a loader loads the approved batch by its batch number or load reference. A batch loads whole
// or not at all. Every step is in the append-only, hash-chained import log (import_events), and the database enforces the
// order and who may take each step. The file is kept exactly as received.
import { ACCOUNT, COST_CENTRE, post, supplierCode } from "../ledger/post.js";
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { REVERSAL_HEADERS, REVERSIBLE, reversibleOf } from "./reversal.js";
import { JourneyError } from "../engineer/service.js";
import { importType, IMPORT_TYPES, parseCsv, PROVIDERS, toCsv, FUEL_IE_LAYOUT, FUEL_UK_LAYOUT, type ImportType, type StagedRow } from "./types.js";

export interface ImportActor { id: string; name: string; role: string; entityId: string | null; device: string; stages: Subject[]; approves: Subject[]; loads: Subject[]; stageTypes: string[]; approveSecond: boolean; approveJournals: boolean; reverses: string[]; archives: boolean }
export type Subject = ImportType["subject"];
const SUBJECTS: Subject[] = ["transaction", "master"];
const APPROVER: Record<Subject, string> = { transaction: "Finance supervisor or director", master: "Data steward" };
const LOADER: Record<Subject, string> = { transaction: "Transaction loader", master: "Master data loader" };
const subjectOf = (type: unknown): Subject => {
  const t = importType(String(type));
  if (!t) throw new JourneyError("Unknown kind of file", 409);
  return t.subject;
};

// From the access matrix: who stages a transaction file (Data IO operator, AP, AR and GL clerks) and who approves it
// (Finance supervisor or director); the Transaction loader loads. Master data: operators and data stewards stage, a data
// steward approves, the Master data loader loads.
const CAPS = SUBJECTS.map((x) => `fm.can(u.id, 'batch.stage_${x}') IS NOT NULL AS stage_${x}, fm.holds_level(u.id, 'batch.approve_${x}', ARRAY['A']) AS approve_${x}, fm.holds_level(u.id, 'batch.load_${x}', ARRAY['X']) AS load_${x}`).join(", ")
  + ", fm.can(u.id, 'purchase_invoice.enter') IS NOT NULL AS enter_purchase, fm.can(u.id, 'journal.post') IS NOT NULL AS post_journal, fm.holds_level(u.id, 'invoice.approve_second', ARRAY['A']) AS approve_second, fm.holds_level(u.id, 'journal.approve', ARRAY['A']) AS approve_journals, fm.holds_level(u.id, 'batch.stage_reversal', ARRAY['W']) AS stage_reversal, fm.holds_level(u.id, 'batch.archive', ARRAY['W']) AS archives";
const ANY = SUBJECTS.flatMap((x) => [`stage_${x}`, `approve_${x}`, `load_${x}`]).join(" OR ");
/** A clerk stages only their own side: purchase invoices by AP, journals by GL. A Data IO operator (both stage rights) stages any. */
const mayStage = (r: Record<string, unknown>, t: ImportType) => Boolean(r[`stage_${t.subject}`])
  && (!t.stageNeeds || (r.stage_transaction && r.stage_master) || Boolean(r[t.stageNeeds === "journal.post" ? "post_journal" : "enter_purchase"]));
/** Purchase invoices and fuel are the AP side, journals the GL side; a Data IO operator stages any reversal. */
const mayReverse = (r: Record<string, unknown>, type: string) => Boolean(r.stage_reversal) && Boolean((r.stage_transaction && r.stage_master) || (type === "journals" ? r.post_journal : r.enter_purchase));
const rights = (r: Record<string, unknown>) => ({ reverses: REVERSIBLE.filter((t) => mayReverse(r, t)), archives: Boolean(r.archives), stageTypes: IMPORT_TYPES.filter((t) => !t.internal && mayStage(r, t)).map((t) => t.code as string), approveSecond: Boolean(r.approve_second), approveJournals: Boolean(r.approve_journals), stages: SUBJECTS.filter((x) => r[`stage_${x}`]), approves: SUBJECTS.filter((x) => r[`approve_${x}`]), loads: SUBJECTS.filter((x) => r[`load_${x}`]) });

/** People who may stage, approve or load imports (the demo picker). */
export async function importPeople(db: pg.Pool) {
  const r = await db.query(
    `SELECT * FROM (SELECT u.id, u.display_name, u.role, e.code AS entity_code, ${CAPS} FROM fm.users u LEFT JOIN fm.legal_entities e ON e.id = u.entity_id WHERE u.is_active) x
      WHERE ${ANY} OR archives ORDER BY entity_code DESC NULLS LAST, approve_transaction, display_name`);
  return r.rows.map((u) => ({ id: u.id as string, name: u.display_name as string, role: u.role as string, entityCode: (u.entity_code as string | null) ?? null, ...rights(u) }));
}

export async function importActor(db: pg.Pool | pg.PoolClient, userId: unknown, device: string): Promise<ImportActor> {
  if (typeof userId !== "string" || !/^[0-9a-f-]{36}$/.test(userId)) throw new JourneyError("Choose who is acting", 400);
  const r = (await db.query(`SELECT u.id, u.display_name, u.role, u.entity_id, ${CAPS} FROM fm.users u WHERE u.id = $1`, [userId])).rows[0];
  const can = r ? rights(r) : null;
  if (!r || !can || !(can.stages.length || can.approves.length || can.loads.length)) throw new JourneyError("Only people who stage, approve or load batches can use imports", 403);
  return { id: r.id, name: r.display_name, role: r.role, entityId: r.entity_id, device, ...can };
}

async function logEvent(c: pg.PoolClient, batchId: string, type: string, actor: ImportActor, payload: Record<string, unknown>, lookupTerm: string | null = null) {
  await c.query(
    `INSERT INTO fm.import_events (batch_id, event_type, occurred_at, user_id, device_id, idempotency_key, payload, lookup_term) VALUES ($1, $2, now(), $3, $4, $5, $6, $7)`,
    [batchId, type, actor.id, actor.device, `${actor.device}:${randomUUID()}`, JSON.stringify(payload), lookupTerm]);
}

async function entityOf(c: pg.Pool | pg.PoolClient, t: ImportType): Promise<string | null> {
  return t.entityCode ? ((await c.query("SELECT id FROM fm.legal_entities WHERE code = $1", [t.entityCode])).rows[0]?.id ?? null) : null;
}

function checkCompany(actor: ImportActor, entityId: string | null) {
  if (entityId && actor.entityId && actor.entityId !== entityId) throw new JourneyError("This file belongs to the other company: someone from that company must handle it", 403);
}

/** Keep the file, check every row and stage the batch, inside the caller's transaction. */
async function createBatch(c: pg.PoolClient, actor: ImportActor, t: ImportType, o: { entityId: string | null; fileName: string; bytes: Buffer; sha: string; rows: Record<string, string>[]; loadReference: string | null; reversesBatch?: string }) {
  const { entityId, fileName, bytes, sha, rows, loadReference } = o;
  await c.query("SELECT pg_advisory_xact_lock(hashtext('fm.import_reference'))");
  if (loadReference && (await c.query("SELECT 1 FROM fm.import_batches WHERE lower(load_reference) = lower($1) AND status NOT IN ('rejected','failed')", [loadReference])).rowCount) {
    throw new JourneyError(`Load reference ${loadReference} is already in use by another batch`, 409);
  }
  const staged = await t.stage(c, rows, actor);
  const count = (o: StagedRow["outcome"]) => staged.filter((r) => r.outcome === o).length;
  const n = (await c.query("SELECT coalesce(max(substr(reference, 5)::int), 0) + 1 AS n FROM fm.import_batches")).rows[0].n as number;
  const reference = `IMP-${String(n).padStart(6, "0")}`;
  const id = randomUUID();
  await c.query(
    `INSERT INTO fm.import_batches (id, reference, import_type, entity_id, file_name, file_sha256, status, row_count, ok_rows, warning_rows, error_rows, uploaded_by, uploaded_device, load_reference, reverses_batch)
     VALUES ($1, $2, $3, $4, $5, $6, 'staged', $7, $8, $9, $10, $11, $12, $13, $14)`,
    [id, reference, t.code, entityId, fileName, sha, staged.length, count("ok"), count("warning"), count("error"), actor.id, actor.device, loadReference, o.reversesBatch ?? null]);
  await c.query("INSERT INTO fm.import_files (batch_id, mime_type, size_bytes, sha256, content) VALUES ($1, 'text/csv', $2, $3, $4)", [id, bytes.length, sha, bytes]);
  for (let i = 0; i < staged.length; i += 1000) {
    const chunk = staged.slice(i, i + 1000);
    await c.query(
      `INSERT INTO fm.import_rows (batch_id, row_no, raw, mapped, outcome, messages)
       SELECT $1, * FROM unnest($2::int[], $3::jsonb[], $4::jsonb[], $5::text[], $6::jsonb[])`,
      [id, chunk.map((r) => r.rowNo), chunk.map((r) => JSON.stringify(r.raw)), chunk.map((r) => (r.mapped ? JSON.stringify(r.mapped) : null)), chunk.map((r) => r.outcome), chunk.map((r) => JSON.stringify(r.messages))]);
  }
  await logEvent(c, id, "uploaded", actor, { file_name: fileName, file_sha256: sha, rows: staged.length, ok: count("ok"), warnings: count("warning"), errors: count("error"), ...(loadReference ? { load_reference: loadReference } : {}) });
  return { id, reference, staged, count };
}

/** Upload: keep the file, map and check every row, and stage it for a second person to approve. */
export async function stageImport(pool: pg.Pool, actor: ImportActor, input: { type: string; fileName: string; content: string; loadReference?: string }) {
  const t = importType(input.type);
  if (!t || t.internal) throw new JourneyError("Choose what kind of file this is", 400);
  if (!actor.stages.includes(t.subject)) throw new JourneyError(t.subject === "master" ? "Staging master data needs the Data IO operator or Data steward role" : "Staging a file needs the Data IO operator role (or an AP, AR or GL clerk)", 403);
  if (!actor.stageTypes.includes(t.code)) throw new JourneyError(t.stageNeeds === "journal.post" ? "Staging journals needs a GL clerk or a Data IO operator" : "Staging purchase invoices needs an AP clerk or a Data IO operator", 403);
  const fileName = String(input.fileName ?? "").trim().slice(0, 200) || "upload.csv";
  const bytes = Buffer.from(String(input.content ?? ""), "utf8");
  if (bytes.length === 0) throw new JourneyError("The file is empty", 400);
  if (bytes.length > 5_000_000) throw new JourneyError("Files up to 5 MB, please", 400);
  const { headers, rows } = parseCsv(bytes.toString("utf8"));
  const missing = t.headers.filter((h) => !headers.includes(h));
  if (missing.length) throw new JourneyError(`This doesn't look like a "${t.label}" file: missing column${missing.length > 1 ? "s" : ""} ${missing.join(", ")}`, 422);
  if (!rows.length) throw new JourneyError("The file has a header but no rows", 422);
  if (rows.length > 20_000) throw new JourneyError("Up to 20,000 rows per file, please", 422);
  const loadReference = String(input.loadReference ?? "").trim() || null;
  if (loadReference && (loadReference.length < 3 || loadReference.length > 50)) throw new JourneyError("A load reference is 3 to 50 characters", 422);
  if (loadReference && /^IMP-/i.test(loadReference)) throw new JourneyError("A load reference can't look like a batch number (IMP-)", 422);
  const entityId = t.entityOf ? await t.entityOf(pool, rows) : await entityOf(pool, t);
  checkCompany(actor, entityId);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const { id, reference, staged, count } = await createBatch(c, actor, t, { entityId, fileName, bytes, sha, rows, loadReference });
    await c.query("COMMIT");
    return { id, reference, loadReference, rows: staged.length, ok: count("ok"), warnings: count("warning"), errors: count("error") };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

async function inTx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** The batch, locked, for someone about to decide on it. */
async function toDecide(c: pg.PoolClient, actor: ImportActor, batchId: string, what: string) {
  const b = (await c.query("SELECT * FROM fm.import_batches WHERE id = $1 FOR UPDATE", [batchId])).rows[0];
  if (!b) throw new JourneyError("Import not found", 404);
  if (b.uploaded_by === actor.id) throw new JourneyError(`You uploaded this file, so someone else must ${what}`, 409);
  const subject = subjectOf(b.import_type);
  if (!actor.approves.includes(subject)) throw new JourneyError(`Deciding on this batch needs a ${APPROVER[subject]}`, 403);
  checkCompany(actor, b.entity_id);
  return b as Record<string, unknown> & { reference: string; status: string };
}

/** The approver leaves out failed rows, with a reason. (A row can't be fixed here: it is fixed in a new batch.) */
export async function excludeRows(pool: pg.Pool, actor: ImportActor, batchId: string, rows: number[] | "all", why: string) {
  const reason = String(why ?? "").trim().slice(0, 300);
  if (reason.length < 5) throw new JourneyError("Say why the rows are left out (a few words)", 422);
  return inTx(pool, async (c) => {
    const b = await toDecide(c, actor, batchId, "exclude its rows");
    if (b.status !== "staged") throw new JourneyError(`${b.reference} has already been ${b.status}`, 409);
    const r = await c.query(
      `UPDATE fm.import_rows SET excluded_by = $2, excluded_at = now(), excluded_reason = $3
        WHERE batch_id = $1 AND outcome = 'error' AND excluded_by IS NULL AND ($4::int[] IS NULL OR row_no = ANY($4)) RETURNING row_no`,
      [batchId, actor.id, reason, rows === "all" ? null : rows]);
    if (!r.rowCount) throw new JourneyError("No failed rows to exclude", 409);
    const done = r.rows.map((x) => Number(x.row_no)).sort((x, y) => x - y);
    await logEvent(c, batchId, "row_excluded", actor, { rows: done, reason });
    return { reference: b.reference, excluded: done };
  });
}

/** A second person approves. Nothing is loaded: the batch waits for a loader. */
export async function approveImport(pool: pg.Pool, actor: ImportActor, batchId: string) {
  return inTx(pool, async (c) => {
    const b = await toDecide(c, actor, batchId, "approve it");
    if (b.status !== "staged") throw new JourneyError(`${b.reference} has already been ${b.status}`, 409);
    const n = (await c.query("SELECT count(*) FILTER (WHERE outcome = 'error' AND excluded_by IS NULL)::int AS open, count(*) FILTER (WHERE outcome = 'error')::int AS excluded, count(*) FILTER (WHERE outcome <> 'error')::int AS good FROM fm.import_rows WHERE batch_id = $1", [batchId])).rows[0];
    if (n.open > 0) throw new JourneyError(`${n.open} failed row${n.open === 1 ? "" : "s"} must be excluded with a reason first, or the batch rejected`, 409);
    if (n.good === 0) throw new JourneyError("There are no good rows to load: reject the batch", 409);
    const source = b.reverses_batch ? (await c.query("SELECT import_type FROM fm.import_batches WHERE id = $1", [b.reverses_batch])).rows[0].import_type : b.import_type;
    if (source === "journals" && !actor.approveJournals) throw new JourneyError("Approving journals needs a Finance supervisor or director", 403);
    if (!actor.approveSecond && (await c.query("SELECT fm.import_over_limit($1) AS over", [batchId])).rows[0].over) throw new JourneyError("An invoice in this batch is above the company's approval limit: a Finance director must approve it", 403);
    await c.query("UPDATE fm.import_batches SET status = 'approved', decided_by = $2, decided_at = now(), decided_device = $3 WHERE id = $1", [batchId, actor.id, actor.device]);
    await logEvent(c, batchId, "approved", actor, { rows: n.good, excluded: n.excluded });
    return { reference: b.reference, toLoad: n.good as number, excluded: n.excluded as number };
  });
}

/** The one live batch a term names: its batch number or load reference, exactly. None, or more than one, loads nothing. */
async function findBatch(db: pg.Pool | pg.PoolClient, term: string, lock = false) {
  const t = String(term ?? "").trim();
  if (t.length < 3 || t.length > 50) throw new JourneyError("Enter a batch number (IMP-000123) or a load reference", 422);
  const r = (await db.query(
    `SELECT * FROM fm.import_batches WHERE lower(reference) = lower($1) OR (lower(load_reference) = lower($1) AND status NOT IN ('rejected','failed'))${lock ? " FOR UPDATE" : ""}`, [t])).rows;
  if (r.length === 0) throw new JourneyError(`Nothing matches "${t}". Check the batch number or load reference.`, 404);
  if (r.length > 1) throw new JourneyError(`"${t}" matches more than one batch. Use the batch number.`, 409);
  const b = r[0] as Record<string, unknown> & { id: string; reference: string; status: string };
  if (b.status === "staged") throw new JourneyError(`${b.reference} is waiting for approval`, 409);
  if (b.status === "rejected") throw new JourneyError(`${b.reference} was rejected`, 409);
  if (b.status === "failed") throw new JourneyError(`${b.reference} failed to load: fix it in a new batch`, 409);
  return { batch: b, term: t };
}

function checkLoader(actor: ImportActor, b: Record<string, unknown>) {
  const subject = subjectOf(b.import_type);
  if (!actor.loads.includes(subject)) throw new JourneyError(`Loading this batch needs the ${LOADER[subject]} role`, 403);
  checkCompany(actor, (b.entity_id as string | null) ?? null);
}

/** What the loader sees before confirming: the batch, its rows, totals, exclusions and approver. */
export async function lookupBatch(db: pg.Pool, term: string) {
  const { batch } = await findBatch(db, term);
  const [b, t] = await Promise.all([
    db.query(`${BATCH_SELECT} WHERE b.id = $1`, [batch.id]),
    db.query(
      `SELECT count(*) FILTER (WHERE outcome <> 'error')::int AS good, count(*) FILTER (WHERE excluded_by IS NOT NULL)::int AS excluded,
              sum((mapped ->> 'net')::numeric) FILTER (WHERE outcome <> 'error') AS net, sum((mapped ->> 'vat')::numeric) FILTER (WHERE outcome <> 'error') AS vat,
              sum((mapped ->> 'gross')::numeric) FILTER (WHERE outcome <> 'error') AS gross FROM fm.import_rows WHERE batch_id = $1`, [batch.id]),
  ]);
  const n = t.rows[0];
  const money = (v: unknown) => (v === null ? null : Number(v));
  return { changes: await changesOf(db, batch.id), documents: await documentsOf(db, batch), import: shapeBatch(b.rows[0]), toLoad: n.good as number, excluded: n.excluded as number, net: money(n.net), vat: money(n.vat), gross: money(n.gross), currency: batch.entity_id ? (b.rows[0].entity_code === "NGFM-IE" ? "EUR" : "GBP") : null };
}

/** What a master data batch changes: rows to add, rename, retire and so on (none for transactions). */
async function changesOf(db: pg.Pool, id: string): Promise<{ effect: string; n: number }[]> {
  return (await db.query("SELECT mapped ->> 'effect' AS effect, count(*)::int AS n FROM fm.import_rows WHERE batch_id = $1 AND outcome <> 'error' AND mapped ? 'effect' AND NOT mapped ? 'doc' GROUP BY 1 ORDER BY 1", [id])).rows as { effect: string; n: number }[];
}

/** What a finance batch makes: how many documents, and their total. */
async function documentsOf(db: pg.Pool, b: Record<string, unknown>): Promise<{ noun: string; n: number; total: number; currency: string; overLimit: boolean } | null> {
  const t = importType(String(b.import_type));
  if (!t?.documents) return null;
  const r = (await db.query(
    `SELECT count(DISTINCT r.mapped ->> 'doc')::int AS n, coalesce(sum((r.mapped ->> $2)::numeric), 0) AS total, (SELECT currency FROM fm.legal_entities WHERE id = $3) AS currency, fm.import_over_limit($1) AS over
       FROM fm.import_rows r WHERE r.batch_id = $1 AND r.outcome <> 'error'`, [b.id, t.documents === "journal" ? "debit" : t.documents === "reversal" ? "total" : "gross", b.entity_id])).rows[0];
  return { noun: t.documents, n: r.n as number, total: Number(r.total), currency: r.currency as string, overLimit: r.over as boolean };
}

/** Thrown inside a load to undo it: the batch is then marked failed, with the reason, in its own transaction. */
class LoadFailed extends Error {}

/**
 * A loader loads an approved batch, whole, in one transaction. The rows are checked again first, because something else
 * may have been loaded since approval: if any now fails, nothing is loaded and the batch is marked failed. Loading a
 * batch that is already loaded changes nothing and returns its record.
 */
export async function loadBatch(pool: pg.Pool, actor: ImportActor, input: string) {
  if (!actor.loads.length) throw new JourneyError("Loading a batch needs a loader role", 403);
  let failing: { id: string; reference: string; term: string } | null = null;
  try {
    return await inTx(pool, async (c) => {
      // One load at a time: the check below then sees everything an earlier load added.
      await c.query("SELECT pg_advisory_xact_lock(hashtext('fm.import_load'))");
      const { batch: b, term } = await findBatch(c, input, true);
      checkLoader(actor, b);
      if (b.status === "loaded") return { id: b.id, reference: b.reference, loaded: Number(b.loaded_rows), already: true };
      failing = { id: b.id, reference: b.reference, term };
      const rows = (await c.query("SELECT row_no, raw, mapped FROM fm.import_rows WHERE batch_id = $1 AND outcome <> 'error' ORDER BY row_no", [b.id])).rows as { row_no: number; raw: Record<string, string>; mapped: Record<string, unknown> }[];
      const t = importType(String(b.import_type));
      if (!t) throw new JourneyError("Unknown kind of file", 409);
      const bad = (await t.stage(c, rows.map((r) => r.raw), actor)).map((r, i) => ({ row: rows[i]!.row_no, r })).filter((x) => x.r.outcome === "error");
      if (bad.length) throw new LoadFailed(`${bad.length} row${bad.length === 1 ? "" : "s"} no longer pass${bad.length === 1 ? "es" : ""} the checks: ${bad.slice(0, 3).map((x) => `row ${x.row} (${x.r.messages[0] ?? "error"})`).join(", ")}${bad.length > 3 ? "…" : ""}`);
      const totals = t.load ? await loadDocuments(c, actor, b, t.load, rows) : t.apply ? await applyRows(c, actor, b, t.apply, rows) : await writeRows(c, actor, b, rows);
      await c.query("UPDATE fm.import_rows SET loaded = true WHERE batch_id = $1 AND outcome <> 'error' AND NOT loaded", [b.id]);
      await c.query("UPDATE fm.import_batches SET status = 'loaded', loaded_rows = $2, loaded_by = $3, loaded_at = now(), loaded_device = $4, lookup_term = $5, posting_group = $6 WHERE id = $1", [b.id, rows.length, actor.id, actor.device, term, b.posting_group ?? null]);
      await logEvent(c, b.id, "loaded", actor, { loaded: rows.length, ...totals }, term);
      return { id: b.id, reference: b.reference, loaded: rows.length, already: false };
    });
  } catch (err) {
    const f = failing as { id: string; reference: string; term: string } | null;
    // Entered some other way while this was loading: the database's own "once" rule refused it.
    const clash = (err as { code?: string }).code === "23505";
    if (!f || !(err instanceof LoadFailed || clash)) throw err;
    const reason = (clash ? "Something in it was entered at the same moment" : (err as Error).message).slice(0, 500);
    await inTx(pool, async (c) => {
      await c.query("UPDATE fm.import_batches SET status = 'failed', failure_reason = $2 WHERE id = $1 AND status = 'approved'", [f.id, reason]);
      await logEvent(c, f.id, "failed", actor, { reason }, f.term);
    });
    throw new JourneyError(`${f.reference} was not loaded. ${reason}. Fix it in a new batch.`, 409);
  }
}

/** Number and post an approved finance batch's documents, and record what each row became. */
async function loadDocuments(c: pg.PoolClient, actor: ImportActor, b: Record<string, unknown> & { id: string }, load: NonNullable<ImportType["load"]>, rows: { row_no: number; raw: Record<string, string>; mapped: Record<string, unknown> }[]): Promise<Record<string, number>> {
  const done = await load(c, { id: actor.id, device: actor.device, batchId: b.id, entityId: b.entity_id as string }, rows);
  for (const [rowNo, x] of done.rows) {
    await c.query("UPDATE fm.import_rows SET loaded = true, effect = $3, record_type = $4, record_key = $5 WHERE batch_id = $1 AND row_no = $2", [b.id, rowNo, x.effect, x.recordType, x.recordKey]);
  }
  await c.query("SET CONSTRAINTS ALL IMMEDIATE"); // each document is checked against its lines and posting here, while its batch is still approved
  return done.totals;
}

/** Carry out an approved master data batch's rows, in file order, and record what each did. */
async function applyRows(c: pg.PoolClient, actor: ImportActor, b: Record<string, unknown> & { id: string; reference: string }, apply: NonNullable<ImportType["apply"]>, rows: { row_no: number; raw: Record<string, string> }[]): Promise<Record<string, number>> {
  const approvedBy = (await c.query("SELECT display_name FROM fm.users WHERE id = $1", [b.decided_by])).rows[0]?.display_name as string | undefined;
  const totals: Record<string, number> = {};
  for (const r of rows) {
    const x = await apply(c, { ...actor, batch: b.reference, approvedBy }, r.raw);
    await c.query("UPDATE fm.import_rows SET loaded = true, effect = $3, record_type = $4, record_key = $5 WHERE batch_id = $1 AND row_no = $2", [b.id, r.row_no, x.effect, x.recordType, x.recordKey]);
    totals[x.effect] = (totals[x.effect] ?? 0) + 1;
  }
  return totals;
}

/** Write an approved batch's rows to the live tables, and post what they cost. Returns the totals for the log. */
async function writeRows(c: pg.PoolClient, actor: ImportActor, b: Record<string, unknown> & { id: string; reference: string }, rows: { row_no: number; mapped: Record<string, any> }[]): Promise<Record<string, number>> { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (b.import_type === "fx_rates") {
    for (const r of rows) {
      await c.query("INSERT INTO fm.fx_rates (rate_date, from_currency, to_currency, rate, source, import_batch_id) VALUES ($1, $2, $3, $4, $5, $6)",
        [r.mapped.rate_date, r.mapped.from_currency, r.mapped.to_currency, r.mapped.rate, `Import ${b.reference}`, b.id]);
    }
    return {};
  }
  let net = 0, vat = 0, gross = 0;
  for (const r of rows) {
    const m = r.mapped;
    await c.query(
      `INSERT INTO fm.fuel_card_transactions (provider, provider_ref, card_id, van_id, entity_id, currency, transacted_at, site_name, site_postcode, product, quantity, unit, unit_price, net, vat, gross,
                                              entered_registration, entered_odometer, import_batch_id, row_no)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
      [m.provider, m.provider_ref, m.card_id, m.van_id, b.entity_id, m.currency, m.transacted_at, m.site_name, m.site_postcode, m.product, m.quantity, m.unit, m.unit_price, m.net, m.vat, m.gross,
        m.entered_registration, m.entered_odometer, b.id, r.row_no]);
    net += Number(m.net); vat += Number(m.vat); gross += Number(m.gross);
  }
  // Fuel is a cost of each van's depot; the whole statement is owed to the card provider.
  const supplier = await supplierCode(c, { purpose: "fuel", entityId: b.entity_id as string });
  if (!supplier) throw new JourneyError("The fuel card provider is not linked to an organisation in the registry", 409);
  const byDepot = (await c.query(
    "SELECT fm.depot_location(v.depot) AS location, sum(f.net) AS net FROM fm.fuel_card_transactions f JOIN fm.vans v ON v.id = f.van_id WHERE f.import_batch_id = $1 GROUP BY 1 ORDER BY 1", [b.id])).rows;
  const posted = await post(c, {
    type: "FUE", reason: `Fuel card statement ${b.reference} (${importType(String(b.import_type))?.provider ?? "provider"}, ${rows.length} transactions)`, userId: actor.id, deviceId: actor.device, entityId: b.entity_id as string,
    lines: [
      ...byDepot.map((x) => ({ account: ACCOUNT.fuel, debit: x.net as string, costCentre: COST_CENTRE.fleet, location: x.location as string })),
      { account: ACCOUNT.vatInput, debit: vat },
      { account: ACCOUNT.creditors, credit: gross, subAnalysis: supplier },
    ],
  });
  b.posting_group = posted; // recorded on the batch with the load, so the statement can be reversed
  const r2 = (v: number) => Math.round(v * 100) / 100;
  return { net: r2(net), vat: r2(vat), gross: r2(gross) };
}

/** Stage a reversal of a loaded batch, or of some of its documents. The app makes the file: one row per document. */
export async function startReversal(pool: pg.Pool, actor: ImportActor, batchId: string, documents: string[] | "all", why: string) {
  const reason = String(why ?? "").trim().slice(0, 300);
  if (reason.length < 10) throw new JourneyError("Say why it is reversed (at least a few words)", 422);
  return inTx(pool, async (c) => {
    const b = (await c.query("SELECT * FROM fm.import_batches WHERE id = $1 FOR UPDATE", [batchId])).rows[0];
    if (!b) throw new JourneyError("Import not found", 404);
    if (!REVERSIBLE.includes(b.import_type)) throw new JourneyError("A batch of this kind can't be reversed", 409);
    if (b.status !== "loaded") throw new JourneyError("Only a loaded batch can be reversed", 409);
    if (!actor.reverses.includes(b.import_type)) throw new JourneyError(b.import_type === "journals" ? "Reversing journals needs a GL clerk or a Data IO operator" : "Reversing this needs an AP clerk or a Data IO operator", 403);
    checkCompany(actor, b.entity_id);
    const docs = await reversibleOf(c, [batchId]);
    if (!docs.length) throw new JourneyError("This batch was set up with the demo data and is already paid: it can't be reversed", 409);
    const open = docs.filter((d) => !d.reversedBy && !d.pending);
    const chosen = documents === "all" ? open : docs.filter((d) => documents.includes(d.number));
    if (documents !== "all" && chosen.length !== new Set(documents).size) throw new JourneyError("Choose documents of this batch", 422);
    const taken = chosen.find((d) => d.reversedBy || d.pending);
    if (taken) throw new JourneyError(taken.reversedBy ? `${taken.number} is already reversed (${taken.reversedBy})` : `${taken.number} is already waiting to be reversed (${taken.pending})`, 409);
    if (!chosen.length) throw new JourneyError("Nothing is left to reverse", 409);
    const t = importType("reversal")!;
    const rows = chosen.map((d) => ({ Document: d.number, Batch: b.reference as string, Reason: reason }));
    const bytes = Buffer.from(toCsv(REVERSAL_HEADERS, rows.map((r) => [r.Document, r.Batch, r.Reason])), "utf8");
    const r = await createBatch(c, actor, t, { entityId: b.entity_id, fileName: `reversal-of-${b.reference}.csv`, bytes, sha: createHash("sha256").update(bytes).digest("hex"), rows, loadReference: null, reversesBatch: batchId });
    return { id: r.id, reference: r.reference, documents: chosen.map((d) => d.number) };
  });
}

/** Hide a settled batch from the list, or show it again. Nothing is removed. */
export async function archiveBatch(pool: pg.Pool, actor: ImportActor, batchId: string, action: "archived" | "restored", why: string) {
  const reason = String(why ?? "").trim().slice(0, 300);
  if (!actor.archives) throw new JourneyError("Archiving needs a Finance supervisor, Finance director or Data steward", 403);
  if (reason.length < 5) throw new JourneyError("Say why (a few words)", 422);
  return inTx(pool, async (c) => {
    const b = (await c.query("SELECT status, reference, entity_id, fm.import_archived(id) AS archived FROM fm.import_batches WHERE id = $1 FOR UPDATE", [batchId])).rows[0];
    if (!b) throw new JourneyError("Import not found", 404);
    checkCompany(actor, b.entity_id);
    if (b.status === "staged" || b.status === "approved") throw new JourneyError("Only a loaded, rejected or failed batch can be archived", 409);
    if (b.archived === (action === "archived")) throw new JourneyError(`${b.reference} is ${b.archived ? "already archived" : "not archived"}`, 409);
    await c.query("INSERT INTO fm.import_archive_actions (batch_id, action, reason, acted_by, device_id) VALUES ($1, $2, $3, $4, $5)", [batchId, action, reason, actor.id, actor.device]);
    await logEvent(c, batchId, action, actor, { reason });
    return { reference: b.reference as string, archived: action === "archived" };
  });
}

/** An approver rejects the whole batch, with a reason: while it is staged, or approved but not loaded. The file and rows stay on record. */
export async function rejectImport(pool: pg.Pool, actor: ImportActor, batchId: string, note: string) {
  const reason = String(note ?? "").trim();
  if (reason.length < 5) throw new JourneyError("Say why the import is rejected (a few words)", 422);
  return inTx(pool, async (c) => {
    const b = await toDecide(c, actor, batchId, "decide on it");
    if (b.status !== "staged" && b.status !== "approved") throw new JourneyError(`${b.reference} has already been ${b.status}`, 409);
    await c.query("UPDATE fm.import_batches SET status = 'rejected', decided_by = $2, decided_at = now(), decided_device = $3, decision_note = $4 WHERE id = $1", [batchId, actor.id, actor.device, reason.slice(0, 500)]);
    await logEvent(c, batchId, "rejected", actor, { reason: reason.slice(0, 500), ...(b.status === "approved" ? { was: "approved" } : {}) });
    return { reference: b.reference };
  });
}

const BATCH_SELECT = `
  SELECT b.*, ub.display_name AS uploaded_by_name, db.display_name AS decided_by_name, lb.display_name AS loaded_by_name, e.code AS entity_code, fm.import_archived(b.id) AS archived, src.reference AS reverses_reference, src.id AS reverses_id, src.import_type AS source_type,
         (SELECT string_agg(DISTINCT rv.reference, ', ') FROM fm.import_batches rv WHERE rv.reverses_batch = b.id AND rv.status = 'loaded') AS reversed_by,
         (SELECT count(*)::int FROM fm.import_rows x WHERE x.batch_id = b.id AND x.excluded_by IS NOT NULL) AS excluded_rows
    FROM fm.import_batches b JOIN fm.users ub ON ub.id = b.uploaded_by LEFT JOIN fm.users db ON db.id = b.decided_by LEFT JOIN fm.users lb ON lb.id = b.loaded_by LEFT JOIN fm.import_batches src ON src.id = b.reverses_batch
    LEFT JOIN fm.legal_entities e ON e.id = b.entity_id`;

const shapeBatch = (b: Record<string, unknown>) => ({
  id: b.id as string, reference: b.reference as string, type: b.import_type as string, typeLabel: importType(String(b.import_type))?.label ?? String(b.import_type), subject: subjectOf(b.import_type),
  entityCode: (b.entity_code as string | null) ?? null, fileName: b.file_name as string, fileSha256: b.file_sha256 as string, status: b.status as string,
  rows: Number(b.row_count), ok: Number(b.ok_rows), warnings: Number(b.warning_rows), errors: Number(b.error_rows), loaded: b.loaded_rows === null ? null : Number(b.loaded_rows),
  uploadedBy: b.uploaded_by_name as string, uploadedById: b.uploaded_by as string, uploadedAt: (b.uploaded_at as Date).toISOString(),
  decidedBy: (b.decided_by_name as string | null) ?? null, decidedAt: b.decided_at ? (b.decided_at as Date).toISOString() : null, decisionNote: (b.decision_note as string | null) ?? null,
  archived: Boolean(b.archived), reverses: b.reverses_id ? { id: b.reverses_id as string, reference: b.reverses_reference as string, type: b.source_type as string } : null, reversedBy: (b.reversed_by as string | null) ?? null,
  loadReference: (b.load_reference as string | null) ?? null, excluded: Number(b.excluded_rows ?? 0), failureReason: (b.failure_reason as string | null) ?? null,
  loadedBy: (b.loaded_by_name as string | null) ?? null, loadedAt: b.loaded_at ? (b.loaded_at as Date).toISOString() : null, lookupTerm: (b.lookup_term as string | null) ?? null,
});

/** Batches, newest first (searched by batch number, load reference or file name), and those approved and waiting, oldest first. */
export async function listImports(db: pg.Pool, search = "", archived = false) {
  const like = `%${search.trim().slice(0, 60).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const [r, w] = await Promise.all([
    db.query(`${BATCH_SELECT} WHERE (b.reference ILIKE $1 OR b.load_reference ILIKE $1 OR b.file_name ILIKE $1) AND fm.import_archived(b.id) = $2 ORDER BY b.uploaded_at DESC LIMIT 60`, [like, archived]),
    db.query(`${BATCH_SELECT} WHERE b.status = 'approved' ORDER BY b.decided_at, b.reference`),
  ]);
  return { imports: r.rows.map(shapeBatch), waiting: w.rows.map(shapeBatch), types: IMPORT_TYPES.filter((t) => !t.internal).map((t) => ({ code: t.code, label: t.label, description: t.description, headers: t.headers, entityCode: t.entityCode, subject: t.subject })) };
}

export async function importDetail(db: pg.Pool, id: string, filter: string, offset: number) {
  const b = (await db.query(`${BATCH_SELECT} WHERE b.id = $1`, [id])).rows[0];
  if (!b) throw new JourneyError("Import not found", 404);
  const where = filter === "error" || filter === "warning" || filter === "ok" ? "AND outcome = $2" : "";
  const params: unknown[] = where ? [id, filter] : [id];
  const [rows, total, events] = await Promise.all([
    db.query(`SELECT r.row_no, r.raw, r.mapped ->> 'label' AS label, coalesce(r.effect, r.mapped ->> 'effect') AS effect, r.record_type, r.record_key, r.outcome, r.messages, r.loaded, r.excluded_reason, u.display_name AS excluded_by FROM fm.import_rows r LEFT JOIN fm.users u ON u.id = r.excluded_by WHERE batch_id = $1 ${where} ORDER BY CASE outcome WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, row_no LIMIT 50 OFFSET ${Math.max(0, offset | 0)}`, params),
    db.query(`SELECT count(*)::int n FROM fm.import_rows WHERE batch_id = $1 ${where}`, params),
    db.query(`SELECT e.seq, e.event_type, e.occurred_at, e.payload, e.hash, e.device_id, e.lookup_term, u.display_name AS who FROM fm.import_events e JOIN fm.users u ON u.id = e.user_id WHERE e.batch_id = $1 ORDER BY e.seq`, [id]),
  ]);
  const t = importType(String(b.import_type));
  return {
    import: shapeBatch(b), headers: t?.headers ?? [], changes: await changesOf(db, id), documents: await documentsOf(db, b),
    reversible: b.status === "loaded" && REVERSIBLE.includes(String(b.import_type)) ? (await reversibleOf(db, [id])).map(({ number, label, total, reversedBy, pending }) => ({ number, label, total, reversedBy, pending })) : [],
    rows: rows.rows.map((r) => ({ rowNo: r.row_no as number, raw: r.raw as Record<string, string>, outcome: r.outcome as string, messages: r.messages as string[], loaded: r.loaded as boolean, label: (r.label as string | null) ?? null, effect: (r.effect as string | null) ?? null, recordType: (r.record_type as string | null) ?? null, recordKey: (r.record_key as string | null) ?? null, excludedReason: (r.excluded_reason as string | null) ?? null, excludedBy: (r.excluded_by as string | null) ?? null })),
    totalRows: total.rows[0].n as number,
    log: events.rows.map((e) => ({ seq: Number(e.seq), type: e.event_type as string, at: (e.occurred_at as Date).toISOString(), who: e.who as string, device: e.device_id as string, lookupTerm: (e.lookup_term as string | null) ?? null, payload: e.payload, hash: e.hash as string })),
  };
}

// ------------------------------------------------------------------ sample files (made from the live data)

const londonParts = (d: Date) => {
  const iso = d.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const hm = d.toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });
  return { iso, hm, uk: `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` };
};

/**
 * A sample file to try an import with: this week's transactions for some real cards (so the card numbers and dates
 * match the data), plus a few bad rows to show the checks: an unknown card, a duplicate, a bad date, totals that don't
 * add up, a registration typed wrongly and a mileage that goes backwards.
 */
export async function sampleFile(db: pg.Pool, type: string): Promise<{ fileName: string; csv: string }> {
  const t = importType(type);
  if (!t) throw new JourneyError("Unknown import type", 404);
  const now = new Date();
  if (t.sample) return { fileName: `${t.code.replace(/_/g, "-")}-${londonParts(now).iso}.csv`, csv: await t.sample(db) };
  if (t.code === "fx_rates") {
    const last = (await db.query("SELECT max(rate_date)::text d, (SELECT rate FROM fm.fx_rates ORDER BY rate_date DESC LIMIT 1) r FROM fm.fx_rates")).rows[0];
    const rows: (string | number)[][] = [];
    let rate = Number(last.r ?? 0.85);
    for (let i = 1; i <= 5; i++) {
      const d = new Date(Date.parse(`${last.d}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
      rate = Math.round((rate + (Math.random() - 0.5) * 0.004) * 1e6) / 1e6;
      rows.push([d, "EUR", "GBP", rate.toFixed(6)]);
    }
    rows.push([String(last.d), "EUR", "GBP", Number(last.r).toFixed(6)]); // already loaded
    rows.push(["2026-13-01", "EUR", "GBP", "0.851000"]); // bad date
    return { fileName: `reference-rates-${londonParts(now).iso}.csv`, csv: toCsv(t.headers, rows) };
  }
  const ie = t.code === "fuel_card_ie";
  const L = ie ? FUEL_IE_LAYOUT : FUEL_UK_LAYOUT;
  const provider = ie ? PROVIDERS.ie : PROVIDERS.uk;
  const cards = (await db.query(
    `SELECT c.card_last4, v.registration, m.powertrain,
            (SELECT max(entered_odometer) FROM fm.fuel_card_live x WHERE x.card_id = c.id) AS odo,
            (SELECT max(provider_ref) FROM fm.fuel_card_transactions x WHERE x.provider = c.provider) AS last_ref,
            (SELECT jsonb_build_object('name', s.name, 'postcode', s.postcode) FROM fm.fuel_stations s
              WHERE s.provider = c.provider AND (m.powertrain <> 'electric' OR 'electricity' = ANY(s.sells))
              ORDER BY fm.distance_m(s.latitude, s.longitude, e.home_latitude, e.home_longitude) LIMIT 1) AS station
       FROM fm.fuel_cards c JOIN fm.vans v ON v.id = c.van_id LEFT JOIN fm.vehicle_models m ON m.id = v.model_id
       JOIN fm.van_assignments a ON a.van_id = v.id AND a.ends_on IS NULL JOIN fm.engineers e ON e.id = a.engineer_id
      WHERE c.provider = $1 AND c.status = 'active' AND v.status = 'in_use' ORDER BY c.card_last4 LIMIT ${ie ? 3 : 24}`, [provider])).rows;
  const vatRate = ie ? 0.23 : 0.2;
  const rows: (string | number)[][] = [];
  const refBase = Date.now() % 1_000_000;
  const at = (k: number) => new Date(now.getTime() - (k % 5) * 86_400_000 - (k % 7) * 3_600_000 - 2 * 3_600_000);
  // Each purchase at the forecourt nearest the engineer's home (from the provider's list in fuel_stations).
  const stationOf = (card: Record<string, unknown>) => (card.station as { name: string; postcode: string } | null) ?? { name: ie ? "Naas Road Service Station" : "Ring Road Service Station, Leeds", postcode: "" };
  cards.forEach((card, k) => {
    const p = londonParts(at(k));
    const electric = card.powertrain === "electric";
    const qty = electric ? 24 + (k % 9) : 48 + (k % 17);
    const price = electric ? (ie ? 0.62 : 0.69) : ie ? 1.749 : 1.459;
    const gross = Math.round(qty * price * 100) / 100;
    const net = Math.round((gross / (1 + vatRate)) * 100) / 100;
    const vat = Math.round((gross - net) * 100) / 100;
    const odo = Number(card.odo ?? 20000) + 300 + k * 7;
    const st = stationOf(card);
    rows.push([`************${card.card_last4}`, ie ? p.iso : p.uk, p.hm, st.name, st.postcode, electric ? "Electricity" : "Diesel",
      qty.toFixed(2), price.toFixed(3), net.toFixed(2), vat.toFixed(2), gross.toFixed(2), String(card.registration), odo, `${ie ? "LIR" : "NWF"}-S${refBase + k}`]);
  });
  // Rows that show the checks.
  const first = rows[0];
  if (first) {
    rows.push(["************0000", first[1]!, first[2]!, String(first[3]), "", "Diesel", "40.00", "1.459", "48.63", "9.73", "58.36", "", "", `${ie ? "LIR" : "NWF"}-S${refBase + 900}`]);      // unknown card
    rows.push([...first]);                                                                                                                                                                 // duplicate in the file
    rows.push([first[0]!, "31/02/2026", "09:00", String(first[3]), "", "Diesel", "45.00", "1.459", "54.71", "10.94", "65.65", "", "", `${ie ? "LIR" : "NWF"}-S${refBase + 901}`]);             // bad date
    rows.push([first[0]!, first[1]!, first[2]!, String(first[3]), "", "AdBlue", "10.00", "0.899", "7.49", "1.50", "9.99", "", "", `${ie ? "LIR" : "NWF"}-S${refBase + 902}`]);                  // totals don't add up
    const second = rows[1];
    if (second) rows.push([second[0]!, second[1]!, second[2]!, String(second[3]), "", "Diesel", "30.00", "1.459", "36.48", "7.30", "43.78", "XX99 ZZZ", Number(second[12]) - 5000, `${ie ? "LIR" : "NWF"}-S${refBase + 903}`]); // wrong reg, mileage backwards
  }
  if (ie) rows.forEach((r) => { if (r[1] === "31/02/2026") r[1] = "2026-02-31"; });
  return { fileName: `${ie ? "lirra" : "northway"}-statement-${londonParts(now).iso}.csv`, csv: toCsv(t.headers, rows) };
}


