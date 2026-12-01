// Nominal segments (part 3a): the eight segments' values and the account rules. A data steward adds, renames and retires
// the list values (natural accounts, cost centres, locations, service lines) and projects; every change is written to the
// append-only, hash-chained segment log in the same transaction. Company, customer, supplier, employee, van, contract and
// job codes are made by the database when the record is created, so nobody can type one.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { inTx } from "../registry/resolver.js";

export interface SegmentActor { id: string; name: string; device: string; /** set when the change comes from a Data IO batch: named in the log */ via?: { batch: string; approved_by?: string } }
const LIST_SLOTS = [2, 3, 4, 5];

export async function segmentActor(db: pg.Pool, userId: unknown, device: string): Promise<SegmentActor> {
  if (typeof userId !== "string" || !/^[0-9a-f-]{36}$/.test(userId)) throw new JourneyError("Choose who is acting", 400);
  const r = (await db.query("SELECT id, display_name, fm.holds_level(id, 'segment_value.manage', ARRAY['W']) AS ok FROM fm.users WHERE id = $1 AND is_active", [userId])).rows[0];
  if (!r?.ok) throw new JourneyError("Only a data steward can change segment values", 403);
  return { id: r.id as string, name: r.display_name as string, device };
}

export async function segmentsOverview(db: pg.Pool) {
  const [defs, people, log] = await Promise.all([
    db.query(
      `SELECT d.slot, d.name, d.holds, d.source, d.always_required, count(v.code) FILTER (WHERE v.posting AND v.retired_at IS NULL)::int AS posting, count(v.code) FILTER (WHERE v.retired_at IS NOT NULL)::int AS retired
         FROM fm.segment_definitions d LEFT JOIN fm.segment_values v ON v.slot = d.slot GROUP BY d.slot ORDER BY d.slot`),
    db.query(
      `SELECT u.id, u.display_name AS name, coalesce(r.name, u.role) AS role, fm.holds_level(u.id, 'segment_value.manage', ARRAY['W']) AS manage
         FROM fm.users u LEFT JOIN fm.roles r ON r.code = u.role
        WHERE u.is_active AND u.role <> 'engineer' AND fm.can(u.id, 'segment_value.manage') IS NOT NULL ORDER BY manage DESC, u.display_name`),
    db.query("SELECT e.seq, e.event_type, e.slot, e.code, e.occurred_at, e.hash, e.payload, u.display_name AS who FROM fm.segment_events e JOIN fm.users u ON u.id = e.user_id ORDER BY e.seq DESC LIMIT 25"),
  ]);
  return {
    definitions: defs.rows.map((d) => ({ slot: d.slot as number, name: d.name as string, holds: d.holds as string, source: d.source as string, required: d.always_required as boolean, posting: d.posting as number, retired: d.retired as number })),
    people: people.rows.map((p) => ({ id: p.id as string, name: p.name as string, role: p.role as string, manage: p.manage as boolean })),
    log: log.rows.map((e) => ({ seq: Number(e.seq), type: e.event_type as string, slot: e.slot as number, code: e.code as string, at: (e.occurred_at as Date).toISOString(), hash: e.hash as string, who: e.who as string, payload: e.payload as Record<string, unknown> })),
  };
}

