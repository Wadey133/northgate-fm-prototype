import { createHash, randomUUID } from "node:crypto";
import { ACCOUNT, post, supplierCode } from "../ledger/post.js";
import type pg from "pg";
import { distanceM, etaMinutes, type Point } from "../geo.js";
import { buildDraftInvoice } from "../billing/build.js";
import { fileCertificate } from "../billing/certificate.js";
import {
  ALWAYS_REQUIRED, checkAllowed, METRIC_UNITS, progress, READING_METRICS, REQUIRED_CERTS, STATUS_AFTER, TOOLS,
  type ChecklistPhase, type EventLike, type JourneyEventType,
} from "./journey.js";

export class JourneyError extends Error {
  constructor(message: string, public readonly status = 409, public readonly details?: Record<string, unknown>) {
    super(message);
  }
}

export interface Actor {
  engineerId: string;
  userId: string;
  name: string;
  vanId: string;
  vanRegistration: string;
  home: Point;
}

export interface LocationFix {
  lat: number;
  lng: number;
  accuracy?: number;
  method: "gps" | "simulated";
}

export interface EventInput {
  type: JourneyEventType;
  idempotencyKey: string;
  location: LocationFix | null;
  deviceTime?: string;
  data?: Record<string, unknown>;
}

const num = (v: unknown) => Number(v);

export async function demoEngineer(db: pg.Pool, name: string): Promise<Actor> {
  const r = await db.query(
    `SELECT e.id, e.user_id, u.display_name, e.van_id, v.registration, e.home_latitude, e.home_longitude
       FROM fm.engineers e JOIN fm.users u ON u.id = e.user_id JOIN fm.vans v ON v.id = e.van_id
      WHERE u.display_name = $1`, [name]);
  const row = r.rows[0];
  if (!row) throw new JourneyError(`No engineer called ${name}`, 404);
  return { engineerId: row.id, userId: row.user_id, name: row.display_name, vanId: row.van_id, vanRegistration: row.registration, home: { lat: num(row.home_latitude), lng: num(row.home_longitude) } };
}

interface TodayRow {
  id: string;
  reference: string;
  title: string;
  description: string;
  priority: string;
  job_type: string;
  status: string;
  scheduled_start: Date;
  scheduled_end: Date;
  site_name: string;
  town: string;
  asset_tag: string;
  asset_name: string;
  asset_type: string;
  ap_lat: string;
  ap_lng: string;
}

async function todayRows(db: pg.Pool | pg.PoolClient, actor: Actor): Promise<TodayRow[]> {
  const r = await db.query<TodayRow>(
    `SELECT j.id, j.reference, j.title, j.description, j.priority, j.job_type, j.status, j.scheduled_start, j.scheduled_end,
            s.name AS site_name, coalesce(l.town, 'Address not verified') AS town, a.tag AS asset_tag, a.name AS asset_name, a.asset_type,
            ap.latitude AS ap_lat, ap.longitude AS ap_lng
       FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id LEFT JOIN fm.site_address_lookup l ON l.uprn = s.uprn
       JOIN fm.assets a ON a.id = j.asset_id JOIN fm.access_points ap ON ap.site_id = s.id AND ap.is_primary
      WHERE j.scheduled_engineer_id = $1 AND j.scheduled_start::date = current_date AND j.status <> 'cancelled'
      ORDER BY j.scheduled_start`, [actor.engineerId]);
  return r.rows;
}

async function eventsFor(db: pg.Pool | pg.PoolClient, jobIds: string[]) {
  const r = await db.query(
    `SELECT id, seq, job_id, event_type, occurred_at, latitude, longitude, location_accuracy_m, device_id, payload, prev_hash, hash
       FROM fm.job_events WHERE job_id = ANY($1::uuid[]) ORDER BY seq`, [jobIds]);
  return r.rows as (EventLike & { id: string; seq: number; job_id: string; occurred_at: Date; latitude: string | null; longitude: string | null; location_accuracy_m: string | null; device_id: string; prev_hash: string; hash: string })[];
}

