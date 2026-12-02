// Auditor (read-only). Every query here runs on the read-only pool: the database refuses any write. The one thing written is
// the log entry when a CSV is exported (export_events, append-only).
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { invoiceDetail } from "../billing/manager.js";
import { logExport, safeCsv } from "../dataio/exports.js";
import { verifyBalances } from "../ledger/balances.js";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const VIEWER = { id: "00000000-0000-0000-0000-000000000000", name: "Auditor (read-only)", role: "finance" as const, approveScope: null, approveSecond: false, device: "", entityId: null, entityCode: null, currency: null };
const DEMO_AUDITOR = process.env.DEMO_AUDITOR ?? "Owen Bradshaw";

/** End of the as-at day in London, as a timestamptz parameter expression. */
const CUTOFF = "(($1::date + 1)::timestamp AT TIME ZONE 'Europe/London')";

function asAtOf(v: unknown): string {
  const s = typeof v === "string" && DATE.test(v) ? v : new Date().toISOString().slice(0, 10);
  return s;
}

interface LedgerQuery { asAt?: string; entity?: string; account?: string; seg?: string; value?: string; from?: string; to?: string; user?: string; q?: string; min?: string; limit?: string; offset?: string }

function ledgerWhere(q: LedgerQuery) {
  const params: unknown[] = [asAtOf(q.asAt)];
  const where = [`l.posted_at < ${CUTOFF}`];
  if (q.entity && ENTITY_CODE.test(q.entity)) { params.push(q.entity); where.push(`l.entity_id = (SELECT id FROM fm.legal_entities WHERE code = $${params.length})`); }
  if (q.account && ACCOUNT_CODE.test(q.account)) { params.push(q.account); where.push(`l.account = $${params.length}`); }
  if (q.seg && /^[3-8]$/.test(q.seg) && q.value !== undefined) {
    params.push(q.value);
    where.push(`coalesce(l.seg${q.seg}, '') = $${params.length}`);
  }
  if (q.from && DATE.test(q.from)) { params.push(q.from); where.push(`l.posted_at >= ($${params.length}::date::timestamp AT TIME ZONE 'Europe/London')`); }
  if (q.to && DATE.test(q.to)) { params.push(q.to); where.push(`l.posted_at < (($${params.length}::date + 1)::timestamp AT TIME ZONE 'Europe/London')`); }
  if (q.user && /^[0-9a-f-]{36}$/.test(q.user)) { params.push(q.user); where.push(`l.user_id = $${params.length}::uuid`); }
  if (q.min && Number.isFinite(Number(q.min))) { params.push(Number(q.min)); where.push(`greatest(l.debit, l.credit) >= $${params.length}`); }
  if (q.q && q.q.trim()) {
    params.push(`%${q.q.trim().slice(0, 80)}%`);
    where.push(`(l.reason ILIKE $${params.length} OR i.invoice_number ILIKE $${params.length} OR j.reference ILIKE $${params.length})`);
  }
  return { params, where: where.join(" AND ") };
}

const ENTITY_CODE = /^NGFM-[A-Z]{2}$/;
const ACCOUNT_CODE = /^[A-Z0-9][A-Z0-9-]{0,49}$/;

const LEDGER_FROM = `FROM fm.ledger_lines l JOIN fm.users u ON u.id = l.user_id
  JOIN fm.legal_entities le ON le.id = l.entity_id
  LEFT JOIN fm.invoices i ON i.id = l.invoice_id LEFT JOIN fm.jobs j ON j.id = l.job_id`;

async function ledger(read: pg.Pool, q: LedgerQuery, all = false) {
  const { params, where } = ledgerWhere(q);
  const limit = all ? 100_000 : Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 500);
  const offset = all ? 0 : Math.max(Number(q.offset ?? 0) || 0, 0);
  const [rows, total] = await Promise.all([
    read.query(
      `SELECT l.seq, l.posted_at, l.account AS account_code, l.account_name, l.code, l.debit, l.credit, l.reason, u.display_name AS posted_by, l.device_id,
              l.entry_group, i.invoice_number, j.reference AS job_reference, l.hash, l.prev_hash, le.code AS entity_code, le.currency
         ${LEDGER_FROM} WHERE ${where} ORDER BY l.seq DESC LIMIT ${limit} OFFSET ${offset}`, params),
    read.query(`SELECT count(*)::int AS n, coalesce(sum(l.debit), 0) AS debits, coalesce(sum(l.credit), 0) AS credits ${LEDGER_FROM} WHERE ${where}`, params),
  ]);
  return { total: total.rows[0].n, debits: Number(total.rows[0].debits), credits: Number(total.rows[0].credits), rows: rows.rows };
}

