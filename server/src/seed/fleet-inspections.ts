// Fleet F3b seed step (module "fleet_inspections"): an inspection lane at each depot (made up), a year of monthly
// drive-through inspections for every van, handover photos for vans that changed hands in the last year (and the
// demo engineers' current vans), and 90 days of driving-style scores. Planted cases:
//  * four vans with damage the scanner found that was never reported, and one overloaded van (alerts);
//  * vans with an open bodywork, mirror or windscreen defect show that damage at their next inspection, already
//    reported (no alert);
//  * four engineers whose driving has dropped over the last two weeks, one already talked through.
// Sam Patel's monthly inspection is due today. Own random stream; it only adds rows.

import { createHash } from "node:crypto";
import { scannerImage, vanViewPhoto } from "../demo/images.js";
import { EUR_FACTOR } from "../fleet/rules.js";
import { ENTITY } from "./ireland.js";
import { DEPOTS } from "./fleet.js";
import { coord, dayFromIso, isoFromDay, jitter, londonInstant, money, must, Rng, type Day } from "./util.js";
import type { Row, SeedContext } from "./model.js";

const WORDS = ["lantern", "harbour", "quartz", "meadow", "copper", "willow", "thistle", "beacon", "pebble", "orbit", "falcon", "summit", "cinder", "ripple"];
const VIEWS = ["front", "rear", "nearside", "offside", "load_area", "dashboard"];
const KINDS: Record<string, string> = { nearside: "scrape", offside: "dent", rear: "dent", front: "chip", roof: "dent" };

