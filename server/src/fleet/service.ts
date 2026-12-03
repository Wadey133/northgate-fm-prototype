// Fleet module (slice F1): the fleet manager's home, van records and batch mileage forecasts, and the engineer's
// side: pairing the phone with the van's dashboard tablet, reporting defects and seeing what is recorded about them.
// The tablet reads the van's telemetry (mileage and warnings); in the demo its readings are simulated.
//
// Van history is append-only (van_events): this code only ever INSERTs into it. Location is stored only inside the
// tracking hours (settings: fleet_tracking_hours); outside them a pairing records mileage without a location.

import { randomUUID } from "node:crypto";
import type pg from "pg";
import { decodeImage, JourneyError, type Actor } from "../engineer/service.js";
import { DEFECT_RULE } from "./rules.js";
import { openWorkOrders, raiseWorkOrder, shapeWorkOrder, vanServicing } from "./servicing.js";

export const DEFECT_CATEGORIES: Record<string, { label: string; severity: "safety" | "minor" }> = {
  lights: { label: "Lights", severity: "safety" },
  tyres: { label: "Tyres", severity: "safety" },
  brakes: { label: "Brakes", severity: "safety" },
  warning_light: { label: "Warning light on the dashboard", severity: "safety" },
  windscreen: { label: "Windscreen", severity: "minor" },
  wipers: { label: "Wipers or washers", severity: "minor" },
  mirrors: { label: "Mirrors", severity: "minor" },
  bodywork: { label: "Bodywork or doors", severity: "minor" },
  racking: { label: "Racking or load area", severity: "minor" },
  other: { label: "Something else", severity: "minor" },
};

export const DUE_LABEL: Record<string, string> = { mot: "MOT", tax: "Vehicle tax", insurance: "Insurance", service: "Service" };

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const daysBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 86_400_000);
/** Today on the Europe/London calendar, as YYYY-MM-DD. */
const londonToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
/** Whole days from today (London) to a YYYY-MM-DD date: 0 = today, negative = past. */
const daysUntil = (iso: string) => Math.round((Date.parse(iso) - Date.parse(londonToday())) / 86_400_000);

export interface FleetManager { id: string; name: string; device: string }

export async function fleetManager(db: pg.Pool, name: string): Promise<FleetManager> {
  const r = await db.query("SELECT id, display_name FROM fm.users WHERE display_name = $1 AND role = 'fleet_manager'", [name]);
  if (!r.rows[0]) throw new JourneyError(`No fleet manager called ${name}`, 404);
  return { id: r.rows[0].id, name: r.rows[0].display_name, device: "" };
}

async function settingsOf(db: pg.Pool | pg.PoolClient) {
  const r = await db.query("SELECT key, value FROM fm.settings WHERE key LIKE 'fleet_%'");
  const s = new Map(r.rows.map((x) => [x.key as string, x.value]));
  const hours = (s.get("fleet_tracking_hours") as { start: string; end: string } | undefined) ?? { start: "07:00", end: "19:00" };
  return { trackingHours: hours, privateMilesPerYear: Number(s.get("fleet_private_miles_per_year") ?? 1000), dueSoonDays: Number(s.get("fleet_due_soon_days") ?? 30) };
}

/** Is this instant inside the tracking hours, on the Europe/London clock? */
export function insideTrackingHours(at: Date, hours: { start: string; end: string }): boolean {
  const hm = at.toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", hour12: false });
  return hm >= hours.start && hm < hours.end;
}

// Latest mileage reading per van, and each van's run rate (miles per day since first registration).
const LATEST_ODO = `
  SELECT DISTINCT ON (e.van_id) e.van_id, e.odometer_miles, e.occurred_at
    FROM fm.van_events e WHERE e.odometer_miles IS NOT NULL
   ORDER BY e.van_id, e.occurred_at DESC, e.seq DESC`;

// Open defects: reported and not yet cleared.
const OPEN_DEFECTS = `
  SELECT d.* FROM fm.van_events d
   WHERE d.event_type = 'defect_reported'
     AND NOT EXISTS (SELECT 1 FROM fm.van_events c WHERE c.event_type = 'defect_cleared' AND c.payload ->> 'defect_event_id' = d.id::text)`;

