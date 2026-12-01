// Data IO exports (Prompt 19d): a CSV of one kind of record, for a purpose, by someone with export.run for their own company
// (or both, each in its own currency: pounds and euros are never added). The file is kept with its SHA-256, and every
// export and download is in the append-only, hash-chained export log (export_events). Downloads made elsewhere (a batch's
// file as received, the Auditor's CSVs) are logged here too.
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";

/** A CSV cell. Text a spreadsheet would run as a formula is kept as text with a leading apostrophe; numbers are left alone. */
export function safeCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const safeCsv = (columns: string[], rows: Record<string, unknown>[]) =>
  [columns.join(","), ...rows.map((r) => columns.map((c) => safeCell(r[c])).join(","))].join("\r\n") + "\r\n";

interface ExportType { code: string; label: string; description: string; perCompany: boolean; dated: boolean; columns: string[]; sql: string }
/** $1 the company (NULL: both), $2 from, $3 to (NULL: no limit). */
const DAY = (col: string) => `($2::date IS NULL OR ${col} >= ($2::date::timestamp AT TIME ZONE 'Europe/London')) AND ($3::date IS NULL OR ${col} < (($3::date + 1)::timestamp AT TIME ZONE 'Europe/London'))`;
const LEDGER_COLUMNS = ["seq", "posted_at", "company", "currency", "code", "account", "account_name", "debit", "credit", "reason", "posted_by", "entry_group", "reverses_group", "hash"];
export const EXPORT_TYPES: ExportType[] = [
  { code: "ledger", label: "Ledger lines", description: "Every posting with its eight-segment code, between two dates if given.", perCompany: true, dated: true, columns: LEDGER_COLUMNS,
    sql: `SELECT l.seq, l.posted_at, e.code AS company, e.currency, l.code, l.account, l.account_name, l.debit, l.credit, l.reason, u.display_name AS posted_by, l.entry_group, l.reverses_group, l.hash
            FROM fm.ledger_lines l JOIN fm.legal_entities e ON e.id = l.entity_id JOIN fm.users u ON u.id = l.user_id WHERE ($1::uuid IS NULL OR l.entity_id = $1) AND ${DAY("l.posted_at")} ORDER BY l.seq` },
  { code: "trial_balance", label: "Trial balance", description: "Each account's balance per company, in that company's currency, at the end of a day (today if none is given).", perCompany: true, dated: true, columns: ["company", "currency", "account", "account_name", "account_type", "debit", "credit", "balance"],
    sql: `SELECT e.code AS company, e.currency, l.account, l.account_name, l.account_type, sum(l.debit) AS debit, sum(l.credit) AS credit, sum(l.debit) - sum(l.credit) AS balance
            FROM fm.ledger_lines l JOIN fm.legal_entities e ON e.id = l.entity_id WHERE ($1::uuid IS NULL OR l.entity_id = $1) AND $2::date IS NULL AND ($3::date IS NULL OR l.posted_at < (($3::date + 1)::timestamp AT TIME ZONE 'Europe/London'))
           GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 3` },
  { code: "balances", label: "Account balances", description: "One row per month, journal type and segment combination, per company in its own currency.", perCompany: true, dated: true, columns: ["month", "company", "currency", "journal_type", "code", "account", "account_name", "debit", "credit", "movement", "lines"],
    sql: `SELECT to_char(b.month, 'YYYY-MM') AS month, e.code AS company, e.currency, b.journal_type, fm.account_code(b.seg1, b.seg2, b.seg3, b.seg4, b.seg5, b.seg6, b.seg7, b.seg8) AS code, b.seg2 AS account, v.name AS account_name, b.debit, b.credit, b.debit - b.credit AS movement, b.lines
            FROM fm.account_balances b JOIN fm.legal_entities e ON e.id = b.entity_id JOIN fm.seg2_values v ON v.code = b.seg2 WHERE ($1::uuid IS NULL OR b.entity_id = $1) AND ($2::date IS NULL OR b.month >= date_trunc('month', $2::date)) AND ($3::date IS NULL OR b.month <= $3::date) ORDER BY 1, 2, 4, 5` },
  { code: "purchase_invoices", label: "Purchase invoices", description: "One row per invoice line, with its posting and whether it was reversed.", perCompany: true, dated: true, columns: ["number", "company", "currency", "supplier_code", "supplier", "supplier_ref", "invoice_date", "due_date", "line_no", "description", "account", "net", "vat_rate", "vat", "batch", "loaded_at", "loaded_by", "reversed_by"],
    sql: `SELECT i.number, e.code AS company, i.currency, i.supplier_code, o.name AS supplier, i.supplier_ref, i.invoice_date::text, i.due_date::text, l.line_no, l.description, l.seg2 AS account, l.net, l.vat_rate, l.vat, b.reference AS batch, i.created_at AS loaded_at, u.display_name AS loaded_by, rb.reference AS reversed_by
            FROM fm.purchase_invoices i JOIN fm.purchase_invoice_lines l ON l.invoice_id = i.id JOIN fm.legal_entities e ON e.id = i.entity_id JOIN fm.registry_organisations o ON o.id = i.organisation_id JOIN fm.import_batches b ON b.id = i.batch_id JOIN fm.users u ON u.id = i.created_by
            LEFT JOIN fm.document_reversals r ON r.purchase_invoice_id = i.id LEFT JOIN fm.import_batches rb ON rb.id = r.batch_id WHERE ($1::uuid IS NULL OR i.entity_id = $1) AND ${DAY("i.created_at")} ORDER BY i.number, l.line_no` },
  { code: "journals", label: "Journals", description: "One row per journal, with its reason, total and whether it was reversed.", perCompany: true, dated: true, columns: ["number", "company", "currency", "reference", "journal_date", "reason", "total", "batch", "loaded_at", "loaded_by", "reversed_by"],
    sql: `SELECT j.number, e.code AS company, j.currency, j.reference, j.journal_date::text, j.reason, j.total, b.reference AS batch, j.created_at AS loaded_at, u.display_name AS loaded_by, rb.reference AS reversed_by
            FROM fm.journals j JOIN fm.legal_entities e ON e.id = j.entity_id JOIN fm.import_batches b ON b.id = j.batch_id JOIN fm.users u ON u.id = j.created_by
            LEFT JOIN fm.document_reversals r ON r.journal_id = j.id LEFT JOIN fm.import_batches rb ON rb.id = r.batch_id WHERE ($1::uuid IS NULL OR j.entity_id = $1) AND ${DAY("j.created_at")} ORDER BY j.number` },
  { code: "segment_values", label: "Segment values", description: "Every value of the eight segments. The same for both companies.", perCompany: false, dated: false, columns: ["segment", "name", "code", "value_name", "parent_code", "posting", "retired_at"],
    sql: `SELECT d.slot AS segment, d.name, v.code, v.name AS value_name, v.parent_code, v.posting, v.retired_at FROM fm.segment_values v JOIN fm.segment_definitions d ON d.slot = v.slot WHERE $1::uuid IS NOT DISTINCT FROM $1 AND $2::date IS NULL AND $3::date IS NULL ORDER BY d.slot, v.code` },
  { code: "organisations", label: "Customers and suppliers", description: "Every organisation in the registry with its roles and codes. The same for both companies.", perCompany: false, dated: false, columns: ["company_number", "name", "roles", "customer_code", "supplier_code"],
    sql: `SELECT o.company_number, o.name, (SELECT string_agg(r.role, ' ' ORDER BY r.role) FROM fm.organisation_roles r WHERE r.organisation_id = o.id) AS roles, (SELECT code FROM fm.seg6_values v WHERE v.organisation_id = o.id AND v.sub_type = 'C') AS customer_code, fm.supplier_code(o.id) AS supplier_code
            FROM fm.registry_organisations o WHERE $1::uuid IS NOT DISTINCT FROM $1 AND $2::date IS NULL AND $3::date IS NULL ORDER BY o.name` },
  { code: "import_batches", label: "Import batches", description: "Every batch: who staged, approved and loaded it. Batches for no one company (rates, master data) are included.", perCompany: true, dated: true, columns: ["reference", "type", "company", "file_name", "file_sha256", "status", "rows", "staged_by", "staged_at", "approved_by", "approved_at", "loaded_by", "loaded_at"],
    sql: `SELECT b.reference, b.import_type AS type, e.code AS company, b.file_name, b.file_sha256, b.status, b.row_count AS rows, u.display_name AS staged_by, b.uploaded_at AS staged_at, d.display_name AS approved_by, b.decided_at AS approved_at, l.display_name AS loaded_by, b.loaded_at
            FROM fm.import_batches b LEFT JOIN fm.legal_entities e ON e.id = b.entity_id JOIN fm.users u ON u.id = b.uploaded_by LEFT JOIN fm.users d ON d.id = b.decided_by LEFT JOIN fm.users l ON l.id = b.loaded_by
           WHERE ($1::uuid IS NULL OR b.entity_id = $1 OR b.entity_id IS NULL) AND ${DAY("b.uploaded_at")} ORDER BY b.reference` },
];

