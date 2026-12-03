// Fleet F3b: handover photos when a van changes hands, the monthly drive-through inspection (scanner and
// weighbridge), and driving style for coaching. The checks that raise alerts (damage never reported, overloading)
// are in misuse-rules.ts; tread close to the limit raises a tyre work order through the F2 servicing flow.
//
// Driving style is coaching, not misuse: it raises no alert. The device's scores are daily counts, inside the
// tracking hours only, and never say where an event happened.
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { decodeImage, JourneyError, type Actor } from "../engineer/service.js";
import { scannerImage } from "../demo/images.js";
import { raiseWorkOrder } from "./servicing.js";
import { previousPhotos, resolveReview, writeFindings, type Review } from "./damage.js";

export const VIEWS = ["front", "rear", "nearside", "offside", "load_area", "dashboard"] as const;
export const PANELS = ["front", "rear", "nearside", "offside", "roof", "load_area"] as const;
export const TREAD_LIMIT_MM = 1.6; // legal minimum
export const TREAD_ACTION_MM = 3.0; // replace before this
export const INSPECTION_DAYS = 30;
const TYRES = [["fl", "Front left"], ["fr", "Front right"], ["rl", "Rear left"], ["rr", "Rear right"]] as const;

const PLATFORM = "SELECT id FROM fm.users WHERE email = 'northgate.platform@northgatefm.example'";
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

// ---------------------------------------------------------------- the monthly inspection

export interface InspectionInput {
  vanId: string; engineerId: string | null; laneId: string; at: Date; weightKg: number; grossKg: number;
  tread: { fl: number; fr: number; rl: number; rr: number }; damage: { panel: string; kind: string; size_mm: number; where?: string }[]; device: string;
}