const VAN_BASE = `
  SELECT v.id, v.registration, v.depot, v.status, v.status_reason, v.first_registered::text AS first_registered, v.vin,
         m.make, m.model, m.powertrain, m.range_miles, m.battery_kwh, m.payload_kg, m.gross_weight_kg,
         m.service_interval_miles, m.service_interval_months,
         b.id AS batch_id, b.code AS batch_code, b.funding, b.lessor,
         a.engineer_id, a.use_policy, a.private_miles_per_year, a.starts_on::text AS assigned_since, u.display_name AS driver,
         o.odometer_miles, o.occurred_at AS odometer_at
    FROM fm.vans v
    LEFT JOIN fm.vehicle_models m ON m.id = v.model_id
    LEFT JOIN fm.fleet_batches b ON b.id = v.batch_id
    LEFT JOIN fm.van_assignments a ON a.van_id = v.id AND a.ends_on IS NULL
    LEFT JOIN fm.engineers e ON e.id = a.engineer_id
    LEFT JOIN fm.users u ON u.id = e.user_id
    LEFT JOIN (${LATEST_ODO}) o ON o.van_id = v.id`;

interface BatchRow {
  id: string; code: string; funding: string; lessor: string | null; starts_on: string; term_months: number | null;
  allowance_miles_per_van_year: number | null; excess_rate_gbp: string | null; vans: number; miles: string;
}

/** Each lease's pooled mileage: to date, against the allowance so far, and forecast to the end of the term. */
export function batchForecast(b: BatchRow, today: Date) {
  const start = new Date(b.starts_on);
  const elapsedDays = Math.max(1, daysBetween(start, today));
  const base = { id: b.id, code: b.code, funding: b.funding, lessor: b.lessor, startsOn: b.starts_on, vans: b.vans, milesToDate: Number(b.miles) };
  if (b.funding !== "lease" || !b.term_months || !b.allowance_miles_per_van_year) {
    return { ...base, endsOn: null, allowanceMiles: null, allowanceToDate: null, forecastMiles: null, forecastExcessMiles: 0, forecastExcessCost: 0, rate: null, elapsedPct: null, status: "owned" as const };
  }
  const termDays = Math.round(b.term_months * 30.4375);
  const end = new Date(start.getTime() + termDays * 86_400_000);
  const allowance = Math.round((b.allowance_miles_per_van_year * b.vans * b.term_months) / 12);
  const allowanceToDate = Math.round((allowance * Math.min(elapsedDays, termDays)) / termDays);
  const forecast = Math.round((Number(b.miles) * termDays) / Math.min(elapsedDays, termDays));
  const excess = Math.max(0, forecast - allowance);
  const rate = Number(b.excess_rate_gbp ?? 0);
  return {
    ...base, endsOn: end.toISOString().slice(0, 10), allowanceMiles: allowance, allowanceToDate, forecastMiles: forecast,
    forecastExcessMiles: excess, forecastExcessCost: Math.round(excess * rate), rate, elapsedPct: Math.round((100 * Math.min(elapsedDays, termDays)) / termDays),
    status: excess > 0 ? ("over" as const) : forecast > allowance * 0.95 ? ("close" as const) : ("under" as const),
  };
}

