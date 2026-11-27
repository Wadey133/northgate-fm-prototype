// Fleet F3a: the engineer's weekly van check (parts and tagged tools), out-of-hours door and alarm events with the
// load-area camera, footage retention, and the misuse data shown on the Fleet screens. The checks that raise alerts
// are in misuse-rules.ts and run with the fraud checks.
//
// History stays append-only: a count, its lines, door and alarm events and camera clips are only ever INSERTed. A
// part found short leaves the van as a write-off (a stock movement to 'written_off'); a tool not found is marked
// missing in the tool register (a mutable table, stamped with who and which device).
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { JourneyError, type Actor } from "../engineer/service.js";
import { cameraStill } from "../demo/images.js";
import { EUR_FACTOR } from "./rules.js";
import { insideTrackingHours, type Fix } from "./service.js";

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const COUNT_DAYS = 7;

async function trackingHours(db: pg.Pool | pg.PoolClient) {
  const r = await db.query("SELECT value FROM fm.settings WHERE key = 'fleet_tracking_hours'");
  return (r.rows[0]?.value as { start: string; end: string } | undefined) ?? { start: "07:00", end: "19:00" };
}

async function cameraKeepDays(db: pg.Pool | pg.PoolClient) {
  const r = await db.query("SELECT value FROM fm.settings WHERE key = 'fleet_camera_keep_days'");
  return Number(r.rows[0]?.value ?? 30);
}

/** Out-of-hours door and alarm events on the van since its last count (or the last week). */
async function doorsSince(db: pg.Pool | pg.PoolClient, vanId: string, since: Date | null) {
  const r = await db.query(
    `SELECT e.id, e.event_type, e.occurred_at, e.payload, c.id AS clip_id
       FROM fm.van_events e LEFT JOIN fm.van_camera_clips c ON c.trigger_event_id = e.id
      WHERE e.van_id = $1 AND e.event_type IN ('door_opened','alarm') AND e.occurred_at > coalesce($2::timestamptz, now() - interval '7 days')
      ORDER BY e.occurred_at`, [vanId, since]);
  return r.rows.map((e) => ({ id: e.id as string, type: e.event_type as string, at: (e.occurred_at as Date).toISOString(), clipId: (e.clip_id as string | null) ?? null, payload: e.payload }));
}

/** What the engineer's Today screen needs: is a van check due, and why. */
export async function vanCheckStatus(db: pg.Pool, actor: Actor) {
  const last = (await db.query("SELECT counted_at FROM fm.stock_counts WHERE van_id = $1 ORDER BY counted_at DESC LIMIT 1", [actor.vanId])).rows[0];
  const lastAt = (last?.counted_at as Date | undefined) ?? null;
  const doors = await doorsSince(db, actor.vanId, lastAt);
  const daysSince = lastAt ? Math.floor((Date.now() - lastAt.getTime()) / 86_400_000) : null;
  const reason = doors.length ? "after_alarm" : daysSince === null || daysSince >= COUNT_DAYS ? "weekly" : null;
  return { due: reason !== null, reason, lastCountAt: lastAt?.toISOString() ?? null, daysSince, doors };
}

/** The count form: every part the van carries and every tagged tool on it. */
export async function vanCheckForm(db: pg.Pool, actor: Actor) {
  const [status, parts, tools] = await Promise.all([
    vanCheckStatus(db, actor),
    db.query(
      `SELECT p.id, p.catalogue_code, p.description, p.category, s.quantity FROM fm.van_stock s JOIN fm.parts p ON p.id = s.part_id
        WHERE s.van_id = $1 AND (s.quantity > 0 OR s.min_qty > 0) ORDER BY p.category, p.description`, [actor.vanId]),
    db.query("SELECT id, qr_code, description, category FROM fm.tools WHERE van_id = $1 AND status = 'on_van' ORDER BY category, description", [actor.vanId]),
  ]);
  return {
    ...status,
    van: { id: actor.vanId, registration: actor.vanRegistration },
    home: actor.home, // fallback for a simulated location fix
    parts: parts.rows.map((p) => ({ partId: p.id as string, code: p.catalogue_code as string, description: p.description as string, category: p.category as string, expected: Number(p.quantity) })),
    tools: tools.rows.map((t) => ({ toolId: t.id as string, qr: t.qr_code as string, description: t.description as string, category: t.category as string })),
  };
}