export async function today(db: pg.Pool, actor: Actor) {
  const rows = await todayRows(db, actor);
  const events = await eventsFor(db, rows.map((r) => r.id));
  let from: Point = actor.home;
  const jobs = rows.map((r) => {
    const to = { lat: num(r.ap_lat), lng: num(r.ap_lng) };
    const metres = distanceM(from, to);
    from = to;
    const p = progress(events.filter((e) => e.job_id === r.id));
    return {
      id: r.id, reference: r.reference, title: r.title, description: r.description, priority: r.priority, jobType: r.job_type,
      status: r.status, windowStart: r.scheduled_start, windowEnd: r.scheduled_end, site: r.site_name, town: r.town,
      asset: { tag: r.asset_tag, name: r.asset_name, type: r.asset_type },
      legDistanceKm: Math.round(metres / 100) / 10, etaMinutes: etaMinutes(metres), currentStep: p.current,
    };
  });
  const next = jobs.find((j) => j.currentStep !== "complete") ?? null;
  return { engineer: { name: actor.name, van: actor.vanRegistration }, date: new Date().toISOString().slice(0, 10), jobs, nextJobId: next?.id ?? null };
}

export async function jobDetail(db: pg.Pool, actor: Actor, jobId: string) {
  const jr = await db.query(
    `SELECT j.*, s.name AS site_name, s.latitude AS site_lat, s.longitude AS site_lng, c.organisation_name AS customer,
            l.building_name, l.street, l.locality, l.town, l.postcode, l.uprn,
            a.tag, a.name AS asset_name, a.asset_type, a.make, a.model, a.serial_number, a.install_date, a.condition_grade,
            a.location AS asset_location, a.qr_code,
            ap.id AS ap_id, ap.label AS ap_label, ap.latitude AS ap_lat, ap.longitude AS ap_lng, ap.three_word_label, ap.instructions, ap.photo_url
       FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.customers c ON c.id = s.customer_id
       LEFT JOIN fm.site_address_lookup l ON l.uprn = s.uprn JOIN fm.assets a ON a.id = j.asset_id
       JOIN fm.access_points ap ON ap.site_id = s.id AND ap.is_primary
      WHERE j.id = $1`, [jobId]);
  const j = jr.rows[0];
  if (!j) throw new JourneyError("Job not found", 404);
  if (j.scheduled_engineer_id !== actor.engineerId) throw new JourneyError("This job is not assigned to you", 403);

  const [events, parts, vanStock, certs, templates, history, library, latest, timeOnSite, todays] = await Promise.all([
    eventsFor(db, [jobId]),
    db.query(`SELECT p.catalogue_code, p.description, r.quantity AS needed, coalesce(vs.quantity, 0) AS on_van
                FROM fm.job_parts_required r JOIN fm.parts p ON p.id = r.part_id
                LEFT JOIN fm.van_stock vs ON vs.part_id = p.id AND vs.van_id = $2
               WHERE r.job_id = $1 ORDER BY p.catalogue_code`, [jobId, actor.vanId]),
    db.query(`SELECT p.catalogue_code, p.description, vs.quantity FROM fm.van_stock vs JOIN fm.parts p ON p.id = vs.part_id
               WHERE vs.van_id = $1 AND vs.quantity > 0 ORDER BY p.category, p.catalogue_code`, [actor.vanId]),
    db.query(`SELECT DISTINCT ON (cert_type) cert_type, reference, expires_on, (expires_on - current_date) AS days_left
                FROM fm.engineer_certifications WHERE engineer_id = $1 ORDER BY cert_type, expires_on DESC`, [actor.engineerId]),
    db.query(`SELECT id, code, name, phase, asset_type, items FROM fm.checklist_templates`),
    db.query(`SELECT j.reference, j.title, j.job_type, t.work_hours, t.work_end_at, u.display_name AS engineer
                FROM fm.jobs j JOIN fm.job_time_on_site t ON t.job_id = j.id
                JOIN fm.engineers e ON e.id = j.scheduled_engineer_id JOIN fm.users u ON u.id = e.user_id
               WHERE j.asset_id = $1 AND j.status = 'completed' ORDER BY t.work_end_at DESC LIMIT 6`, [j.asset_id]),
    db.query(`SELECT code, title, summary, steps, safety_notes, revision FROM fm.library_documents
               WHERE asset_type = $1 AND applies_to IN ($2, 'any') ORDER BY applies_to DESC, code`, [j.asset_type, j.job_type]),
    db.query(`SELECT DISTINCT ON (metric) metric, value, recorded_at FROM fm.sensor_readings
               WHERE asset_id = $1 ORDER BY metric, recorded_at DESC`, [j.asset_id]),
    db.query(`SELECT arrived_at, work_start_at, work_end_at, departed_at, work_hours FROM fm.job_time_on_site WHERE job_id = $1`, [jobId]),
    todayRows(db, actor),
  ]);

  // Where Sam sets off from: the previous job on today's list, otherwise home.
  const idx = todays.findIndex((r) => r.id === jobId);
  const prev = idx > 0 ? todays[idx - 1] : undefined;
  const origin = prev ? { lat: num(prev.ap_lat), lng: num(prev.ap_lng), label: prev.site_name } : { ...actor.home, label: "Home" };
  const accessPoint = { lat: num(j.ap_lat), lng: num(j.ap_lng) };
  const metres = distanceM(origin, accessPoint);

  const certRows = certs.rows as { cert_type: string; reference: string; expires_on: string; days_left: number }[];
  const required = [...(REQUIRED_CERTS[j.asset_type] ?? []), ...ALWAYS_REQUIRED].map((rc) => {
    const held = certRows.find((c) => c.cert_type === rc.type);
    return { type: rc.type, label: rc.label, reference: held?.reference ?? null, expiresOn: held?.expires_on ?? null, daysLeft: held ? Number(held.days_left) : null, valid: !!held && Number(held.days_left) >= 0 };
  });
  const tpl = templates.rows as { id: string; code: string; name: string; phase: ChecklistPhase; asset_type: string | null; items: unknown }[];
  const pick = (phase: ChecklistPhase) => tpl.find((t) => t.phase === phase && t.asset_type === j.asset_type) ?? tpl.find((t) => t.phase === phase && t.asset_type === null);

  return {
    job: { id: j.id, reference: j.reference, title: j.title, description: j.description, priority: j.priority, jobType: j.job_type, status: j.status, windowStart: j.scheduled_start, windowEnd: j.scheduled_end, reportedAt: j.reported_at },
    site: { id: j.site_id, name: j.site_name, customer: j.customer, uprn: j.uprn ?? "not verified yet", address: [j.building_name, j.street, j.locality, j.town, j.postcode].filter(Boolean).join(", ") || "Address not verified yet: use the map pin" },
    accessPoint: { id: j.ap_id, label: j.ap_label, ...accessPoint, threeWords: j.three_word_label, instructions: j.instructions, photoUrl: j.photo_url },
    asset: {
      tag: j.tag, name: j.asset_name, type: j.asset_type, make: j.make, model: j.model, serial: j.serial_number, installDate: j.install_date,
      grade: j.condition_grade, location: j.asset_location, qr: j.qr_code,
      latest: latest.rows.map((r) => ({ metric: r.metric, value: Number(r.value), at: r.recorded_at, ...METRIC_UNITS[r.metric as string] })),
      readingMetrics: (READING_METRICS[j.asset_type] ?? []).map((m) => ({ metric: m, ...METRIC_UNITS[m] })),
    },
    serviceHistory: history.rows.map((h) => ({ reference: h.reference, title: h.title, jobType: h.job_type, hours: h.work_hours === null ? null : Number(h.work_hours), date: h.work_end_at, engineer: h.engineer })),
    library: library.rows,
    parts: parts.rows.map((p) => ({ code: p.catalogue_code, description: p.description, needed: p.needed, onVan: p.on_van, ok: p.on_van >= p.needed })),
    vanStock: vanStock.rows.map((p) => ({ code: p.catalogue_code, description: p.description, quantity: p.quantity })),
    tools: TOOLS[j.asset_type] ?? [],
    certifications: required,
    checklists: { pre_journey: pick("pre_journey"), pre_task: pick("pre_task"), post_task: pick("post_task") },
    travel: { origin, distanceKm: Math.round(metres / 100) / 10, etaMinutes: etaMinutes(metres) },
    engineer: { name: actor.name, van: actor.vanRegistration },
    events: events.map(publicEvent),
    progress: progress(events),
    timeOnSite: timeOnSite.rows[0] ?? null,
  };
}

