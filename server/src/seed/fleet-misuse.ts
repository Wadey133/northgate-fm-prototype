// Fleet F3a seed step (module "fleet_misuse"): the tool register, each van's daily mileage split since the start of
// the tax year (private miles come from mileage only), weekly van checks on the demo engineers' vans, out-of-hours
// door events with load-area camera clips, and the planted cases for the misuse checks:
//  * seven engineers on course to pass the 1,000-mile private allowance (one in Ireland), one business-only van used
//    privately;
//  * a break-in on Aisha Rahman's van three weeks ago (door and alarm at night, then parts and a tool missing at the
//    next morning's check; restocked the next day), already explained;
//  * a part short at an Irish engineer's weekly check, waiting for review.
// The fuel card cases are planted with the statements, in the Data IO step.
//
// Own random stream; it only adds rows (van stock is written off and restocked, so quantities are unchanged).

import { createHash } from "node:crypto";
import { cameraStill } from "../demo/images.js";
import { EUR_FACTOR } from "../fleet/rules.js";
import { ENTITY } from "./ireland.js";
import { dayFromIso, isoFromDay, jitter, coord, londonInstant, money, must, round2, Rng, type Day } from "./util.js";
import type { Row, SeedContext } from "./model.js";

/** Tools worth £100 or more get a QR tag. Values in pounds (euro for Irish vans at the parts factor). */
const TOOL_KINDS: { description: string; category: string; value: number; skills?: string[]; share: number }[] = [
  { description: "Cordless press tool with 15-28 mm jaws", category: "Plumbing", value: 1450, share: 0.7 },
  { description: "Flue gas analyser", category: "Gas", value: 620, skills: ["gas"], share: 0.9 },
  { description: "Cordless SDS drill", category: "Power tools", value: 240, share: 0.9 },
  { description: "Refrigerant recovery unit", category: "Refrigeration", value: 890, skills: ["refrigeration"], share: 0.9 },
  { description: "Digital refrigeration manifold", category: "Refrigeration", value: 540, skills: ["refrigeration"], share: 0.8 },
  { description: "Insulation resistance tester", category: "Electrical", value: 480, skills: ["electrical"], share: 0.9 },
  { description: "Multifunction installation tester", category: "Electrical", value: 980, skills: ["electrical"], share: 0.5 },
  { description: "Thermal imaging camera", category: "Diagnostics", value: 420, share: 0.4 },
  { description: "Pipe freezing kit", category: "Plumbing", value: 310, share: 0.5 },
  { description: "Gas leak detector", category: "Gas", value: 260, skills: ["gas"], share: 0.8 },
  { description: "Inspection camera", category: "Diagnostics", value: 130, share: 0.4 },
  { description: "Water sampling and temperature kit", category: "Water hygiene", value: 180, skills: ["water_hygiene"], share: 0.9 },
];

const PRIVATE_HEAVY = 6; // UK engineers planted over the allowance (plus one in Ireland)

