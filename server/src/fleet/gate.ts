// Fleet F3c part 2 (Prompt 21b): the connection point for a drive-through camera gate run by another company.
//
// The gate reads the number plate, photographs the van from several angles as it drives in or out, and posts the
// result here, signed with a secret we share with the provider (docs/gate-provider-interface.md). We check the
// signature and its time, keep the pass write-once, match the plate to a van (ignoring spaces, hyphens and case)
// and file the photos with that van. A plate that matches no van is held as an exception, with its photos, until
// the fleet manager says which van it was: never guessed. If the lane also measures tread and weight, the pass
// makes the monthly inspection exactly as the lane did before. The provider's own damage findings, if it sends
// any, and our AI check on request, are suggestions the fleet manager agrees, changes or rejects.
//
// The demo's Inspection lane button builds a signed pass and sends it through the same code (receiveGatePass).
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type pg from "pg";
import { decodeImage, JourneyError, type Actor } from "../engineer/service.js";
import { vanViewPhoto } from "../demo/images.js";
import { recordInspection } from "./inspections.js";
import { analysePhotos, forgetAnalysis, holdSuggestions, KINDS, PANELS, resolveReview, writeFindings, type AnalyseResult, type DamageAnalyser, type Review } from "./damage.js";

export const ANGLES = ["front", "rear", "nearside", "offside", "roof", "front_nearside", "front_offside", "rear_nearside", "rear_offside"] as const;
export type Angle = (typeof ANGLES)[number];
export const MAX_AGE_S = 300;
const PLATFORM = "SELECT id FROM fm.users WHERE email = 'northgate.platform@northgatefm.example'";

/** The plate as we compare it: letters and digits only, upper case. */
export const plateKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

// ---------------------------------------------------------------- signing

