// Fleet F2: from a van's tablet reading (or a walk-round defect) to a booked, costed repair that fits around the
// engineer's day.
//
//  1. Signal: a reading crosses a limit (tyres), or a defect or fault code is reported.
//  2. Sort by urgency (fleet_fault_rules): safety-critical takes the van off the road and moves its remaining jobs
//     today to the nearest engineer with the skills (recorded in each job's history); urgent = within 48 hours;
//     routine = within 30 days, with the next planned visit.
//  3. Combine: a service or MOT due within 30 days joins the same visit.
//  4. Book around the engineer's day: a mobile fitter at the site of one of the engineer's jobs, at home overnight,
//     where the van is (off the road), or a garage slot. Each option's cost includes the engineer's lost hours; the
//     cheapest one that meets the deadline is suggested. The fleet manager approves.
//  5. Close: the cost is posted to the van's company ledger (net, VAT reclaimable, owed to the supplier).
//
// Van history (van_events) and job history (job_events) are append-only: this code only INSERTs into them.

import { ACCOUNT, COST_CENTRE, post, supplierCode } from "../ledger/post.js";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { EUR_FACTOR, ON_SITE_MARGIN_MINUTES, ruleOf, TYRE_CRITICAL, TYRE_LABEL, TYRE_LOW, TYRE_SPEC, type FaultRule } from "./rules.js";

type Db = pg.Pool | pg.PoolClient;
const HOUR = 3_600_000;
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const r2 = (n: number) => Math.round(n * 100) / 100;
const PLATFORM_DEVICE = "fleet-rules";

export interface Actor { id: string; device: string }

export interface BookingOption {
  option: "on_site" | "home_overnight" | "at_van" | "garage";
  label: string; supplierId: string; supplierName: string; slotStart: string; slotEnd: string;
  placeLabel: string; lat: number; lng: number; jobId: string | null; jobReference: string | null;
  estCost: number; lostHours: number; lostCost: number; total: number; feasible: boolean; suggested: boolean; why: string;
}

/** London clock time at a given instant, e.g. "14:30". */
const hm = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
const londonDate = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
/** The instant of a London wall-clock time on the day of `d` plus `days`. */
function londonAt(d: Date, days: number, hour: number, minute = 0): Date {
  const iso = londonDate(new Date(d.getTime() + days * 86_400_000));
  const guess = new Date(`${iso}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`);
  const offset = Number(guess.toLocaleString("en-GB", { timeZone: "Europe/London", hour: "2-digit", hour12: false })) - guess.getUTCHours();
  return new Date(guess.getTime() - ((offset + 24) % 24) * HOUR);
}
const isWeekend = (d: Date) => ["Sat", "Sun"].includes(d.toLocaleDateString("en-GB", { weekday: "short", timeZone: "Europe/London" }));
function nextWorkingMorning(from: Date, hour = 8): Date {
  let d = londonAt(from, 1, hour);
  while (isWeekend(d)) d = new Date(d.getTime() + 86_400_000);
  return d;
}
const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const R = 6371, dLat = ((b.lat - a.lat) * Math.PI) / 180, dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
};

interface VanCtx {
  id: string; registration: string; depot: string; status: string; entityId: string; currency: string; powertrain: string | null;
  engineerId: string | null; driver: string | null; driverUserId: string | null; home: { lat: number; lng: number } | null;
}

async function vanCtx(db: Db, vanId: string): Promise<VanCtx> {
  const r = (await db.query(
    `SELECT v.id, v.registration, v.depot, v.status, b.entity_id, le.currency, m.powertrain,
            a.engineer_id, u.display_name AS driver, u.id AS driver_user_id, e.home_latitude, e.home_longitude
       FROM fm.vans v JOIN fm.fleet_batches b ON b.id = v.batch_id JOIN fm.legal_entities le ON le.id = b.entity_id
       LEFT JOIN fm.vehicle_models m ON m.id = v.model_id
       LEFT JOIN fm.van_assignments a ON a.van_id = v.id AND a.ends_on IS NULL
       LEFT JOIN fm.engineers e ON e.id = a.engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
      WHERE v.id = $1`, [vanId])).rows[0];
  if (!r) throw new JourneyError("Van not found", 404);
  return {
    id: r.id, registration: r.registration, depot: r.depot, status: r.status, entityId: r.entity_id, currency: r.currency, powertrain: r.powertrain,
    engineerId: r.engineer_id, driver: r.driver, driverUserId: r.driver_user_id,
    home: r.home_latitude === null ? null : { lat: Number(r.home_latitude), lng: Number(r.home_longitude) },
  };
}

