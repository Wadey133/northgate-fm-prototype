// Fleet F2 seed (part of the fleet step, same random stream, after the F1 data): fault rules, made-up suppliers per
// depot, 14 days of dashboard-tablet readings for every van, a year of completed services, MOTs, defect repairs and
// tyres as work orders with their costs posted to each company's ledger, and bookings already made for the vans off
// the road, the open defects and services due this week.
//
// Every supplier name, three-word label and figure here is invented.

import { DEFECT_RULE, EUR_FACTOR, FAULT_RULES, ruleOf, TYRE_SPEC } from "../fleet/rules.js";
import { coord, dayFromIso, isoFromDay, isWorkingDay, jitter, londonInstant, money, must, round2, type Day, type Rng } from "./util.js";
import { ENTITY } from "./ireland.js";
import type { Row, SeedContext } from "./model.js";

export interface ServicingVan {
  row: Row; powertrain: "diesel" | "electric"; svcMonths: number; batchEntity: "UK" | "IE"; firstReg: Day; depot: string;
}

interface Args {
  ctx: SeedContext; rng: Rng; vans: ServicingVan[]; events: Row[]; fmId: string; fmDevice: string;
  odo: (v: ServicingVan, day: Day) => number;
  ev: (v: ServicingVan, type: string, at: Date, extra?: Partial<Row> & { user?: string; device?: string }) => Row;
  depots: { name: string; lat: number; lng: number }[];
}

const NAMES = ["Brackwell", "Ferndyke", "Hollinbeck", "Marrowgate", "Thornsby", "Caldermere", "Ashwick", "Ravensholt", "Kelderby", "Wexley", "Stannerby",
  "Orrelton", "Pexwood", "Quillbeck", "Dunholt", "Garnsby", "Lowmere", "Brindlecote", "Haverstone", "Merrowfield", "Selbrook", "Tolverby"];
const WORDS = ["amber", "ledger", "forge", "willow", "quartz", "harbour", "maple", "cinder", "orbit", "pebble", "lantern", "copper", "meadow", "falcon", "ripple", "summit", "velvet", "thistle", "granite", "beacon"];
const KINDS = [
  { kind: "mobile_tyre", suffix: "Mobile Tyres", callout: 45, hourly: 55, radius: 45 },
  { kind: "mobile_mechanic", suffix: "Van Mechanics", callout: 65, hourly: 68, radius: 40 },
  { kind: "garage", suffix: "Commercial Garage", callout: 0, hourly: 82, radius: 20 },
] as const;

