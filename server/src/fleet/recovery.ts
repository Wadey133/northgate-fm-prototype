// Fleet F3c part 2 (Prompt 21b): recovering the cost of new van damage.
//
// Every mark confirmed as new (at a photo check, a handover or a gate pass, and not rejected) becomes a case. The
// fleet manager sees who had the van between the earlier photo of that side and the one showing the damage, and
// decides: an internal recharge (to the depot's budget: never the driver's pay), an insurance claim, a third party,
// or no recovery (wear and tear). Each step is a row in recovery_events, append-only and hash-chained; a change of
// mind is a new row with a reason. The evidence pack puts the photos with their SHA-256, who took them, what the AI
// or the gate suggested against what the person decided, the drivers, the van's own log in between and both chains'
// checks in one file, and each download is logged. Nothing here posts to the ledger: repairs post through work orders.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";

export const ROUTES = ["recharge", "insurance", "third_party", "none"] as const;
export type Route = (typeof ROUTES)[number];
export const ROUTE_LABEL: Record<Route, string> = { recharge: "Internal recharge", insurance: "Insurance claim", third_party: "Third party", none: "No recovery" };
/** With no earlier photo of that side, the drivers of the last 30 days. */
export const NO_BEFORE_DAYS = 30;
/** A guide to the repair, by kind, in each company's own currency: a starting point the fleet manager changes. */
export const GUIDE: Record<string, Record<string, number>> = {
  GBP: { scrape: 180, dent: 340, crack: 220, chip: 60, broken_light: 140, other: 200 },
  EUR: { scrape: 210, dent: 395, crack: 255, chip: 70, broken_light: 165, other: 230 },
};

export interface Who { userId: string; deviceId: string }

// ---------------------------------------------------------------- access

/** Read needs damage_recovery.review at any level; a decision needs it at W. */
export async function recoveryAccess(db: pg.Pool | pg.PoolClient, userId: string) {
  const r = (await db.query("SELECT fm.can($1, 'damage_recovery.review') AS scope, fm.holds_level($1, 'damage_recovery.review', ARRAY['W']) AS write", [userId])).rows[0];
  return { read: r?.scope !== null && r?.scope !== undefined, write: r?.write === true };
}
async function mustRead(db: pg.Pool | pg.PoolClient, userId: string) {
  if (!(await recoveryAccess(db, userId)).read) throw new JourneyError("You do not have damage_recovery.review", 403);
}
async function mustWrite(db: pg.Pool | pg.PoolClient, userId: string) {
  if (!(await recoveryAccess(db, userId)).write) throw new JourneyError("Deciding a recovery needs damage_recovery.review at W", 403);
}

// ---------------------------------------------------------------- the cases

const CASE_SQL = `
  SELECT f.id, f.van_id, f.panel, f.kind, f.size_mm, f.location, f.source, f.decision, f.confidence, f.ai_suggestion, f.photo_id, f.before_photo_id,
         f.check_id, f.handover_id, f.gate_pass_id, f.created_at, f.device_id, fu.display_name AS confirmed_by,
         v.registration, v.depot, b.entity_id, le.code AS company, le.currency,
         p.created_at AS photo_at, p.sha256 AS photo_sha256, p.device_id AS photo_device, pu.display_name AS photo_by,
         bp.created_at AS before_at, bp.sha256 AS before_sha256, bp.device_id AS before_device, bpu.display_name AS before_by,
         r.event_type AS last_event, r.route, r.estimate, r.amount_recovered, r.driver_engineer_id, r.occurred_at AS last_at
    FROM fm.damage_findings f
    JOIN fm.users fu ON fu.id = f.user_id
    JOIN fm.vans v ON v.id = f.van_id JOIN fm.fleet_batches b ON b.id = v.batch_id JOIN fm.legal_entities le ON le.id = b.entity_id
    JOIN fm.van_photos p ON p.id = f.photo_id JOIN fm.users pu ON pu.id = p.user_id
    LEFT JOIN fm.van_photos bp ON bp.id = f.before_photo_id LEFT JOIN fm.users bpu ON bpu.id = bp.user_id
    LEFT JOIN LATERAL (
      SELECT x.event_type, d.route, d.estimate, x.amount_recovered, d.driver_engineer_id, x.occurred_at
        FROM fm.recovery_events x
        LEFT JOIN LATERAL (SELECT route, estimate, driver_engineer_id FROM fm.recovery_events WHERE finding_id = f.id AND event_type = 'decided' ORDER BY seq DESC LIMIT 1) d ON true
       WHERE x.finding_id = f.id AND x.event_type <> 'pack_downloaded' ORDER BY x.seq DESC LIMIT 1) r ON true
   WHERE f.is_new AND f.decision <> 'rejected'`;

