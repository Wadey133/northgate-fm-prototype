// Account balances (Prompt 20a): monthly totals per company, journal type and segment combination, kept by the database from
// the ledger (025) and proved against it. Read-only. One company at a time, in its own currency. For people with ledger.read
// for every record; evidence (the trial balance, packs) still comes from the ledger itself.
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { isKind, sunburst } from "./sunburst.js";

const CODE = /^[A-Z0-9][A-Z0-9-]{0,49}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const n2 = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;

export interface BalancesCheck { rows: number; valid: boolean; differences: number; problem: string | null }
export async function verifyBalances(db: pg.Pool): Promise<BalancesCheck> {
  const r = (await db.query("SELECT * FROM fm.verify_balances()")).rows[0];
  return { rows: Number(r.rows_checked), valid: r.valid as boolean, differences: Number(r.differences), problem: (r.problem as string | null) ?? null };
}

interface Query { kind?: string; slot?: string; actingUserId?: string; entity?: string; account?: string; type?: string; from?: string; to?: string; by?: string; value?: string; month?: string }

/** Who may look, and at which company: their own, or either if they work for both. */
async function viewer(db: pg.Pool, q: Query) {
  if (!/^[0-9a-f-]{36}$/.test(q.actingUserId ?? "")) throw new JourneyError("Choose who is acting", 400);
  const u = (await db.query("SELECT u.entity_id, e.code AS own, fm.can(u.id, 'ledger.read') AS scope, fm.holds_level(u.id, 'ledger.read', ARRAY['R']) AS reads FROM fm.users u LEFT JOIN fm.legal_entities e ON e.id = u.entity_id WHERE u.id = $1 AND u.is_active", [q.actingUserId])).rows[0];
  if (!u || !u.reads || u.scope !== "all") throw new JourneyError("Balances need the ledger.read capability for every record", 403);
  const code = q.entity || u.own || "NGFM-UK";
  if (u.own && code !== u.own) throw new JourneyError("You can look at only your own company's balances", 403);
  const e = (await db.query("SELECT id, code, name, currency FROM fm.legal_entities WHERE code = $1", [code])).rows[0];
  if (!e) throw new JourneyError("Company not recognised", 422);
  return e as { id: string; code: string; name: string; currency: string };
}

export function range(q: { from?: string; to?: string }, latest: string) {
  const to = q.to && MONTH.test(q.to) ? q.to : latest;
  const from = q.from && MONTH.test(q.from) ? q.from : `${Number(to.slice(0, 4)) - 1}-${to.slice(5)}`;
  if (from > to) throw new JourneyError("The first month is after the last", 422);
  return { from: `${from}-01`, to: `${to}-01` };
}