/** One segment's values. The long ones (sub-analysis, jobs) are searched: at most 200 posting values come back, with every heading. */
export async function segmentValues(db: pg.Pool, slot: number, text: string, type: string) {
  const like = `%${text.trim().slice(0, 60).replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const r = await db.query(
    `SELECT code, name, parent_code, posting, retired_at, sub_type FROM fm.segment_values
      WHERE slot = $1 AND ((NOT posting) OR ((code ILIKE $2 OR name ILIKE $2) AND ($3 = '' OR sub_type = $3)))
      ORDER BY posting, (slot = 7 AND sub_type = 'K') DESC, code LIMIT 260`, [slot, like, slot >= 6 ? type : ""]);
  const rules = slot === 2 ? (await db.query("SELECT account_code, slot, rule, limit_type FROM fm.account_rules ORDER BY account_code, slot")).rows : [];
  const total = (await db.query("SELECT count(*)::int AS n FROM fm.segment_values WHERE slot = $1 AND posting AND (code ILIKE $2 OR name ILIKE $2) AND ($3 = '' OR sub_type = $3)", [slot, like, slot >= 6 ? type : ""])).rows[0].n as number;
  return {
    total,
    values: r.rows.map((v) => ({ code: v.code as string, name: v.name as string, parent: v.parent_code as string | null, posting: v.posting as boolean, retired: v.retired_at !== null, type: v.sub_type as string | null })),
    rules: rules.map((x) => ({ account: x.account_code as string, slot: x.slot as number, rule: x.rule as string, limit: x.limit_type as string | null })),
  };
}

/** Can this dotted code be posted? Each segment's name, and the reason when it can't. */
export async function checkCode(db: pg.Pool, code: string) {
  const parts = code.trim().split(".");
  if (parts.length !== 8 || code.length > 420) return { ok: false, problem: "An account code has eight segments (seven dots)", segments: [] };
  const [p, names] = await Promise.all([
    db.query("SELECT fm.segment_problem($1::text[]) AS problem", [parts]),
    db.query("SELECT d.slot, d.name AS segment, v.name FROM fm.segment_definitions d LEFT JOIN fm.segment_values v ON v.slot = d.slot AND v.code = ($1::text[])[d.slot] ORDER BY d.slot", [parts]),
  ]);
  const problem = (p.rows[0].problem as string | null) ?? null;
  return { ok: problem === null, problem, segments: names.rows.map((n) => ({ slot: n.slot as number, segment: n.segment as string, code: parts[n.slot - 1] ?? "", name: (n.name as string | null) ?? null })) };
}

async function log(c: pg.PoolClient, a: SegmentActor, type: string, slot: number, code: string, payload: Record<string, unknown>) {
  await c.query("INSERT INTO fm.segment_events (event_type, slot, code, occurred_at, user_id, device_id, idempotency_key, payload) VALUES ($1, $2, $3, now(), $4, $5, $6, $7)",
    [type, slot, code, a.id, a.device, `${a.device}:${randomUUID()}`, JSON.stringify({ ...payload, ...(a.via ?? {}) })]);
}

export interface AddInput { code?: string; name?: string; parent?: string | null; like?: string | null; /** a summary value that others sit under (files only) */ heading?: boolean }

/** Add a list value, or a project. A new natural account takes its type, control and rules from an existing one. */
export const addValue = (db: pg.Pool, a: SegmentActor, slot: number, input: AddInput) => inTx(db, (c) => addValueIn(c, a, slot, { ...input, heading: false }));

/** The same, inside the caller's transaction (the screen, or a Data IO load). */
export async function addValueIn(c: pg.PoolClient, a: SegmentActor, slot: number, input: AddInput): Promise<{ slot: number; code: string }> {
  const name = String(input.name ?? "").trim().slice(0, 120);
  const code = String(input.code ?? "").trim();
  if (name.length < 2) throw new JourneyError("Give it a name", 422);
  if (slot !== 6 && !LIST_SLOTS.includes(slot)) throw new JourneyError("These codes are made automatically from their records", 409);
  if (slot === 6) {
    // Only projects are added by hand; the database gives the code.
    const r = await c.query("INSERT INTO fm.seg6_values (code, name, parent_code, sub_type, created_by, created_device) VALUES ('P99999999', $1, 'P00000000', 'P', $2, $3) RETURNING code", [name, a.id, a.device]);
    const made = r.rows[0].code as string;
    await log(c, a, "value_added", 6, made, { name });
    return { slot, code: made };
  }
  if (!/^[A-Z0-9][A-Z0-9-]{0,49}$/.test(code)) throw new JourneyError("A code is capital letters, digits and hyphens, with no dots", 422);
  const t = `fm.seg${slot}_values`;
  const old = (await c.query(`SELECT retired_at FROM ${t} WHERE code = $1`, [code])).rows[0];
  if (old) throw new JourneyError(old.retired_at ? `${code} was used before and is retired: codes are never reused` : `${code} already exists`, 409);
  const parent = input.parent ? String(input.parent) : null;
  if (!parent) throw new JourneyError("Choose the value it sits under", 422);
  const p = (await c.query(`SELECT posting, retired_at FROM ${t} WHERE code = $1`, [parent])).rows[0];
  if (!p || p.posting || p.retired_at) throw new JourneyError("Choose a live summary value for it to sit under", 422);
  if (input.heading) {
    await c.query(`INSERT INTO ${t} (code, name, parent_code, posting, created_by, created_device) VALUES ($1, $2, $3, false, $4, $5)`, [code, name, parent, a.id, a.device]);
  } else if (slot === 2) {
    const like = (await c.query("SELECT account_type, control FROM fm.seg2_values WHERE code = $1 AND posting", [String(input.like ?? "")])).rows[0];
    if (!like) throw new JourneyError("Choose an account to copy the type and rules from", 422);
    await c.query("INSERT INTO fm.seg2_values (code, name, parent_code, account_type, control, created_by, created_device) VALUES ($1, $2, $3, $4, $5, $6, $7)", [code, name, parent, like.account_type, like.control, a.id, a.device]);
    await c.query("INSERT INTO fm.account_rules (account_code, slot, rule, limit_type) SELECT $1, slot, rule, limit_type FROM fm.account_rules WHERE account_code = $2", [code, input.like]);
  } else {
    await c.query(`INSERT INTO ${t} (code, name, parent_code, created_by, created_device) VALUES ($1, $2, $3, $4, $5)`, [code, name, parent, a.id, a.device]);
  }
  await log(c, a, "value_added", slot, code, { name, parent, ...(input.heading ? { heading: true } : slot === 2 ? { rules_from: input.like } : {}) });
  return { slot, code };
}

interface Change { name?: string; retire?: boolean; reason?: string }
/** Rename or retire a list value or a project. A summary value with live values under it can't be retired. */
export const changeValue = (db: pg.Pool, a: SegmentActor, slot: number, code: string, change: Change) => inTx(db, (c) => changeValueIn(c, a, slot, code, change));

export async function changeValueIn(c: pg.PoolClient, a: SegmentActor, slot: number, code: string, change: Change) {
  if (slot !== 6 && !LIST_SLOTS.includes(slot)) throw new JourneyError("These values follow their records", 409);
  const t = `fm.seg${slot}_values`;
  const v = (await c.query(`SELECT * FROM ${t} WHERE code = $1 FOR UPDATE`, [code])).rows[0];
  if (!v) throw new JourneyError("Value not found", 404);
  if (slot === 6 && (v.sub_type !== "P" || !v.posting)) throw new JourneyError("This value follows its record", 409);
  if (v.retired_at) throw new JourneyError(`${code} is already retired`, 409);
  if (change.retire) {
    const reason = String(change.reason ?? "").trim().slice(0, 300);
    if (reason.length < 5) throw new JourneyError("Say why it is retired", 422);
    if ((await c.query(`SELECT 1 FROM ${t} WHERE parent_code = $1 AND retired_at IS NULL LIMIT 1`, [code])).rowCount) throw new JourneyError("Retire the values under it first", 409);
    await c.query(`UPDATE ${t} SET retired_at = now(), retired_by = $2 WHERE code = $1`, [code, a.id]);
    await log(c, a, "value_retired", slot, code, { name: v.name, reason });
    return { slot, code, status: "retired" };
  }
  const name = String(change.name ?? "").trim().slice(0, 120);
  if (name.length < 2 || name === v.name) throw new JourneyError("Give it a new name", 422);
  await c.query(`UPDATE ${t} SET name = $2 WHERE code = $1`, [code, name]);
  await log(c, a, "value_renamed", slot, code, { from: v.name, to: name });
  return { slot, code, status: "renamed" };
}