export interface ExportActor { id: string; name: string; entityId: string | null; device: string; scope: string | null }
export async function exportActor(db: pg.Pool | pg.PoolClient, userId: unknown, device: string): Promise<ExportActor> {
  if (typeof userId !== "string" || !/^[0-9a-f-]{36}$/.test(userId)) throw new JourneyError("Choose who is acting", 400);
  const r = (await db.query("SELECT id, display_name, entity_id, fm.can(id, 'export.run') AS scope FROM fm.users WHERE id = $1 AND is_active", [userId])).rows[0];
  if (!r) throw new JourneyError("Person not found", 403);
  return { id: r.id, name: r.display_name, entityId: r.entity_id, device, scope: r.scope };
}
function allowed(a: ExportActor) {
  if (a.scope === "sample") throw new JourneyError("Exports limited to a sample are not built yet, so this person can't export", 403);
  if (a.scope !== "all") throw new JourneyError("Running an export needs the export.run capability", 403);
}

export async function logExport(c: pg.Pool | pg.PoolClient, e: { type: "run" | "downloaded" | "import_file_downloaded" | "audit_exported"; jobId?: string | null; batchId?: string | null; subject: string; userId: string; device: string; payload?: Record<string, unknown> }) {
  await c.query(
    "INSERT INTO fm.export_events (event_type, job_id, batch_id, subject, occurred_at, user_id, device_id, idempotency_key, payload) VALUES ($1, $2, $3, $4, now(), $5, $6, $7, $8)",
    [e.type, e.jobId ?? null, e.batchId ?? null, e.subject, e.userId, e.device, `${e.device}:${randomUUID()}`, JSON.stringify(e.payload ?? {})]);
}