export async function fleetHome(db: pg.Pool, me: FleetManager) {
  const today = new Date();
  const s = await settingsOf(db);
  const [totals, offRoad, overdue, dueSoon, defects, batches, runRates, recent] = await Promise.all([
    db.query(`SELECT count(*)::int AS vans,
                     count(*) FILTER (WHERE v.status = 'in_use')::int AS in_use,
                     count(*) FILTER (WHERE v.status = 'spare')::int AS spare,
                     count(*) FILTER (WHERE v.status = 'off_road')::int AS off_road,
                     count(*) FILTER (WHERE m.powertrain = 'electric')::int AS electric,
                     count(DISTINCT v.model_id)::int AS models, count(DISTINCT v.batch_id)::int AS batches
                FROM fm.vans v LEFT JOIN fm.vehicle_models m ON m.id = v.model_id WHERE v.status <> 'disposed'`),
    db.query(`SELECT b.*, (SELECT max(e.occurred_at) FROM fm.van_events e WHERE e.van_id = b.id AND e.event_type = 'status_changed') AS since
                FROM (${VAN_BASE}) b WHERE b.status = 'off_road' ORDER BY b.registration`),
    db.query(`SELECT d.kind, d.due_on::text AS due_on, d.due_miles, b.* FROM fm.van_due_dates d JOIN (${VAN_BASE}) b ON b.id = d.van_id
               WHERE b.status <> 'disposed' AND (d.due_on < current_date OR (d.kind = 'service' AND b.odometer_miles >= d.due_miles))
               ORDER BY d.due_on`),
    db.query(`SELECT d.kind, d.due_on::text AS due_on, d.due_miles, b.* FROM fm.van_due_dates d JOIN (${VAN_BASE}) b ON b.id = d.van_id
               WHERE b.status <> 'disposed' AND d.due_on >= current_date AND d.due_on <= current_date + $1::int
                 AND NOT (d.kind = 'service' AND b.odometer_miles >= d.due_miles)
               ORDER BY d.due_on, b.registration`, [s.dueSoonDays]),
    db.query(`SELECT od.id AS event_id, od.occurred_at, od.payload, od.odometer_miles AS reported_miles, b.*, ru.display_name AS reported_by,
                     (SELECT x.id FROM fm.van_attachments x WHERE x.van_event_id = od.id) AS photo_id
                FROM (${OPEN_DEFECTS}) od JOIN (${VAN_BASE}) b ON b.id = od.van_id JOIN fm.users ru ON ru.id = od.user_id
               ORDER BY CASE od.payload ->> 'severity' WHEN 'safety' THEN 0 ELSE 1 END, od.occurred_at DESC`),
    db.query<BatchRow>(`SELECT fb.id, fb.code, fb.funding, fb.lessor, fb.starts_on::text AS starts_on, fb.term_months, fb.allowance_miles_per_van_year, fb.excess_rate_gbp,
                     count(v.id)::int AS vans, coalesce(sum(o.odometer_miles), 0) AS miles
                FROM fm.fleet_batches fb JOIN fm.vans v ON v.batch_id = fb.id LEFT JOIN (${LATEST_ODO}) o ON o.van_id = v.id
               WHERE v.status <> 'disposed' GROUP BY fb.id ORDER BY fb.starts_on`),
    db.query(`SELECT b.id, b.registration, b.depot, b.driver, b.batch_id, b.engineer_id, b.status, b.make, b.model, b.powertrain,
                     round(b.odometer_miles * 365.0 / (current_date - b.first_registered::date))::int AS annual_miles
                FROM (${VAN_BASE}) b WHERE b.odometer_miles IS NOT NULL AND current_date - b.first_registered::date >= 180`),
    db.query(`SELECT e.id, e.seq, e.event_type, e.occurred_at, e.payload, v.id AS van_id, v.registration, u.display_name AS who
                FROM fm.van_events e JOIN fm.vans v ON v.id = e.van_id JOIN fm.users u ON u.id = e.user_id
               WHERE e.event_type IN ('paired','defect_reported','defect_cleared','status_changed','walkround_ok','photo_check')
               ORDER BY e.occurred_at DESC, e.seq DESC LIMIT 12`),
  ]);

  const vanRef = (r: Record<string, unknown>) => ({ id: r.id as string, registration: r.registration as string, model: r.make ? `${r.make} ${r.model}` : null, depot: r.depot as string, driver: (r.driver as string) ?? null, powertrain: (r.powertrain as string) ?? null });
  const forecasts = batches.rows.map((b) => batchForecast(b, today));

  // Van swaps: move a high-mileage driver out of a lease heading over its allowance, into a van from a batch with
  // room to spare, at the same depot. The saving is the excess miles the over-allowance lease no longer carries.
  const overBatches = forecasts.filter((f) => f.status === "over");
  // Room to spare: owned vans (no allowance), or a lease forecast to finish under 85% of its allowance.
  const roomy = new Set(forecasts.filter((f) => f.status === "owned" || (f.status === "under" && (f.forecastMiles ?? 0) < (f.allowanceMiles ?? 0) * 0.85)).map((f) => f.id));
  const rr = runRates.rows.filter((r) => r.engineer_id && r.status === "in_use");
  const swaps: { high: ReturnType<typeof vanRef> & { annualMiles: number; batch: string }; low: ReturnType<typeof vanRef> & { annualMiles: number; batch: string }; saving: number; milesMoved: number }[] = [];
  const used = new Set<string>();
  const code = (id: string) => forecasts.find((f) => f.id === id)?.code ?? "";
  for (const ob of overBatches) {
    const remainingYears = Math.max(0, (new Date(ob.endsOn as string).getTime() - today.getTime()) / (365 * 86_400_000));
    const highs = rr.filter((r) => r.batch_id === ob.id).sort((a, b) => b.annual_miles - a.annual_miles).slice(0, 8);
    for (const h of highs) {
      if (used.has(h.id)) continue;
      const low = rr.filter((r) => roomy.has(r.batch_id) && r.depot === h.depot && !used.has(r.id) && r.annual_miles < h.annual_miles - 4000)
        .sort((a, b) => a.annual_miles - b.annual_miles)[0];
      if (!low) continue;
      const milesMoved = Math.round((h.annual_miles - low.annual_miles) * remainingYears);
      const saving = Math.round(Math.min(milesMoved, ob.forecastExcessMiles) * (ob.rate ?? 0));
      if (saving < 100) continue;
      used.add(h.id); used.add(low.id);
      swaps.push({ high: { ...vanRef(h), annualMiles: h.annual_miles, batch: code(h.batch_id) }, low: { ...vanRef(low), annualMiles: low.annual_miles, batch: code(low.batch_id) }, saving, milesMoved });
    }
  }
  swaps.sort((a, b) => b.saving - a.saving);

  const dueItem = (r: Record<string, unknown>) => {
    const dueOn = r.due_on as string;
    const odo = num(r.odometer_miles);
    const dueMiles = num(r.due_miles);
    return { ...vanRef(r), kind: r.kind as string, label: DUE_LABEL[r.kind as string] ?? String(r.kind), dueOn, daysLeft: daysUntil(dueOn), dueMiles, milesLeft: dueMiles !== null && odo !== null ? dueMiles - odo : null, status: r.status as string };
  };
  const defectItem = (r: Record<string, unknown>) => {
    const p = r.payload as Record<string, string>;
    return { ...vanRef(r), eventId: r.event_id as string, at: (r.occurred_at as Date).toISOString(), category: p.category, categoryLabel: DEFECT_CATEGORIES[String(p.category)]?.label ?? p.category, severity: p.severity as "safety" | "minor", description: p.description, reportedBy: r.reported_by as string, photoId: (r.photo_id as string) ?? null };
  };
  const t = totals.rows[0];
  return {
    me: { id: me.id, name: me.name },
    settings: s,
    totals: { vans: t.vans, inUse: t.in_use, spare: t.spare, offRoad: t.off_road, electric: t.electric, models: t.models, batches: t.batches },
    offRoad: offRoad.rows.map((r) => ({ ...vanRef(r), reason: r.status_reason as string, since: r.since ? (r.since as Date).toISOString() : null })),
    overdue: overdue.rows.map(dueItem),
    dueSoon: dueSoon.rows.map(dueItem),
    defects: defects.rows.map(defectItem),
    batches: forecasts,
    swaps: swaps.slice(0, 6),
    workOrders: await openWorkOrders(db),
    recent: recent.rows.map((r) => ({ id: r.id as string, seq: Number(r.seq), type: r.event_type as string, at: (r.occurred_at as Date).toISOString(), vanId: r.van_id as string, registration: r.registration as string, who: r.who as string, payload: r.payload })),
  };
}