type Status = "to_decide" | "decided" | "recovered" | "closed";
const statusOf = (last: string | null): Status => (last === null ? "to_decide" : last === "decided" ? "decided" : last === "recovered" ? "recovered" : "closed");

const caseOut = (r: Record<string, unknown>) => ({
  findingId: r.id as string, vanId: r.van_id as string, registration: r.registration as string, depot: r.depot as string, company: r.company as string, currency: r.currency as string,
  panel: r.panel as string, kind: r.kind as string, sizeMm: (r.size_mm as number | null) ?? null, location: r.location as string,
  foundAt: r.check_id ? "photo_check" : r.handover_id ? "handover" : "gate", foundBy: r.source as string, decision: r.decision as string,
  confirmedBy: r.confirmed_by as string, at: (r.created_at as Date).toISOString(), photoId: r.photo_id as string, beforePhotoId: (r.before_photo_id as string | null) ?? null,
  status: statusOf((r.last_event as string | null) ?? null), route: (r.route as Route | null) ?? null,
  estimate: r.estimate === null || r.estimate === undefined ? null : Number(r.estimate), recovered: r.amount_recovered === null || r.amount_recovered === undefined ? null : Number(r.amount_recovered),
  lastAt: r.last_at ? (r.last_at as Date).toISOString() : null,
});

/** Every case, newest first; open ones (to decide, or decided and not yet recovered or closed) first. */
export async function recoveryCases(db: pg.Pool, userId: string) {
  await mustRead(db, userId);
  const r = await db.query(`${CASE_SQL} ORDER BY f.created_at DESC`);
  const cases = r.rows.map(caseOut);
  const rank = { to_decide: 0, decided: 1, recovered: 2, closed: 3 } as const;
  cases.sort((a, b) => rank[a.status] - rank[b.status] || b.at.localeCompare(a.at));
  return cases;
}

/** Who had the van between the earlier photo of that side (or 30 days before, with none) and the photo showing the damage. */
export async function driversBetween(db: pg.Pool | pg.PoolClient, vanId: string, from: Date, to: Date) {
  const r = await db.query(
    `SELECT a.engineer_id, u.display_name AS name, a.starts_on, a.ends_on
       FROM fm.van_assignments a JOIN fm.engineers e ON e.id = a.engineer_id JOIN fm.users u ON u.id = e.user_id
      WHERE a.van_id = $1 AND a.starts_on <= ($3 AT TIME ZONE 'Europe/London')::date AND (a.ends_on IS NULL OR a.ends_on >= ($2 AT TIME ZONE 'Europe/London')::date)
      ORDER BY a.starts_on`, [vanId, from, to]);
  return r.rows.map((d) => ({ engineerId: d.engineer_id as string, name: d.name as string, from: isoDate(d.starts_on as Date), to: d.ends_on ? isoDate(d.ends_on as Date) : null }));
}
const isoDate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

async function caseRow(db: pg.Pool | pg.PoolClient, findingId: string) {
  const r = (await db.query(`${CASE_SQL} AND f.id = $1`, [findingId])).rows[0];
  if (!r) throw new JourneyError("No confirmed new damage with that id", 404);
  return r;
}