export function seedFleetMisuse(ctx: SeedContext) {
  const { t, today, now, setupAt } = ctx;
  const rng = new Rng(ctx.seed ^ 0xf3a0);
  const ie = (vanId: string) => batchEntity.get(String(vanById.get(vanId)?.batch_id)) === ENTITY.IE;
  const batchEntity = new Map(t.fleet_batches.map((b) => [String(b.id), String(b.entity_id)]));
  const vanById = new Map(t.vans.map((v) => [String(v.id), v]));
  const engById = new Map(t.engineers.map((e) => [String(e.id), e]));
  const userName = new Map(t.users.map((u) => [String(u.id), String(u.display_name)]));
  const fm = must(t.users.find((u) => u.role === "fleet_manager"), "fleet manager");

  t.settings.push(
    { key: "fleet_tool_tag_min_gbp", value: JSON.stringify(100), description: "Tools worth this much or more (in pounds; the euro equivalent in Ireland) get a QR tag in the tool register." },
    { key: "fleet_camera_keep_days", value: JSON.stringify(30), description: "Load-area camera footage is kept this many days, unless an alert holds it. The clip's record and SHA-256 are kept for good." },
    { key: "fleet_van_check_days", value: JSON.stringify(7), description: "Each van's parts and tools are counted on the engineer's phone at least this often, and after any out-of-hours door or alarm." },
  );

  // ------------------------------------------------------------ tool register
  const toolsByVan = new Map<string, Row[]>();
  let qr = 1;
  for (const e of t.engineers) {
    const vanId = e.van_id ? String(e.van_id) : null;
    const van = vanId ? vanById.get(vanId) : undefined;
    if (!vanId || !van || van.status === "disposed") continue;
    const skills = String(e.skills ?? "").replace(/[{}]/g, "").split(",");
    const irish = ie(vanId);
    const list: Row[] = [];
    for (const k of TOOL_KINDS) {
      if (k.skills && !k.skills.some((s) => skills.includes(s))) continue;
      if (!rng.chance(k.share)) continue;
      const tagged = Math.max(dayFromIso(String(van.first_registered)), today - 900) + rng.int(0, 40);
      const row: Row = { id: rng.uuid(), qr_code: `NGT-${String(qr++).padStart(6, "0")}`, description: k.description, category: k.category, entity_id: irish ? ENTITY.IE : ENTITY.UK, currency: irish ? "EUR" : "GBP",
        value: money(irish ? round2(k.value * EUR_FACTOR) : k.value), van_id: vanId, status: "on_van", tagged_on: isoFromDay(Math.min(tagged, today - 1)), created_at: londonInstant(Math.min(tagged, today - 1), 10 * 60),
        updated_at: londonInstant(Math.min(tagged, today - 1), 10 * 60), updated_by: fm.id, updated_device: "laptop-bc-01" };
      list.push(row);
      t.tools.push(row);
    }
    toolsByVan.set(vanId, list);
  }

  // ------------------------------------------------------------ daily mileage since the start of the tax year
  const taxStart = (() => {
    const y = Number(isoFromDay(today).slice(0, 4));
    const april = dayFromIso(`${y}-04-06`);
    return today >= april ? april : dayFromIso(`${y - 1}-04-06`);
  })();
  const latest = new Map<string, number>();
  for (const r of t.van_readings) if (r.metric === "odometer_miles") latest.set(String(r.van_id), Number(r.value));
  const assignments = t.van_assignments.map((a) => ({ van: String(a.van_id), eng: String(a.engineer_id), from: dayFromIso(String(a.starts_on)), to: a.ends_on ? dayFromIso(String(a.ends_on)) : Infinity, policy: String(a.use_policy) }));
  const driverOn = (van: string, day: Day) => assignments.find((a) => a.van === van && a.from <= day && day <= a.to);
  // Each engineer's habits: commute and how much private driving they do.
  const open = assignments.filter((a) => a.to === Infinity);
  const ukPrivate = open.filter((a) => a.policy === "private_allowed" && !ie(a.van) && !t.van_stock.some((s) => s.van_id === a.van));
  const heavy = new Set(ukPrivate.map((a) => ({ a, k: rng.next() })).sort((x, y) => x.k - y.k).slice(0, PRIVATE_HEAVY).map((x) => x.a.eng));
  const irishOpen = open.filter((a) => ie(a.van) && a.policy === "private_allowed" && !t.van_stock.some((s) => s.van_id === a.van));
  const irishHeavy = irishOpen[0] ?? open.find((a) => ie(a.van) && a.policy === "private_allowed");
  if (irishHeavy) heavy.add(irishHeavy.eng);
  const businessOnly = open.find((a) => a.policy === "business_commute");
  const habit = new Map<string, { commute: number; weekend: number; weekday: number; size: number }>();
  for (const a of assignments) {
    if (habit.has(a.eng)) continue;
    const h = heavy.has(a.eng);
    habit.set(a.eng, {
      commute: 2 * rng.int(4, 15),
      weekend: a.policy === "business_commute" ? (a.eng === businessOnly?.eng ? 0.12 : 0) : h ? rng.float(0.5, 0.65) : rng.float(0.12, 0.3),
      weekday: a.policy === "business_commute" ? 0 : h ? rng.float(0.12, 0.2) : rng.float(0.03, 0.08),
      size: h ? rng.float(1.3, 1.8) : rng.float(0.5, 1.0),
    });
  }
  // Only the planted drivers are on course to pass the allowance (1,000 miles a year): everyone else stays well under it.
  const ordinaryCap = Math.max(190, Math.floor((900 * (today - taxStart)) / 365));
  const privateSoFar = new Map<string, number>();
  const mileage: Row[] = [];
  for (const v of t.vans) {
    const vanId = String(v.id);
    const last = latest.get(vanId);
    if (last === undefined || v.status === "disposed") continue;
    const first = dayFromIso(String(v.first_registered));
    const perDay = last / Math.max(30, today - 1 - first);
    let next = Math.round(last); // at the start of today's tracking hours: the van has not moved since last night
    for (let day = today - 1; day >= Math.max(taxStart, first + 1); day--) {
      const d = driverOn(vanId, day);
      const dow = new Date(day * 86_400_000).getUTCDay();
      const workday = dow !== 0 && dow !== 6;
      let business = 0, commute = 0, priv = 0;
      if (d && v.status !== "spare") {
        const h = must(habit.get(d.eng), "habit");
        if (workday) {
          business = Math.max(8, Math.round(perDay * 1.25 * rng.float(0.6, 1.4) - h.commute));
          commute = h.commute;
          if (rng.chance(h.weekday)) priv = Math.round(rng.int(2, 14) * h.size);
        } else if (rng.chance(h.weekend)) priv = Math.round(rng.int(5, 32) * h.size);
      }
      if (d && priv && !heavy.has(d.eng)) {
        const sum = (privateSoFar.get(d.eng) ?? 0) + priv;
        if (sum > ordinaryCap) priv = 0;
        else privateSoFar.set(d.eng, sum);
      }
      const end = next - commute - priv;
      const start = end - business;
      if (start < 0) break;
      mileage.push({ van_id: vanId, day: isoFromDay(day), engineer_id: d?.eng ?? null, odometer_start: start, odometer_end: end, odometer_next: next, commute_miles: commute, created_at: londonInstant(day + 1, 6 * 60) });
      next = start;
    }
  }
  for (const m of mileage.reverse()) t.van_mileage_days.push(m); // one by one: over 100,000 rows is too many to spread into one call

  // ------------------------------------------------------------ door events and camera clips
  const events: Row[] = [];
  const event = (vanId: string, type: string, at: Date, engineerId: string | null, payload: Record<string, unknown>, extra: Partial<Row> = {}): Row => {
    const row: Row = { id: rng.uuid(), van_id: vanId, event_type: type, occurred_at: at, odometer_miles: null, engineer_id: engineerId, latitude: null, longitude: null, location_accuracy_m: null,
      user_id: extra.user_id ?? fm.id, device_id: extra.device_id ?? "van-tablet", idempotency_key: `van-tablet:${rng.uuid()}`, payload: JSON.stringify(payload), corrects_event_id: null, ...extra };
    events.push(row);
    return row;
  };
  const clip = (vanId: string, trigger: Row, keepMedia: boolean) => {
    const at = trigger.occurred_at as Date;
    const still = cameraStill(String(vanById.get(vanId)?.registration), at);
    const sha = createHash("sha256").update(still).digest("hex");
    const id = rng.uuid();
    const keep = Math.floor((at.getTime() / 86_400_000)) + 30;
    t.van_camera_clips.push({ id, van_id: vanId, trigger_event_id: trigger.id, started_at: at, duration_s: rng.int(20, 90), camera: "load_area", sha256: sha, keep_until: isoFromDay(keep), device_id: "van-tablet", created_at: at });
    if (keepMedia || keep >= today) t.van_camera_clip_media.push({ clip_id: id, mime_type: "image/png", content: still, created_at: at });
    return id;
  };
  const doorPayload = { door: "rear load doors", via: "van tablet", outside_tracking_hours: true, location: "not recorded: outside tracking hours" };
  // Ordinary out-of-hours door openings: loading early or unloading late. Nothing goes missing.
  // Not on the demo engineers' vans: an unexplained door opening would put a van check on their Today screen.
  const active = open.filter((a) => vanById.get(a.van)?.status === "in_use" && !t.van_stock.some((x) => x.van_id === a.van));
  for (let i = 0; i < 34; i++) {
    const a = rng.pick(active);
    const day = today - rng.int(1, 45);
    const early = rng.chance(0.6);
    const at = londonInstant(day, early ? rng.int(5 * 60 + 30, 6 * 60 + 50) : rng.int(19 * 60 + 10, 21 * 60 + 30));
    clip(a.van, event(a.van, "door_opened", at, a.eng, doorPayload), false);
  }

  // ------------------------------------------------------------ weekly van checks on the demo engineers' vans
  const stockVans = [...new Set(t.van_stock.map((s) => String(s.van_id)))];
  const partById = new Map(t.parts.map((p) => [String(p.id), p]));
  const moves = ctx.allMovements;
  const qtyAt = (vanId: string, partId: string, at: Date) => {
    const cur = Number(t.van_stock.find((s) => s.van_id === vanId && s.part_id === partId)?.quantity ?? 0);
    let q = cur;
    for (const m of moves) {
      if (m.part_id !== partId || (m.occurred_at as Date) <= at) continue;
      if (m.to_van_id === vanId) q -= Number(m.quantity);
      if (m.from_van_id === vanId) q += Number(m.quantity);
    }
    return Math.max(0, q);
  };
  const sam = ctx.engineers.find((e) => e.def.key === "sam");
  const aisha = ctx.engineers.find((e) => e.def.key === "aisha");
  const orla = t.engineers.find((e) => userName.get(String(e.user_id))?.startsWith("Orla"));
  const theftDay = today - 19;
  const gapDay = today - 9;
  const move = (m: Row) => { moves.push(m); return m; };
  for (const vanId of stockVans) {
    const eng = t.engineers.find((e) => e.van_id === vanId);
    if (!eng) continue;
    const engId = String(eng.id);
    const userId = String(eng.user_id);
    const device = String(eng.phone_device_id);
    const home = { lat: Number(eng.home_latitude), lng: Number(eng.home_longitude) };
    const irish = ie(vanId);
    const factor = irish ? EUR_FACTOR : 1;
    // Sam counted two days ago; everyone else on their own weekday.
    const lastDay = engId === sam?.id ? today - 2 : today - rng.int(1, 6);
    const days = Array.from({ length: 8 }, (_, i) => lastDay - 7 * i).reverse();
    if (engId === aisha?.id) days.push(theftDay + 1);
    if (engId === orla?.id) days.push(gapDay);
    days.sort((a, b) => a - b);
    for (const day of [...new Set(days)]) {
      const theft = engId === aisha?.id && day === theftDay + 1;
      const gap = engId === orla?.id && day === gapDay;
      const at = londonInstant(day, theft ? 7 * 60 + 35 : rng.int(7 * 60 + 10, 7 * 60 + 50));
      if (at >= now) continue;
      if (theft) {
        const night = londonInstant(theftDay + 1, 1 * 60 + 52);
        const door = event(vanId, "door_opened", night, engId, doorPayload);
        event(vanId, "alarm", new Date(night.getTime() + 50_000), engId, { alarm: "load area intrusion", via: "van tablet", location: "not recorded: outside tracking hours" });
        clip(vanId, door, true);
      }
      const parts = t.van_stock.filter((s) => s.van_id === vanId).map((s) => ({ partId: String(s.part_id), min: Number(s.min_qty), expected: qtyAt(vanId, String(s.part_id), at) }))
        .filter((p) => p.expected > 0 || p.min > 0);
      const tools = (toolsByVan.get(vanId) ?? []).filter((x) => dayFromIso(String(x.tagged_on)) < day);
      const shortOf = new Map<string, number>();
      if (theft) for (const p of parts.filter((x) => x.expected >= 2).slice(0, 2)) shortOf.set(p.partId, 2);
      if (gap) { const p = parts.find((x) => x.expected >= 1); if (p) shortOf.set(p.partId, 1); }
      const missingTool = theft ? tools.find((x) => String(x.description).startsWith("Cordless press tool")) ?? tools[0] : undefined;
      const countId = rng.uuid();
      const fix = jitter(rng, home, 30);
      let line = 0, short = 0, value = 0;
      const lines: Row[] = [];
      for (const p of parts) {
        const s = shortOf.get(p.partId) ?? 0;
        lines.push({ count_id: countId, line_no: ++line, part_id: p.partId, tool_id: null, expected: p.expected, counted: p.expected - s });
        if (s) {
          short += s;
          const cost = round2(Number(partById.get(p.partId)?.unit_cost) * factor);
          value += s * cost;
          const desc = String(partById.get(p.partId)?.description);
          move({ id: rng.uuid(), part_id: p.partId, from_type: "van", from_van_id: vanId, to_type: "written_off", to_van_id: null, quantity: s, unit_cost: money(cost), job_id: null,
            reason: `Van check: ${s} short of ${desc} (count ${countId.slice(0, 8)})`, occurred_at: at, user_id: userId, device_id: device, idempotency_key: `${device}:${rng.uuid()}` });
          const restockAt = londonInstant(day + 1, 10 * 60 + 30);
          move({ id: rng.uuid(), part_id: p.partId, from_type: "supplier", from_van_id: null, to_type: "van", to_van_id: vanId, quantity: s, unit_cost: money(cost), job_id: null,
            reason: "Restocked after the van check", occurred_at: restockAt, user_id: userId, device_id: device, idempotency_key: `${device}:${rng.uuid()}` });
        }
      }
      for (const x of tools) {
        const gone = x === missingTool;
        lines.push({ count_id: countId, line_no: ++line, part_id: null, tool_id: x.id, expected: 1, counted: gone ? 0 : 1 });
      }
      t.stock_counts.push({ id: countId, van_id: vanId, engineer_id: engId, reason: theft ? "after_alarm" : "weekly", counted_at: at, parts_short: short, parts_value: money(value), tools_missing: missingTool ? 1 : 0,
        latitude: coord(fix.lat), longitude: coord(fix.lng), user_id: userId, device_id: device, idempotency_key: `${device}:${rng.uuid()}`, created_at: at });
      t.stock_count_lines.push(...lines);
      event(vanId, "stock_count", at, engId, { stock_count_id: countId, reason: theft ? "after_alarm" : "weekly", lines: line, parts_short: short, tools_missing: missingTool ? 1 : 0 },
        { user_id: userId, device_id: device, latitude: coord(fix.lat), longitude: coord(fix.lng), location_accuracy_m: "12.0" });
      if (missingTool) {
        // The stolen press tool is marked missing; a replacement was tagged and put on the van the next week.
        Object.assign(missingTool, { status: "missing", van_id: null, updated_at: at, updated_by: userId, updated_device: device });
        const repl = londonInstant(day + 6, 11 * 60);
        const row: Row = { ...missingTool, id: rng.uuid(), qr_code: `NGT-${String(qr++).padStart(6, "0")}`, status: "on_van", van_id: vanId, tagged_on: isoFromDay(day + 6), created_at: repl, updated_at: repl, updated_by: fm.id, updated_device: "laptop-bc-01" };
        t.tools.push(row);
        (toolsByVan.get(vanId) ?? []).push(row);
      }
    }
  }

  t.van_events = [...t.van_events, ...events.filter((e) => (e.occurred_at as Date).getTime() < now.getTime())]
    .sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());
  ctx.t.stock_movements = moves.sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());
  void setupAt;
}