export function seedFleetServicing(a: Args) {
  const { ctx, rng, vans, events, fmId, fmDevice, odo, ev } = a;
  const { t, today, now } = ctx;

  // ------------------------------------------------------------ chart of accounts, rules, suppliers
  t.ledger_accounts.push({ code: "1400", name: "VAT input (reclaimable)", account_type: "asset" }, { code: "5200", name: "Vehicle repairs and maintenance", account_type: "expense" });
  for (const r of FAULT_RULES) {
    t.fleet_fault_rules.push({ code: r.code, label: r.label, category: r.category, urgency: r.urgency, supplier_kind: r.supplierKind, est_minutes: r.estMinutes, est_parts_gbp: money(r.estPartsGbp), action: r.action });
  }
  const depots = [...a.depots, { name: "Dublin", lat: 53.3498, lng: -6.2603 }];
  const suppliers: { id: string; kind: string; depot: string; entity: string; hourly: number; callout: number; name: string; lat: number; lng: number }[] = [];
  depots.forEach((d, i) => {
    const ie = d.name === "Dublin";
    const f = ie ? EUR_FACTOR : 1;
    for (const k of KINDS) {
      const p = jitter(rng, { lat: d.lat, lng: d.lng }, 4000);
      const s = { id: rng.uuid(), kind: k.kind, depot: d.name, entity: ie ? ENTITY.IE : ENTITY.UK, hourly: round2(k.hourly * f), callout: round2(k.callout * f), name: `${NAMES[i % NAMES.length]} ${k.suffix}${ie ? " (Dublin)" : ""}`, lat: p.lat, lng: p.lng };
      suppliers.push(s);
      t.fleet_suppliers.push({ id: s.id, name: s.name, kind: s.kind, entity_id: s.entity, depot: d.name, latitude: coord(p.lat), longitude: coord(p.lng),
        three_word_label: `///${rng.pick(WORDS)}.${rng.pick(WORDS)}.${rng.pick(WORDS)}`, radius_km: k.radius, callout: money(s.callout), hourly: money(s.hourly), created_at: ctx.setupAt });
    }
  });
  const supplierFor = (v: ServicingVan, kind: string) => must(suppliers.find((s) => s.kind === kind && s.depot === v.depot) ?? suppliers.find((s) => s.kind === kind && s.entity === (v.batchEntity === "IE" ? ENTITY.IE : ENTITY.UK)), `supplier ${kind} ${v.depot}`);

  // ------------------------------------------------------------ 14 days of tablet readings (each evening)
  for (const v of vans) {
    for (let day = today - 14; day < today; day++) {
      if (day <= v.firstReg) continue;
      const at = londonInstant(day, 21 * 60 + 30);
      const put = (metric: string, value: number) => t.van_readings.push({ van_id: v.row.id, recorded_at: at, metric, value: value.toFixed(2) });
      put("odometer_miles", odo(v, day));
      put(v.powertrain === "electric" ? "battery_pct" : "fuel_pct", rng.int(22, 96));
      for (const [m, spec] of Object.entries(TYRE_SPEC)) put(m, spec + rng.normal(0, 0.8));
    }
  }

  // ------------------------------------------------------------ the companies' ledgers: repairs, VAT, creditors
  const declan = String(t.users.find((u) => u.display_name === "Declan Moran")?.id ?? fmId);
  const vatOf = (entity: string) => (entity === ENTITY.IE ? 0.135 : 0.2);
  const purchases = new Map<string, number>(); // entity|month -> gross owed to suppliers
  const post = (entity: string, at: Date, lines: [string, number, number][], reason: string) => {
    const group = rng.uuid();
    const user = entity === ENTITY.IE ? declan : fmId;
    const device = entity === ENTITY.IE ? "laptop-dm-01" : fmDevice;
    for (const [account, debit, credit] of lines) {
      ctx.ledger.push({ id: rng.uuid(), entry_group: group, account_code: account, debit: money(debit), credit: money(credit), job_id: null, invoice_id: null, reason, posted_at: at, user_id: user, device_id: device, idempotency_key: `${device}:${rng.uuid()}`, entity_id: entity });
    }
  };

  // ------------------------------------------------------------ a year of completed work orders
  const vanById = new Map(vans.map((v) => [String(v.row.id), v]));
  interface Wo { row: Row; at: Date }
  const done: Wo[] = [];
  const addWo = (v: ServicingVan, ruleCode: string, completedAt: Date, cost: number, opts: { title?: string; sourceEvent?: string | null; lostHours?: number } = {}) => {
    const rule = must(ruleOf(ruleCode), ruleCode);
    const entity = v.batchEntity === "IE" ? ENTITY.IE : ENTITY.UK;
    const sup = supplierFor(v, rule.supplierKind);
    const start = new Date(completedAt.getTime() - rule.estMinutes * 60_000);
    const booked = new Date(start.getTime() - rng.int(1, 6) * 86_400_000);
    const row: Row = {
      id: rng.uuid(), reference: "", van_id: v.row.id, entity_id: entity, currency: entity === ENTITY.IE ? "EUR" : "GBP", rule_code: rule.code, urgency: rule.urgency,
      status: "done", title: opts.title ?? rule.label, items: JSON.stringify([{ code: rule.code, label: rule.label }]), options: "[]", source_event_id: opts.sourceEvent ?? null,
      due_by: completedAt, chosen_option: rule.supplierKind === "garage" ? "garage" : "on_site", supplier_id: sup.id, slot_start: start, slot_end: completedAt,
      place_label: rule.supplierKind === "garage" ? sup.name : "On site", place_latitude: coord(sup.lat), place_longitude: coord(sup.lng), job_id: null,
      est_cost: money(cost), lost_hours: (opts.lostHours ?? (rule.supplierKind === "garage" ? round2(rule.estMinutes / 60 + 1) : 0)).toFixed(2), actual_cost: money(cost),
      created_at: booked, created_by: fmId, created_device: fmDevice, booked_at: booked, booked_by: fmId, completed_at: completedAt, completed_by: fmId,
      updated_at: completedAt, updated_device: fmDevice,
    };
    done.push({ row, at: completedAt });
    return row;
  };
  const f = (v: ServicingVan) => (v.batchEntity === "IE" ? EUR_FACTOR : 1);
  const defectEvents = new Map(events.filter((e) => e.event_type === "defect_reported").map((e) => [String(e.id), e]));
  for (const e of events) {
    const v = vanById.get(String(e.van_id));
    if (!v) continue;
    const at = e.occurred_at as Date;
    // The books (and exchange rates) cover the last year, like the rest of the ledger.
    if (at.getTime() >= now.getTime() || at.getTime() < ctx.start * 86_400_000) continue;
    if (e.event_type === "service_completed") {
      const base = v.powertrain === "electric" ? rng.int(170, 240) : v.svcMonths >= 24 ? rng.int(290, 410) : rng.int(185, 260);
      addWo(v, "service_due", at, round2(base * f(v)), { title: `${v.svcMonths}-month service` });
    } else if (e.event_type === "mot_passed") {
      addWo(v, "mot_due", at, 54.85);
    } else if (e.event_type === "defect_cleared") {
      const d = defectEvents.get(String(JSON.parse(String(e.payload)).defect_event_id));
      const cat = d ? String(JSON.parse(String(d.payload)).category) : "other";
      const rule = must(ruleOf(DEFECT_RULE[cat] ?? "minor_repair"), cat);
      addWo(v, rule.code, at, round2((rule.estPartsGbp + 68 * (rule.estMinutes / 60) + rng.int(0, 40)) * f(v)), { sourceEvent: d ? String(d.id) : null });
    }
  }
  // Tyres replaced over the year (about one van in two).
  const driven = vans.filter((v) => v.row.status !== "spare");
  for (let i = 0; i < 250; i++) {
    const v = rng.pick(driven);
    let day = today - rng.int(5, 360);
    if (day <= v.firstReg + 60) continue;
    while (!isWorkingDay(day)) day--;
    addWo(v, "tyre_worn", londonInstant(day, rng.int(9 * 60, 16 * 60)), round2(rng.int(98, 165) * f(v)));
  }

  // The history is posted the way the suppliers' monthly statements arrive: one entry per company per month,
  // naming the work orders it covers. (Repairs completed in the demo post one by one.)
  done.sort((x, y) => x.at.getTime() - y.at.getTime());
  let n = 1;
  const monthly = new Map<string, { entity: string; month: string; net: number; vat: number; first: string; last: string; count: number; at: Date }>();
  for (const w of done) {
    w.row.reference = `WO-${String(n++).padStart(6, "0")}`;
    t.fleet_work_orders.push(w.row);
    const entity = String(w.row.entity_id);
    const net = Number(w.row.actual_cost);
    const vat = round2(net * vatOf(entity));
    const month = isoFromDay(Math.floor(w.at.getTime() / 86_400_000)).slice(0, 7);
    const k = `${entity}|${month}`;
    const m = monthly.get(k) ?? { entity, month, net: 0, vat: 0, first: String(w.row.reference), last: "", count: 0, at: w.at };
    m.net = round2(m.net + net); m.vat = round2(m.vat + vat); m.last = String(w.row.reference); m.count++; m.at = w.at;
    monthly.set(k, m);
    purchases.set(k, round2((purchases.get(k) ?? 0) + net + vat));
  }
  for (const m of monthly.values()) {
    post(m.entity, m.at, [["5200", m.net, 0], ["1400", m.vat, 0], ["2100", 0, round2(m.net + m.vat)]], `Fleet repairs and servicing ${m.month}: ${m.count} work orders (${m.first} to ${m.last})`);
  }
  // Suppliers are paid on the 28th of the next month.
  for (const [key, total] of purchases) {
    const [entity, month] = key.split("|") as [string, string];
    const [y, m] = month.split("-").map(Number) as [number, number];
    const at = londonInstant(dayFromIso(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-28`), 11 * 60 + 30);
    if (at < now) post(entity, at, [["2100", total, 0], ["1200", 0, total]], `Fleet suppliers paid: work in ${month}`);
  }

  // ------------------------------------------------------------ bookings already made (open work orders)
  const booked: Row[] = [];
  const book = (v: ServicingVan, ruleCode: string, slotStart: Date, title: string, sourceEvent: string | null, created: Date, offRoad = false) => {
    const rule = must(ruleOf(ruleCode), ruleCode);
    const entity = v.batchEntity === "IE" ? ENTITY.IE : ENTITY.UK;
    // A van off the road is already at the garage.
    const sup = supplierFor(v, offRoad ? "garage" : rule.supplierKind);
    const parts = round2(rule.estPartsGbp * f(v));
    const est = round2(sup.callout + sup.hourly * (rule.estMinutes / 60) + parts);
    const garage = offRoad || rule.supplierKind === "garage";
    const row: Row = {
      id: rng.uuid(), reference: `WO-${String(n++).padStart(6, "0")}`, van_id: v.row.id, entity_id: entity, currency: entity === ENTITY.IE ? "EUR" : "GBP", rule_code: rule.code,
      urgency: offRoad ? "safety" : rule.urgency, status: "booked", title, items: JSON.stringify([{ code: rule.code, label: rule.label }]), options: "[]", source_event_id: sourceEvent,
      due_by: new Date(slotStart.getTime() + 2 * 86_400_000), chosen_option: garage ? "garage" : "home_overnight", supplier_id: sup.id, slot_start: slotStart,
      slot_end: new Date(slotStart.getTime() + rule.estMinutes * 60_000), place_label: garage ? sup.name : "At the driver's home", place_latitude: coord(sup.lat), place_longitude: coord(sup.lng),
      job_id: null, est_cost: money(est), lost_hours: (garage ? round2(rule.estMinutes / 60 + 1) : 0).toFixed(2), actual_cost: null,
      created_at: created, created_by: fmId, created_device: fmDevice, booked_at: created, booked_by: fmId, completed_at: null, completed_by: null, updated_at: created, updated_device: fmDevice,
    };
    booked.push(row);
    ev(v, "work_order_booked", created, { payload: JSON.stringify({ work_order: row.reference, rule: rule.code, slot_start: slotStart.toISOString(), place: row.place_label, supplier: sup.name }) });
  };
  let tomorrow = today + 1;
  while (!isWorkingDay(tomorrow)) tomorrow++;
  // Off the road: at the garage now.
  for (const e of events.filter((x) => x.event_type === "status_changed")) {
    const v = must(vanById.get(String(e.van_id)), "off-road van");
    const p = JSON.parse(String(e.payload));
    book(v, p.reason.includes("MOT") ? "brake_warning" : p.reason.includes("Charging") ? "ev_charge_fault" : "minor_repair", londonInstant(tomorrow, 8 * 60 + 30), String(p.reason).split(";")[0] ?? "Repair", null, e.occurred_at as Date, true);
  }
  // Open defects that affect safety: booked in for tomorrow.
  const cleared = new Set(events.filter((x) => x.event_type === "defect_cleared").map((x) => String(JSON.parse(String(x.payload)).defect_event_id)));
  for (const e of events.filter((x) => x.event_type === "defect_reported" && !cleared.has(String(x.id)))) {
    const p = JSON.parse(String(e.payload));
    if (p.severity !== "safety") continue;
    const v = must(vanById.get(String(e.van_id)), "defect van");
    const created = new Date((e.occurred_at as Date).getTime() + 40 * 60_000);
    if (created >= now) continue;
    const ruleCode = DEFECT_RULE[p.category] ?? "minor_repair";
    // A mobile fitter calls at home in the evening; a garage visit is first thing in the morning.
    const atGarage = ruleOf(ruleCode)?.supplierKind === "garage";
    book(v, ruleCode, londonInstant(tomorrow, atGarage ? 8 * 60 + 30 : 18 * 60 + 30), String(p.description), String(e.id), created);
  }
  // Services due in the next week: booked at the depot garage on the due date.
  for (const d of t.van_due_dates.filter((x) => x.kind === "service")) {
    const due = dayFromIso(String(d.due_on));
    if (due < today || due > today + 7) continue;
    const v = vanById.get(String(d.van_id));
    if (!v || v.row.status === "off_road") continue;
    let day = due;
    while (!isWorkingDay(day)) day++;
    book(v, "service_due", londonInstant(day, 8 * 60), `${v.svcMonths}-month service`, null, londonInstant(today - rng.int(2, 9), 11 * 60));
  }
  t.fleet_work_orders.push(...booked);
}