export async function searchVans(db: pg.Pool, q: string) {
  const term = q.trim().slice(0, 40);
  const r = await db.query(
    `SELECT b.* FROM (${VAN_BASE}) b
      WHERE $1 = '' OR b.registration ILIKE '%' || $1 || '%' OR replace(b.registration, ' ', '') ILIKE '%' || replace($1, ' ', '') || '%'
         OR b.driver ILIKE '%' || $1 || '%' OR b.depot ILIKE '%' || $1 || '%' OR (b.make || ' ' || b.model) ILIKE '%' || $1 || '%'
      ORDER BY b.registration LIMIT 25`, [term]);
  return { vans: r.rows.map((x) => ({ id: x.id, registration: x.registration, model: `${x.make} ${x.model}`, powertrain: x.powertrain, depot: x.depot, driver: x.driver, status: x.status, odometer: num(x.odometer_miles) })) };
}

export async function vanDetail(db: pg.Pool, vanId: string) {
  const v = (await db.query(`SELECT b.* FROM (${VAN_BASE}) b WHERE b.id = $1`, [vanId])).rows[0];
  if (!v) throw new JourneyError("Van not found", 404);
  const [due, events, defects, history] = await Promise.all([
    db.query("SELECT kind, due_on::text AS due_on, due_miles FROM fm.van_due_dates WHERE van_id = $1 ORDER BY due_on", [vanId]),
    db.query(`SELECT e.id, e.seq, e.event_type, e.occurred_at, e.odometer_miles, e.latitude IS NOT NULL AS has_location, e.device_id, e.payload, e.hash, e.prev_hash,
                     u.display_name AS who, eu.display_name AS engineer, (SELECT x.id FROM fm.van_attachments x WHERE x.van_event_id = e.id) AS photo_id
                FROM fm.van_events e JOIN fm.users u ON u.id = e.user_id LEFT JOIN fm.engineers en ON en.id = e.engineer_id LEFT JOIN fm.users eu ON eu.id = en.user_id
               WHERE e.van_id = $1 ORDER BY e.occurred_at DESC, e.seq DESC LIMIT 80`, [vanId]),
    db.query(`${OPEN_DEFECTS} AND d.van_id = $1 ORDER BY d.occurred_at DESC`, [vanId]),
    db.query(`SELECT a.starts_on::text AS starts_on, a.ends_on::text AS ends_on, a.use_policy, a.private_miles_per_year, u.display_name AS driver
                FROM fm.van_assignments a JOIN fm.engineers e ON e.id = a.engineer_id JOIN fm.users u ON u.id = e.user_id
               WHERE a.van_id = $1 ORDER BY a.starts_on DESC`, [vanId]),
  ]);
  const today = new Date();
  const odo = num(v.odometer_miles);
  const ageDays = Math.max(30, daysBetween(new Date(v.first_registered), today));
  return {
    van: {
      id: v.id, registration: v.registration, vin: v.vin, depot: v.depot, status: v.status, statusReason: v.status_reason, firstRegistered: v.first_registered as string,
      make: v.make, model: v.model, powertrain: v.powertrain, rangeMiles: num(v.range_miles), batteryKwh: num(v.battery_kwh), payloadKg: num(v.payload_kg), grossWeightKg: num(v.gross_weight_kg),
      serviceIntervalMiles: num(v.service_interval_miles), serviceIntervalMonths: num(v.service_interval_months),
      batch: { id: v.batch_id, code: v.batch_code, funding: v.funding, lessor: v.lessor },
      driver: v.driver, usePolicy: v.use_policy, privateMilesPerYear: num(v.private_miles_per_year), assignedSince: (v.assigned_since as string | null) ?? null,
      odometer: odo, odometerAt: v.odometer_at ? (v.odometer_at as Date).toISOString() : null, annualMiles: odo === null ? null : Math.round((odo * 365) / ageDays),
    },
    due: due.rows.map((d) => {
      return { kind: d.kind, label: DUE_LABEL[d.kind] ?? d.kind, dueOn: d.due_on as string, daysLeft: daysUntil(d.due_on), dueMiles: num(d.due_miles), milesLeft: d.due_miles !== null && odo !== null ? Number(d.due_miles) - odo : null };
    }),
    openDefects: defects.rows.map((d) => ({ eventId: d.id, at: (d.occurred_at as Date).toISOString(), ...d.payload, categoryLabel: DEFECT_CATEGORIES[d.payload.category]?.label ?? d.payload.category })),
    assignments: history.rows.map((a) => ({ driver: a.driver, startsOn: a.starts_on as string, endsOn: (a.ends_on as string | null) ?? null, usePolicy: a.use_policy, privateMilesPerYear: num(a.private_miles_per_year) })),
    ...(await vanServicing(db, vanId)),
    events: events.rows.map((e) => ({ id: e.id, seq: Number(e.seq), type: e.event_type, at: (e.occurred_at as Date).toISOString(), odometer: num(e.odometer_miles), hasLocation: e.has_location, device: e.device_id, who: e.who, engineer: e.engineer, payload: e.payload, hash: e.hash, prevHash: e.prev_hash, photoId: e.photo_id })),
  };
}