async function engineerRate(db: Db, currency: string): Promise<number> {
  const v = (await db.query("SELECT value #>> '{}' AS v FROM fm.settings WHERE key = 'engineer_cost_rate_gbp_per_hour'")).rows[0]?.v;
  return Number(v ?? 38) * (currency === "EUR" ? EUR_FACTOR : 1);
}

interface Supplier { id: string; name: string; kind: string; lat: number; lng: number; radius: number; callout: number; hourly: number; depot: string }
async function suppliers(db: Db, entityId: string, kind: string): Promise<Supplier[]> {
  const r = await db.query("SELECT id, name, kind, latitude, longitude, radius_km, callout, hourly, depot FROM fm.fleet_suppliers WHERE entity_id = $1 AND kind = $2", [entityId, kind]);
  return r.rows.map((s) => ({ id: s.id, name: s.name, kind: s.kind, lat: Number(s.latitude), lng: Number(s.longitude), radius: s.radius_km, callout: Number(s.callout), hourly: Number(s.hourly), depot: s.depot }));
}
const nearest = (list: Supplier[], at: { lat: number; lng: number }, withinRadius: boolean) =>
  list.map((s) => ({ s, d: km(s, at) })).filter((x) => !withinRadius || x.d <= x.s.radius).sort((a, b) => a.d - b.d)[0]?.s ?? null;

/**
 * The ways this repair could be done, each with its cost (supplier plus the engineer's lost hours), and the
 * cheapest one that meets the deadline marked as suggested.
 */