const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;

export async function runExport(pool: pg.Pool, a: ExportActor, input: { type: string; company: string; purpose: string; from: string; to: string }) {
  allowed(a);
  const t = EXPORT_TYPES.find((x) => x.code === input.type);
  if (!t) throw new JourneyError("Choose what to export", 400);
  const purpose = input.purpose.trim().slice(0, 300);
  if (purpose.length < 10) throw new JourneyError("Say what the export is for (a few words)", 422);
  const from = t.dated && t.code !== "trial_balance" ? input.from.trim() : "", to = t.dated ? input.to.trim() : "";
  for (const d of [from, to]) if (d && !isDay(d)) throw new JourneyError(`"${d}" is not a date`, 422);
  if (from && to && from > to) throw new JourneyError("The first date is after the last", 422);
  const company = input.company ? (await pool.query("SELECT id, code FROM fm.legal_entities WHERE code = $1", [input.company])).rows[0] as { id: string; code: string } | undefined : undefined;
  if (input.company && !company) throw new JourneyError("Company not recognised", 422);
  // A person who belongs to a company exports that company; shared records are the same for both.
  const entityId = company?.id ?? a.entityId;
  if (a.entityId && entityId !== a.entityId) throw new JourneyError("You can export only your own company", 403);
  const c = await pool.connect();
  try {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ"); // one moment in time, whatever is posted meanwhile
    const rows = (await c.query(t.sql, [entityId, from || null, to || null])).rows as Record<string, unknown>[];
    await c.query("COMMIT");
    const bytes = Buffer.from(safeCsv(t.columns, rows), "utf8");
    const sha = createHash("sha256").update(bytes).digest("hex");
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtext('fm.export_reference'))");
    const reference = `EXP-${String((await c.query("SELECT coalesce(max(substr(reference, 5)::int), 0) + 1 AS n FROM fm.export_jobs")).rows[0].n).padStart(6, "0")}`;
    const id = randomUUID();
    const fileName = `${reference}-${t.code.replace(/_/g, "-")}.csv`;
    await c.query(
      `INSERT INTO fm.export_jobs (id, reference, export_type, entity_id, parameters, purpose, file_name, row_count, sha256, requested_by, requested_device) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, reference, t.code, entityId, JSON.stringify({ ...(from ? { from } : {}), ...(to ? { to } : {}) }), purpose, fileName, rows.length, sha, a.id, a.device]);
    await c.query("INSERT INTO fm.export_files (job_id, mime_type, size_bytes, content) VALUES ($1, 'text/csv', $2, $3)", [id, bytes.length, bytes]);
    await logExport(c, { type: "run", jobId: id, subject: `${reference} ${t.label}`, userId: a.id, device: a.device, payload: { purpose, rows: rows.length, sha256: sha } });
    await c.query("COMMIT");
    return { id, reference, rows: rows.length, sha256: sha };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

export async function downloadExport(pool: pg.Pool, a: ExportActor, id: string) {
  allowed(a);
  const r = (await pool.query("SELECT j.*, f.content FROM fm.export_jobs j JOIN fm.export_files f ON f.job_id = j.id WHERE j.id = $1", [id])).rows[0];
  if (!r) throw new JourneyError("Export not found", 404);
  if (a.entityId && r.entity_id !== a.entityId) throw new JourneyError("This export is for another company", 403);
  await logExport(pool, { type: "downloaded", jobId: id, subject: r.reference as string, userId: a.id, device: a.device, payload: { sha256: r.sha256 } });
  return { fileName: r.file_name as string, content: (r.content as Buffer).toString("utf8") };
}

/** A batch's file as received. Logged like any download. */
export async function downloadImportFile(pool: pg.Pool, userId: unknown, device: string, batchId: string) {
  const a = await exportActor(pool, userId, device);
  const b = (await pool.query(
    "SELECT b.reference, b.file_name, b.entity_id, f.content, f.sha256, fm.can($2, 'batch.read') IS NOT NULL AS may FROM fm.import_files f JOIN fm.import_batches b ON b.id = f.batch_id WHERE f.batch_id = $1", [batchId, a.id])).rows[0];
  if (!b) throw new JourneyError("File not found", 404);
  if (!b.may) throw new JourneyError("Downloading a batch's file needs the batch.read capability", 403);
  await logExport(pool, { type: "import_file_downloaded", batchId, subject: b.reference as string, userId: a.id, device, payload: { file_name: b.file_name, sha256: b.sha256 } });
  return { fileName: b.file_name as string, content: (b.content as Buffer).toString("utf8") };
}

export async function listExports(db: pg.Pool) {
  const [jobs, log, people, entities] = await Promise.all([
    db.query(
      `SELECT j.id, j.reference, j.export_type, j.parameters, j.purpose, j.row_count, j.sha256, j.requested_at, j.entity_id, e.code AS company, u.display_name AS who,
              (SELECT count(*)::int FROM fm.export_events x WHERE x.job_id = j.id AND x.event_type = 'downloaded') AS downloads
         FROM fm.export_jobs j JOIN fm.users u ON u.id = j.requested_by LEFT JOIN fm.legal_entities e ON e.id = j.entity_id ORDER BY j.reference DESC LIMIT 60`),
    db.query("SELECT e.seq, e.event_type, e.subject, e.occurred_at, e.device_id, e.hash, e.payload, u.display_name AS who FROM fm.export_events e JOIN fm.users u ON u.id = e.user_id ORDER BY e.seq DESC LIMIT 25"),
    db.query(
      `SELECT * FROM (SELECT u.id, u.display_name AS name, coalesce(r.name, u.role) AS role, e.code AS company, fm.can(u.id, 'export.run') AS scope FROM fm.users u LEFT JOIN fm.roles r ON r.code = u.role LEFT JOIN fm.legal_entities e ON e.id = u.entity_id WHERE u.is_active) x
        WHERE scope IS NOT NULL ORDER BY scope, name`),
    db.query("SELECT code, short_name, name, currency FROM fm.legal_entities ORDER BY code DESC"),
  ]);
  const label = new Map(EXPORT_TYPES.map((t) => [t.code, t.label]));
  return {
    types: EXPORT_TYPES.map(({ code, label: l, description, perCompany, dated }) => ({ code, label: l, description, perCompany, dated })),
    companies: entities.rows.map((e) => ({ code: e.code as string, name: e.name as string, currency: e.currency as string })),
    people: people.rows.map((p) => ({ id: p.id as string, name: p.name as string, role: p.role as string, company: (p.company as string | null) ?? null, may: p.scope === "all" })),
    exports: jobs.rows.map((j) => ({ id: j.id as string, reference: j.reference as string, label: label.get(j.export_type) ?? String(j.export_type), company: (j.company as string | null) ?? null, parameters: j.parameters as Record<string, string>, purpose: j.purpose as string, rows: j.row_count as number, sha256: j.sha256 as string, at: (j.requested_at as Date).toISOString(), who: j.who as string, downloads: j.downloads as number })),
    log: log.rows.map((e) => ({ seq: Number(e.seq), type: e.event_type as string, subject: e.subject as string, at: (e.occurred_at as Date).toISOString(), who: e.who as string, device: e.device_id as string, hash: e.hash as string })),
  };
}