export function seedFleetInspections(ctx: SeedContext) {
  const { t, today, now } = ctx;
  const rng = new Rng(ctx.seed ^ 0xf3b0);
  const platform = must(t.users.find((u) => u.email === "northgate.platform@northgatefm.example"), "platform user");
  const fm = must(t.users.find((u) => u.role === "fleet_manager"), "fleet manager");
  const batchEntity = new Map(t.fleet_batches.map((b) => [String(b.id), String(b.entity_id)]));
  const modelOf = new Map(t.vehicle_models.map((m) => [String(m.id), m]));
  const engById = new Map(t.engineers.map((e) => [String(e.id), e]));
  const demoVans = new Set(t.van_stock.map((s) => String(s.van_id)));
  const sam = ctx.engineers.find((e) => e.def.key === "sam");
  const assignments = t.van_assignments.map((a) => ({ id: String(a.id), van: String(a.van_id), eng: String(a.engineer_id), from: dayFromIso(String(a.starts_on)), to: a.ends_on ? dayFromIso(String(a.ends_on)) : Infinity }));
  const driverOn = (van: string, day: Day) => assignments.find((a) => a.van === van && a.from <= day && day <= a.to);
  const latestOdo = new Map<string, number>();
  for (const r of t.van_readings) if (r.metric === "odometer_miles") latestOdo.set(String(r.van_id), Number(r.value));
  const odoOn = (v: Row, day: Day) => {
    const first = dayFromIso(String(v.first_registered));
    const last = latestOdo.get(String(v.id)) ?? 0;
    return Math.max(10, Math.round((last * (day - first)) / Math.max(30, today - 1 - first)));
  };

  const events: Row[] = [];
  const event = (van: string, type: string, at: Date, engineerId: string | null, payload: Record<string, unknown>, extra: Partial<Row> = {}): Row => {
    const row: Row = { id: rng.uuid(), van_id: van, event_type: type, occurred_at: at, odometer_miles: null, engineer_id: engineerId, latitude: null, longitude: null, location_accuracy_m: null,
      user_id: platform.id, device_id: "inspection-lane", idempotency_key: `inspection-lane:${rng.uuid()}`, payload: JSON.stringify(payload), corrects_event_id: null, ...extra };
    events.push(row);
    return row;
  };
  const photo = (van: string, view: string, content: Buffer, at: Date, link: { handover_id?: string; inspection_id?: string }, user: string, device: string) => {
    t.van_photos.push({ id: rng.uuid(), van_id: van, handover_id: link.handover_id ?? null, inspection_id: link.inspection_id ?? null, view, mime_type: "image/png", size_bytes: content.length,
      sha256: createHash("sha256").update(content).digest("hex"), content, user_id: user, device_id: device, created_at: at });
  };

  // ------------------------------------------------------------ an inspection lane at each depot
  const lanes = new Map<string, Row>();
  for (const d of [...DEPOTS.map((x) => ({ name: x.name, lat: x.lat, lng: x.lng })), { name: "Dublin", lat: 53.3498, lng: -6.2603 }]) {
    const ie = d.name === "Dublin";
    const p = jitter(rng, { lat: d.lat, lng: d.lng }, 6000);
    const row: Row = { id: rng.uuid(), name: `${d.name} Drive-Through Inspection Lane`, kind: "inspection_lane", entity_id: ie ? ENTITY.IE : ENTITY.UK, depot: d.name,
      latitude: coord(p.lat), longitude: coord(p.lng), three_word_label: `///${rng.pick(WORDS)}.${rng.pick(WORDS)}.${rng.pick(WORDS)}`, radius_km: 40,
      callout: money(ie ? 18 * EUR_FACTOR : 18), hourly: money(ie ? 18 * EUR_FACTOR : 18), created_at: ctx.setupAt };
    t.fleet_suppliers.push(row);
    lanes.set(d.name, row);
  }

  // ------------------------------------------------------------ handovers (last year, and the demo engineers' current vans)
  const vanById = new Map(t.vans.map((v) => [String(v.id), v]));
  const ticked = new Map<string, { at: Date; damage: { panel: string }[] }>(); // assignment -> its handover
  for (const a of assignments) {
    const isDemo = demoVans.has(a.van) && a.to === Infinity;
    if (!isDemo && (a.from < today - 365 || a.from >= today)) continue;
    const v = vanById.get(a.van);
    const e = engById.get(a.eng);
    if (!v || !e) continue;
    const prev = assignments.filter((p) => p.van === a.van && p.id !== a.id && p.from <= a.from).sort((x, y) => y.from - x.from)[0];
    const at = londonInstant(a.from, rng.int(8 * 60, 9 * 60 + 30));
    if (at >= now) continue;
    const damage = rng.chance(0.12) ? [{ panel: rng.pick(["rear", "nearside", "offside"]), note: rng.pick(["Light scuff, already there", "Small dent near the wheel arch", "Paint chipped on the corner"]) }] : [];
    const odo = odoOn(v, a.from);
    const ev = event(a.van, "handover", at, a.eng, { photos: 6, damage_ticked: damage.map((d) => d.panel) }, { odometer_miles: odo, user_id: e.user_id, device_id: e.phone_device_id, idempotency_key: `${String(e.phone_device_id)}:${rng.uuid()}` });
    const id = rng.uuid();
    t.van_handovers.push({ id, van_id: a.van, assignment_id: a.id, from_engineer_id: prev?.eng ?? null, to_engineer_id: a.eng, handed_over_at: at, odometer_miles: odo, damage: JSON.stringify(damage),
      van_event_id: ev.id, user_id: e.user_id, device_id: e.phone_device_id, idempotency_key: `${String(e.phone_device_id)}:${rng.uuid()}`, created_at: at });
    for (const view of VIEWS) photo(a.van, view, vanViewPhoto(view, `${a.id}${view}`, damage.some((d) => d.panel === view)), at, { handover_id: id }, String(e.user_id), String(e.phone_device_id));
    ticked.set(a.id, { at, damage });
  }

  // ------------------------------------------------------------ open defects that show at the next inspection
  const cleared = new Set(t.van_events.filter((e) => e.event_type === "defect_cleared").map((e) => JSON.parse(String(e.payload)).defect_event_id as string));
  const reported = new Map<string, { at: Date; panel: string; kind: string }>();
  for (const e of t.van_events) {
    if (e.event_type !== "defect_reported" || cleared.has(String(e.id))) continue;
    const p = JSON.parse(String(e.payload)) as { category?: string; description?: string };
    const text = String(p.description ?? "").toLowerCase();
    const panel = p.category === "windscreen" ? "front" : text.includes("nearside") ? "nearside" : text.includes("offside") ? "offside" : text.includes("rear") ? "rear" : null;
    if (panel && ["bodywork", "windscreen", "mirrors"].includes(String(p.category))) reported.set(String(e.van_id), { at: e.occurred_at as Date, panel, kind: p.category === "windscreen" ? "chip" : p.category === "mirrors" ? "crack" : KINDS[panel] ?? "scrape" });
  }

  // ------------------------------------------------------------ a year of monthly inspections
  const ukVans = t.vans.filter((v) => v.status !== "disposed" && batchEntity.get(String(v.batch_id)) !== ENTITY.IE && !demoVans.has(String(v.id)) && v.status === "in_use" && dayFromIso(String(v.first_registered)) < today - 90);
  const pickPlants = (n: number, avoid: Set<string>) => {
    const out: Row[] = [];
    const withTicks = new Set(assignments.filter((a) => (ticked.get(a.id)?.damage.length ?? 0) > 0).map((a) => a.van));
    while (out.length < n) { const v = rng.pick(ukVans); if (!avoid.has(String(v.id)) && !reported.has(String(v.id)) && !withTicks.has(String(v.id)) && !out.includes(v)) out.push(v); }
    return out;
  };
  const unreportedVans = pickPlants(4, new Set());
  const overloadVan = pickPlants(1, new Set(unreportedVans.map((v) => String(v.id))))[0]!;
  const planted = new Map(unreportedVans.map((v, i) => {
    const panel = ["nearside", "offside", "rear", "nearside"][i]!;
    return [String(v.id), { panel, kind: KINDS[panel]!, size_mm: rng.int(60, 320), where: rng.pick(["lower edge", "near the wheel arch", "by the door handle", "corner"]), monthsAgo: i % 3 }];
  }));
  for (const v of t.vans) {
    if (v.status === "disposed") continue;
    const vanId = String(v.id);
    const first = dayFromIso(String(v.first_registered));
    const gross = Number(modelOf.get(String(v.model_id))?.gross_weight_kg ?? 3200);
    const lane = must(lanes.get(String(v.depot)) ?? lanes.get("Leeds"), "lane");
    // The latest inspection: Sam's 31 days ago (so it is due today), the other demo vans 5 to 25 days ago, the rest within the month.
    const latest = demoVans.has(vanId) ? (sam && t.engineers.find((e) => e.id === sam.id)?.van_id === vanId ? today - 31 : today - rng.int(5, 25)) : today - rng.int(1, 29);
    const days: Day[] = [];
    for (let d = latest; d > Math.max(first + 20, today - 365); d -= 30 + rng.int(-2, 2)) days.unshift(d);
    const tread = { fl: rng.float(5.5, 8), fr: rng.float(5.5, 8), rl: rng.float(5.5, 8), rr: rng.float(5.5, 8) };
    const damage: { panel: string; kind: string; size_mm: number; where?: string }[] = [];
    days.forEach((day, k) => {
      let d = day;
      while ([0, 6].includes(new Date(d * 86_400_000).getUTCDay())) d--;
      const at = londonInstant(d, rng.int(7 * 60 + 15, 8 * 60 + 40));
      if (at >= now) return;
      const driver = driverOn(vanId, d);
      // Tread wears about 0.2 mm a month; tyres are replaced before 3 mm.
      for (const key of ["fl", "fr", "rl", "rr"] as const) { tread[key] -= rng.float(0.1, 0.3); if (tread[key] < 3.2) tread[key] = rng.float(7.5, 8); }
      const r = reported.get(vanId);
      if (r && r.at < at && !damage.some((x) => x.panel === r.panel)) damage.push({ panel: r.panel, kind: r.kind, size_mm: rng.int(5, 200), where: "as reported" });
      // Damage the driver ticked at handover is still there (and known).
      const h = driver ? ticked.get(driver.id) : undefined;
      if (h && h.at < at) for (const x of h.damage) if (!damage.some((y) => y.panel === x.panel)) damage.push({ panel: x.panel, kind: KINDS[x.panel] ?? "scrape", size_mm: rng.int(20, 120), where: "noted at handover" });
      const p = planted.get(vanId);
      if (p && k === Math.max(0, days.length - 1 - p.monthsAgo) && !damage.some((x) => x.panel === p.panel)) damage.push({ panel: p.panel, kind: p.kind, size_mm: p.size_mm, where: p.where });
      const overloaded = v === overloadVan && k === days.length - 1;
      const weight = overloaded ? gross + 185 : gross - rng.int(260, 720);
      const ev = event(vanId, "inspection", at, driver?.eng ?? null, { lane: lane.name, weight_kg: weight, gross_weight_kg: gross, lowest_tread_mm: Math.round(Math.min(...Object.values(tread)) * 10) / 10, damage_found: damage.length },
        { device_id: `inspection-lane-${String(lane.depot).toLowerCase().replace(/ /g, "-")}`, idempotency_key: `inspection-lane:${rng.uuid()}` });
      const id = rng.uuid();
      t.van_inspections.push({ id, van_id: vanId, engineer_id: driver?.eng ?? null, lane_id: lane.id, inspected_at: at, weight_kg: weight, gross_weight_kg: gross,
        tread_fl_mm: tread.fl.toFixed(1), tread_fr_mm: tread.fr.toFixed(1), tread_rl_mm: tread.rl.toFixed(1), tread_rr_mm: tread.rr.toFixed(1), damage: JSON.stringify(damage),
        van_event_id: ev.id, device_id: ev.device_id, created_at: at });
      // The scanner image is kept for the latest inspection and any that found damage.
      if (k === days.length - 1 || damage.length) photo(vanId, "scanner", scannerImage(`${vanId}${at.toISOString()}`, damage.map((x) => x.panel)), at, { inspection_id: id }, String(platform.id), String(ev.device_id));
    });
  }

  // ------------------------------------------------------------ 90 days of driving-style scores
  const engineersWithVans = t.engineers.filter((e) => e.van_id);
  const ukOthers = engineersWithVans.filter((e) => !demoVans.has(String(e.van_id)) && batchEntity.get(String(vanById.get(String(e.van_id))?.batch_id)) !== ENTITY.IE);
  // The four must have been driving their van for all eight weeks the coaching list compares, whatever today's date.
  const drove = (e: Row) => {
    for (let day = today - 57; day < today; day++) if (driverOn(String(e.van_id), day)?.eng !== String(e.id)) return false;
    return true;
  };
  const falling = new Set<string>();
  while (falling.size < 4) {
    const pick = rng.pick(ukOthers);
    if (drove(pick)) falling.add(String(pick.id));
  }
  const coached = [...falling][0]!;
  for (const e of engineersWithVans) {
    const engId = String(e.id);
    const habit = { braking: rng.float(0.3, 1.6), accel: rng.float(0.3, 1.4), speeding: rng.float(0.5, 6), idling: rng.float(6, 24) };
    for (let day = today - 90; day < today; day++) {
      if ([0, 6].includes(new Date(day * 86_400_000).getUTCDay())) continue;
      const a = driverOn(String(e.van_id), day);
      if (!a || a.eng !== engId) continue;
      const late = falling.has(engId) && day >= today - 14;
      const braking = Math.max(0, Math.round(habit.braking + rng.float(-0.8, 0.8) + (late ? rng.float(3, 6) : 0)));
      const accel = Math.max(0, Math.round(habit.accel + rng.float(-0.8, 0.8) + (late ? rng.float(2, 4) : 0)));
      const speeding = Math.max(0, Math.round(habit.speeding + rng.float(-2, 3) + (late ? rng.float(8, 20) : 0)));
      const idling = Math.max(0, Math.round(habit.idling + rng.float(-5, 8)));
      const score = Math.max(0, Math.min(100, Math.round(100 - 3 * braking - 2 * accel - 0.6 * speeding - 0.15 * idling)));
      t.driving_scores.push({ engineer_id: engId, day: isoFromDay(day), van_id: e.van_id, score, harsh_braking: braking, harsh_acceleration: accel, speeding_minutes: speeding, idling_minutes: idling,
        miles: rng.int(35, 120), created_at: londonInstant(day + 1, 5 * 60 + 30) });
    }
  }
  t.coaching_notes.push({ id: rng.uuid(), engineer_id: coached, note: "Talked it through on the phone: new to motorway driving on the longer routes this month. Agreed to plan breaks and leave earlier; will check the scores again in two weeks.",
    user_id: fm.id, device_id: "laptop-bc-01", created_at: londonInstant(today - 3, 15 * 60) });

  t.van_events = [...t.van_events, ...events.filter((e) => (e.occurred_at as Date).getTime() < now.getTime())]
    .sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());
}