export async function bookingOptions(db: Db, van: VanCtx, rule: FaultRule, dueBy: Date, now = new Date(), extraMinutes = 0): Promise<BookingOption[]> {
  const currency = van.currency;
  const f = currency === "EUR" ? EUR_FACTOR : 1;
  const minutes = rule.estMinutes + extraMinutes;
  const hours = minutes / 60;
  const parts = r2(rule.estPartsGbp * f);
  const rate = await engineerRate(db, currency);
  const out: BookingOption[] = [];
  const mobileKind = rule.supplierKind === "garage" ? null : rule.supplierKind;
  const offRoad = rule.urgency === "safety";
  const add = (o: Omit<BookingOption, "feasible" | "suggested" | "total" | "lostCost">) => {
    const lostCost = r2(o.lostHours * rate);
    out.push({ ...o, lostCost, total: r2(o.estCost + lostCost), feasible: new Date(o.slotStart) <= dueBy, suggested: false });
  };

  if (mobileKind) {
    const mobiles = await suppliers(db, van.entityId, mobileKind);
    if (offRoad) {
      // The van must not be driven: the fitter comes to it, as soon as one can.
      const at = van.home ?? mobiles[0] ?? { lat: 53.8, lng: -1.55 };
      const s = nearest(mobiles, at, false);
      if (s) {
        const start = new Date(Math.ceil((now.getTime() + 90 * 60_000) / (30 * 60_000)) * 30 * 60_000);
        add({ option: "at_van", label: "Mobile fitter to where the van is", supplierId: s.id, supplierName: s.name, slotStart: start.toISOString(), slotEnd: new Date(start.getTime() + minutes * 60_000).toISOString(),
          placeLabel: "Where the van is parked", lat: at.lat, lng: at.lng, jobId: null, jobReference: null, estCost: r2(s.callout * 1.5 + s.hourly * hours + parts), lostHours: 0, why: "Emergency call-out rate" });
      }
    } else if (van.engineerId) {
      // At the site of one of the engineer's jobs long enough for the work, starting at least 45 minutes from now.
      const jobs = (await db.query(
        `SELECT j.id, j.reference, j.scheduled_start, j.scheduled_end, s.name AS site, ap.latitude, ap.longitude
           FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.access_points ap ON ap.site_id = s.id AND ap.is_primary
          WHERE j.scheduled_engineer_id = $1 AND j.status NOT IN ('completed','cancelled')
            AND j.scheduled_start >= $2 AND j.scheduled_start <= $3
            AND NOT EXISTS (SELECT 1 FROM fm.job_events e WHERE e.job_id = j.id AND e.event_type = 'work_end')
          ORDER BY j.scheduled_start LIMIT 10`,
        [van.engineerId, new Date(now.getTime() + 45 * 60_000), dueBy])).rows;
      for (const j of jobs) {
        const length = (new Date(j.scheduled_end).getTime() - new Date(j.scheduled_start).getTime()) / 60_000;
        if (length < minutes + ON_SITE_MARGIN_MINUTES) continue;
        const site = { lat: Number(j.latitude), lng: Number(j.longitude) };
        const s = nearest(mobiles, site, true);
        if (!s) continue;
        const start = new Date(new Date(j.scheduled_start).getTime() + ON_SITE_MARGIN_MINUTES * 60_000);
        add({ option: "on_site", label: `Mobile fitter at ${j.site} while the engineer works there`, supplierId: s.id, supplierName: s.name,
          slotStart: start.toISOString(), slotEnd: new Date(start.getTime() + minutes * 60_000).toISOString(), placeLabel: j.site, lat: site.lat, lng: site.lng,
          jobId: j.id, jobReference: j.reference, estCost: r2(s.callout + s.hourly * hours + parts), lostHours: 0, why: `During job ${j.reference}, ${hm(new Date(j.scheduled_start))}` });
        break;
      }
      // At home after work.
      if (van.home) {
        const s = nearest(mobiles, van.home, true);
        if (s) {
          let start = londonAt(now, 0, 19, 30);
          if (start.getTime() < now.getTime() + 60 * 60_000) start = londonAt(now, 1, 19, 30);
          add({ option: "home_overnight", label: "Mobile fitter at the engineer's home this evening", supplierId: s.id, supplierName: s.name,
            slotStart: start.toISOString(), slotEnd: new Date(start.getTime() + minutes * 60_000).toISOString(), placeLabel: "At the engineer's home", lat: van.home.lat, lng: van.home.lng,
            jobId: null, jobReference: null, estCost: r2(s.callout * 1.35 + s.hourly * 1.25 * hours + parts), lostHours: 0, why: "Evening rate, no working time lost" });
        }
      }
    }
  }
  // A garage slot: this morning or afternoon if there is time, else the next working morning. The engineer loses the
  // time there and back.
  const garages = await suppliers(db, van.entityId, "garage");
  const g = garages.find((x) => x.depot === van.depot) ?? nearest(garages, van.home ?? garages[0] ?? { lat: 53.8, lng: -1.55 }, false);
  if (g) {
    const soon = new Date(Math.ceil((now.getTime() + 90 * 60_000) / (30 * 60_000)) * 30 * 60_000);
    const start = !isWeekend(soon) && Number(hm(soon).slice(0, 2)) < 14 ? soon : nextWorkingMorning(now);
    const lost = offRoad ? 0 : r2(hours + 1);
    add({ option: "garage", label: `Garage slot at ${g.name}`, supplierId: g.id, supplierName: g.name, slotStart: start.toISOString(), slotEnd: new Date(start.getTime() + minutes * 60_000).toISOString(),
      placeLabel: g.name, lat: g.lat, lng: g.lng, jobId: null, jobReference: null, estCost: r2(g.hourly * hours + parts + (offRoad ? r2(140 * f) : 0)), lostHours: lost,
      why: offRoad ? "Includes recovery of the van" : `${lost} h of the engineer's time there and back` });
  }
  const feasible = out.filter((o) => o.feasible).sort((a, b) => a.total - b.total || a.slotStart.localeCompare(b.slotStart));
  const pick = feasible[0] ?? [...out].sort((a, b) => a.slotStart.localeCompare(b.slotStart))[0];
  if (pick) pick.suggested = true;
  return out;
}