// ---------------------------------------------------------------- writes

export interface Fix { lat: number; lng: number; accuracy?: number; method: "gps" | "simulated" }
interface WriteInput { idempotencyKey: string; location?: Fix | null }

function keyOf(deviceId: string, input: WriteInput) {
  if (!input.idempotencyKey || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 120) throw new JourneyError("idempotencyKey is required", 400);
  return `${deviceId}:${input.idempotencyKey}`;
}

function validFix(f: Fix | null | undefined): Fix | null {
  if (!f) return null;
  if (!Number.isFinite(f.lat) || !Number.isFinite(f.lng) || f.lat < 49 || f.lat > 61 || f.lng < -8 || f.lng > 2) return null;
  return f;
}

const publicEvent = (e: Record<string, unknown>) => ({ id: e.id, seq: Number(e.seq), type: e.event_type, at: (e.occurred_at as Date).toISOString(), odometer: num(e.odometer_miles), hasLocation: e.latitude !== null, payload: e.payload, hash: e.hash });

/** The van's mileage now, as its dashboard tablet reads it from the telemetry: the last reading plus its usual daily miles. */
async function currentOdometer(c: pg.PoolClient, vanId: string): Promise<number> {
  const r = await c.query(
    `SELECT o.odometer_miles, o.occurred_at, v.first_registered
       FROM fm.vans v LEFT JOIN (${LATEST_ODO}) o ON o.van_id = v.id WHERE v.id = $1`, [vanId]);
  const row = r.rows[0];
  if (!row?.odometer_miles) return 12;
  const age = Math.max(30, daysBetween(new Date(row.first_registered), new Date()));
  const perDay = Number(row.odometer_miles) / age;
  const sinceDays = Math.max(0, (Date.now() - (row.occurred_at as Date).getTime()) / 86_400_000);
  // Overnight the van stays put: only working-day miles accrue since the last reading.
  return Number(row.odometer_miles) + Math.round(perDay * Math.max(0, sinceDays - 0.4));
}

