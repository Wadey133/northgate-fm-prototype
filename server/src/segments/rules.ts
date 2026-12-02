// Left and right segment rules (Prompt 20c). A rule says which values the segment to the right may take when the segment
// to its left holds a value (or any value under a heading): allow (only these) or deny (never these). The database checks
// the live rules on every ledger and invoice line (fm.segment_problem); this file adds and retires them, from the screen
// or a Data IO file, each written to the sealed segment log in the same transaction. A rule is never edited: retire it
// and make a new one. It applies from when it is made; the earlier lines it would refuse are counted, never changed.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { inTx } from "../registry/resolver.js";
import type { SegmentActor } from "./service.js";

export interface RuleInput { leftSlot?: number; leftCode?: string; mode?: string; values?: string[]; reason?: string }
export interface SegmentRule {
  number: string; leftSlot: number; left: { code: string; name: string | null }; rightSlot: number; mode: "allow" | "deny";
  values: { code: string; name: string | null }[]; reason: string; by: string; at: string;
  retired: { at: string; by: string; reason: string } | null; breaks: number | null;
}

const clean = (v: unknown) => String(v ?? "").trim().toUpperCase();

/** Every rule, live first, with the earlier lines each live rule would refuse. */
export async function listRules(db: pg.Pool | pg.PoolClient): Promise<SegmentRule[]> {
  const r = await db.query(
    `SELECT x.*, lv.name AS left_name, cu.display_name AS by_name, ru.display_name AS retired_name,
            (SELECT json_agg(json_build_object('code', v.code, 'name', sv.name) ORDER BY v.code) FROM fm.segment_rule_values v
               LEFT JOIN fm.segment_values sv ON sv.slot = x.right_slot AND sv.code = v.code WHERE v.rule_id = x.id) AS vals,
            CASE WHEN x.retired_at IS NULL THEN fm.segment_rule_breaks(x.left_slot, x.left_code, x.mode,
              (SELECT array_agg(code) FROM fm.segment_rule_values WHERE rule_id = x.id)) END AS breaks
       FROM fm.segment_rules x
       LEFT JOIN fm.segment_values lv ON lv.slot = x.left_slot AND lv.code = x.left_code
       JOIN fm.users cu ON cu.id = x.created_by LEFT JOIN fm.users ru ON ru.id = x.retired_by
      ORDER BY x.retired_at IS NOT NULL, x.left_slot, x.rule_no`);
  return r.rows.map((x) => ({
    number: x.rule_no as string, leftSlot: x.left_slot as number, left: { code: x.left_code as string, name: (x.left_name as string | null) ?? null },
    rightSlot: x.right_slot as number, mode: x.mode as "allow" | "deny", values: (x.vals as { code: string; name: string | null }[]) ?? [],
    reason: x.reason as string, by: x.by_name as string, at: (x.created_at as Date).toISOString(),
    retired: x.retired_at ? { at: (x.retired_at as Date).toISOString(), by: x.retired_name as string, reason: x.retired_reason as string } : null,
    breaks: x.breaks === null ? null : Number(x.breaks),
  }));
}

/** Checks a rule before it is made: what is wrong with it, or how many earlier lines it would refuse. */
async function checkRule(c: pg.Pool | pg.PoolClient, input: RuleInput) {
  const leftSlot = Number(input.leftSlot);
  if (!Number.isInteger(leftSlot) || leftSlot < 1 || leftSlot > 7) throw new JourneyError("Choose the segment on the left: company to contract or job (a rule joins a segment to the next one)", 422);
  const leftCode = clean(input.leftCode);
  const mode = String(input.mode ?? "").toLowerCase();
  if (mode !== "allow" && mode !== "deny") throw new JourneyError("Choose allow (only these) or deny (never these)", 422);
  const values = [...new Set((input.values ?? []).map(clean).filter(Boolean))];
  if (!leftCode) throw new JourneyError("Choose the value on the left", 422);
  if (!values.length) throw new JourneyError("Name at least one value on the right", 422);
  if (values.length > 50) throw new JourneyError("Up to 50 values in one rule: use headings", 422);
  const reason = String(input.reason ?? "").trim().slice(0, 300);
  if (reason.length < 5) throw new JourneyError("Say why the rule is needed", 422);
  const defs = (await c.query("SELECT slot, name FROM fm.segment_definitions WHERE slot IN ($1, $1 + 1) ORDER BY slot", [leftSlot])).rows;
  const [lname, rname] = [String(defs[0]!.name).toLowerCase(), String(defs[1]!.name).toLowerCase()];
  const known = async (slot: number, code: string, what: string) => {
    const v = (await c.query("SELECT retired_at FROM fm.segment_values WHERE slot = $1 AND code = $2", [slot, code])).rows[0];
    if (!v) throw new JourneyError(`No ${what} has the code ${code}`, 422);
    if (v.retired_at) throw new JourneyError(`${what[0]!.toUpperCase()}${what.slice(1)} ${code} is retired`, 422);
  };
  await known(leftSlot, leftCode, lname);
  for (const v of values) await known(leftSlot + 1, v, rname);
  const breaks = Number((await c.query("SELECT fm.segment_rule_breaks($1, $2, $3, $4::text[]) AS n", [leftSlot, leftCode, mode, values])).rows[0].n);
  return { leftSlot, leftCode, rightSlot: leftSlot + 1, mode: mode as "allow" | "deny", values, reason, breaks };
}