async function vanEvent(c: pg.PoolClient, row: Record<string, unknown>) {
  const cols = Object.keys(row);
  const r = await c.query(`INSERT INTO fm.van_events (${cols.join(",")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`, cols.map((k) => row[k]));
  return r.rows[0] as Record<string, unknown>;
}

async function platformUser(c: Db): Promise<string> {
  return (await c.query("SELECT id FROM fm.users WHERE email = 'northgate.platform@northgatefm.example'")).rows[0].id as string;
}

async function nextReference(c: pg.PoolClient): Promise<string> {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('fm.work_order_reference'))");
  const r = await c.query("SELECT coalesce(max(substr(reference, 4)::int), 0) + 1 AS n FROM fm.fleet_work_orders");
  return `WO-${String(r.rows[0].n).padStart(6, "0")}`;
}

/**
 * Safety-critical: the van comes off the road, and the driver's remaining jobs today move to the nearest engineer
 * of the same company with the skills. Each move is a "reassigned" event in that job's history.
 */
async function takeOffRoad(c: pg.PoolClient, van: VanCtx, reason: string, userId: string, workOrder: string) {
  await c.query("UPDATE fm.vans SET status = 'off_road', status_reason = $2, updated_at = now(), updated_by = $3, updated_device = $4 WHERE id = $1", [van.id, reason, userId, PLATFORM_DEVICE]);
  await vanEvent(c, { van_id: van.id, event_type: "status_changed", occurred_at: new Date(), user_id: userId, device_id: PLATFORM_DEVICE, idempotency_key: `${PLATFORM_DEVICE}:${randomUUID()}`, payload: JSON.stringify({ from: van.status, to: "off_road", reason, work_order: workOrder }) });
  if (!van.engineerId) return [];
  const jobs = (await c.query(
    `SELECT j.id, j.reference, s.name AS site, ap.latitude, ap.longitude, a.asset_type
       FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.access_points ap ON ap.site_id = s.id AND ap.is_primary JOIN fm.assets a ON a.id = j.asset_id
      WHERE j.scheduled_engineer_id = $1 AND j.status NOT IN ('completed','cancelled')
        AND (j.scheduled_start AT TIME ZONE 'Europe/London')::date = (now() AT TIME ZONE 'Europe/London')::date
        AND NOT EXISTS (SELECT 1 FROM fm.job_events e WHERE e.job_id = j.id AND e.event_type = 'travel_start')
      ORDER BY j.scheduled_start`, [van.engineerId])).rows;
  const SKILL: Record<string, string> = { boiler: "gas", water_heater: "water_hygiene", chiller: "refrigeration", pump: "hvac", ahu: "hvac", heat_exchanger: "hvac", pressurisation_unit: "hvac" };
  const moved: { job: string; to: string }[] = [];
  for (const j of jobs) {
    const skill = SKILL[j.asset_type] ?? "hvac";
    const to = (await c.query(
      `SELECT e.id, u.display_name FROM fm.engineers e JOIN fm.users u ON u.id = e.user_id JOIN fm.vans v ON v.id = e.van_id
        WHERE e.id <> $1 AND u.entity_id = (SELECT entity_id FROM fm.users WHERE id = $2) AND v.status = 'in_use' AND $3 = ANY(e.skills)
        ORDER BY (e.home_latitude - $4) ^ 2 + ((e.home_longitude - $5) * 0.6) ^ 2 LIMIT 1`,
      [van.engineerId, van.driverUserId, skill, j.latitude, j.longitude])).rows[0];
    if (!to) continue;
    await c.query("UPDATE fm.jobs SET scheduled_engineer_id = $2, updated_at = now(), updated_by = $3, updated_device = $4 WHERE id = $1", [j.id, to.id, userId, PLATFORM_DEVICE]);
    await c.query(
      `INSERT INTO fm.job_events (job_id, event_type, occurred_at, user_id, device_id, idempotency_key, payload)
       VALUES ($1, 'reassigned', now(), $2, $3, $4, $5)`,
      [j.id, userId, PLATFORM_DEVICE, `${PLATFORM_DEVICE}:${randomUUID()}`, JSON.stringify({ reason: `Van ${van.registration} off the road: ${reason}`, from_engineer_id: van.engineerId, to_engineer_id: to.id, to_engineer: to.display_name, work_order: workOrder })]);
    moved.push({ job: j.reference, to: to.display_name });
  }
  if (moved.length) {
    await vanEvent(c, { van_id: van.id, event_type: "jobs_reassigned", occurred_at: new Date(), engineer_id: van.engineerId, user_id: userId, device_id: PLATFORM_DEVICE, idempotency_key: `${PLATFORM_DEVICE}:${randomUUID()}`, payload: JSON.stringify({ moved, work_order: workOrder }) });
  }
  return moved;
}