export function balancesRoutes(app: FastifyInstance, read: pg.Pool) {
  const guard = <T,>(fn: (q: Query) => Promise<T>) => async (req: { query: Query }, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) => {
    try {
      return await fn(req.query);
    } catch (err) {
      if (err instanceof JourneyError) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  };

  /** People who may look, the companies, and the journal types. */
  app.get("/api/balances/setup", async () => {
    const [people, entities, types, segments] = await Promise.all([
      read.query(
        `SELECT u.id, u.display_name AS name, coalesce(r.name, u.role) AS role, e.code AS company FROM fm.users u LEFT JOIN fm.roles r ON r.code = u.role LEFT JOIN fm.legal_entities e ON e.id = u.entity_id
          WHERE u.is_active AND fm.holds_level(u.id, 'ledger.read', ARRAY['R']) AND fm.can(u.id, 'ledger.read') = 'all' ORDER BY u.display_name`),
      read.query("SELECT code, name, currency FROM fm.legal_entities ORDER BY code DESC"),
      read.query("SELECT code, name FROM fm.journal_types ORDER BY sort"),
      read.query("SELECT slot, name FROM fm.segment_definitions WHERE slot BETWEEN 3 AND 8 ORDER BY slot"),
    ]);
    return { people: people.rows, companies: entities.rows, types: types.rows, segments: segments.rows };
  });

  app.get<{ Querystring: Query }>("/api/balances", guard(async (q) => {
    const e = await viewer(read, q);
    const latest = (await read.query("SELECT to_char(coalesce(max(month), fm.ledger_month(now())), 'YYYY-MM') AS m FROM fm.account_balances WHERE entity_id = $1", [e.id])).rows[0].m as string;
    const { from, to } = range(q, latest);
    const account = q.account && CODE.test(q.account) ? q.account : null;
    const type = q.type && /^[A-Z]{3}$/.test(q.type) ? q.type : null;
    const by = q.by && /^[3-8]$/.test(q.by) ? Number(q.by) : 3;
    const p = [e.id, from, to, type];
    const [accounts, check] = await Promise.all([
      read.query(
        `SELECT b.seg2 AS account, v.name, v.account_type AS type, sum(b.debit - b.credit) FILTER (WHERE b.month < $2) AS opening, sum(b.debit) FILTER (WHERE b.month >= $2) AS debit,
                sum(b.credit) FILTER (WHERE b.month >= $2) AS credit, sum(b.debit - b.credit) AS closing, sum(b.lines) FILTER (WHERE b.month >= $2)::int AS lines
           FROM fm.account_balances b JOIN fm.seg2_values v ON v.code = b.seg2 WHERE b.entity_id = $1 AND b.month <= $3 AND ($4::text IS NULL OR b.journal_type = $4) GROUP BY 1, 2, 3 ORDER BY 1`, p),
      verifyBalances(read),
    ]);
    const shape = (r: Record<string, unknown>) => ({ opening: n2(r.opening), debit: n2(r.debit), credit: n2(r.credit), closing: n2(r.closing), lines: Number(r.lines ?? 0) });
    let months: unknown[] = [], parts: unknown[] = [];
    if (account) {
      const [m, s] = await Promise.all([
        read.query(
          `SELECT to_char(month, 'YYYY-MM') AS month, sum(debit) AS debit, sum(credit) AS credit, sum(lines)::int AS lines FROM fm.account_balances
            WHERE entity_id = $1 AND month BETWEEN $2 AND $3 AND ($4::text IS NULL OR journal_type = $4) AND seg2 = $5 GROUP BY 1 ORDER BY 1`, [...p, account]),
        read.query(
          `SELECT b.seg${by} AS value, v.name, sum(b.debit - b.credit) FILTER (WHERE b.month < $2) AS opening, sum(b.debit) FILTER (WHERE b.month >= $2) AS debit, sum(b.credit) FILTER (WHERE b.month >= $2) AS credit,
                  sum(b.debit - b.credit) AS closing, sum(b.lines) FILTER (WHERE b.month >= $2)::int AS lines, count(*) OVER ()::int AS of
             FROM fm.account_balances b LEFT JOIN fm.seg${by}_values v ON v.code = b.seg${by} WHERE b.entity_id = $1 AND b.month <= $3 AND ($4::text IS NULL OR b.journal_type = $4) AND b.seg2 = $5
            GROUP BY 1, 2 ORDER BY abs(sum(b.debit - b.credit)) DESC, 1 LIMIT 100`, [...p, account]),
      ]);
      let running = n2(accounts.rows.find((r) => r.account === account)?.opening);
      months = m.rows.map((r) => { running = n2(running + Number(r.debit) - Number(r.credit)); return { month: r.month as string, debit: n2(r.debit), credit: n2(r.credit), closing: running, lines: r.lines as number }; });
      parts = s.rows.map((r) => ({ value: (r.value as string | null) ?? null, name: (r.name as string | null) ?? null, of: r.of as number, ...shape(r) }));
    }
    return {
      company: { code: e.code, name: e.name, currency: e.currency }, from: from.slice(0, 7), to: to.slice(0, 7), by, check,
      accounts: accounts.rows.map((r) => ({ account: r.account as string, name: r.name as string, type: r.type as string, ...shape(r) })), months, parts,
    };
  }));

  /** A sunburst of one kind of account by one segment (Prompt 20b), for the same company, months and type as the page. */
  app.get<{ Querystring: Query }>("/api/balances/sunburst", guard(async (q) => {
    const e = await viewer(read, q);
    if (!isKind(q.kind)) throw new JourneyError("Choose income, costs, assets or liabilities", 422);
    const latest = (await read.query("SELECT to_char(coalesce(max(month), fm.ledger_month(now())), 'YYYY-MM') AS m FROM fm.account_balances WHERE entity_id = $1", [e.id])).rows[0].m as string;
    const { from, to } = range(q, latest);
    const slot = q.slot && /^[2-8]$/.test(q.slot) ? Number(q.slot) : 2;
    return sunburst(read, read, { company: { code: e.code, name: e.name, currency: e.currency }, kind: q.kind, slot, from, to, type: q.type && /^[A-Z]{3}$/.test(q.type) ? q.type : null });
  }));

  /** The ledger lines behind one figure. */
  app.get<{ Querystring: Query }>("/api/balances/lines", guard(async (q) => {
    const e = await viewer(read, q);
    if (!q.account || !CODE.test(q.account)) throw new JourneyError("Choose an account", 422);
    const latest = (await read.query("SELECT to_char(coalesce(max(month), fm.ledger_month(now())), 'YYYY-MM') AS m FROM fm.account_balances WHERE entity_id = $1", [e.id])).rows[0].m as string;
    const { from, to } = q.month && MONTH.test(q.month) ? { from: `${q.month}-01`, to: `${q.month}-01` } : range(q, latest);
    const params: unknown[] = [e.id, q.account, from, to, q.type && /^[A-Z]{3}$/.test(q.type) ? q.type : null];
    let more = "";
    if (q.by && /^[3-8]$/.test(q.by) && q.value !== undefined) { params.push(q.value); more = `AND coalesce(l.seg${q.by}, '') = $6`; }
    const r = await read.query(
      `SELECT l.seq, l.posted_at, l.journal_type, l.code, l.debit, l.credit, l.reason, u.display_name AS who, count(*) OVER ()::int AS of, sum(l.debit) OVER () AS td, sum(l.credit) OVER () AS tc
         FROM fm.ledger_lines l JOIN fm.users u ON u.id = l.user_id
        WHERE l.entity_id = $1 AND l.account = $2 AND fm.ledger_month(l.posted_at) BETWEEN $3 AND $4 AND ($5::text IS NULL OR l.journal_type = $5) ${more} ORDER BY l.seq DESC LIMIT 200`, params);
    return {
      total: Number(r.rows[0]?.of ?? 0), debit: n2(r.rows[0]?.td), credit: n2(r.rows[0]?.tc),
      lines: r.rows.map((l) => ({ seq: Number(l.seq), at: (l.posted_at as Date).toISOString(), type: l.journal_type as string, code: l.code as string, debit: n2(l.debit), credit: n2(l.credit), reason: l.reason as string, who: l.who as string })),
    };
  }));
}