/** Recompute stored hashes for given rows (UTC, exactly as the chain trigger hashed them). */
async function rowHashChecks(read: pg.Pool, table: "job_events" | "ledger_entries" | "stock_movements", column: "job_id" | "invoice_id", ids: string[]) {
  if (!ids.length) return { checked: 0, ok: 0, bad: [] as number[] };
  const c = await read.connect();
  try {
    await c.query("BEGIN READ ONLY");
    await c.query("SET LOCAL timezone = 'UTC'");
    const r = await c.query(
      `SELECT seq, hash = encode(sha256(convert_to(fm.hash_input(to_jsonb(t))::text, 'UTF8')), 'hex') AS ok FROM fm.${table} t WHERE ${column} = ANY($1::uuid[])`, [ids]);
    return { checked: r.rows.length, ok: r.rows.filter((x) => x.ok).length, bad: r.rows.filter((x) => !x.ok).map((x) => Number(x.seq)) };
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    c.release();
  }
}

type CheckStatus = "pass" | "fail" | "info";
interface Check { name: string; status: CheckStatus; detail: string }

async function pack(read: pg.Pool, invoiceId: string) {
  const d = await invoiceDetail(read, invoiceId, VIEWER);
  const jobIds = d.jobs.map((j: { id: string }) => j.id);
  const [events, movements, ledgerRows, arrivals, alerts] = await Promise.all([
    rowHashChecks(read, "job_events", "job_id", jobIds),
    rowHashChecks(read, "stock_movements", "job_id", jobIds),
    rowHashChecks(read, "ledger_entries", "invoice_id", [invoiceId]),
    read.query(
      `SELECT j.reference, min(fm.distance_m(ap.latitude, ap.longitude, e.latitude, e.longitude)) AS nearest_m
         FROM fm.jobs j LEFT JOIN fm.job_events e ON e.job_id = j.id AND e.event_type = 'arrived' LEFT JOIN fm.access_points ap ON ap.site_id = j.site_id
        WHERE j.id = ANY($1::uuid[]) GROUP BY j.reference`, [jobIds]),
    read.query(`SELECT title, status FROM fm.alerts WHERE alert_type LIKE 'fraud%' AND (invoice_id = $1 OR job_id = ANY($2::uuid[])) AND status IN ('open','acknowledged')`, [invoiceId, jobIds]),
  ]);
  const inv = d.invoice;
  const lineSum = Math.round(d.lines.reduce((s: number, l: { total: number }) => s + l.total, 0) * 100) / 100;
  // What approval put on trade debtors, net of any reversals; customer payments are excluded.
  const debtors = Math.round((d.ledger as { account: string; debit: number; credit: number; reason: string }[])
    .filter((l) => l.account === "2210" && !/^Payment received/.test(l.reason))
    .reduce((s, l) => s + l.debit - l.credit, 0) * 100) / 100;
  const groups = new Map<string, number>();
  for (const l of d.ledger as { group: string; debit: number; credit: number }[]) groups.set(l.group, (groups.get(l.group) ?? 0) + l.debit - l.credit);
  const balanced = [...groups.values()].every((v) => Math.abs(v) < 0.005);
  const approvers = [inv.approvedBy, inv.secondApprovedBy].filter(Boolean) as string[];
  const selfApproved = approvers.some((a) => inv.schedulers.includes(a));
  // A contract fee (027) is evidenced by its contract and month, not by a job.
  type Fee = { contract: string; month: string; visits: { reference: string }[] };
  const feeOf = (l: { evidence: { fee?: Fee } }) => l.evidence.fee;
  const isFee = d.lines.length > 0 && d.lines.every((l) => l.type === "contract_fee");
  const evidenceOk = d.lines.every((l) => l.evidence.eventIds.length > 0 || !!l.evidence.movementId || (l.type === "contract_fee" && feeOf(l)?.contract === inv.contract.reference));
  const feeMonths = d.lines.flatMap((l) => (feeOf(l) ? [feeOf(l)!] : []));
  const feeVisits = feeMonths.flatMap((f) => f.visits.map((v) => v.reference));
  const far = arrivals.rows.filter((a) => a.nearest_m === null || Number(a.nearest_m) > 200);
  const signed = d.events.filter((e: { type: string }) => e.type === "signed_off");
  const signatureFile = d.attachments.some((a: { kind: string }) => a.kind === "signature");
  const allHashes = events.checked + movements.checked + ledgerRows.checked;
  const badHashes = events.bad.length + movements.bad.length + ledgerRows.bad.length;

  const checks: Check[] = [
    { name: "Totals add up", status: lineSum === inv.net && Math.abs(inv.net + inv.vat - inv.gross) < 0.005 ? "pass" : "fail", detail: `Lines £${lineSum.toFixed(2)}; net £${inv.net.toFixed(2)} + VAT £${inv.vat.toFixed(2)} = £${inv.gross.toFixed(2)}` },
    { name: "Posted to the ledger, balanced", status: debtors === inv.gross && balanced ? "pass" : "fail", detail: `Trade debtors debited £${debtors.toFixed(2)} for a £${inv.gross.toFixed(2)} invoice; ${groups.size} balanced posting group(s)` },
    { name: "Approved within authority", status: inv.net <= d.limit || (!!inv.secondApprovedBy && inv.secondApprovedBy !== inv.approvedBy) ? "pass" : "fail", detail: inv.net > d.limit ? `Over £${d.limit}: ${inv.approvedBy} and ${inv.secondApprovedBy ?? "no second approver"}` : `Within the £${d.limit} limit, approved by ${inv.approvedBy}` },
    { name: "Segregation of duties", status: selfApproved ? "fail" : "pass", detail: `${inv.schedulers.length ? `Scheduled by ${inv.schedulers.join(", ")}` : "No scheduled work (a contract fee)"}; approved by ${approvers.join(" and ") || "nobody"}` },
    { name: "Every line has evidence", status: evidenceOk ? "pass" : "fail", detail: isFee ? `${d.lines.length} monthly fee line(s) under contract ${inv.contract.reference}: ${feeMonths.map((f) => f.month).join(", ")}` : `${d.lines.length} line(s), each linked to a job event or stock movement` },
    ...(isFee
      ? [{ name: "Planned maintenance delivered", status: "info" as const, detail: feeVisits.length ? `${feeVisits.length} planned visit(s) completed for the customer in the month: ${feeVisits.slice(0, 8).join(", ")}${feeVisits.length > 8 ? ", …" : ""}` : "No planned visits recorded on the platform for the month; the fee is due under the contract" }]
      : ([
        { name: "Engineer attended the site", status: far.length ? "fail" : "pass", detail: far.length ? `No arrival within 200 m for ${far.map((f) => f.reference).join(", ")}` : `Arrival within 200 m for ${arrivals.rows.map((a) => `${a.reference} (${Math.round(Number(a.nearest_m))} m)`).join(", ")}` },
        { name: "Customer sign-off", status: signed.length ? (signatureFile ? "pass" : "info") : "fail", detail: signed.length ? `Signed by ${String(signed[0]?.payload.customer_name ?? "")}${signatureFile ? "; signature image held" : "; signature image not held for seeded history (hash recorded in the event)"}` : "No sign-off event" },
        { name: "Certificate filed", status: d.documents.length ? "pass" : "info", detail: d.documents.length ? `${d.documents.map((x: { reference: string }) => x.reference).join(", ")}` : "Certificates are generated for jobs signed off on the platform; seeded history has none" },
      ] as Check[])),
    { name: "Records unaltered", status: badHashes ? "fail" : "pass", detail: `${allHashes - badHashes} of ${allHashes} linked events, stock movements and ledger entries match their hashes${badHashes ? `; altered: ${[...events.bad.map((s) => `event #${s}`), ...movements.bad.map((s) => `movement #${s}`), ...ledgerRows.bad.map((s) => `ledger #${s}`)].join(", ")}` : ""}` },
    { name: "No open fraud alerts", status: alerts.rows.length ? "fail" : "pass", detail: alerts.rows.length ? alerts.rows.map((a) => a.title).join("; ") : "None on this invoice or its jobs" },
  ];
  const { me: _me, approval: _approval, ...record } = d;
  return { ...record, checks, result: checks.some((c) => c.status === "fail") ? "exceptions" : "clean" };
}