export interface RaiseInput { vanId: string; ruleCode: string; detail: string; sourceEventId?: string | null; reading?: { metric: string; value: number } | null }

/**
 * A fault becomes a proposed work order (or joins one already open on the van for the same rule). Safety-critical
 * faults take the van off the road at once. Returns the work order id, or null if one was already open.
 */
export async function raiseWorkOrder(c: pg.PoolClient, input: RaiseInput): Promise<{ id: string; reference: string; moved: { job: string; to: string }[] } | null> {
  const rule = ruleOf(input.ruleCode);
  if (!rule) throw new JourneyError(`Unknown fault rule ${input.ruleCode}`, 400);
  const open = await c.query("SELECT id FROM fm.fleet_work_orders WHERE van_id = $1 AND rule_code = $2 AND status IN ('proposed','booked')", [input.vanId, rule.code]);
  if (open.rowCount) return null;
  const van = await vanCtx(c, input.vanId);
  const platform = await platformUser(c);
  const now = new Date();
  const dueBy = new Date(now.getTime() + (rule.urgency === "safety" ? 4 : rule.urgency === "urgent" ? 48 : 30 * 24) * HOUR);
  // Combine: a service or MOT due within 30 days joins the visit (garage work only: a roadside fitter can't do them).
  const items: { code: string; label: string; detail?: string }[] = [{ code: rule.code, label: rule.label, detail: input.detail }];
  let extra = 0;
  if (rule.supplierKind === "garage" || rule.urgency === "routine") {
    const due = (await c.query("SELECT kind, due_on::text AS due_on FROM fm.van_due_dates WHERE van_id = $1 AND kind IN ('service','mot') AND due_on <= current_date + 30 AND due_on >= current_date - 30", [van.id])).rows;
    for (const d of due) {
      const r = ruleOf(d.kind === "service" ? "service_due" : "mot_due");
      if (r && r.code !== rule.code) { items.push({ code: r.code, label: `${r.label} (due ${d.due_on})` }); extra += r.estMinutes; }
    }
  }
  const options = await bookingOptions(c, van, rule, dueBy, now, extra);
  const suggested = options.find((o) => o.suggested);
  const reference = await nextReference(c);
  const source = input.sourceEventId ?? (await vanEvent(c, {
    van_id: van.id, event_type: "fault_detected", occurred_at: now, engineer_id: van.engineerId, user_id: platform, device_id: `van-tablet-${van.registration.replace(/ /g, "").toLowerCase()}`,
    idempotency_key: `${PLATFORM_DEVICE}:${randomUUID()}`, payload: JSON.stringify({ rule: rule.code, urgency: rule.urgency, detail: input.detail, ...(input.reading ? { metric: input.reading.metric, value: input.reading.value } : {}) }),
  })).id;
  const id = randomUUID();
  await c.query(
    `INSERT INTO fm.fleet_work_orders (id, reference, van_id, entity_id, currency, rule_code, urgency, status, title, items, options, source_event_id, due_by, est_cost, lost_hours, created_by, created_device)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'proposed', $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [id, reference, van.id, van.entityId, van.currency, rule.code, rule.urgency, `${rule.label}: ${input.detail}`, JSON.stringify(items), JSON.stringify(options), source, dueBy,
      suggested?.estCost ?? null, suggested?.lostHours ?? null, platform, PLATFORM_DEVICE]);
  await vanEvent(c, { van_id: van.id, event_type: "work_order_raised", occurred_at: now, user_id: platform, device_id: PLATFORM_DEVICE, idempotency_key: `${PLATFORM_DEVICE}:${randomUUID()}`,
    payload: JSON.stringify({ work_order: reference, rule: rule.code, urgency: rule.urgency, suggested: suggested?.option ?? null }) });
  const moved = rule.urgency === "safety" && van.status !== "off_road" ? await takeOffRoad(c, van, `${rule.label}: ${input.detail}`, platform, reference) : [];
  return { id, reference, moved };
}

/** Checks a van's latest tyre readings against the limits and raises a work order for the worst tyre, if any. */
export async function checkReadings(c: pg.PoolClient, vanId: string) {
  const latest = (await c.query(
    `SELECT DISTINCT ON (metric) metric, value FROM fm.van_readings WHERE van_id = $1 AND metric LIKE 'tyre_%' ORDER BY metric, recorded_at DESC`, [vanId])).rows;
  let worst: { metric: string; value: number; share: number } | null = null;
  for (const r of latest) {
    const share = Number(r.value) / (TYRE_SPEC[r.metric] ?? 55);
    if (share < TYRE_LOW && (!worst || share < worst.share)) worst = { metric: r.metric, value: Number(r.value), share };
  }
  if (!worst) return null;
  const code = worst.share < TYRE_CRITICAL ? "tyre_pressure_critical" : "tyre_pressure_low";
  const spec = TYRE_SPEC[worst.metric] ?? 55;
  return raiseWorkOrder(c, { vanId, ruleCode: code, detail: `${TYRE_LABEL[worst.metric]} tyre at ${Math.round(worst.value)} psi (should be ${spec})`, reading: { metric: worst.metric, value: worst.value } });
}

async function tx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

export const raise = (pool: pg.Pool, input: RaiseInput) => tx(pool, (c) => raiseWorkOrder(c, input));
export const checkVan = (pool: pg.Pool, vanId: string) => tx(pool, (c) => checkReadings(c, vanId));

/** The fleet manager books one of the options (the suggested one unless another is chosen). */
export async function bookWorkOrder(pool: pg.Pool, me: Actor, id: string, option?: string) {
  return tx(pool, async (c) => {
    const w = (await c.query("SELECT * FROM fm.fleet_work_orders WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!w) throw new JourneyError("Work order not found", 404);
    if (w.status !== "proposed") throw new JourneyError(`${w.reference} is already ${w.status}`, 409);
    const opts = w.options as BookingOption[];
    const o = option ? opts.find((x) => x.option === option) : opts.find((x) => x.suggested);
    if (!o) throw new JourneyError("Choose one of the options", 400);
    await c.query(
      `UPDATE fm.fleet_work_orders SET status = 'booked', chosen_option = $2, supplier_id = $3, slot_start = $4, slot_end = $5, place_label = $6, place_latitude = $7, place_longitude = $8,
              job_id = $9, est_cost = $10, lost_hours = $11, booked_at = now(), booked_by = $12, updated_at = now(), updated_device = $13 WHERE id = $1`,
      [id, o.option, o.supplierId, o.slotStart, o.slotEnd, o.placeLabel, o.lat.toFixed(6), o.lng.toFixed(6), o.jobId, o.estCost, o.lostHours, me.id, me.device]);
    await vanEvent(c, { van_id: w.van_id, event_type: "work_order_booked", occurred_at: new Date(), user_id: me.id, device_id: me.device, idempotency_key: `${me.device}:${randomUUID()}`,
      payload: JSON.stringify({ work_order: w.reference, option: o.option, supplier: o.supplierName, place: o.placeLabel, slot_start: o.slotStart, job: o.jobReference }) });
    return { reference: w.reference as string, option: o.option, place: o.placeLabel, slotStart: o.slotStart };
  });
}

/**
 * The work is done (the supplier's job sheet, entered by the fleet manager in the demo). Posts the cost to the van's
 * company ledger, clears the fault, and puts an off-the-road van back in use.
 */
export async function completeWorkOrder(pool: pg.Pool, me: Actor, id: string, actualCost?: number) {
  return tx(pool, async (c) => {
    const w = (await c.query("SELECT w.*, v.status AS van_status, v.registration, fm.depot_location(v.depot) AS location, sv.code AS van_code, fs.organisation_id AS supplier_org FROM fm.fleet_work_orders w JOIN fm.vans v ON v.id = w.van_id LEFT JOIN fm.seg6_values sv ON sv.van_id = v.id LEFT JOIN fm.fleet_suppliers fs ON fs.id = w.supplier_id WHERE w.id = $1 FOR UPDATE OF w", [id])).rows[0];
    if (!w) throw new JourneyError("Work order not found", 404);
    if (w.status !== "booked") throw new JourneyError(`${w.reference} is ${w.status}: only a booked work order can be completed`, 409);
    const cost = actualCost !== undefined && Number.isFinite(actualCost) && actualCost >= 0 ? r2(actualCost) : Number(w.est_cost);
    const vat = r2(cost * Number((await c.query("SELECT vat_rate FROM fm.legal_entities WHERE id = $1", [w.entity_id])).rows[0].vat_rate));
    await c.query("UPDATE fm.fleet_work_orders SET status = 'done', actual_cost = $2, completed_at = now(), completed_by = $3, updated_at = now(), updated_device = $4 WHERE id = $1", [id, cost, me.id, me.device]);
    const supplier = await supplierCode(c, { organisationId: w.supplier_org as string | null });
    if (!supplier) throw new JourneyError("This supplier is not linked to an organisation in the registry", 409);
    await post(c, {
      type: "FLT", reason: `${w.reference} ${w.title}, van ${w.registration}`, userId: me.id, deviceId: me.device, entityId: w.entity_id as string,
      lines: [
        { account: ACCOUNT.vehicleMaintenance, debit: cost, costCentre: COST_CENTRE.fleet, location: w.location as string, subAnalysis: w.van_code as string },
        { account: ACCOUNT.vatInput, debit: vat },
        { account: ACCOUNT.creditors, credit: r2(cost + vat), subAnalysis: supplier },
      ],
    });
    await vanEvent(c, { van_id: w.van_id, event_type: "work_completed", occurred_at: new Date(), user_id: me.id, device_id: me.device, idempotency_key: `${me.device}:${randomUUID()}`,
      payload: JSON.stringify({ work_order: w.reference, cost, currency: w.currency }) });
    if (w.source_event_id) {
      const src = (await c.query("SELECT event_type FROM fm.van_events WHERE id = $1", [w.source_event_id])).rows[0];
      await vanEvent(c, { van_id: w.van_id, event_type: src?.event_type === "defect_reported" ? "defect_cleared" : "fault_cleared", occurred_at: new Date(), user_id: me.id, device_id: me.device,
        idempotency_key: `${me.device}:${randomUUID()}`, payload: JSON.stringify(src?.event_type === "defect_reported" ? { defect_event_id: w.source_event_id, work: `${w.reference} completed` } : { fault_event_id: w.source_event_id, work_order: w.reference }) });
    }
    if (w.van_status === "off_road" && !(await c.query("SELECT 1 FROM fm.fleet_work_orders WHERE van_id = $1 AND urgency = 'safety' AND status IN ('proposed','booked')", [w.van_id])).rowCount) {
      await c.query("UPDATE fm.vans SET status = 'in_use', status_reason = NULL, updated_at = now(), updated_by = $2, updated_device = $3 WHERE id = $1", [w.van_id, me.id, me.device]);
      await vanEvent(c, { van_id: w.van_id, event_type: "status_changed", occurred_at: new Date(), user_id: me.id, device_id: me.device, idempotency_key: `${me.device}:${randomUUID()}`,
        payload: JSON.stringify({ from: "off_road", to: "in_use", reason: `${w.reference} completed` }) });
    }
    return { reference: w.reference as string, cost, vat, currency: w.currency as string };
  });
}

/** Open work orders for the fleet manager: to approve (proposed) and booked. */
export async function openWorkOrders(db: Db) {
  const r = await db.query(
    `SELECT w.id, w.reference, w.status, w.urgency, w.title, w.items, w.options, w.due_by, w.chosen_option, w.slot_start, w.slot_end, w.place_label,
            w.est_cost, w.lost_hours, w.currency, w.created_at, v.id AS van_id, v.registration, v.depot, v.status AS van_status, s.name AS supplier, j.reference AS job_reference,
            u.display_name AS driver
       FROM fm.fleet_work_orders w JOIN fm.vans v ON v.id = w.van_id
       LEFT JOIN fm.fleet_suppliers s ON s.id = w.supplier_id LEFT JOIN fm.jobs j ON j.id = w.job_id
       LEFT JOIN fm.van_assignments a ON a.van_id = v.id AND a.ends_on IS NULL LEFT JOIN fm.engineers e ON e.id = a.engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
      WHERE w.status IN ('proposed','booked')
      ORDER BY CASE w.status WHEN 'proposed' THEN 0 ELSE 1 END, CASE w.urgency WHEN 'safety' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END, coalesce(w.slot_start, w.due_by)`);
  return r.rows.map(shapeWorkOrder);
}

export const shapeWorkOrder = (w: Record<string, unknown>) => ({
  id: w.id as string, reference: w.reference as string, status: w.status as string, urgency: w.urgency as string, title: w.title as string,
  items: w.items as { code: string; label: string; detail?: string }[], options: (w.options as BookingOption[]) ?? [], dueBy: (w.due_by as Date).toISOString(),
  chosenOption: (w.chosen_option as string | null) ?? null, slotStart: w.slot_start ? (w.slot_start as Date).toISOString() : null, slotEnd: w.slot_end ? (w.slot_end as Date).toISOString() : null,
  placeLabel: (w.place_label as string | null) ?? null, estCost: num(w.est_cost), lostHours: num(w.lost_hours), actualCost: num(w.actual_cost), currency: w.currency as string,
  createdAt: (w.created_at as Date).toISOString(), vanId: w.van_id as string, registration: w.registration as string, depot: (w.depot as string) ?? null, vanStatus: (w.van_status as string) ?? null,
  supplier: (w.supplier as string | null) ?? null, jobReference: (w.job_reference as string | null) ?? null, driver: (w.driver as string | null) ?? null,
  completedAt: w.completed_at ? (w.completed_at as Date).toISOString() : null,
});

/** A van's latest readings from its tablet, and its work orders. */
export async function vanServicing(db: Db, vanId: string) {
  const [readings, orders] = await Promise.all([
    db.query(`SELECT DISTINCT ON (metric) metric, value, recorded_at FROM fm.van_readings WHERE van_id = $1 ORDER BY metric, recorded_at DESC`, [vanId]),
    db.query(
      `SELECT w.*, v.registration, v.depot, v.status AS van_status, s.name AS supplier, j.reference AS job_reference, u.display_name AS driver
         FROM fm.fleet_work_orders w JOIN fm.vans v ON v.id = w.van_id LEFT JOIN fm.fleet_suppliers s ON s.id = w.supplier_id LEFT JOIN fm.jobs j ON j.id = w.job_id
         LEFT JOIN fm.van_assignments a ON a.van_id = v.id AND a.ends_on IS NULL LEFT JOIN fm.engineers e ON e.id = a.engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
        WHERE w.van_id = $1 ORDER BY CASE WHEN w.status IN ('proposed','booked') THEN 0 ELSE 1 END, coalesce(w.completed_at, w.created_at) DESC LIMIT 25`, [vanId]),
  ]);
  return {
    readings: readings.rows.map((r) => ({ metric: r.metric as string, value: Number(r.value), at: (r.recorded_at as Date).toISOString(), spec: TYRE_SPEC[r.metric as string] ?? null, label: TYRE_LABEL[r.metric as string] ?? null })),
    workOrders: orders.rows.map(shapeWorkOrder),
  };
}