export interface CountInput {
  idempotencyKey: string;
  location?: Fix | null;
  parts: { partId: string; counted: number }[];
  tools: { toolId: string; present: boolean }[];
}

/** The engineer records the count. Every line on the form must be answered. Shortfalls are written off at once. */
export async function submitVanCheck(db: pg.Pool, actor: Actor, deviceId: string, input: CountInput) {
  if (!input.idempotencyKey || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 120) throw new JourneyError("idempotencyKey is required", 400);
  const key = `${deviceId}:${input.idempotencyKey}`;
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.user_id', $1, true), set_config('app.device_id', $2, true)", [actor.userId, deviceId]);
    const replay = (await c.query("SELECT id FROM fm.stock_counts WHERE idempotency_key = $1", [key])).rows[0];
    if (replay) { await c.query("COMMIT"); return { ...(await countSummary(db, replay.id as string)), replayed: true }; }
    await c.query("SELECT 1 FROM fm.vans WHERE id = $1 FOR UPDATE", [actor.vanId]); // one count at a time per van
    const stock = (await c.query(
      `SELECT s.part_id, s.quantity, p.unit_cost, p.description, p.catalogue_code FROM fm.van_stock s JOIN fm.parts p ON p.id = s.part_id
        WHERE s.van_id = $1 AND (s.quantity > 0 OR s.min_qty > 0)`, [actor.vanId])).rows;
    const tools = (await c.query("SELECT id, description FROM fm.tools WHERE van_id = $1 AND status = 'on_van'", [actor.vanId])).rows;
    const partIn = new Map((input.parts ?? []).map((p) => [String(p.partId), Number(p.counted)]));
    const toolIn = new Map((input.tools ?? []).map((t) => [String(t.toolId), t.present === true]));
    for (const s of stock) {
      const n = partIn.get(s.part_id);
      if (n === undefined) throw new JourneyError(`Count every item: ${s.description} is missing from the count`, 422);
      if (!Number.isInteger(n) || n < 0 || n > 500) throw new JourneyError(`Count for ${s.description} must be a whole number`, 422);
    }
    for (const t of tools) if (!toolIn.has(t.id)) throw new JourneyError(`Check every tool: ${t.description} is missing from the check`, 422);
    const hours = await trackingHours(c);
    const now = new Date();
    const fix = insideTrackingHours(now, hours) && input.location && Number.isFinite(input.location.lat) && Number.isFinite(input.location.lng) ? input.location : null;
    const status = await vanCheckStatus(db, actor);
    const irish = (await c.query("SELECT b.entity_id = (SELECT id FROM fm.legal_entities WHERE code = 'NGFM-IE') AS ie FROM fm.vans v JOIN fm.fleet_batches b ON b.id = v.batch_id WHERE v.id = $1", [actor.vanId])).rows[0]?.ie === true;
    const factor = irish ? EUR_FACTOR : 1;
    let partsShort = 0, value = 0, toolsMissing = 0;
    for (const s of stock) { const short = Math.max(0, Number(s.quantity) - (partIn.get(s.part_id) ?? 0)); partsShort += short; value += short * Number(s.unit_cost) * factor; }
    for (const t of tools) if (!toolIn.get(t.id)) toolsMissing++;
    const countId = randomUUID();
    await c.query(
      `INSERT INTO fm.stock_counts (id, van_id, engineer_id, reason, counted_at, parts_short, parts_value, tools_missing, latitude, longitude, user_id, device_id, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [countId, actor.vanId, actor.engineerId, status.reason === "after_alarm" ? "after_alarm" : "weekly", now, partsShort, value.toFixed(2), toolsMissing,
        fix?.lat.toFixed(6) ?? null, fix?.lng.toFixed(6) ?? null, actor.userId, deviceId, key]);
    let line = 0;
    for (const s of stock) {
      const counted = partIn.get(s.part_id) ?? 0;
      await c.query("INSERT INTO fm.stock_count_lines (count_id, line_no, part_id, expected, counted) VALUES ($1, $2, $3, $4, $5)", [countId, ++line, s.part_id, s.quantity, counted]);
      const short = Number(s.quantity) - counted;
      if (short > 0) {
        await c.query(
          `INSERT INTO fm.stock_movements (part_id, from_type, from_van_id, to_type, quantity, unit_cost, reason, occurred_at, user_id, device_id, idempotency_key)
           VALUES ($1, 'van', $2, 'written_off', $3, $4, $5, $6, $7, $8, $9)`,
          [s.part_id, actor.vanId, short, (Number(s.unit_cost) * factor).toFixed(2), `Van check: ${short} short of ${s.description} (count ${countId.slice(0, 8)})`, now, actor.userId, deviceId, `${key}:wo:${s.part_id}`]);
        await c.query("UPDATE fm.van_stock SET quantity = $3 WHERE van_id = $1 AND part_id = $2", [actor.vanId, s.part_id, counted]);
      }
      // Found more than recorded: counted as recorded (the surplus is noted on the line, not added to stock).
    }
    for (const t of tools) {
      const present = toolIn.get(t.id) === true;
      await c.query("INSERT INTO fm.stock_count_lines (count_id, line_no, tool_id, expected, counted) VALUES ($1, $2, $3, 1, $4)", [countId, ++line, t.id, present ? 1 : 0]);
      if (!present) await c.query("UPDATE fm.tools SET status = 'missing', van_id = NULL WHERE id = $1", [t.id]);
    }
    await c.query(
      `INSERT INTO fm.van_events (van_id, event_type, occurred_at, engineer_id, latitude, longitude, location_accuracy_m, user_id, device_id, idempotency_key, payload)
       VALUES ($1, 'stock_count', $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [actor.vanId, now, actor.engineerId, fix?.lat.toFixed(6) ?? null, fix?.lng.toFixed(6) ?? null, fix?.accuracy ?? null, actor.userId, deviceId, `${key}:event`,
        JSON.stringify({ stock_count_id: countId, reason: status.reason ?? "weekly", lines: line, parts_short: partsShort, tools_missing: toolsMissing })]);
    await c.query("COMMIT");
    return { ...(await countSummary(db, countId)), replayed: false };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

async function countSummary(db: pg.Pool, countId: string) {
  const c = (await db.query("SELECT * FROM fm.stock_counts WHERE id = $1", [countId])).rows[0];
  const lines = (await db.query(
    `SELECT l.expected, l.counted, coalesce(p.description, t.description) AS description, t.qr_code
       FROM fm.stock_count_lines l LEFT JOIN fm.parts p ON p.id = l.part_id LEFT JOIN fm.tools t ON t.id = l.tool_id
      WHERE l.count_id = $1 AND l.counted < l.expected ORDER BY l.line_no`, [countId])).rows;
  return {
    id: countId, countedAt: (c.counted_at as Date).toISOString(), reason: c.reason as string,
    partsShort: Number(c.parts_short), partsValue: Number(c.parts_value), toolsMissing: Number(c.tools_missing),
    missing: lines.map((l) => ({ description: l.description as string, qr: (l.qr_code as string | null) ?? null, short: Number(l.expected) - Number(l.counted) })),
  };
}

/**
 * DEMO: the van's tablet reports a load-area door opened at 02:14 last night and the alarm a minute later; the
 * load-area camera saves a clip (here a still frame). The engineer's Today screen then asks for a van check.
 */
export async function simulateBreakIn(db: pg.Pool, vanId: string, engineerId: string | null, userId: string) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const already = (await c.query(
      `SELECT 1 FROM fm.van_events e WHERE e.van_id = $1 AND e.event_type = 'door_opened' AND e.occurred_at > now() - interval '20 hours'
          AND NOT EXISTS (SELECT 1 FROM fm.stock_counts s WHERE s.van_id = e.van_id AND s.counted_at > e.occurred_at)`, [vanId])).rows[0];
    if (already) throw new JourneyError("This van already has a break-in waiting for its van check (reset the demo to start again)", 409);
    const at = (await c.query(
      `SELECT CASE WHEN now() > d + time '02:30' THEN d + time '02:14' ELSE d - interval '1 day' + time '02:14' END AT TIME ZONE 'Europe/London' AS t
         FROM (SELECT (now() AT TIME ZONE 'Europe/London')::date AS d) x`)).rows[0].t as Date;
    const reg = (await c.query("SELECT registration FROM fm.vans WHERE id = $1", [vanId])).rows[0]?.registration as string;
    const keepDays = await cameraKeepDays(c);
    const ids = await recordDoorEvent(c, { vanId, engineerId, userId, at, keepDays, registration: reg, withAlarm: true, device: "van-tablet-demo" });
    await c.query("COMMIT");
    return { ...ids, at: at.toISOString(), registration: reg };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** A door-opened event (and optionally the alarm) out of hours, with its camera clip. Location is never recorded. */
export async function recordDoorEvent(c: pg.PoolClient, a: { vanId: string; engineerId: string | null; userId: string; at: Date; keepDays: number; registration: string; withAlarm: boolean; device: string }) {
  const door = (await c.query(
    `INSERT INTO fm.van_events (van_id, event_type, occurred_at, engineer_id, user_id, device_id, idempotency_key, payload)
     VALUES ($1, 'door_opened', $2, $3, $4, $5, $6, $7) RETURNING id`,
    [a.vanId, a.at, a.engineerId, a.userId, a.device, `${a.device}:${randomUUID()}`, JSON.stringify({ door: "rear load doors", via: "van tablet", outside_tracking_hours: true, location: "not recorded: outside tracking hours" })])).rows[0].id as string;
  let alarm: string | null = null;
  if (a.withAlarm) {
    alarm = (await c.query(
      `INSERT INTO fm.van_events (van_id, event_type, occurred_at, engineer_id, user_id, device_id, idempotency_key, payload)
       VALUES ($1, 'alarm', $2, $3, $4, $5, $6, $7) RETURNING id`,
      [a.vanId, new Date(a.at.getTime() + 60_000), a.engineerId, a.userId, a.device, `${a.device}:${randomUUID()}`, JSON.stringify({ alarm: "load area intrusion", via: "van tablet", location: "not recorded: outside tracking hours" })])).rows[0].id as string;
  }
  const still = cameraStill(a.registration, a.at);
  const sha = createHash("sha256").update(still).digest("hex");
  const clipId = randomUUID();
  const keep = new Date(a.at.getTime() + a.keepDays * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  await c.query(
    "INSERT INTO fm.van_camera_clips (id, van_id, trigger_event_id, started_at, duration_s, camera, sha256, keep_until, device_id) VALUES ($1, $2, $3, $4, 45, 'load_area', $5, $6, $7)",
    [clipId, a.vanId, door, a.at, sha, keep, a.device]);
  await c.query("INSERT INTO fm.van_camera_clip_media (clip_id, mime_type, content) VALUES ($1, 'image/png', $2)", [clipId, still]);
  return { doorEventId: door, alarmEventId: alarm, clipId };
}

/** Footage past its keep-until date, not held by an alert, is removed; the clip's record and SHA-256 stay. */
export async function removeExpiredFootage(db: pg.Pool) {
  const r = await db.query(
    `DELETE FROM fm.van_camera_clip_media m USING fm.van_camera_clips c
      WHERE c.id = m.clip_id AND c.keep_until < (now() AT TIME ZONE 'Europe/London')::date
        AND NOT EXISTS (SELECT 1 FROM fm.alerts a WHERE a.evidence -> 'clip' ->> 'id' = c.id::text)`);
  return r.rowCount ?? 0;
}

export async function clipMedia(db: pg.Pool, clipId: string) {
  return (await db.query("SELECT m.mime_type, m.content, c.sha256 FROM fm.van_camera_clip_media m JOIN fm.van_camera_clips c ON c.id = m.clip_id WHERE m.clip_id = $1", [clipId])).rows[0] as
    { mime_type: string; content: Buffer; sha256: string } | undefined;
}

/** The van page's F3a sections: private miles, fuel purchases, tools, counts and camera clips. */
export async function vanMisuse(db: pg.Pool, vanId: string) {
  const [miles, fuel, tools, counts, clips] = await Promise.all([
    db.query(
      `WITH ty AS (SELECT CASE WHEN d >= make_date(extract(year FROM d)::int, 4, 6) THEN make_date(extract(year FROM d)::int, 4, 6) ELSE make_date(extract(year FROM d)::int - 1, 4, 6) END AS start, d
                     FROM (SELECT (now() AT TIME ZONE 'Europe/London')::date AS d) x)
       SELECT ty.start::text AS start, greatest(1, ty.d - ty.start) AS days, coalesce(sum(p.private_miles), 0)::int AS private_miles,
              coalesce(sum(p.business_miles), 0)::int AS business_miles, coalesce(sum(p.commute_miles), 0)::int AS commute_miles,
              a.private_miles_per_year AS allowance, a.use_policy
         FROM ty LEFT JOIN fm.van_assignments a ON a.van_id = $1 AND a.ends_on IS NULL
         LEFT JOIN fm.van_private_miles p ON p.van_id = $1 AND p.day >= ty.start AND p.engineer_id = a.engineer_id
        GROUP BY ty.start, ty.d, a.private_miles_per_year, a.use_policy`, [vanId]),
    db.query(
      `SELECT t.id, t.provider_ref, t.transacted_at, t.site_name, t.product, t.quantity, t.unit, t.gross, t.currency,
              (SELECT x.id FROM fm.alerts x WHERE x.dedupe_key = 'van_fuel:' || t.id) AS alert_id
         FROM fm.fuel_card_transactions t WHERE t.van_id = $1 ORDER BY t.transacted_at DESC LIMIT 12`, [vanId]),
    db.query("SELECT id, qr_code, description, category, value, currency, status, tagged_on::text AS tagged_on FROM fm.tools WHERE van_id = $1 OR (status = 'missing' AND id IN (SELECT tool_id FROM fm.stock_count_lines l JOIN fm.stock_counts s ON s.id = l.count_id WHERE s.van_id = $1 AND l.tool_id IS NOT NULL)) ORDER BY status DESC, category, description", [vanId]),
    db.query(
      `SELECT s.id, s.counted_at, s.reason, s.parts_short, s.parts_value, s.tools_missing, u.display_name AS who, s.device_id
         FROM fm.stock_counts s JOIN fm.users u ON u.id = s.user_id WHERE s.van_id = $1 ORDER BY s.counted_at DESC LIMIT 8`, [vanId]),
    db.query(
      `SELECT c.id, c.started_at, c.duration_s, c.sha256, c.keep_until::text AS keep_until, e.event_type, (m.clip_id IS NOT NULL) AS has_media,
              EXISTS (SELECT 1 FROM fm.alerts a WHERE a.evidence -> 'clip' ->> 'id' = c.id::text) AS held
         FROM fm.van_camera_clips c JOIN fm.van_events e ON e.id = c.trigger_event_id LEFT JOIN fm.van_camera_clip_media m ON m.clip_id = c.id
        WHERE c.van_id = $1 ORDER BY c.started_at DESC LIMIT 10`, [vanId]),
  ]);
  const m = miles.rows[0];
  return {
    privateMiles: m ? {
      taxYearFrom: m.start as string, miles: Number(m.private_miles), businessMiles: Number(m.business_miles), commuteMiles: Number(m.commute_miles),
      projected: Math.round((Number(m.private_miles) * 365) / Number(m.days)), allowance: num(m.allowance), policy: (m.use_policy as string | null) ?? null,
    } : null,
    fuel: fuel.rows.map((f) => ({ id: f.id, ref: f.provider_ref, at: (f.transacted_at as Date).toISOString(), site: f.site_name, product: f.product, quantity: Number(f.quantity), unit: f.unit, gross: Number(f.gross), currency: f.currency, flagged: !!f.alert_id })),
    tools: tools.rows.map((t) => ({ id: t.id, qr: t.qr_code, description: t.description, category: t.category, value: Number(t.value), currency: t.currency, status: t.status, taggedOn: t.tagged_on })),
    counts: counts.rows.map((s) => ({ id: s.id, at: (s.counted_at as Date).toISOString(), reason: s.reason, partsShort: Number(s.parts_short), partsValue: Number(s.parts_value), toolsMissing: Number(s.tools_missing), who: s.who, device: s.device_id })),
    clips: clips.rows.map((c) => ({ id: c.id, at: (c.started_at as Date).toISOString(), durationS: Number(c.duration_s), sha256: c.sha256, keepUntil: c.keep_until, trigger: c.event_type, hasMedia: c.has_media, held: c.held })),
  };
}