/** The lane sends its results: recorded as a van event and an inspection, with the scanner image. Low tread raises a tyre work order. */
export async function recordInspection(c: pg.PoolClient, x: InspectionInput, raiseRepairs = true) {
  const platform = (await c.query(PLATFORM)).rows[0].id as string;
  const lane = (await c.query("SELECT name FROM fm.fleet_suppliers WHERE id = $1 AND kind = 'inspection_lane'", [x.laneId])).rows[0];
  if (!lane) throw new JourneyError("Inspection lane not found", 404);
  const eventId = randomUUID();
  const minTread = Math.min(x.tread.fl, x.tread.fr, x.tread.rl, x.tread.rr);
  await c.query(
    `INSERT INTO fm.van_events (id, van_id, event_type, occurred_at, engineer_id, user_id, device_id, idempotency_key, payload)
     VALUES ($1, $2, 'inspection', $3, $4, $5, $6, $7, $8)`,
    [eventId, x.vanId, x.at, x.engineerId, platform, x.device, `${x.device}:${randomUUID()}`,
      JSON.stringify({ lane: lane.name, weight_kg: x.weightKg, gross_weight_kg: x.grossKg, lowest_tread_mm: minTread, damage_found: x.damage.length })]);
  const id = randomUUID();
  await c.query(
    `INSERT INTO fm.van_inspections (id, van_id, engineer_id, lane_id, inspected_at, weight_kg, gross_weight_kg, tread_fl_mm, tread_fr_mm, tread_rl_mm, tread_rr_mm, damage, van_event_id, device_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
    [id, x.vanId, x.engineerId, x.laneId, x.at, x.weightKg, x.grossKg, x.tread.fl, x.tread.fr, x.tread.rl, x.tread.rr, JSON.stringify(x.damage), eventId, x.device]);
  const img = scannerImage(`${x.vanId}${x.at.toISOString()}`, x.damage.map((d) => d.panel));
  await c.query(
    `INSERT INTO fm.van_photos (van_id, inspection_id, view, mime_type, size_bytes, sha256, content, user_id, device_id) VALUES ($1, $2, 'scanner', 'image/png', $3, $4, $5, $6, $7)`,
    [x.vanId, id, img.length, createHash("sha256").update(img).digest("hex"), img, platform, x.device]);
  let workOrder: string | null = null;
  if (raiseRepairs && minTread < TREAD_ACTION_MM) {
    const low = TYRES.filter(([k]) => x.tread[k] < TREAD_ACTION_MM).map(([k, label]) => `${label.toLowerCase()} ${x.tread[k].toFixed(1)} mm`);
    const r = await raiseWorkOrder(c, { vanId: x.vanId, ruleCode: "tyre_worn", detail: `tread at inspection: ${low.join(", ")}`, sourceEventId: eventId });
    workOrder = r?.reference ?? null;
  }
  return { id, eventId, workOrder };
}

/** Is the monthly inspection due, and where is the nearest lane? */
export async function inspectionStatus(db: pg.Pool, actor: Actor) {
  const [last, lane] = await Promise.all([
    db.query("SELECT inspected_at FROM fm.van_inspections WHERE van_id = $1 ORDER BY inspected_at DESC LIMIT 1", [actor.vanId]),
    db.query(
      `SELECT id, name, depot, three_word_label FROM fm.fleet_suppliers WHERE kind = 'inspection_lane'
        ORDER BY fm.distance_m(latitude, longitude, $1, $2) LIMIT 1`, [actor.home.lat, actor.home.lng]),
  ]);
  const at = (last.rows[0]?.inspected_at as Date | undefined) ?? null;
  const daysSince = at ? Math.floor((Date.now() - at.getTime()) / 86_400_000) : null;
  const l = lane.rows[0];
  return {
    due: daysSince === null || daysSince >= INSPECTION_DAYS, lastAt: at?.toISOString() ?? null, daysSince,
    lane: l ? { id: l.id as string, name: l.name as string, depot: l.depot as string, words: l.three_word_label as string } : null,
  };
}

/** DEMO: Sam drives through his nearest lane. The scanner finds a scrape on the nearside door; the rear left tyre is low. */
export async function simulateLaneVisit(db: pg.Pool, actor: Actor) {
  const status = await inspectionStatus(db, actor);
  if (!status.lane) throw new JourneyError("No inspection lane set up", 404);
  if (status.daysSince !== null && status.daysSince < 1) throw new JourneyError("This van was inspected today already (reset the demo to start again)", 409);
  const gross = Number((await db.query("SELECT m.gross_weight_kg FROM fm.vans v JOIN fm.vehicle_models m ON m.id = v.model_id WHERE v.id = $1", [actor.vanId])).rows[0]?.gross_weight_kg ?? 3200);
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const r = await recordInspection(c, {
      vanId: actor.vanId, engineerId: actor.engineerId, laneId: status.lane.id, at: new Date(), weightKg: gross - 340, grossKg: gross,
      tread: { fl: 6.1, fr: 5.8, rl: 2.1, rr: 5.9 }, damage: [{ panel: "nearside", kind: "scrape", size_mm: 240, where: "sliding door, lower edge" }], device: `inspection-lane-${status.lane.depot.toLowerCase().replace(/ /g, "-")}`,
    });
    await c.query("COMMIT");
    return { ...r, lane: status.lane.name };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

// ---------------------------------------------------------------- handover photos

/** The current assignment needs handover photos if it began in the last 30 days and has none yet. */
export async function handoverStatus(db: pg.Pool, actor: Actor) {
  const a = (await db.query(
    `SELECT a.id, a.starts_on::text AS starts_on, (a.starts_on >= current_date - 30) AS recent,
            (SELECT h.id FROM fm.van_handovers h WHERE h.assignment_id = a.id) AS handover_id
       FROM fm.van_assignments a WHERE a.engineer_id = $1 AND a.ends_on IS NULL`, [actor.engineerId])).rows[0];
  if (!a) return { due: false, assignmentId: null, startsOn: null, handover: null };
  return { due: !a.handover_id && a.recent === true, assignmentId: a.id as string, startsOn: a.starts_on as string, handover: a.handover_id ? await handoverDetail(db, a.handover_id as string) : null };
}

export async function handoverDetail(db: pg.Pool, id: string) {
  const h = (await db.query(
    `SELECT h.*, fu.display_name AS from_name, tu.display_name AS to_name FROM fm.van_handovers h
       LEFT JOIN fm.engineers fe ON fe.id = h.from_engineer_id LEFT JOIN fm.users fu ON fu.id = fe.user_id
       JOIN fm.engineers te ON te.id = h.to_engineer_id JOIN fm.users tu ON tu.id = te.user_id WHERE h.id = $1`, [id])).rows[0];
  if (!h) return null;
  const photos = (await db.query("SELECT id, view, sha256 FROM fm.van_photos WHERE handover_id = $1", [id])).rows;
  return {
    id: h.id as string, at: (h.handed_over_at as Date).toISOString(), from: (h.from_name as string | null) ?? null, to: h.to_name as string, odometer: Number(h.odometer_miles),
    damage: h.damage as { panel: string; note: string }[],
    photos: VIEWS.map((v) => photos.find((p) => p.view === v)).filter(Boolean).map((p) => ({ id: p!.id as string, view: p!.view as string, sha256: p!.sha256 as string })),
  };
}

export interface HandoverInput extends Review { idempotencyKey: string; photos: Record<string, unknown>; damage: { panel: string; note?: string }[] }

/**
 * The new driver takes six photos and ticks any damage they can see. Write-once. With the AI check (Prompt 21a) the
 * marks it suggested are kept with the driver's decision on each, and the confirmed ones count as ticked.
 */
export async function submitHandover(db: pg.Pool, actor: Actor, deviceId: string, input: HandoverInput) {
  if (!input.idempotencyKey || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 120) throw new JourneyError("idempotencyKey is required", 400);
  const key = `${deviceId}:${input.idempotencyKey}`;
  const images = VIEWS.map((v) => {
    if (!input.photos?.[v]) throw new JourneyError(`Take all six photos: ${v.replace("_", " ")} is missing`, 422);
    return { view: v, ...decodeImage(input.photos[v]) };
  });
  const damage = (input.damage ?? []).map((d) => {
    if (!PANELS.includes(d.panel as (typeof PANELS)[number])) throw new JourneyError(`Unknown panel ${d.panel}`, 422);
    return { panel: d.panel, note: String(d.note ?? "").trim().slice(0, 200) };
  });
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const replay = (await c.query("SELECT id FROM fm.van_handovers WHERE idempotency_key = $1", [key])).rows[0];
    if (replay) { await c.query("COMMIT"); return { ...(await handoverDetail(db, replay.id))!, replayed: true }; }
    const a = (await c.query(
      `SELECT a.id, (SELECT p.engineer_id FROM fm.van_assignments p WHERE p.van_id = a.van_id AND p.id <> a.id AND p.starts_on <= a.starts_on ORDER BY p.starts_on DESC LIMIT 1) AS from_engineer
         FROM fm.van_assignments a WHERE a.engineer_id = $1 AND a.van_id = $2 AND a.ends_on IS NULL FOR UPDATE`, [actor.engineerId, actor.vanId])).rows[0];
    if (!a) throw new JourneyError("No van assigned to you", 404);
    if ((await c.query("SELECT 1 FROM fm.van_handovers WHERE assignment_id = $1", [a.id])).rowCount) throw new JourneyError("Handover photos for this van are already recorded", 409);
    const odo = Number((await c.query("SELECT value FROM fm.van_readings WHERE van_id = $1 AND metric = 'odometer_miles' ORDER BY recorded_at DESC LIMIT 1", [actor.vanId])).rows[0]?.value ?? 0);
    const { analysis, rows } = resolveReview(actor.vanId, images.filter((i) => i.view !== "dashboard"), input);
    const before = await previousPhotos(c, actor.vanId);
    for (const r of rows) if (r.decision !== "rejected" && !damage.some((d) => d.panel === r.panel)) damage.push({ panel: r.panel, note: [r.kind.replace("_", " "), r.location].filter(Boolean).join(": ").slice(0, 200) });
    const now = new Date();
    const eventId = randomUUID();
    await c.query(
      `INSERT INTO fm.van_events (id, van_id, event_type, occurred_at, odometer_miles, engineer_id, user_id, device_id, idempotency_key, payload)
       VALUES ($1, $2, 'handover', $3, $4, $5, $6, $7, $8, $9)`,
      [eventId, actor.vanId, now, Math.round(odo), actor.engineerId, actor.userId, deviceId, `${key}:event`, JSON.stringify({ photos: images.length, damage_ticked: damage.map((d) => d.panel), ...(rows.length ? { ai_check: analysis ? analysis.analyser : "by_hand", findings: rows.length } : {}) })]);
    const id = randomUUID();
    await c.query(
      `INSERT INTO fm.van_handovers (id, van_id, assignment_id, from_engineer_id, to_engineer_id, handed_over_at, odometer_miles, damage, van_event_id, user_id, device_id, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [id, actor.vanId, a.id, a.from_engineer, actor.engineerId, now, Math.round(odo), JSON.stringify(damage), eventId, actor.userId, deviceId, key]);
    const photoIds = new Map<string, string>();
    for (const img of images) {
      const p = await c.query(
        `INSERT INTO fm.van_photos (van_id, handover_id, view, mime_type, size_bytes, sha256, content, user_id, device_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [actor.vanId, id, img.view, img.mime, img.bytes.length, img.sha256, img.bytes, actor.userId, deviceId]);
      photoIds.set(img.view, p.rows[0].id as string);
    }
    await writeFindings(c, { handoverId: id }, actor.vanId, photoIds, before, rows, { userId: actor.userId, deviceId });
    await c.query("COMMIT");
    return { ...(await handoverDetail(db, id))!, replayed: false };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

export async function vanPhotoContent(db: pg.Pool, id: string) {
  return (await db.query("SELECT mime_type, sha256, content FROM fm.van_photos WHERE id = $1", [id])).rows[0] as { mime_type: string; sha256: string; content: Buffer } | undefined;
}

// ---------------------------------------------------------------- the van page

export async function vanInspections(db: pg.Pool, vanId: string) {
  const [insp, hand] = await Promise.all([
    db.query(
      `SELECT i.id, i.inspected_at, i.weight_kg, i.gross_weight_kg, i.tread_fl_mm, i.tread_fr_mm, i.tread_rl_mm, i.tread_rr_mm, i.damage, s.name AS lane,
              (SELECT p.id FROM fm.van_photos p WHERE p.inspection_id = i.id) AS photo_id, u.display_name AS driver
         FROM fm.van_inspections i JOIN fm.fleet_suppliers s ON s.id = i.lane_id LEFT JOIN fm.engineers e ON e.id = i.engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
        WHERE i.van_id = $1 ORDER BY i.inspected_at DESC LIMIT 6`, [vanId]),
    db.query("SELECT id FROM fm.van_handovers WHERE van_id = $1 ORDER BY handed_over_at DESC LIMIT 2", [vanId]),
  ]);
  return {
    inspections: insp.rows.map((i) => ({
      id: i.id as string, at: (i.inspected_at as Date).toISOString(), lane: i.lane as string, driver: (i.driver as string | null) ?? null,
      weightKg: Number(i.weight_kg), grossKg: Number(i.gross_weight_kg), tread: { fl: Number(i.tread_fl_mm), fr: Number(i.tread_fr_mm), rl: Number(i.tread_rl_mm), rr: Number(i.tread_rr_mm) },
      damage: i.damage as { panel: string; kind: string; size_mm: number; where?: string }[], photoId: (i.photo_id as string | null) ?? null,
    })),
    handovers: (await Promise.all(hand.rows.map((h) => handoverDetail(db, h.id as string)))).filter(Boolean),
    limits: { treadLegal: TREAD_LIMIT_MM, treadAction: TREAD_ACTION_MM },
  };
}

// ---------------------------------------------------------------- driving style (coaching)

const COACH_SQL = `
  WITH s AS (
    SELECT d.engineer_id,
           avg(d.score) FILTER (WHERE d.day > current_date - 15) AS recent,
           avg(d.score) FILTER (WHERE d.day <= current_date - 15 AND d.day > current_date - 57) AS before,
           min(d.score) FILTER (WHERE d.day > current_date - 15) AS lowest,
           count(*) FILTER (WHERE d.day > current_date - 15) AS days
      FROM fm.driving_scores d WHERE d.day > current_date - 57 GROUP BY d.engineer_id
  )
  SELECT s.engineer_id, round(s.recent)::int AS recent, round(s.before)::int AS before, s.lowest, u.display_name AS name, v.registration, v.depot,
         (SELECT jsonb_agg(jsonb_build_object('day', x.day, 'score', x.score) ORDER BY x.day) FROM fm.driving_scores x WHERE x.engineer_id = s.engineer_id AND x.day > current_date - 57) AS days,
         (SELECT jsonb_build_object('at', n.created_at, 'note', n.note, 'by', nu.display_name) FROM fm.coaching_notes n JOIN fm.users nu ON nu.id = n.user_id
           WHERE n.engineer_id = s.engineer_id ORDER BY n.created_at DESC LIMIT 1) AS last_note
    FROM s JOIN fm.engineers e ON e.id = s.engineer_id JOIN fm.users u ON u.id = e.user_id LEFT JOIN fm.vans v ON v.id = e.van_id
   WHERE s.days >= 3 AND (s.before - s.recent >= 12 OR s.lowest < 50)
   ORDER BY (s.before - s.recent) DESC`;

/** Engineers whose driving has dropped (two weeks against the six before) or had a very low day: for a supportive conversation. */
export async function coachingList(db: pg.Pool) {
  const r = await db.query(COACH_SQL);
  return r.rows.map((x) => ({
    engineerId: x.engineer_id as string, name: x.name as string, registration: (x.registration as string | null) ?? null, depot: (x.depot as string | null) ?? null,
    recent: Number(x.recent), before: num(x.before), lowest: Number(x.lowest), days: x.days as { day: string; score: number }[],
    lastNote: x.last_note as { at: string; note: string; by: string } | null,
  }));
}

export async function addCoachingNote(db: pg.Pool, me: { id: string }, deviceId: string, engineerId: string, note: string) {
  const text = String(note ?? "").trim();
  if (text.length < 10) throw new JourneyError("Write a short note of the conversation (at least 10 characters)", 422);
  const e = (await db.query("SELECT 1 FROM fm.engineers WHERE id = $1", [engineerId])).rowCount;
  if (!e) throw new JourneyError("Engineer not found", 404);
  const r = await db.query("INSERT INTO fm.coaching_notes (engineer_id, note, user_id, device_id) VALUES ($1, $2, $3, $4) RETURNING id, created_at", [engineerId, text.slice(0, 1000), me.id, deviceId]);
  return { id: r.rows[0].id as string, at: (r.rows[0].created_at as Date).toISOString() };
}

/** The engineer's own scores ("What we record"): the last 30 days. */
export async function myDriving(db: pg.Pool, actor: Actor) {
  const r = await db.query(
    `SELECT day::text AS day, score, harsh_braking, harsh_acceleration, speeding_minutes, idling_minutes, miles FROM fm.driving_scores
      WHERE engineer_id = $1 AND day > current_date - 31 ORDER BY day`, [actor.engineerId]);
  const days = r.rows.map((d) => ({ day: d.day as string, score: Number(d.score), braking: Number(d.harsh_braking), acceleration: Number(d.harsh_acceleration), speeding: Number(d.speeding_minutes), idling: Number(d.idling_minutes), miles: Number(d.miles) }));
  return { days, average: days.length ? Math.round(days.reduce((s, d) => s + d.score, 0) / days.length) : null };
}