function windowOf(r: Record<string, unknown>) {
  const to = r.photo_at as Date;
  const from = (r.before_at as Date | null) ?? new Date(to.getTime() - NO_BEFORE_DAYS * 86_400_000);
  return { from, to, hasBefore: r.before_at !== null };
}

async function eventsOf(db: pg.Pool | pg.PoolClient, findingId: string) {
  const r = await db.query(
    `SELECT x.seq, x.event_type, x.route, x.estimate, x.amount_recovered, x.claim_reference, x.reason, x.occurred_at, x.device_id, x.hash, x.prev_hash,
            u.display_name AS who, du.display_name AS driver
       FROM fm.recovery_events x JOIN fm.users u ON u.id = x.user_id
       LEFT JOIN fm.engineers de ON de.id = x.driver_engineer_id LEFT JOIN fm.users du ON du.id = de.user_id
      WHERE x.finding_id = $1 ORDER BY x.seq`, [findingId]);
  return r.rows.map((e) => ({
    seq: Number(e.seq), type: e.event_type as string, route: (e.route as Route | null) ?? null, driver: (e.driver as string | null) ?? null,
    estimate: e.estimate === null ? null : Number(e.estimate), recovered: e.amount_recovered === null ? null : Number(e.amount_recovered),
    claimReference: (e.claim_reference as string | null) ?? null, reason: e.reason as string, at: (e.occurred_at as Date).toISOString(), who: e.who as string,
    device: e.device_id as string, hash: e.hash as string, prevHash: e.prev_hash as string,
  }));
}

/** One case: the mark, the photos, the drivers, the guide price and the log. */
export async function recoveryDetail(db: pg.Pool, findingId: string, userId: string) {
  await mustRead(db, userId);
  const r = await caseRow(db, findingId);
  const w = windowOf(r);
  const [drivers, events, access] = await Promise.all([driversBetween(db, r.van_id, w.from, w.to), eventsOf(db, findingId), recoveryAccess(db, userId)]);
  return {
    ...caseOut(r), drivers, events, mayDecide: access.write,
    window: { from: w.from.toISOString(), to: w.to.toISOString(), hasBefore: w.hasBefore },
    suggestion: (r.ai_suggestion as Record<string, unknown> | null) ?? null, confidence: r.confidence === null ? null : Number(r.confidence),
    guide: GUIDE[r.currency as string]?.[r.kind as string] ?? null,
  };
}

// ---------------------------------------------------------------- the decisions

export interface DecideInput { route: string; driverEngineerId?: string | null; estimate?: number | string | null; reason: string; idempotencyKey: string }

const money = (v: unknown, what: string) => {
  const n = Math.round(Number(v) * 100) / 100;
  if (v === null || v === undefined || v === "" || !Number.isFinite(n) || n < 0 || n > 100_000) throw new JourneyError(`${what} must be an amount between 0 and 100,000`, 422);
  return n;
};
const reasonOf = (v: unknown) => {
  const s = String(v ?? "").trim();
  if (s.length < 5 || s.length > 500) throw new JourneyError("Give a reason (5 to 500 characters)", 422);
  return s;
};
const keyOf = (who: Who, k: string) => {
  if (!k || k.length < 8 || k.length > 120) throw new JourneyError("idempotencyKey is required", 400);
  return `${who.deviceId}:${k}`;
};