function publicEvent(e: Awaited<ReturnType<typeof eventsFor>>[number]) {
  return {
    id: e.id, seq: e.seq, type: e.event_type, occurredAt: e.occurred_at,
    lat: e.latitude === null ? null : Number(e.latitude), lng: e.longitude === null ? null : Number(e.longitude),
    accuracy: e.location_accuracy_m === null ? null : Number(e.location_accuracy_m),
    deviceId: e.device_id, payload: e.payload, prevHash: e.prev_hash, hash: e.hash,
  };
}

const DATA_URL = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
export function decodeImage(dataUrl: unknown): { mime: string; bytes: Buffer; sha256: string } {
  const m = typeof dataUrl === "string" ? DATA_URL.exec(dataUrl) : null;
  if (!m || !m[1] || !m[2]) throw new JourneyError("Image must be a JPEG, PNG or WebP data URL", 400);
  const bytes = Buffer.from(m[2], "base64");
  if (bytes.length === 0 || bytes.length > 5_000_000) throw new JourneyError("Image must be between 1 byte and 5 MB", 400);
  return { mime: m[1], bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/**
 * Records one journey event. Everything for the event (stock, attachments, status, ledger) is written in the
 * same transaction; the database assigns the timestamp order, sequence and hash.
 */
export async function recordEvent(db: pg.Pool, actor: Actor, jobId: string, deviceId: string, input: EventInput) {
  if (!input.idempotencyKey || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 120) throw new JourneyError("idempotencyKey is required", 400);
  const key = `${deviceId}:${input.idempotencyKey}`;
  const client = await db.connect();
  try {
    const replay = await client.query("SELECT * FROM fm.job_events WHERE idempotency_key = $1", [key]);
    if (replay.rows[0]) return { event: publicEvent(replay.rows[0]), replayed: true };

    await client.query("BEGIN");
    await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.device_id', $2, true)", [actor.userId, deviceId]);
    const jobRes = await client.query(
      `SELECT j.id, j.scheduled_engineer_id, j.site_id, j.reference, a.asset_type, s.name AS site_name,
              ap.id AS ap_id, ap.latitude AS ap_lat, ap.longitude AS ap_lng
         FROM fm.jobs j JOIN fm.assets a ON a.id = j.asset_id JOIN fm.sites s ON s.id = j.site_id
         JOIN fm.access_points ap ON ap.site_id = j.site_id AND ap.is_primary
        WHERE j.id = $1 FOR UPDATE OF j`, [jobId]);
    const job = jobRes.rows[0];
    if (!job) throw new JourneyError("Job not found", 404);
    if (job.scheduled_engineer_id !== actor.engineerId) throw new JourneyError("This job is not assigned to you", 403);

    const existing = await eventsFor(client, [jobId]);
    const data = input.data ?? {};
    const phase = data.phase as ChecklistPhase | undefined;
    const blocked = checkAllowed(existing, input.type, phase);
    if (blocked) throw new JourneyError(blocked, 409);

    const loc = input.location;
    if (loc && (!Number.isFinite(loc.lat) || !Number.isFinite(loc.lng) || Math.abs(loc.lat) > 90 || Math.abs(loc.lng) > 180)) throw new JourneyError("Invalid location", 400);
    const payload: Record<string, unknown> = { location_method: loc?.method ?? "unavailable" };
    if (input.deviceTime) payload.device_time = input.deviceTime;
    const eventId = randomUUID();
    let afterInsert: (() => Promise<void>) | null = null;

    switch (input.type) {
      case "checklist_done": {
        const t = (await client.query(
          `SELECT id, code, items FROM fm.checklist_templates WHERE phase = $1 AND (asset_type = $2 OR asset_type IS NULL)
            ORDER BY asset_type NULLS LAST LIMIT 1`, [phase, job.asset_type])).rows[0];
        if (!t) throw new JourneyError("No checklist template", 400);
        const answers = (data.answers ?? {}) as Record<string, unknown>;
        const items = t.items as { key: string; label: string; required: boolean }[];
        const missing = items.filter((i) => i.required && answers[i.key] !== true).map((i) => i.label);
        if (missing.length) throw new JourneyError(`Required checks not done: ${missing.join("; ")}`, 422, { missing });
        const responseId = randomUUID();
        Object.assign(payload, { phase, template_code: t.code, checklist_response_id: responseId, all_passed: items.every((i) => answers[i.key] === true) });
        afterInsert = async () => {
          await client.query(
            `INSERT INTO fm.checklist_responses (id, job_id, template_id, user_id, device_id, answers, all_passed, completed_at, latitude, longitude)
             VALUES ($1, $2, $3, $4, $5, $6, $7, now(), $8, $9)`,
            [responseId, jobId, t.id, actor.userId, deviceId, JSON.stringify(Object.fromEntries(items.map((i) => [i.key, answers[i.key] === true]))), payload.all_passed, loc?.lat ?? null, loc?.lng ?? null]);
        };
        break;
      }
      case "arrived": {
        if (!loc) throw new JourneyError("Location is needed to confirm arrival", 400);
        const geofence = Number((await client.query("SELECT value FROM fm.settings WHERE key = 'arrival_geofence_m'")).rows[0]?.value ?? 150);
        const dist = Math.round(distanceM(loc, { lat: num(job.ap_lat), lng: num(job.ap_lng) }));
        const within = dist <= geofence + (loc.accuracy ?? 0);
        if (!within && data.acknowledgeOutsideGeofence !== true) {
          throw new JourneyError(`You are ${dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${dist} m`} from the access point`, 409, { code: "outside_geofence", distanceM: dist, geofenceM: geofence });
        }
        Object.assign(payload, { access_point_id: job.ap_id, distance_m: dist, geofence_m: geofence, within_geofence: within });
        break;
      }
      case "part_used":
      case "part_collected": {
        const code = String(data.catalogueCode ?? "");
        const qty = Number(data.quantity);
        if (!Number.isInteger(qty) || qty < 1 || qty > 50) throw new JourneyError("Quantity must be a whole number from 1 to 50", 400);
        const part = (await client.query("SELECT id, unit_cost, description FROM fm.parts WHERE catalogue_code = $1", [code])).rows[0];
        if (!part) throw new JourneyError(`Unknown part ${code}`, 400);
        const movementId = randomUUID();
        if (input.type === "part_used") {
          const dec = await client.query(
            "UPDATE fm.van_stock SET quantity = quantity - $3 WHERE van_id = $1 AND part_id = $2 AND quantity >= $3 RETURNING quantity",
            [actor.vanId, part.id, qty]);
          if (!dec.rows[0]) throw new JourneyError(`Not enough ${part.description} on the van`, 409);
          await client.query(
            `INSERT INTO fm.stock_movements (id, part_id, from_type, from_van_id, to_type, quantity, unit_cost, job_id, reason, occurred_at, user_id, device_id, idempotency_key)
             VALUES ($1, $2, 'van', $3, 'site', $4, $5, $6, $7, now(), $8, $9, $10)`,
            [movementId, part.id, actor.vanId, qty, part.unit_cost, jobId, `Used on job at ${job.site_name}`, actor.userId, deviceId, `${key}:stock`]);
          Object.assign(payload, { stock_movement_id: movementId, catalogue_code: code, quantity: qty, van_quantity_after: dec.rows[0].quantity });
        } else {
          await client.query(
            `INSERT INTO fm.stock_movements (id, part_id, from_type, to_type, to_van_id, quantity, unit_cost, job_id, reason, occurred_at, user_id, device_id, idempotency_key)
             VALUES ($1, $2, 'supplier', 'van', $3, $4, $5, $6, 'Collected from trade counter for this job', now(), $7, $8, $9)`,
            [movementId, part.id, actor.vanId, qty, part.unit_cost, jobId, actor.userId, deviceId, `${key}:stock`]);
          await client.query(
            `INSERT INTO fm.van_stock (van_id, part_id, quantity, min_qty, max_qty) VALUES ($1, $2, $3, 0, $3)
             ON CONFLICT (van_id, part_id) DO UPDATE SET quantity = fm.van_stock.quantity + EXCLUDED.quantity`,
            [actor.vanId, part.id, qty]);
          const cost = (Number(part.unit_cost) * qty).toFixed(2);
          const at = (await client.query(
            `SELECT c.entity_id, fm.depot_location(v.depot) AS location FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.customers c ON c.id = s.customer_id, fm.vans v WHERE j.id = $1 AND v.id = $2`,
            [jobId, actor.vanId])).rows[0];
          const supplier = await supplierCode(client, { purpose: "parts", entityId: at.entity_id as string });
          if (!supplier) throw new JourneyError("The parts merchant is not linked to an organisation in the registry", 409);
          await post(client, {
            type: "STK", reason: `Trade counter collection, van ${actor.vanRegistration}`, userId: actor.userId, deviceId, jobId, key,
            lines: [{ account: ACCOUNT.vanStock, debit: cost, location: at.location as string }, { account: ACCOUNT.creditors, credit: cost, subAnalysis: supplier }],
          });
          Object.assign(payload, { stock_movement_id: movementId, catalogue_code: code, quantity: qty });
        }
        break;
      }
      case "reading_recorded": {
        const metric = String(data.metric ?? "");
        const value = Number(data.value);
        if (!METRIC_UNITS[metric] || !Number.isFinite(value)) throw new JourneyError("Choose a metric and enter a number", 400);
        Object.assign(payload, { metric, value, unit: METRIC_UNITS[metric]?.unit, source: "engineer handheld" });
        break;
      }
      case "note_added": {
        const text = String(data.text ?? "").trim();
        if (!text || text.length > 2000) throw new JourneyError("Note must be 1 to 2000 characters", 400);
        payload.text = text;
        break;
      }
      case "photo_added": {
        const kind = data.kind === "before" || data.kind === "after" ? data.kind : null;
        if (!kind) throw new JourneyError("Photo kind must be before or after", 400);
        const img = decodeImage(data.dataUrl);
        const attachmentId = randomUUID();
        Object.assign(payload, { kind, attachment_id: attachmentId, sha256: img.sha256, size_bytes: img.bytes.length, mime_type: img.mime, caption: kind === "before" ? "Before" : "After" });
        afterInsert = async () => {
          await client.query(
            `INSERT INTO fm.job_attachments (id, job_id, job_event_id, kind, mime_type, size_bytes, sha256, content, user_id, device_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [attachmentId, jobId, eventId, `photo_${kind}`, img.mime, img.bytes.length, img.sha256, img.bytes, actor.userId, deviceId]);
        };
        break;
      }
      case "signed_off": {
        const customerName = String(data.customerName ?? "").trim();
        if (customerName.length < 2 || customerName.length > 120) throw new JourneyError("Enter the customer's name", 400);
        const img = decodeImage(data.signatureDataUrl);
        const attachmentId = randomUUID();
        Object.assign(payload, { customer_name: customerName, signature_attachment_id: attachmentId, signature_sha256: img.sha256 });
        afterInsert = async () => {
          await client.query(
            `INSERT INTO fm.job_attachments (id, job_id, job_event_id, kind, mime_type, size_bytes, sha256, content, user_id, device_id)
             VALUES ($1, $2, $3, 'signature', $4, $5, $6, $7, $8, $9)`,
            [attachmentId, jobId, eventId, img.mime, img.bytes.length, img.sha256, img.bytes, actor.userId, deviceId]);
          // Materials used on this job move from van stock to cost of sales, at cost.
          const cost = (await client.query(
            "SELECT coalesce(sum(quantity * unit_cost), 0)::numeric(12,2) AS c FROM fm.stock_movements WHERE job_id = $1 AND to_type = 'site'", [jobId])).rows[0].c;
          if (Number(cost) > 0) {
            await post(client, {
              type: "STK", reason: "Materials used on job", userId: actor.userId, deviceId, jobId, key,
              lines: [{ account: ACCOUNT.partsUsed, debit: cost }, { account: ACCOUNT.vanStock, credit: cost }],
            });
          }
          // Same transaction: the draft invoice (from events, stock movements and contract rates) and the certificate.
          await buildDraftInvoice(client, jobId, "platform-core");
          await fileCertificate(client, jobId, eventId, actor.userId, deviceId);
        };
        break;
      }
      case "travel_start":
      case "work_start":
      case "work_end":
      case "departed":
        if (data.notes) payload.notes = String(data.notes).slice(0, 2000);
        break;
    }

    const ins = await client.query(
      `INSERT INTO fm.job_events (id, job_id, event_type, occurred_at, latitude, longitude, location_accuracy_m, user_id, device_id, idempotency_key, payload)
       VALUES ($1, $2, $3, now(), $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [eventId, jobId, input.type, loc ? loc.lat.toFixed(6) : null, loc ? loc.lng.toFixed(6) : null, loc?.accuracy !== undefined ? Math.min(loc.accuracy, 99999).toFixed(1) : null, actor.userId, deviceId, key, JSON.stringify(payload)]);
    if (afterInsert) await afterInsert();
    const status = STATUS_AFTER[input.type];
    if (status) await client.query("UPDATE fm.jobs SET status = $2 WHERE id = $1", [jobId, status]);
    await client.query("COMMIT");
    return { event: publicEvent(ins.rows[0]), replayed: false };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    // A retry that raced the original: return what was stored.
    if ((err as { code?: string; constraint?: string }).code === "23505" && String((err as { constraint?: string }).constraint).includes("idempotency")) {
      const again = await client.query("SELECT * FROM fm.job_events WHERE idempotency_key = $1", [key]);
      if (again.rows[0]) return { event: publicEvent(again.rows[0]), replayed: true };
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function attachment(db: pg.Pool, id: string) {
  const r = await db.query("SELECT mime_type, content, sha256 FROM fm.job_attachments WHERE id = $1", [id]);
  return r.rows[0] as { mime_type: string; content: Buffer; sha256: string } | undefined;
}