/** For the screen: would this rule be accepted, and how many earlier lines would it have refused? */
export async function previewRule(db: pg.Pool, input: RuleInput) {
  try {
    const r = await checkRule(db, input);
    return { ok: true, problem: null, breaks: r.breaks };
  } catch (err) {
    if (err instanceof JourneyError) return { ok: false, problem: err.message, breaks: null };
    throw err;
  }
}

async function log(c: pg.PoolClient, a: SegmentActor, type: string, slot: number, code: string, payload: Record<string, unknown>) {
  await c.query("INSERT INTO fm.segment_events (event_type, slot, code, occurred_at, user_id, device_id, idempotency_key, payload) VALUES ($1, $2, $3, now(), $4, $5, $6, $7)",
    [type, slot, code, a.id, a.device, `${a.device}:${randomUUID()}`, JSON.stringify({ ...payload, ...(a.via ?? {}) })]);
}

export const addRule = (db: pg.Pool, a: SegmentActor, input: RuleInput) => inTx(db, (c) => addRuleIn(c, a, input));

/** Make a rule, inside the caller's transaction (the screen, or a Data IO load). The database numbers it. */
export async function addRuleIn(c: pg.PoolClient, a: SegmentActor, input: RuleInput): Promise<{ number: string; breaks: number }> {
  const r = await checkRule(c, input);
  const made = (await c.query(
    `INSERT INTO fm.segment_rules (rule_no, left_slot, left_code, right_slot, mode, reason, created_by, created_device)
     VALUES ('SR-0000', $1, $2, $3, $4, $5, $6, $7) RETURNING id, rule_no`, [r.leftSlot, r.leftCode, r.rightSlot, r.mode, r.reason, a.id, a.device])).rows[0];
  for (const v of r.values) await c.query("INSERT INTO fm.segment_rule_values (rule_id, code) VALUES ($1, $2)", [made.id, v]);
  await log(c, a, "rule_added", r.leftSlot, made.rule_no as string, { left: r.leftCode, right_slot: r.rightSlot, mode: r.mode, values: r.values, reason: r.reason, earlier_lines_it_would_refuse: r.breaks });
  return { number: made.rule_no as string, breaks: r.breaks };
}

export const retireRule = (db: pg.Pool, a: SegmentActor, number: string, reason: string) => inTx(db, (c) => retireRuleIn(c, a, number, reason));

export async function retireRuleIn(c: pg.PoolClient, a: SegmentActor, number: string, reasonRaw: unknown): Promise<{ number: string; status: "retired" }> {
  const x = (await c.query("SELECT id, left_slot, retired_at FROM fm.segment_rules WHERE rule_no = $1 FOR UPDATE", [clean(number)])).rows[0];
  if (!x) throw new JourneyError(`No rule has the number ${clean(number) || "(blank)"}`, 404);
  if (x.retired_at) throw new JourneyError(`${clean(number)} is already retired`, 409);
  const reason = String(reasonRaw ?? "").trim().slice(0, 300);
  if (reason.length < 5) throw new JourneyError("Say why the rule is retired", 422);
  await c.query("UPDATE fm.segment_rules SET retired_at = now(), retired_by = $2, retired_reason = $3 WHERE id = $1", [x.id, a.id, reason]);
  await log(c, a, "rule_retired", x.left_slot as number, clean(number), { reason });
  return { number: clean(number), status: "retired" };
}