async function insertEvent(db: pg.Pool, who: Who, findingId: string, key: string, row: { type: string; route?: Route | null; driver?: string | null; estimate?: number | null; recovered?: number | null; claim?: string | null; reason: string; payload?: Record<string, unknown> }) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const replay = (await c.query("SELECT seq FROM fm.recovery_events WHERE idempotency_key = $1", [key])).rows[0];
    if (!replay) {
      const r = await caseRow(c, findingId);
      await c.query(
        `INSERT INTO fm.recovery_events (event_type, finding_id, van_id, entity_id, currency, route, driver_engineer_id, estimate, amount_recovered, claim_reference, reason, occurred_at, user_id, device_id, idempotency_key, payload)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now(), $12, $13, $14, $15)`,
        [row.type, findingId, r.van_id, r.entity_id, r.currency, row.route ?? null, row.driver ?? null, row.estimate ?? null, row.recovered ?? null, row.claim ?? null, row.reason,
          who.userId, who.deviceId, key, JSON.stringify(row.payload ?? {})]);
    }
    await c.query("COMMIT");
    return { replayed: !!replay };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    const e = err as { code?: string; message?: string };
    if (e.code === "23514" && e.message && !/violates check constraint/.test(e.message)) throw new JourneyError(e.message, 422);
    throw err;
  } finally {
    c.release();
  }
}

/** Decides (or re-decides, with a reason) how the cost of a mark is recovered. */
export async function decideRecovery(db: pg.Pool, findingId: string, input: DecideInput, who: Who) {
  await mustWrite(db, who.userId);
  if (!ROUTES.includes(input.route as Route)) throw new JourneyError("Choose recharge, insurance, third party or no recovery", 422);
  const route = input.route as Route;
  const r = await caseRow(db, findingId);
  const status = statusOf((r.last_event as string | null) ?? null);
  if (status === "recovered" || status === "closed") throw new JourneyError(`This case is ${status} already`, 409);
  const reason = reasonOf(input.reason);
  let driver: string | null = null;
  if (route === "recharge") {
    const w = windowOf(r);
    const drivers = await driversBetween(db, r.van_id, w.from, w.to);
    driver = input.driverEngineerId ?? (drivers.length === 1 ? drivers[0]!.engineerId : null);
    if (!driver) throw new JourneyError("More than one person had the van: choose who the recharge is for", 422);
    if (!drivers.some((d) => d.engineerId === driver)) throw new JourneyError("That person did not have the van in that time", 422);
  }
  const estimate = route === "none" ? (input.estimate === null || input.estimate === undefined || input.estimate === "" ? null : money(input.estimate, "The estimate")) : money(input.estimate, "The estimate");
  const res = await insertEvent(db, who, findingId, keyOf(who, input.idempotencyKey), { type: "decided", route, driver, estimate, reason, payload: { previous: r.route ?? null } });
  return { ...res, case: await recoveryDetail(db, findingId, who.userId) };
}

/** Records money recovered (from the depot budget, the insurer or the third party). */
export async function recordRecovered(db: pg.Pool, findingId: string, input: { amount: unknown; claimReference?: string | null; reason: string; idempotencyKey: string }, who: Who) {
  await mustWrite(db, who.userId);
  const r = await caseRow(db, findingId);
  if (statusOf((r.last_event as string | null) ?? null) !== "decided") throw new JourneyError("Only a decided case can be marked recovered", 409);
  if (r.route === "none") throw new JourneyError("Nothing is being recovered on this case: close it instead", 409);
  const claim = input.claimReference ? String(input.claimReference).trim() : null;
  if (claim !== null && (claim.length < 3 || claim.length > 40)) throw new JourneyError("The claim reference must be 3 to 40 characters", 422);
  if (r.route === "insurance" && !claim) throw new JourneyError("Give the insurer's claim reference", 422);
  const res = await insertEvent(db, who, findingId, keyOf(who, input.idempotencyKey), { type: "recovered", recovered: money(input.amount, "The amount"), claim, reason: reasonOf(input.reason) });
  return { ...res, case: await recoveryDetail(db, findingId, who.userId) };
}