export function auditRoutes(app: FastifyInstance, read: pg.Pool, write: pg.Pool) {
  /** Every CSV that leaves the Auditor's screen is in the export log, before it is sent. */
  const logCsv = async (subject: string, payload: Record<string, unknown>) => {
    const id = (await read.query("SELECT id FROM fm.users WHERE display_name = $1 AND role = 'auditor'", [DEMO_AUDITOR])).rows[0]?.id as string | undefined;
    if (!id) throw new Error("The auditor is not set up");
    await logExport(write, { type: "audit_exported", subject, userId: id, device: "auditor-screen", payload });
  };

  // One company in its own currency, or the whole group in pounds (each posting at its day's rate, rounded only at
  // the end, so the group's debits still equal its credits).
  app.get<{ Querystring: { asAt?: string; entity?: string } }>("/api/audit/overview", async (req) => {
    const asAt = asAtOf(req.query.asAt);
    const entity = req.query.entity && ENTITY_CODE.test(req.query.entity) ? req.query.entity : null;
    const entities = (await read.query("SELECT code, name, short_name, currency FROM fm.legal_entities ORDER BY code DESC")).rows;
    const chosen = entities.find((e) => e.code === entity) ?? null;
    const amount = (col: string) => (chosen ? `l.${col}` : `l.${col} * fm.rate_to_gbp(le.currency, (l.posted_at AT TIME ZONE 'Europe/London')::date)`);
    const [tb, counts, statuses, auditor, earliest] = await Promise.all([
      read.query(
        `SELECT l.account AS code, l.account_name AS name, l.account_type, coalesce(sum(${amount("debit")}), 0) AS debit, coalesce(sum(${amount("credit")}), 0) AS credit
           FROM fm.ledger_lines l JOIN fm.legal_entities le ON le.id = l.entity_id
          WHERE l.posted_at < ${CUTOFF} AND ($2::text IS NULL OR le.code = $2)
          GROUP BY l.account, l.account_name, l.account_type ORDER BY l.account`, [asAt, entity]),
      read.query(`SELECT (SELECT count(*)::int FROM fm.ledger_entries l JOIN fm.legal_entities le ON le.id = l.entity_id WHERE l.posted_at < ${CUTOFF} AND ($2::text IS NULL OR le.code = $2)) AS ledger,
                         (SELECT count(*)::int FROM fm.job_events WHERE occurred_at < ${CUTOFF}) AS events`, [asAt, entity]),
      // Invoice status as it stood on the date, rebuilt from the approval log.
      read.query(
        `SELECT s.status, count(*)::int AS n, coalesce(sum(s.gross_total), 0) AS gross FROM (
           SELECT CASE WHEN $2::text IS NULL THEN fm.to_gbp(i.gross_total, i.currency, i.created_at::date) ELSE i.gross_total END AS gross_total, coalesce((
             SELECT CASE x.action WHEN 'sent' THEN 'sent' WHEN 'second_approved' THEN 'approved' WHEN 'approval_withdrawn' THEN 'draft'
                                  WHEN 'approved' THEN CASE WHEN x.new_value = 'pending_second_approval' THEN 'pending_second_approval' ELSE 'approved' END END
               FROM fm.invoice_adjustments x WHERE x.invoice_id = i.id AND x.action IN ('approved','second_approved','sent','approval_withdrawn') AND x.created_at < ${CUTOFF}
              ORDER BY x.created_at DESC LIMIT 1), 'draft') AS status
             FROM fm.invoices i JOIN fm.legal_entities le ON le.id = i.entity_id WHERE i.created_at < ${CUTOFF} AND ($2::text IS NULL OR le.code = $2)) s GROUP BY s.status`, [asAt, entity]),
      read.query("SELECT display_name FROM fm.users WHERE display_name = $1 AND role = 'auditor'", [DEMO_AUDITOR]),
      read.query("SELECT min(posted_at)::date AS d FROM fm.ledger_entries"),
    ]);
    const r2 = (n: number) => Math.round(n * 100) / 100;
    const accounts = tb.rows.map((r) => ({ code: r.code, name: r.name, type: r.account_type, debit: r2(Number(r.debit)), credit: r2(Number(r.credit)), balance: r2(Number(r.debit) - Number(r.credit)) }));
    const sumOf = (col: "debit" | "credit") => r2(tb.rows.reduce((s, r) => s + Number(r[col]), 0));
    return {
      asAt, auditor: auditor.rows[0]?.display_name ?? "Auditor", earliest: earliest.rows[0]?.d ?? null,
      entity: chosen ? { code: chosen.code, name: chosen.name, shortName: chosen.short_name } : null,
      entities: entities.map((e) => ({ code: e.code, name: e.name, shortName: e.short_name, currency: e.currency })),
      currency: chosen?.currency ?? "GBP",
      converted: !chosen && entities.length > 1,
      trialBalance: accounts,
      totals: { debit: sumOf("debit"), credit: sumOf("credit") },
      counts: { ledgerEntries: counts.rows[0].ledger, jobEvents: counts.rows[0].events },
      invoices: statuses.rows.map((s) => ({ status: s.status, count: s.n, gross: Number(s.gross) })),
    };
  });

  // Drill-down: one account's balance by any other segment (3 to 8), for one company or the group in pounds.
  app.get<{ Querystring: { asAt?: string; entity?: string; account?: string; seg?: string } }>("/api/audit/drill", async (req, reply) => {
    const { account = "", seg = "" } = req.query;
    if (!ACCOUNT_CODE.test(account) || !/^[3-8]$/.test(seg)) return reply.code(400).send({ error: "Choose an account and a segment" });
    const entity = req.query.entity && ENTITY_CODE.test(req.query.entity) ? req.query.entity : null;
    const amount = (col: string) => (entity ? `l.${col}` : `l.${col} * fm.rate_to_gbp(le.currency, (l.posted_at AT TIME ZONE 'Europe/London')::date)`);
    const r = await read.query(
      `SELECT l.seg${seg} AS value, v.name, count(*)::int AS n, sum(${amount("debit")}) AS debit, sum(${amount("credit")}) AS credit
         FROM fm.ledger_lines l JOIN fm.legal_entities le ON le.id = l.entity_id LEFT JOIN fm.seg${seg}_values v ON v.code = l.seg${seg}
        WHERE l.posted_at < ${CUTOFF} AND ($2::text IS NULL OR le.code = $2) AND l.account = $3
        GROUP BY l.seg${seg}, v.name ORDER BY abs(sum(${amount("debit")}) - sum(${amount("credit")})) DESC, l.seg${seg}`, [asAtOf(req.query.asAt), entity, account]);
    const p = (n: unknown) => Math.round(Number(n) * 100) / 100;
    return { account, seg: Number(seg), rows: r.rows.map((x) => ({ value: (x.value as string | null) ?? null, name: (x.name as string | null) ?? null, entries: x.n as number, debit: p(x.debit), credit: p(x.credit), balance: p(Number(x.debit) - Number(x.credit)) })) };
  });

  app.get<{ Querystring: LedgerQuery }>("/api/audit/ledger", async (req) => {
    const r = await ledger(read, req.query);
    return { ...r, rows: r.rows.map((x) => ({ ...x, debit: Number(x.debit), credit: Number(x.credit) })) };
  });

  app.get<{ Querystring: LedgerQuery }>("/api/audit/ledger.csv", async (req, reply) => {
    const r = await ledger(read, req.query, true);
    await logCsv("Ledger CSV", { ...req.query, rows: r.rows.length });
    const cols = ["seq", "posted_at", "entity_code", "currency", "account_code", "account_name", "code", "debit", "credit", "reason", "posted_by", "device_id", "entry_group", "invoice_number", "job_reference", "hash", "prev_hash"];
    return reply.header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="northgate-ledger-as-at-${asAtOf(req.query.asAt)}.csv"`)
      .send(safeCsv(cols, r.rows));
  });

  app.get("/api/audit/verify", async () => {
    const t0 = Date.now();
    const chains = [];
    for (const table of ["job_events", "ledger_entries"] as const) {
      const v = (await read.query("SELECT * FROM fm.verify_chain($1)", [table])).rows[0];
      let broken: Record<string, unknown> | null = null;
      if (!v.valid && v.first_bad_seq) {
        const c = await read.connect();
        try {
          await c.query("BEGIN READ ONLY");
          await c.query("SET LOCAL timezone = 'UTC'");
          const row = (await c.query(
            `SELECT to_jsonb(t) - 'hash' - 'prev_hash' AS data, t.hash AS stored_hash,
                    encode(sha256(convert_to(fm.hash_input(to_jsonb(t))::text, 'UTF8')), 'hex') AS recomputed_hash
               FROM fm.${table} t WHERE t.seq = $1`, [v.first_bad_seq])).rows[0];
          const link = table === "ledger_entries" && row?.data?.invoice_id
            ? (await c.query("SELECT invoice_number FROM fm.invoices WHERE id = $1", [row.data.invoice_id])).rows[0]?.invoice_number : null;
          broken = row ? { ...row, invoiceNumber: link } : null;
        } finally {
          await c.query("ROLLBACK").catch(() => undefined);
          c.release();
        }
      }
      chains.push({ table, rows: v.rows_checked, valid: v.valid, firstBadSeq: v.first_bad_seq, problem: v.problem, broken });
    }
    // A second, independent check: the balances the database keeps must equal the ledger as it stands.
    const balances = await verifyBalances(read);
    return { valid: chains.every((c) => c.valid) && balances.valid, balances, total: chains.reduce((s, c) => s + Number(c.rows), 0), chains, checkedAt: new Date().toISOString(), durationMs: Date.now() - t0 };
  });

  const sample = async (seedRaw: unknown, asAtRaw: unknown) => {
    const seed = Number.isInteger(Number(seedRaw)) && Number(seedRaw) > 0 ? Number(seedRaw) : Math.floor(Math.random() * 90000) + 10000;
    const asAt = asAtOf(asAtRaw);
    const ids = (await read.query(
      `SELECT id FROM fm.invoices WHERE status IN ('approved','sent') AND issue_date <= $1::date ORDER BY md5(id::text || $2::text) LIMIT 10`, [asAt, String(seed)])).rows.map((r) => r.id as string);
    const packs = [];
    for (const id of ids) packs.push(await pack(read, id));
    return { seed, asAt, packs };
  };

  app.get<{ Querystring: { seed?: string; asAt?: string } }>("/api/audit/sample", async (req) => {
    const s = await sample(req.query.seed, req.query.asAt);
    return {
      seed: s.seed, asAt: s.asAt,
      invoices: s.packs.map((p) => ({
        number: p.invoice.number, customer: p.invoice.customer, site: p.invoice.site, status: p.invoice.status, net: p.invoice.net, gross: p.invoice.gross,
        issueDate: p.invoice.issueDate, jobs: p.jobs.map((j: { reference: string }) => j.reference), result: p.result,
        passed: p.checks.filter((c) => c.status === "pass").length, failed: p.checks.filter((c) => c.status === "fail").length, checks: p.checks,
      })),
    };
  });

  app.get<{ Querystring: { seed?: string; asAt?: string } }>("/api/audit/sample.csv", async (req, reply) => {
    const s = await sample(req.query.seed, req.query.asAt);
    const rows = s.packs.map((p) => ({
      invoice_number: p.invoice.number, customer: p.invoice.customer, site: p.invoice.site, status: p.invoice.status, issue_date: p.invoice.issueDate,
      net: p.invoice.net, gross: p.invoice.gross, jobs: p.jobs.map((j: { reference: string }) => j.reference).join(" "), result: p.result,
      ...Object.fromEntries(p.checks.map((c) => [c.name.toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_|_$/g, ""), c.status])),
      exceptions: p.checks.filter((c) => c.status === "fail").map((c) => `${c.name}: ${c.detail}`).join(" | "),
    }));
    await logCsv("Audit sample CSV", { seed: s.seed, as_at: s.asAt, rows: rows.length });
    const cols = rows[0] ? Object.keys(rows[0]) : ["invoice_number"];
    return reply.header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="northgate-audit-sample-${s.seed}.csv"`)
      .send(safeCsv(cols, rows));
  });

  app.get<{ Params: { number: string } }>("/api/audit/packs/:number", async (req, reply) => {
    if (!/^INV-\d{6}$/.test(req.params.number)) return reply.code(404).send({ error: "Not found" });
    const id = (await read.query("SELECT id FROM fm.invoices WHERE invoice_number = $1", [req.params.number])).rows[0]?.id as string | undefined;
    if (!id) return reply.code(404).send({ error: "Invoice not found" });
    return pack(read, id);
  });
}