/** sha256=hex(HMAC-SHA256(secret, timestamp + "." + body)) */
export function signGateBody(secret: string, timestamp: string, body: string) {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

function verifySignature(secret: string, timestamp: string | undefined, signature: string | undefined, body: string, now = Date.now()) {
  if (!timestamp || !/^\d{9,11}$/.test(timestamp)) throw new JourneyError("x-gate-timestamp is required (seconds since 1970)", 401);
  if (Math.abs(now / 1000 - Number(timestamp)) > MAX_AGE_S) throw new JourneyError("The pass is too old or from the future: check the gate's clock", 401);
  const expected = Buffer.from(signGateBody(secret, timestamp, body));
  const given = Buffer.from(signature ?? "");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new JourneyError("The signature does not match", 401);
}

// ---------------------------------------------------------------- the payload

interface Finding { angle: Angle; panel: string; kind: string; size_mm: number | null; location: string; confidence: number }
interface Pass {
  provider: string; eventId: string; laneId: string; plate: string; direction: "in" | "out"; capturedAt: Date;
  images: { angle: Angle; mime: string; bytes: Buffer; sha256: string }[];
  tread: { fl: number; fr: number; rl: number; rr: number } | null; weightKg: number | null; findings: Finding[];
}

const bad = (msg: string) => new JourneyError(msg, 422);

function parsePass(raw: unknown): Pass {
  if (!raw || typeof raw !== "object") throw bad("The body must be a JSON object");
  const b = raw as Record<string, unknown>;
  const provider = String(b.provider ?? "");
  if (!/^[a-z0-9][a-z0-9_-]{1,39}$/.test(provider)) throw bad("provider must be a short lower-case name");
  const eventId = String(b.event_id ?? "");
  if (eventId.length < 1 || eventId.length > 120) throw bad("event_id is required");
  const laneId = String(b.lane_id ?? "");
  if (!/^[0-9a-f-]{36}$/.test(laneId)) throw bad("lane_id must be the lane id we gave you");
  const plate = String(b.plate ?? "").trim();
  if (plate.length < 1 || plate.length > 20) throw bad("plate is required");
  const direction = b.direction === "in" || b.direction === "out" ? b.direction : null;
  if (!direction) throw bad("direction must be in or out");
  const capturedAt = new Date(String(b.captured_at ?? ""));
  if (Number.isNaN(capturedAt.getTime()) || capturedAt.getTime() > Date.now() + 60_000) throw bad("captured_at must be an ISO time, not in the future");
  const imgs = Array.isArray(b.images) ? b.images : [];
  if (imgs.length < 1 || imgs.length > 12) throw bad("Send between 1 and 12 images");
  const seen = new Set<string>();
  const images = imgs.map((i) => {
    const x = (i ?? {}) as Record<string, unknown>;
    if (!ANGLES.includes(x.angle as Angle)) throw bad(`Unknown angle: ${String(x.angle)}`);
    if (seen.has(String(x.angle))) throw bad(`Two images of the ${String(x.angle)} angle`);
    seen.add(String(x.angle));
    return { angle: x.angle as Angle, ...decodeImage(x.data) };
  });
  let tread: Pass["tread"] = null, weightKg: number | null = null;
  if (b.tread_mm !== undefined || b.weight_kg !== undefined) {
    const t = (b.tread_mm ?? {}) as Record<string, unknown>;
    const mm = (k: string) => { const n = Number(t[k]); if (!Number.isFinite(n) || n < 0 || n > 12) throw bad("tread_mm needs fl, fr, rl and rr between 0 and 12"); return Math.round(n * 10) / 10; };
    tread = { fl: mm("fl"), fr: mm("fr"), rl: mm("rl"), rr: mm("rr") };
    weightKg = Math.round(Number(b.weight_kg));
    if (!Number.isFinite(weightKg) || weightKg < 500 || weightKg > 8000) throw bad("weight_kg must be between 500 and 8000");
  }
  const findings = (Array.isArray(b.findings) ? b.findings : []).map((f) => {
    const x = (f ?? {}) as Record<string, unknown>;
    if (!seen.has(String(x.angle))) throw bad("Each finding must name the angle of an image sent");
    if (!PANELS.includes(x.panel as never)) throw bad(`Unknown panel: ${String(x.panel)}`);
    if (!KINDS.includes(x.kind as never)) throw bad(`Unknown kind: ${String(x.kind)}`);
    const conf = Number(x.confidence);
    if (!Number.isFinite(conf) || conf < 0 || conf > 1) throw bad("Each finding needs a confidence between 0 and 1");
    const size = x.size_mm === undefined || x.size_mm === null ? null : Math.round(Number(x.size_mm));
    if (size !== null && (!Number.isFinite(size) || size < 1 || size > 3000)) throw bad("size_mm must be between 1 and 3000");
    return { angle: x.angle as Angle, panel: String(x.panel), kind: String(x.kind), size_mm: size, location: String(x.location ?? "").slice(0, 200), confidence: Math.round(conf * 100) / 100 };
  });
  if (findings.length > 20) throw bad("At most 20 findings");
  return { provider, eventId, laneId, plate, direction, capturedAt, images, tread, weightKg, findings };
}

// ---------------------------------------------------------------- receiving

export interface GateResult { passId: string; replayed: boolean; matched: boolean; registration: string | null; inspectionId: string | null; workOrder: string | null }

/**
 * Receives one signed pass. The route calls this with the raw body and headers; so does the demo lane. Everything is
 * written in one transaction: the pass, and either its match to a van (photos, van event, inspection) or, when the
 * plate matches no van, the photos held on the pass.
 */
export async function receiveGatePass(db: pg.Pool, rawBody: string, headers: { timestamp?: string; signature?: string }, secret: string | undefined): Promise<GateResult> {
  if (!secret) throw new JourneyError("The gate connection is not set up (GATE_WEBHOOK_SECRET is empty)", 503);
  verifySignature(secret, headers.timestamp, headers.signature, rawBody);
  let json: unknown;
  try { json = JSON.parse(rawBody); } catch { throw bad("The body is not valid JSON"); }
  const p = parsePass(json);
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const replay = (await c.query(
      `SELECT g.id, m.van_id, m.inspection_id, v.registration FROM fm.gate_passes g LEFT JOIN fm.gate_pass_matches m ON m.pass_id = g.id LEFT JOIN fm.vans v ON v.id = m.van_id
        WHERE g.provider = $1 AND g.provider_event_id = $2`, [p.provider, p.eventId])).rows[0];
    if (replay) {
      await c.query("COMMIT");
      return { passId: replay.id, replayed: true, matched: replay.van_id !== null, registration: replay.registration ?? null, inspectionId: replay.inspection_id ?? null, workOrder: null };
    }
    const lane = (await c.query("SELECT depot FROM fm.fleet_suppliers WHERE id = $1 AND kind = 'inspection_lane'", [p.laneId])).rows[0];
    if (!lane) throw new JourneyError("Unknown lane_id", 422);
    const platform = (await c.query(PLATFORM)).rows[0].id as string;
    const vans = (await c.query("SELECT id, registration FROM fm.vans WHERE upper(regexp_replace(registration, '[^A-Za-z0-9]', '', 'g')) = $1", [plateKey(p.plate)])).rows;
    const van = vans.length === 1 ? vans[0] : null;
    const id = randomUUID();
    const device = `gate-${p.provider}`;
    await c.query(
      `INSERT INTO fm.gate_passes (id, provider, provider_event_id, lane_id, plate_read, direction, captured_at, angle_count, tread, weight_kg, provider_findings, held_images, body_sha256, user_id, device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [id, p.provider, p.eventId, p.laneId, p.plate, p.direction, p.capturedAt, p.images.length, p.tread ? JSON.stringify(p.tread) : null, p.weightKg,
        JSON.stringify(p.findings), van ? null : JSON.stringify(p.images.map((i) => ({ angle: i.angle, mime: i.mime, sha256: i.sha256, data: i.bytes.toString("base64") }))),
        createHash("sha256").update(rawBody).digest("hex"), platform, device]);
    let r: { inspectionId: string | null; workOrder: string | null } = { inspectionId: null, workOrder: null };
    if (van) r = await matchPass(c, id, van.id as string, p.images, { method: "plate", userId: platform, deviceId: device });
    await c.query("COMMIT");
    return { passId: id, replayed: false, matched: !!van, registration: (van?.registration as string | undefined) ?? null, ...r };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    if ((err as { code?: string }).code === "23505") throw new JourneyError("This pass is being received already", 409);
    throw err;
  } finally {
    c.release();
  }
}


type Img = { angle: string; mime: string; bytes: Buffer; sha256: string };

/** Files a pass with its van: the van event, the photos, and (when the lane measured them) the inspection. */
async function matchPass(c: pg.PoolClient, passId: string, vanId: string, images: Img[], who: { method: "plate" | "by_hand"; userId: string; deviceId: string; reason?: string }) {
  const g = (await c.query(
    `SELECT g.*, s.name AS lane, s.depot FROM fm.gate_passes g JOIN fm.fleet_suppliers s ON s.id = g.lane_id WHERE g.id = $1`, [passId])).rows[0];
  const at = g.captured_at as Date;
  const driver = (await c.query(
    `SELECT engineer_id FROM fm.van_assignments WHERE van_id = $1 AND starts_on <= ($2 AT TIME ZONE 'Europe/London')::date
        AND (ends_on IS NULL OR ends_on >= ($2 AT TIME ZONE 'Europe/London')::date) ORDER BY starts_on DESC LIMIT 1`, [vanId, at])).rows[0];
  const engineerId = (driver?.engineer_id as string | undefined) ?? null;
  const findings = g.provider_findings as Finding[];
  let inspectionId: string | null = null, workOrder: string | null = null;
  if (g.tread) {
    const gross = Number((await c.query("SELECT m.gross_weight_kg FROM fm.vans v JOIN fm.vehicle_models m ON m.id = v.model_id WHERE v.id = $1", [vanId])).rows[0]?.gross_weight_kg ?? 3200);
    const r = await recordInspection(c, {
      vanId, engineerId, laneId: g.lane_id, at, weightKg: g.weight_kg, grossKg: gross, tread: g.tread,
      damage: findings.map((f) => ({ panel: f.panel, kind: f.kind, size_mm: f.size_mm ?? 0, where: f.location })), device: `inspection-lane-${String(g.depot).toLowerCase().replace(/ /g, "-")}`,
    });
    inspectionId = r.id;
    workOrder = r.workOrder;
  }
  const eventId = randomUUID();
  await c.query(
    `INSERT INTO fm.van_events (id, van_id, event_type, occurred_at, engineer_id, user_id, device_id, idempotency_key, payload)
     VALUES ($1, $2, 'gate_pass', $3, $4, $5, $6, $7, $8)`,
    [eventId, vanId, at, engineerId, who.userId, who.deviceId, `${who.deviceId}:gate:${passId}`,
      JSON.stringify({ pass_id: passId, provider: g.provider, lane: g.lane, direction: g.direction, plate_read: g.plate_read, angles: images.length, matched: who.method, provider_findings: findings.length, inspection_id: inspectionId })]);
  await c.query(
    `INSERT INTO fm.gate_pass_matches (pass_id, van_id, method, reason, van_event_id, inspection_id, user_id, device_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [passId, vanId, who.method, who.reason ?? null, eventId, inspectionId, who.userId, who.deviceId]);
  for (const i of images) {
    await c.query(
      `INSERT INTO fm.van_photos (van_id, gate_pass_id, view, mime_type, size_bytes, sha256, content, user_id, device_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [vanId, passId, i.angle, i.mime, i.bytes.length, i.sha256, i.bytes, who.userId, `gate-${g.provider}`]);
  }
  return { inspectionId, workOrder };
}

/** The fleet manager says which van an unmatched pass was. The held photos are filed with it; the pass is unchanged. */
export async function matchByHand(db: pg.Pool, passId: string, registration: string, reason: string, who: { userId: string; deviceId: string }) {
  if (reason.trim().length < 5) throw new JourneyError("Say how you know which van it was", 422);
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const g = (await c.query("SELECT id, held_images FROM fm.gate_passes WHERE id = $1", [passId])).rows[0];
    if (!g) throw new JourneyError("Gate pass not found", 404);
    if ((await c.query("SELECT 1 FROM fm.gate_pass_matches WHERE pass_id = $1", [passId])).rowCount) throw new JourneyError("This pass is matched to a van already", 409);
    const van = (await c.query("SELECT id, registration FROM fm.vans WHERE upper(regexp_replace(registration, '[^A-Za-z0-9]', '', 'g')) = $1", [plateKey(registration)])).rows;
    if (van.length !== 1) throw new JourneyError(`No van with the registration ${registration}`, 422);
    const images = (g.held_images as { angle: string; mime: string; sha256: string; data: string }[]).map((i) => ({ angle: i.angle, mime: i.mime, sha256: i.sha256, bytes: Buffer.from(i.data, "base64") }));
    const r = await matchPass(c, passId, van[0].id, images, { method: "by_hand", userId: who.userId, deviceId: who.deviceId, reason: reason.trim() });
    await c.query("COMMIT");
    return { ...r, registration: van[0].registration as string };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    if ((err as { code?: string }).code === "23505") throw new JourneyError("This pass is matched to a van already", 409);
    throw err;
  } finally {
    c.release();
  }
}

// ---------------------------------------------------------------- reading

const PASS_SQL = `
  SELECT g.id, g.provider, g.provider_event_id, g.plate_read, g.direction, g.captured_at, g.received_at, g.angle_count, g.tread, g.weight_kg,
         g.provider_findings, g.body_sha256, s.name AS lane, s.depot, m.van_id, m.method, m.reason, m.inspection_id, m.created_at AS matched_at,
         v.registration, mu.display_name AS matched_by, CASE WHEN g.held_images IS NULL THEN NULL ELSE (SELECT jsonb_agg(jsonb_build_object('angle', h->>'angle', 'sha256', h->>'sha256')) FROM jsonb_array_elements(g.held_images) h) END AS held
    FROM fm.gate_passes g JOIN fm.fleet_suppliers s ON s.id = g.lane_id
    LEFT JOIN fm.gate_pass_matches m ON m.pass_id = g.id LEFT JOIN fm.vans v ON v.id = m.van_id LEFT JOIN fm.users mu ON mu.id = m.user_id`;

const passOut = (r: Record<string, unknown>) => ({
  id: r.id as string, provider: r.provider as string, eventId: r.provider_event_id as string, plate: r.plate_read as string, direction: r.direction as string,
  capturedAt: (r.captured_at as Date).toISOString(), receivedAt: (r.received_at as Date).toISOString(), angles: r.angle_count as number, lane: r.lane as string, depot: r.depot as string,
  tread: (r.tread as Record<string, number> | null) ?? null, weightKg: (r.weight_kg as number | null) ?? null, providerFindings: r.provider_findings as Finding[], bodySha256: r.body_sha256 as string,
  match: r.van_id ? { vanId: r.van_id as string, registration: r.registration as string, method: r.method as string, reason: (r.reason as string | null) ?? null, by: r.matched_by as string, at: (r.matched_at as Date).toISOString(), inspectionId: (r.inspection_id as string | null) ?? null } : null,
});

/** Passes whose plate matched no van, waiting for the fleet manager. */
export async function gateExceptions(db: pg.Pool) {
  const r = await db.query(`${PASS_SQL} WHERE m.id IS NULL ORDER BY g.captured_at DESC LIMIT 50`);
  return r.rows.map(passOut);
}

/** The latest passes, for Fleet home. */
export async function recentGatePasses(db: pg.Pool, limit = 10) {
  const r = await db.query(`${PASS_SQL} ORDER BY g.received_at DESC LIMIT $1`, [limit]);
  return r.rows.map(passOut);
}

export async function gatePassDetail(db: pg.Pool, id: string) {
  const r = (await db.query(`${PASS_SQL} WHERE g.id = $1`, [id])).rows[0];
  if (!r) throw new JourneyError("Gate pass not found", 404);
  const pass = passOut(r);
  const photos = pass.match
    ? (await db.query("SELECT id, view, sha256 FROM fm.van_photos WHERE gate_pass_id = $1", [id])).rows.map((p) => ({ angle: p.view as string, photoId: p.id as string, sha256: p.sha256 as string }))
    : ((r.held as { angle: string; sha256: string }[] | null) ?? []).map((h) => ({ angle: h.angle, photoId: null, sha256: h.sha256 }));
  photos.sort((a, b) => ANGLES.indexOf(a.angle as Angle) - ANGLES.indexOf(b.angle as Angle));
  const findings = (await db.query(
    `SELECT f.id, f.panel, f.kind, f.size_mm, f.location, f.is_new, f.source, f.decision, f.confidence, f.photo_id, f.before_photo_id, p.view, u.display_name AS who, f.created_at
       FROM fm.damage_findings f JOIN fm.van_photos p ON p.id = f.photo_id JOIN fm.users u ON u.id = f.user_id WHERE f.gate_pass_id = $1 ORDER BY f.created_at`, [id])).rows.map((f) => ({
    id: f.id as string, panel: f.panel as string, kind: f.kind as string, sizeMm: (f.size_mm as number | null) ?? null, location: f.location as string, isNew: f.is_new as boolean,
    source: f.source as string, decision: f.decision as string, confidence: f.confidence === null ? null : Number(f.confidence), photoId: f.photo_id as string,
    beforePhotoId: (f.before_photo_id as string | null) ?? null, view: f.view as string, who: f.who as string, at: (f.created_at as Date).toISOString(),
  }));
  return { ...pass, photos, findings, reviewed: findings.length > 0, providerFindingsIn: pass.match?.inspectionId ? "inspection" : "review" };
}

/** A held image of an unmatched pass. */
export async function heldImage(db: pg.Pool, id: string, angle: string) {
  const r = (await db.query("SELECT h FROM fm.gate_passes g, jsonb_array_elements(g.held_images) h WHERE g.id = $1 AND h->>'angle' = $2", [id, angle])).rows[0];
  if (!r) return null;
  return { mime: r.h.mime as string, sha256: r.h.sha256 as string, data: Buffer.from(r.h.data as string, "base64") };
}

// ---------------------------------------------------------------- the fleet manager's review

async function passPhotos(db: pg.Pool | pg.PoolClient, passId: string) {
  const r = await db.query(
    `SELECT p.view, p.mime_type, p.sha256, p.content, m.van_id FROM fm.van_photos p JOIN fm.gate_pass_matches m ON m.pass_id = p.gate_pass_id WHERE p.gate_pass_id = $1`, [passId]);
  if (!r.rows.length) throw new JourneyError("Match this pass to a van first", 409);
  return { vanId: r.rows[0].van_id as string, photos: r.rows.map((p) => ({ view: p.view as string, mime: p.mime_type as string, sha256: p.sha256 as string, data: p.content as Buffer })) };
}

const AI_VIEWS = ["front", "rear", "nearside", "offside"];

/** Starts a review of a matched pass: the provider's own findings, or our AI on the four sides against the van's earlier photos. */
export async function startGateReview(db: pg.Pool, analyser: DamageAnalyser | null, passId: string, use: "provider" | "ai"): Promise<AnalyseResult> {
  const { vanId, photos } = await passPhotos(db, passId);
  if (use === "ai") {
    const sides = photos.filter((p) => AI_VIEWS.includes(p.view));
    if (!sides.length) throw new JourneyError("This pass has no photo of the four sides for the AI to compare", 422);
    return analysePhotos(db, analyser, vanId, Object.fromEntries(sides.map((p) => [p.view, `data:${p.mime};base64,${p.data.toString("base64")}`])));
  }
  const g = (await db.query("SELECT provider, provider_findings FROM fm.gate_passes WHERE id = $1", [passId])).rows[0];
  return holdSuggestions(db, vanId, photos, g.provider as string, (g.provider_findings as Finding[]).map((f) => ({ view: f.angle, panel: f.panel, kind: f.kind, size_mm: f.size_mm, location: f.location, confidence: f.confidence })));
}

/** Saves the fleet manager's decision on every suggested mark, and any they added, as findings of the pass. */
export async function saveGateReview(db: pg.Pool, passId: string, use: "provider" | "ai" | "by_hand", review: Review, who: { userId: string; deviceId: string }) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const { vanId, photos } = await passPhotos(c, passId);
    if ((await c.query("SELECT 1 FROM fm.damage_findings WHERE gate_pass_id = $1 LIMIT 1", [passId])).rowCount) throw new JourneyError("This pass has been reviewed already", 409);
    const set = use === "ai" ? photos.filter((p) => AI_VIEWS.includes(p.view)) : photos;
    const { rows } = resolveReview(vanId, set.map((p) => ({ view: p.view, sha256: p.sha256 })), review);
    const ids = new Map((await c.query("SELECT id, view FROM fm.van_photos WHERE gate_pass_id = $1", [passId])).rows.map((p) => [p.view as string, p.id as string]));
    const before = new Map((await c.query(
      `SELECT DISTINCT ON (p.view) p.id, p.view FROM fm.van_photos p WHERE p.van_id = $1 AND p.view = ANY($2) AND p.gate_pass_id IS DISTINCT FROM $3
          AND p.created_at < (SELECT received_at FROM fm.gate_passes WHERE id = $3) AND p.inspection_id IS NULL ORDER BY p.view, p.created_at DESC`,
      [vanId, [...ANGLES], passId])).rows.map((p) => [p.view as string, { id: p.id as string }]));
    await writeFindings(c, { gatePassId: passId }, vanId, ids, before, rows, who);
    await c.query("COMMIT");
    if (review.analysisId) forgetAnalysis(review.analysisId);
    return gatePassDetail(db, passId);
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

// ---------------------------------------------------------------- the demo lane

const demoSecret = randomBytes(32).toString("hex");
/** The secret the demo lane signs with: the real one when set, so the demo exercises exactly what a provider would. */
export const gateSecret = () => process.env.GATE_WEBHOOK_SECRET || undefined;

/**
 * DEMO: Sam drives through his nearest lane, now a camera gate: eight angles, the nearside scrape, tread and weight.
 * Built as a provider would send it, signed, and received by the same code as the real endpoint.
 */
export async function demoGatePass(db: pg.Pool, actor: Actor, lane: { id: string; name: string }) {
  const at = new Date();
  const key = `${actor.vanId}${at.toISOString()}`;
  const angles: Angle[] = ["front", "rear", "nearside", "offside", "front_nearside", "front_offside", "rear_nearside", "rear_offside"];
  const gross = Number((await db.query("SELECT m.gross_weight_kg FROM fm.vans v JOIN fm.vehicle_models m ON m.id = v.model_id WHERE v.id = $1", [actor.vanId])).rows[0]?.gross_weight_kg ?? 3200);
  const body = JSON.stringify({
    provider: "lanecam", event_id: `demo-${randomUUID()}`, lane_id: lane.id, plate: actor.vanRegistration, direction: "in", captured_at: at.toISOString(),
    images: angles.map((a) => ({ angle: a, data: `data:image/png;base64,${vanViewPhoto(a, key, false, a === "nearside").toString("base64")}` })),
    tread_mm: { fl: 6.1, fr: 5.8, rl: 2.1, rr: 5.9 }, weight_kg: gross - 340,
    findings: [{ angle: "nearside", panel: "nearside", kind: "scrape", size_mm: 240, location: "sliding door, lower edge", confidence: 0.91 }],
  });
  const secret = gateSecret() ?? demoSecret;
  const timestamp = String(Math.floor(Date.now() / 1000));
  return receiveGatePass(db, body, { timestamp, signature: signGateBody(secret, timestamp, body) }, secret);
}