export async function closeRecovery(db: pg.Pool, findingId: string, input: { reason: string; idempotencyKey: string }, who: Who) {
  await mustWrite(db, who.userId);
  const r = await caseRow(db, findingId);
  const status = statusOf((r.last_event as string | null) ?? null);
  if (status === "to_decide") throw new JourneyError("Decide the recovery first", 409);
  if (status === "closed") throw new JourneyError("This case is closed already", 409);
  const res = await insertEvent(db, who, findingId, keyOf(who, input.idempotencyKey), { type: "closed", reason: reasonOf(input.reason) });
  return { ...res, case: await recoveryDetail(db, findingId, who.userId) };
}

// ---------------------------------------------------------------- the evidence pack

/** Everything about one case in one file, for the depot, the insurer or the third party. Each download is logged first. */
export async function evidencePack(db: pg.Pool, findingId: string, purpose: string, who: Who) {
  await mustRead(db, who.userId);
  const r = await caseRow(db, findingId);
  if (statusOf((r.last_event as string | null) ?? null) === "to_decide") throw new JourneyError("Decide the recovery first: the pack shows the decision", 409);
  await insertEvent(db, who, findingId, `${who.deviceId}:pack:${randomUUID()}`, { type: "pack_downloaded", reason: reasonOf(purpose) });
  const w = windowOf(r);
  const [drivers, events, vanLog, chains, by] = await Promise.all([
    driversBetween(db, r.van_id, w.from, w.to),
    eventsOf(db, findingId),
    db.query(
      `SELECT seq, event_type, occurred_at, device_id, hash, prev_hash FROM fm.van_events WHERE van_id = $1 AND occurred_at BETWEEN $2 AND $3 ORDER BY seq`, [r.van_id, w.from, w.to]),
    db.query("SELECT * FROM fm.verify_chain('van_events') UNION ALL SELECT * FROM fm.verify_chain('recovery_events')"),
    db.query("SELECT display_name FROM fm.users WHERE id = $1", [who.userId]),
  ]);
  const c = caseOut(r);
  const file = {
    kind: "Northgate FM damage recovery evidence pack",
    generatedAt: new Date().toISOString(), generatedBy: by.rows[0]?.display_name ?? null, purpose: reasonOf(purpose),
    van: { registration: c.registration, depot: c.depot, company: c.company, currency: c.currency },
    mark: {
      findingId: c.findingId, panel: c.panel, kind: c.kind, sizeMm: c.sizeMm, location: c.location, foundAt: c.foundAt,
      suggestedBy: c.foundBy === "person" ? "the person, by hand" : c.foundBy === "provider" ? "the gate provider's software" : "the AI",
      suggestion: r.ai_suggestion ?? null, confidence: r.confidence === null ? null : Number(r.confidence),
      decision: c.decision, decidedBy: c.confirmedBy, decidedAt: c.at, device: r.device_id,
    },
    photos: {
      after: { photoId: c.photoId, sha256: r.photo_sha256, takenBy: r.photo_by, at: (r.photo_at as Date).toISOString(), device: r.photo_device },
      before: r.before_photo_id ? { photoId: r.before_photo_id, sha256: r.before_sha256, takenBy: r.before_by, at: (r.before_at as Date).toISOString(), device: r.before_device } : null,
      note: "Each photo is stored write-once; fetch it by its id and compare its SHA-256 with the one here.",
    },
    whoHadTheVan: { from: w.from.toISOString(), to: w.to.toISOString(), basis: w.hasBefore ? "between the earlier photo of that side and the photo showing the damage" : `no earlier photo of that side: the ${NO_BEFORE_DAYS} days before`, drivers },
    vanLog: vanLog.rows.map((e) => ({ seq: Number(e.seq), type: e.event_type, at: (e.occurred_at as Date).toISOString(), device: e.device_id, hash: e.hash, prevHash: e.prev_hash })),
    recoveryLog: events,
    chains: chains.rows.map((x) => ({ table: x.table_name, rows: Number(x.rows_checked), valid: x.valid, problem: x.problem })),
  };
  return { fileName: `damage-recovery-${c.registration.replace(/[^A-Za-z0-9]/g, "")}-${c.findingId.slice(0, 8)}.json`, file };
}