async function insertEvent(c: pg.PoolClient, row: Record<string, unknown>) {
  const cols = Object.keys(row);
  const r = await c.query(`INSERT INTO fm.van_events (${cols.join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`, cols.map((k) => row[k]));
  return r.rows[0] as Record<string, unknown>;
}

/** The engineer pairs their phone with the van's dashboard tablet at the start of the day (once a day; repeats return the first). */
export async function pairVan(db: pg.Pool, actor: Actor, deviceId: string, input: WriteInput) {
  const key = keyOf(deviceId, input);
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const replay = await c.query("SELECT * FROM fm.van_events WHERE idempotency_key = $1", [key]);
    if (replay.rows[0]) { await c.query("COMMIT"); return { event: publicEvent(replay.rows[0]), replayed: true }; }
    const already = await c.query(
      `SELECT * FROM fm.van_events WHERE van_id = $1 AND engineer_id = $2 AND event_type = 'paired'
          AND (occurred_at AT TIME ZONE 'Europe/London')::date = (now() AT TIME ZONE 'Europe/London')::date ORDER BY occurred_at LIMIT 1`, [actor.vanId, actor.engineerId]);
    if (already.rows[0]) { await c.query("COMMIT"); return { event: publicEvent(already.rows[0]), replayed: true }; }
    const s = await settingsOf(c);
    const now = new Date();
    const inside = insideTrackingHours(now, s.trackingHours);
    const fix = inside ? validFix(input.location) : null;
    const odometer = await currentOdometer(c, actor.vanId);
    const e = await insertEvent(c, {
      van_id: actor.vanId, event_type: "paired", occurred_at: now, odometer_miles: odometer, engineer_id: actor.engineerId,
      latitude: fix?.lat.toFixed(6) ?? null, longitude: fix?.lng.toFixed(6) ?? null, location_accuracy_m: fix?.accuracy ?? null,
      user_id: actor.userId, device_id: deviceId, idempotency_key: key,
      payload: JSON.stringify({ via: "van tablet", ...(inside ? { location_method: fix?.method ?? "none" } : { location: `not recorded: outside tracking hours (${s.trackingHours.start} to ${s.trackingHours.end})` }) }),
    });
    await c.query("COMMIT");
    return { event: publicEvent(e), replayed: false };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

export interface DefectInput extends WriteInput { category: string; description: string; photo?: string | null }

/** A defect found on the walk-round check, with an optional photo, recorded against the engineer's van. */
export async function reportDefect(db: pg.Pool, actor: Actor, deviceId: string, input: DefectInput) {
  const key = keyOf(deviceId, input);
  const cat = DEFECT_CATEGORIES[input.category];
  if (!cat) throw new JourneyError("Choose what the defect is about", 400);
  const description = String(input.description ?? "").trim();
  if (description.length < 3 || description.length > 500) throw new JourneyError("Describe the defect in a few words (up to 500 characters)", 400);
  const photo = input.photo ? decodeImage(input.photo) : null;
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const replay = await c.query("SELECT * FROM fm.van_events WHERE idempotency_key = $1", [key]);
    if (replay.rows[0]) { await c.query("COMMIT"); return { event: publicEvent(replay.rows[0]), replayed: true }; }
    const s = await settingsOf(c);
    const now = new Date();
    const fix = insideTrackingHours(now, s.trackingHours) ? validFix(input.location) : null;
    const e = await insertEvent(c, {
      van_id: actor.vanId, event_type: "defect_reported", occurred_at: now, odometer_miles: await currentOdometer(c, actor.vanId), engineer_id: actor.engineerId,
      latitude: fix?.lat.toFixed(6) ?? null, longitude: fix?.lng.toFixed(6) ?? null, location_accuracy_m: fix?.accuracy ?? null,
      user_id: actor.userId, device_id: deviceId, idempotency_key: key,
      payload: JSON.stringify({ category: input.category, severity: cat.severity, description, source: "walk-round check" }),
    });
    if (photo) {
      await c.query(
        `INSERT INTO fm.van_attachments (id, van_id, van_event_id, kind, mime_type, size_bytes, sha256, content, user_id, device_id)
         VALUES ($1, $2, $3, 'defect_photo', $4, $5, $6, $7, $8, $9)`,
        [randomUUID(), actor.vanId, e.id, photo.mime, photo.bytes.length, photo.sha256, photo.bytes, actor.userId, deviceId]);
    }
    // F2: the defect is sorted by urgency and becomes a proposed work order for the fleet manager.
    const workOrder = await raiseWorkOrder(c, { vanId: actor.vanId, ruleCode: DEFECT_RULE[input.category] ?? "minor_repair", detail: description, sourceEventId: String(e.id) });
    await c.query("COMMIT");
    return { event: publicEvent(e), replayed: false, workOrder: workOrder?.reference ?? null, movedJobs: workOrder?.moved ?? [] };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** The fleet manager marks a defect fixed: a new defect_cleared event that points at the report. */
export async function clearDefect(db: pg.Pool, me: FleetManager, deviceId: string, vanId: string, defectId: string, input: WriteInput & { note?: string }) {
  const key = keyOf(deviceId, input);
  const note = String(input.note ?? "").trim().slice(0, 300) || "Fixed";
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const replay = await c.query("SELECT * FROM fm.van_events WHERE idempotency_key = $1", [key]);
    if (replay.rows[0]) { await c.query("COMMIT"); return { event: publicEvent(replay.rows[0]), replayed: true }; }
    const open = await c.query(`${OPEN_DEFECTS} AND d.id = $1 AND d.van_id = $2`, [defectId, vanId]);
    if (!open.rows[0]) throw new JourneyError("That defect is not open on this van", 409);
    const e = await insertEvent(c, {
      van_id: vanId, event_type: "defect_cleared", occurred_at: new Date(), odometer_miles: null, engineer_id: null,
      user_id: me.id, device_id: deviceId, idempotency_key: key, payload: JSON.stringify({ defect_event_id: defectId, work: note }),
    });
    await c.query("COMMIT");
    return { event: publicEvent(e), replayed: false };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** The engineer's van today: pairing state, due dates, open defects and the privacy settings that apply. */
export async function myVan(db: pg.Pool, actor: Actor) {
  const v = (await db.query(`SELECT b.* FROM (${VAN_BASE}) b WHERE b.id = $1`, [actor.vanId])).rows[0];
  if (!v) throw new JourneyError("No van assigned", 404);
  const s = await settingsOf(db);
  const [paired, due, defects, bookings] = await Promise.all([
    db.query(`SELECT * FROM fm.van_events WHERE van_id = $1 AND engineer_id = $2 AND event_type = 'paired'
                 AND (occurred_at AT TIME ZONE 'Europe/London')::date = (now() AT TIME ZONE 'Europe/London')::date ORDER BY occurred_at LIMIT 1`, [actor.vanId, actor.engineerId]),
    db.query("SELECT kind, due_on::text AS due_on, due_miles FROM fm.van_due_dates WHERE van_id = $1 ORDER BY due_on", [actor.vanId]),
    db.query(`${OPEN_DEFECTS} AND d.van_id = $1 ORDER BY d.occurred_at DESC`, [actor.vanId]),
    db.query(
      `SELECT w.*, v.registration, v.depot, v.status AS van_status, s.name AS supplier, j.reference AS job_reference, NULL AS driver
         FROM fm.fleet_work_orders w JOIN fm.vans v ON v.id = w.van_id LEFT JOIN fm.fleet_suppliers s ON s.id = w.supplier_id LEFT JOIN fm.jobs j ON j.id = w.job_id
        WHERE w.van_id = $1 AND w.status IN ('proposed','booked') ORDER BY coalesce(w.slot_start, w.due_by)`, [actor.vanId]),
  ]);
  const today = new Date();
  const odo = num(v.odometer_miles);
  return {
    status: { value: v.status as string, reason: (v.status_reason as string | null) ?? null },
    workOrders: bookings.rows.map(shapeWorkOrder),
    van: { id: v.id, registration: v.registration, model: `${v.make} ${v.model}`, powertrain: v.powertrain, rangeMiles: num(v.range_miles), depot: v.depot, odometer: odo },
    home: actor.home, // the engineer's own base: the fallback for a simulated location fix
    paired: paired.rows[0] ? publicEvent(paired.rows[0]) : null,
    due: due.rows.map((d) => {
      return { kind: d.kind, label: DUE_LABEL[d.kind] ?? d.kind, dueOn: d.due_on as string, daysLeft: daysUntil(d.due_on), milesLeft: d.due_miles !== null && odo !== null ? Number(d.due_miles) - odo : null };
    }),
    openDefects: defects.rows.map((d) => ({ eventId: d.id, at: (d.occurred_at as Date).toISOString(), ...d.payload, categoryLabel: DEFECT_CATEGORIES[d.payload.category]?.label ?? d.payload.category })),
    categories: Object.entries(DEFECT_CATEGORIES).map(([key, c]) => ({ key, ...c })),
    privacy: { trackingHours: s.trackingHours, insideNow: insideTrackingHours(today, s.trackingHours), usePolicy: v.use_policy, privateMilesPerYear: num(v.private_miles_per_year) },
  };
}

/** "What we record about me": everything in the van history tied to this engineer, newest first. */
export async function myRecord(db: pg.Pool, actor: Actor) {
  const s = await settingsOf(db);
  const v = (await db.query("SELECT use_policy, private_miles_per_year FROM fm.van_assignments WHERE engineer_id = $1 AND ends_on IS NULL", [actor.engineerId])).rows[0];
  const r = await db.query(
    `SELECT e.id, e.seq, e.event_type, e.occurred_at, e.odometer_miles, e.latitude IS NOT NULL AS has_location, e.location_accuracy_m, e.device_id, e.payload, v.registration
       FROM fm.van_events e JOIN fm.vans v ON v.id = e.van_id
      WHERE e.engineer_id = $1 ORDER BY e.occurred_at DESC, e.seq DESC LIMIT 40`, [actor.engineerId]);
  return {
    trackingHours: s.trackingHours,
    usePolicy: v?.use_policy ?? null,
    privateMilesPerYear: num(v?.private_miles_per_year),
    events: r.rows.map((e) => ({ id: e.id, seq: Number(e.seq), type: e.event_type, at: (e.occurred_at as Date).toISOString(), odometer: num(e.odometer_miles), hasLocation: e.has_location, accuracy: num(e.location_accuracy_m), device: e.device_id, registration: e.registration, payload: e.payload })),
  };
}

export async function vanPhoto(db: pg.Pool, id: string) {
  const r = await db.query("SELECT mime_type, sha256, content FROM fm.van_attachments WHERE id = $1", [id]);
  return r.rows[0] as { mime_type: string; sha256: string; content: Buffer } | undefined;
}
