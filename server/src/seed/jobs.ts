// Jobs and field service seed step (also stock control and health and safety): a year of planned maintenance and
// reactive faults, the hand-made demo stories, engineers' days simulated event by event (checklists, travel,
// arrival, parts from the van, photos, sign-off), van stock, and the jobs rows themselves.

import { CHECKLIST_TEMPLATES, type AssetType, type Skill } from "./reference.js";
import {
  addMinutes, coord, dayFromIso, dayOfYear, distanceKm, isWorkingDay, isoFromDay, jitter, londonInstant, money, must, round2, weekday,
  type Day, type LatLng,
} from "./util.js";
import type { Asset, Engineer, PartNeed, PlannedJob, Row, SeedContext, Site } from "./model.js";

/**
 * What the field-service generator needs. The UK step builds one from the shared SeedContext; the Ireland step builds
 * its own, with its own random stream, sites, engineers, users, prices and ledger, so it never shifts UK data.
 */
export type FieldKit = Pick<SeedContext, "rng" | "t" | "today" | "start" | "now" | "U" | "D" | "idem" | "P" | "C" | "templateId" | "post" | "recordPurchase" | "allEvents" | "allMovements"> & {
  sites: Site[];
  engineers: Engineer[];
  jobs: PlannedJob[];
  /** User key of the helpdesk scheduler, who books jobs and restocks vans. */
  schedulerKey: string;
};

export const kitFromContext = (ctx: SeedContext): FieldKit => ({ ...ctx, sites: ctx.sites, engineers: ctx.engineers, jobs: ctx.jobs, schedulerKey: "joanne" });

const nextWorkingDay = (d: Day) => { let x = d; while (!isWorkingDay(x)) x++; return x; };
const prio = { P1: 0, P2: 1, P3: 2, P4: 3 };

/** A job planner bound to one kit: every new job takes an id from the kit's stream and joins its job list. */
export function jobPlanner(k: FieldKit) {
  const resolveParts = (chances: PartChance[]): PartNeed[] => {
    const out: PartNeed[] = [];
    for (const [code, chance, minQ, maxQ] of chances) if (k.rng.chance(chance)) out.push({ code, qty: k.rng.int(minQ ?? 1, maxQ ?? minQ ?? 1) });
    return out;
  };
  const newJob = (j: Omit<PlannedJob, "id" | "events" | "movements">): PlannedJob => {
    const job: PlannedJob = { ...j, id: k.rng.uuid(), events: [], movements: [] };
    k.jobs.push(job);
    return job;
  };
  return { resolveParts, newJob };
}

/** A year of planned maintenance (from each asset's schedule) and reactive faults (seasonal, worse on older kit). */
export function planRoutineJobs(k: FieldKit, skip: { planned?: (asset: Asset, day: Day) => boolean; reactive?: (site: Site, asset: Asset, day: Day) => boolean } = {}) {
  const { rng, today, start } = k;
  const { resolveParts, newJob } = jobPlanner(k);
  for (const site of k.sites) {
    for (const asset of site.assets) {
      const plan = PLANNED[asset.type];
      const period = Math.round(365 / plan.perYear);
      const phase = rng.int(0, period - 1);
      let kk = 0;
      for (let d = start + phase; d <= today + 14; d += period, kk++) {
        if (skip.planned?.(asset, d)) continue;
        const day = nextWorkingDay(d);
        newJob({ site, asset, jobType: "planned", priority: asset.type === "water_heater" ? "P3" : "P4", title: plan.title(kk), description: `Planned maintenance from the PPM schedule (${plan.perYear}x per year).`, reportedAt: londonInstant(day - 28, 9 * 60), targetDay: day, skill: SKILL_FOR[asset.type], parts: resolveParts(plan.parts(kk)), workMinutes: rng.int(...plan.minutes(kk)), cancelled: day < today && rng.chance(0.02) });
      }
    }
  }
  for (let d = start; d < today; d++) {
    const winter = (1 + Math.cos((2 * Math.PI * (dayOfYear(d) - 15)) / 365)) / 2;
    for (const site of k.sites) {
      for (const asset of site.assets) {
        if (skip.reactive?.(site, asset, d)) continue;
        let p = REACTIVE_BASE[asset.type] * GRADE_FACTOR[asset.grade];
        if (asset.type === "boiler" || asset.type === "heat_exchanger") p *= 0.3 + 1.5 * winter;
        if (asset.type === "chiller") p *= 0.3 + 1.6 * (1 - winter);
        if (!rng.chance(p)) continue;
        const fault = rng.pick(FAULTS[asset.type]);
        const vulnerable = ["Care home", "GP surgery", "Health centre", "Primary care centre"].includes(site.def.siteType);
        const priority = asset.type === "boiler" && winter > 0.5 ? (vulnerable ? "P1" : "P2") : asset.type === "water_heater" && fault.title.includes("hot") ? "P2" : rng.pick(["P2", "P3", "P3", "P4"] as const);
        const reportedAt = londonInstant(d, rng.int(6 * 60, 17 * 60));
        const target = priority === "P1" || priority === "P2" ? d : d + rng.int(1, priority === "P3" ? 2 : 5);
        newJob({ site, asset, jobType: "reactive", priority, title: fault.title, description: fault.description, reportedAt, targetDay: nextWorkingDay(target), skill: SKILL_FOR[asset.type], parts: resolveParts(fault.parts), workMinutes: rng.int(...fault.minutes) });
      }
    }
  }
}

/** Engineers' booked load per day, shared between hand-made bookings and the assignment pass. */
export function dayBook() {
  const load = new Map<string, number>();
  const capacity = (e: Engineer, d: Day) => load.get(`${e.id}|${d}`) ?? 0;
  const book = (e: Engineer, d: Day, n = 1) => load.set(`${e.id}|${d}`, capacity(e, d) + n);
  return { capacity, book };
}

/** Give every unassigned job the nearest engineer with the skill (sometimes the second nearest) on a day with room. */
export function assignJobs(k: FieldKit, days: ReturnType<typeof dayBook>) {
  for (const job of [...k.jobs].sort((a, b) => a.targetDay - b.targetDay || prio[a.priority] - prio[b.priority])) {
    if (job.day !== undefined) continue;
    const candidates = k.engineers.filter((e) => e.def.skills.includes(job.skill) || (job.skill === "water_hygiene" && e.def.skills.includes("gas")))
      .sort((a, b) => distanceKm(a.def.home, job.site.point) - distanceKm(b.def.home, job.site.point));
    const chosen = candidates.length > 1 && k.rng.chance(0.2) ? must(candidates[1], "candidate") : must(candidates[0], `engineer with ${job.skill}`);
    let d = job.targetDay;
    const cap = job.priority === "P1" || job.priority === "P2" ? 5 : 4;
    while (!isWorkingDay(d) || days.capacity(chosen, d) >= cap) d++;
    job.engineer = chosen;
    job.day = d;
    days.book(chosen, d);
  }
}

const SKILL_FOR: Record<AssetType, Skill> = {
  boiler: "gas", water_heater: "water_hygiene", chiller: "refrigeration", pump: "hvac", ahu: "hvac",
  heat_exchanger: "hvac", pressurisation_unit: "hvac",
};

type PartChance = [code: string, chance: number, minQty?: number, maxQty?: number];
interface Fault {
  title: string;
  description: string;
  parts: PartChance[];
  minutes: [number, number];
}

const FAULTS: Record<AssetType, Fault[]> = {
  boiler: [
    { title: "Boiler locked out, no heating", description: "Lead boiler showing a lockout code. Site reports radiators cold.", parts: [["NG-BLR-0102", 0.5], ["NG-BLR-0103", 0.4], ["NG-BLR-0107", 0.08]], minutes: [60, 150] },
    { title: "Low system pressure fault", description: "Boiler display shows low water pressure. Site topped up last week.", parts: [["NG-BLR-0108", 0.6], ["NG-BLR-0101", 0.4], ["NG-PRS-0701", 0.15]], minutes: [60, 120] },
    { title: "Boiler short cycling", description: "Boiler firing and stopping every few minutes; building slow to heat.", parts: [["NG-BLR-0101", 0.3], ["NG-BLR-0105", 0.1]], minutes: [75, 150] },
    { title: "Intermittent ignition failure", description: "Boiler fails to light on first attempt, resets manually.", parts: [["NG-BLR-0102", 0.8], ["NG-BLR-0104", 0.1]], minutes: [60, 120] },
    { title: "Condensate blockage, boiler locked out", description: "Condensate pipe suspected frozen or blocked; boiler locked out.", parts: [["NG-BLR-0106", 0.9]], minutes: [45, 90] },
  ],
  chiller: [
    { title: "Chiller tripped on high pressure", description: "Chiller alarm on the BMS: HP trip. Building warming up.", parts: [["NG-CHL-0503", 0.5], ["NG-ELC-0801", 0.3]], minutes: [90, 180] },
    { title: "Chilled water temperature high", description: "Chilled water flow above set point. Low refrigerant charge suspected.", parts: [["NG-CHL-0501", 1, 2, 6], ["NG-CHL-0502", 0.6], ["NG-CHL-0504", 0.1]], minutes: [120, 240] },
    { title: "Compressor failed to start", description: "Circuit 1 compressor not starting; chiller running at half capacity.", parts: [["NG-CHL-0503", 0.6], ["NG-CHL-0505", 0.22], ["NG-CHL-0501", 0.6, 3, 8]], minutes: [150, 300] },
  ],
  pump: [
    { title: "Pump noisy, bearing wear suspected", description: "Grinding noise from pump; vibration higher than usual.", parts: [["NG-PMP-0202", 0.8], ["NG-PMP-0201", 0.4]], minutes: [90, 180] },
    { title: "Pump seal leaking", description: "Water dripping from pump shaft seal onto plant room floor.", parts: [["NG-PMP-0201", 0.9]], minutes: [75, 150] },
    { title: "Pump tripped, will not restart", description: "Duty pump tripped; standby running. Overload reset did not hold.", parts: [["NG-ELC-0802", 0.5], ["NG-PMP-0203", 0.15], ["NG-ELC-0801", 0.3]], minutes: [60, 180] },
  ],
  ahu: [
    { title: "AHU fan belt snapped, no ventilation", description: "No air from supply grilles; AHU motor running but fan still.", parts: [["NG-AHU-0403", 0.95]], minutes: [45, 90] },
    { title: "Frost protection tripped", description: "Supply air too cold; frost stat tripped and AHU shut down.", parts: [["NG-AHU-0404", 0.4]], minutes: [60, 150] },
    { title: "AHU fan tripped", description: "AHU off on fault; BMS shows fan overload.", parts: [["NG-ELC-0801", 0.4], ["NG-ELC-0802", 0.5]], minutes: [60, 120] },
  ],
  water_heater: [
    { title: "Hot water temperature low", description: "Hand-wash outlets lukewarm. Stored temperature may be below 60 C.", parts: [["NG-WTR-0302", 0.6], ["NG-WTR-0303", 0.2]], minutes: [60, 120] },
    { title: "Relief valve discharging", description: "Temperature and pressure relief valve discharging to tundish.", parts: [["NG-WTR-0304", 0.9]], minutes: [45, 90] },
    { title: "Mixing valve fault, outlets too hot", description: "Outlets running too hot at basins. Scald risk reported.", parts: [["NG-WTR-0303", 0.9]], minutes: [45, 90] },
  ],
  heat_exchanger: [
    { title: "Heat exchanger leaking at plates", description: "Weeping from plate pack; small puddle under the unit.", parts: [["NG-HEX-0601", 0.6]], minutes: [120, 240] },
  ],
  pressurisation_unit: [
    { title: "Pressurisation unit low-pressure alarm", description: "Unit in alarm; pump running frequently.", parts: [["NG-PRS-0702", 0.3], ["NG-PRS-0701", 0.3]], minutes: [60, 120] },
  ],
};

const PLANNED: Record<AssetType, { perYear: number; title: (k: number) => string; parts: (k: number) => PartChance[]; minutes: (k: number) => [number, number] }> = {
  boiler: { perYear: 2, title: (k) => (k % 2 === 0 ? "Annual gas service and combustion analysis" : "Six-monthly boiler inspection"), parts: (k) => (k % 2 === 0 ? [["NG-BLR-0109", 1], ["NG-GEN-0901", 0.5], ["NG-GEN-0902", 0.5]] : [["NG-GEN-0902", 0.3]]), minutes: (k) => (k % 2 === 0 ? [100, 150] : [45, 75]) },
  chiller: { perYear: 2, title: () => "Six-monthly chiller service and F-Gas leak check", parts: () => [["NG-CHL-0501", 0.5, 1, 2]], minutes: () => [120, 180] },
  pump: { perYear: 1, title: () => "Annual pump inspection and vibration check", parts: () => [["NG-GEN-0902", 0.2]], minutes: () => [40, 70] },
  ahu: { perYear: 4, title: () => "Quarterly AHU filter change and belt check", parts: () => [["NG-AHU-0401", 1, 4, 4], ["NG-AHU-0402", 0.5, 2, 2], ["NG-AHU-0403", 0.2]], minutes: () => [60, 90] },
  water_heater: { perYear: 4, title: (k) => (k % 4 === 0 ? "Annual calorifier inspection and anode check" : "Quarterly legionella temperature check and flush"), parts: (k) => (k % 4 === 0 ? [["NG-WTR-0301", 1]] : []), minutes: (k) => (k % 4 === 0 ? [75, 110] : [35, 55]) },
  heat_exchanger: { perYear: 1, title: () => "Annual plate heat exchanger inspection", parts: () => [["NG-HEX-0601", 0.1]], minutes: () => [75, 120] },
  pressurisation_unit: { perYear: 1, title: () => "Annual pressurisation unit and expansion vessel check", parts: () => [["NG-PRS-0701", 0.1]], minutes: () => [35, 60] },
};

const REACTIVE_BASE: Record<AssetType, number> = {
  boiler: 0.0048, chiller: 0.0055, pump: 0.0026, ahu: 0.0024, water_heater: 0.003, heat_exchanger: 0.0012, pressurisation_unit: 0.0022,
};
const GRADE_FACTOR = { A: 0.6, B: 0.9, C: 1.3, D: 1.8 } as const;
const SLA_HOURS = { P1: 4, P2: 24, P3: 72, P4: 168 } as const;

export function seedJobs(ctx: SeedContext) {
  const { today, U, D, siteByKey, assetAt, eng } = ctx;
  const k = kitFromContext(ctx);
  const { newJob } = jobPlanner(k);

  // Assets with a hand-made job today: keep their recent history clear so sensor stories make sense.
  const samTodayAssets = new Set([assetAt("rmc", "B-01").id, assetAt("hhc", "WH-01").id, assetAt("cdw", "P-02").id, assetAt("cbs", "AHU-01").id, assetAt("rmc", "PU-01").id]);

  // A year of planned maintenance and reactive faults, keeping today's story assets clear.
  planRoutineJobs(k, {
    planned: (asset, d) => samTodayAssets.has(asset.id) && d > today - 110,
    reactive: (site, asset, d) => (samTodayAssets.has(asset.id) && d > today - 60) || (site.def.key === "lhh" && asset.tag === "WH-01"), // lhh's fault is hand-made below
  });

  // Hand-made: Larkspur House hot water excursion in July (sensor story + resolved alert)
  const lhhDay = nextWorkingDay(dayFromIso(`${isoFromDay(today - 140).slice(0, 4)}-07-15`));
  const lhhJob = newJob({ site: siteByKey("lhh"), asset: assetAt("lhh", "WH-01"), jobType: "reactive", priority: "P2", title: "Hot water temperature low", description: "Stored temperature alarm: calorifier below 60 C for over 24 hours. Legionella control at risk.", reportedAt: londonInstant(lhhDay, 7 * 60 + 40), targetDay: lhhDay, skill: "water_hygiene", parts: [{ code: "NG-WTR-0302", qty: 1 }], workMinutes: 95 });

  // Hidden anomaly 1: Dan Whitaker claims a long job at Calder DC Wakefield, but his phone never got near the site.
  const fakeDay = nextWorkingDay(today - 9);
  const fakeJob = newJob({ site: siteByKey("cdw"), asset: assetAt("cdw", "AHU-01"), jobType: "reactive", priority: "P3", title: "Office AHU not heating", description: "Warehouse office block cold; AHU heating coil valve suspected stuck.", reportedAt: londonInstant(fakeDay - 1, 15 * 60 + 12), targetDay: fakeDay, skill: "hvac", parts: [{ code: "NG-AHU-0404", qty: 1 }], workMinutes: 270, engineer: eng("dan"), special: "fake_arrival", fixedStart: 8 * 60 + 5 });

  // Hidden anomaly 2: an invoice landing just under the GBP 5,000 single-approver limit.
  const limitDay = nextWorkingDay(today - 19);
  const limitJob = newJob({ site: siteByKey("lhy"), asset: assetAt("lhy", "CH-01"), jobType: "reactive", priority: "P2", title: "Compressor failed to start", description: "Chiller circuit 1 compressor not starting. Kitchen and server room cooling affected.", reportedAt: londonInstant(limitDay, 6 * 60 + 48), targetDay: limitDay, skill: "refrigeration", parts: [{ code: "NG-CHL-0505", qty: 1, unitCost: 3156.4 }, { code: "NG-CHL-0503", qty: 1 }, { code: "NG-CHL-0501", qty: 8 }, { code: "NG-CHL-0502", qty: 1 }, { code: "NG-CHL-0504", qty: 1 }], workMinutes: 570, engineer: eng("tom"), special: "approval_limit", fixedStart: 7 * 60 + 40 });

  // A genuine large repair above the limit, so the history shows the second-approver rule working.
  const bigDay = nextWorkingDay(today - 68);
  const bigJob = newJob({ site: siteByKey("tlb"), asset: assetAt("tlb", "CH-01"), jobType: "reactive", priority: "P2", title: "Both compressors failed: laboratory cooling lost", description: "Chiller locked out on both circuits after a power dip. Cold-room and lab cooling on temporary units.", reportedAt: londonInstant(bigDay, 7 * 60 + 5), targetDay: bigDay, skill: "refrigeration", parts: [{ code: "NG-CHL-0505", qty: 2 }, { code: "NG-CHL-0503", qty: 2 }, { code: "NG-CHL-0501", qty: 10 }, { code: "NG-CHL-0502", qty: 1 }], workMinutes: 600, engineer: eng("liam"), special: "over_limit", fixedStart: 7 * 60 + 30 });

  // Over the limit and first-approved by finance: waiting for Hannah as second approver.
  const pendDay = nextWorkingDay(today - 4);
  const pendJob = newJob({ site: siteByKey("cdd"), asset: assetAt("cdd", "CH-01"), jobType: "reactive", priority: "P2", title: "Chiller compressors failed after power outage", description: "Both compressors seized after a site power outage. Office and goods-in cooling lost; temporary units on hire.", reportedAt: londonInstant(pendDay, 6 * 60 + 55), targetDay: pendDay, skill: "refrigeration", parts: [{ code: "NG-CHL-0505", qty: 2 }, { code: "NG-CHL-0503", qty: 2 }, { code: "NG-CHL-0501", qty: 9 }, { code: "NG-CHL-0502", qty: 1 }], workMinutes: 540, engineer: eng("tom"), special: "pending_second", fixedStart: 8 * 60 + 15 });

  // Today: Sam Patel's five jobs
  const sam = eng("sam");
  const samSpecs: { site: string; tag: string; jobType: "reactive" | "planned"; priority: PlannedJob["priority"]; title: string; description: string; reported: [Day, number]; start: number; minutes: number; parts: PartNeed[] }[] = [
    { site: "rmc", tag: "B-01", jobType: "reactive", priority: "P1", title: "Boiler 1 locked out: low system pressure", description: "Reported 06:52 by Julie Thwaite (Practice Manager). Boiler 1 in low-pressure lockout, system pressure 0.55 bar. Consulting rooms cold and the surgery opens at 08:00. Boiler 2 cannot carry the full load.", reported: [today, 6 * 60 + 52], start: 8 * 60, minutes: 90, parts: [{ code: "NG-BLR-0101", qty: 1 }, { code: "NG-BLR-0108", qty: 1 }] },
    { site: "hhc", tag: "WH-01", jobType: "planned", priority: "P3", title: "Quarterly legionella temperature check and flush", description: "Planned maintenance from the PPM schedule. Record stored and return temperatures; flush little-used outlets.", reported: [today - 28, 9 * 60], start: 10 * 60, minutes: 50, parts: [] },
    { site: "cdw", tag: "P-02", jobType: "reactive", priority: "P3", title: "Chilled water pump noisy: vibration rising", description: "BMS trend shows P-02 vibration rising for a month. Site engineer reports grinding noise. Replace bearings and seal.", reported: [today - 1, 14 * 60 + 25], start: 11 * 60 + 45, minutes: 105, parts: [{ code: "NG-PMP-0202", qty: 1 }, { code: "NG-PMP-0201", qty: 1 }] },
    { site: "cbs", tag: "AHU-01", jobType: "planned", priority: "P3", title: "Quarterly AHU filter change and belt check", description: "Planned maintenance. Filter differential pressure is high on the BMS; change panel and bag filters.", reported: [today - 28, 9 * 60], start: 14 * 60, minutes: 75, parts: [{ code: "NG-AHU-0401", qty: 4 }, { code: "NG-AHU-0402", qty: 2 }] },
    { site: "rmc", tag: "PU-01", jobType: "planned", priority: "P4", title: "Pressurisation unit check after Boiler 1 fault", description: "Follow-up to this morning's low-pressure fault: check the pressurisation unit and expansion vessel charge, and confirm the system holds pressure.", reported: [today, 7 * 60 + 5], start: 16 * 60, minutes: 45, parts: [] },
  ];
  const samJobs = samSpecs.map((s, i) => newJob({ scheduledBy: i === 2 ? "hannah" : undefined, site: siteByKey(s.site), asset: assetAt(s.site, s.tag), jobType: s.jobType, priority: s.priority, title: s.title, description: s.description, reportedAt: londonInstant(s.reported[0], s.reported[1]), targetDay: today, skill: SKILL_FOR[assetAt(s.site, s.tag).type], parts: s.parts, workMinutes: s.minutes, engineer: sam, special: "sam_today", fixedStart: s.start, day: today }));

  // ------------------------------------------------------------ assign engineers and days
  const days = dayBook();
  days.book(eng("dan"), fakeDay);
  days.book(eng("tom"), limitDay, 99);
  days.book(sam, today, 99);
  days.book(eng("liam"), bigDay, 99);
  days.book(eng("tom"), pendDay, 99);
  pendJob.day = pendDay;
  bigJob.day = bigDay;
  fakeJob.day = fakeDay;
  limitJob.day = limitDay;
  assignJobs(k, days);

  // ------------------------------------------------------------ simulate each engineer's days
  const { move } = simulateDays(k);

  // Make sure Sam's van has what today's jobs need, except the seal kit he never carries.
  {
    const at = londonInstant(today, 6 * 60 + 40);
    let cost = 0;
    const need = new Map<string, number>();
    for (const j of samJobs) for (const p of j.parts) need.set(p.code, (need.get(p.code) ?? 0) + p.qty);
    for (const [code, qty] of need) {
      if (!sam.profile.has(code)) continue;
      const have = sam.stock.get(code) ?? 0;
      if (have < qty) {
        move({ code, fromType: "supplier", toType: "van", toVan: sam.vanId, qty: qty - have, reason: "Top-up for today's jobs", at, user: U("joanne"), device: D("joanne") });
        sam.stock.set(code, qty);
        cost += (qty - have) * ctx.C(code);
      }
    }
    if (cost > 0) ctx.recordPurchase(at, round2(cost), `Top-up, van ${sam.def.van.registration}`);
  }

  writeJobRows(k, 240001);
  writeVanStock(k);
  ctx.story = { samJobs, lhhJob, fakeJob };
}

const preTaskTemplate = (type: AssetType) => CHECKLIST_TEMPLATES.find((c) => c.phase === "pre_task" && c.assetType === type) ?? must(CHECKLIST_TEMPLATES.find((c) => c.code === "PT-GEN"), "PT-GEN");

/**
 * Simulates every engineer's working days, event by event: opening van stock, Monday restocks, the pre-journey check,
 * trade-counter collections, travel, arrival, checklists, work, parts, photos, sign-off and leaving. Returns the
 * stock-movement helper for callers that add story movements afterwards.
 */
export function simulateDays(k: FieldKit) {
  const { rng, t, today, start, U, D, idem, P, C, templateId, post, recordPurchase, engineers } = k;
  const jobs = k.jobs;
  const responses = t.checklist_responses;
  const allEvents = k.allEvents;
  const allMovements = k.allMovements;
  const joanne = U(k.schedulerKey);
  const joanneDevice = D(k.schedulerKey);

  const move = (m: { code: string; fromType: string; fromVan?: string; toType: string; toVan?: string; qty: number; unitCost?: number; jobId?: string; reason: string; at: Date; user: string; device: string }): Row => {
    const row: Row = { id: rng.uuid(), part_id: P(m.code), from_type: m.fromType, from_van_id: m.fromVan ?? null, to_type: m.toType, to_van_id: m.toVan ?? null, quantity: m.qty, unit_cost: money(m.unitCost ?? C(m.code)), job_id: m.jobId ?? null, reason: m.reason, occurred_at: m.at, user_id: m.user, device_id: m.device, idempotency_key: idem(m.device) };
    allMovements.push(row);
    return row;
  };
  const event = (job: PlannedJob, e: Engineer, type: string, at: Date, where: LatLng | null, payload: Row = {}, accuracy?: number): string => {
    const id = rng.uuid();
    const row: Row = { id, job_id: job.id, event_type: type, occurred_at: at, latitude: where ? coord(where.lat) : null, longitude: where ? coord(where.lng) : null, location_accuracy_m: where ? (accuracy ?? rng.int(4, 14)).toFixed(1) : null, user_id: e.userId, device_id: e.def.phone, idempotency_key: idem(e.def.phone), payload: JSON.stringify(payload) };
    job.events.push(row);
    allEvents.push(row);
    return id;
  };
  const checklist = (job: PlannedJob, e: Engineer, code: string, at: Date, where: LatLng) => {
    const def = must(CHECKLIST_TEMPLATES.find((c) => c.code === code), code);
    const id = rng.uuid();
    responses.push({ id, job_id: job.id, template_id: must(templateId.get(code), code), user_id: e.userId, device_id: e.def.phone, answers: JSON.stringify(Object.fromEntries(def.items.map((i) => [i.key, true]))), all_passed: true, completed_at: at, latitude: coord(where.lat), longitude: coord(where.lng), created_at: at });
    event(job, e, "checklist_done", at, where, { phase: def.phase, template_code: code, checklist_response_id: id, all_passed: true });
  };
  const sensorValueAtVisit = (asset: Asset): Row | null => {
    const metric = asset.sensors[0];
    if (!metric) return null;
    const typical: Record<string, number> = { flow_temp_c: 72, system_pressure_bar: 1.5, vibration_mm_s: 1.9, stored_temp_c: 62, supply_air_temp_c: 19, filter_dp_pa: 140, chw_flow_temp_c: 7 };
    return { metric, value: round2((typical[metric] ?? 0) * rng.float(0.94, 1.06)), source: "engineer handheld" };
  };

  // Opening van stock
  const opening = londonInstant(start, 6 * 60 + 30);
  for (const e of engineers) {
    let cost = 0;
    for (const [code, [, max]] of e.profile) {
      if (max === 0) continue;
      move({ code, fromType: "supplier", toType: "van", toVan: e.vanId, qty: max, reason: "Opening van stock", at: opening, user: joanne, device: joanneDevice });
      e.stock.set(code, max);
      cost += max * C(code);
    }
    recordPurchase(opening, round2(cost), `Opening stock for van ${e.def.van.registration}`);
  }

  const jobsByEngineerDay = new Map<string, PlannedJob[]>();
  for (const j of jobs) {
    const key = `${must(j.engineer, "engineer").id}|${must(j.day, "day")}`;
    jobsByEngineerDay.set(key, [...(jobsByEngineerDay.get(key) ?? []), j]);
  }

  for (const e of engineers) {
    for (let d = start; d < today; d++) {
      // Monday restock to max for anything at or below min
      if (weekday(d) === 1) {
        const at = londonInstant(d, 6 * 60 + 45);
        let cost = 0;
        for (const [code, [min, max]] of e.profile) {
          const have = e.stock.get(code) ?? 0;
          if (have <= min && max > have) {
            move({ code, fromType: "supplier", toType: "van", toVan: e.vanId, qty: max - have, reason: "Weekly van restock", at, user: joanne, device: joanneDevice });
            e.stock.set(code, max);
            cost += (max - have) * C(code);
          }
        }
        if (cost > 0) recordPurchase(at, round2(cost), `Weekly restock, van ${e.def.van.registration}`);
      }
      const dayJobs = (jobsByEngineerDay.get(`${e.id}|${d}`) ?? []).sort((a, b) => (a.fixedStart ?? 1e6) - (b.fixedStart ?? 1e6) || prio[a.priority] - prio[b.priority]);
      if (dayJobs.length === 0) continue;
      let clock = londonInstant(d, rng.int(7 * 60 + 15, 7 * 60 + 50));
      let here: LatLng = e.def.home;
      for (const job of dayJobs) {
        if (job.cancelled) continue;
        if (job.fixedStart !== undefined) clock = londonInstant(d, job.fixedStart - 25);
        const fake = job.special === "fake_arrival";
        const phoneAt = (p: LatLng, m = 12) => (fake ? jitter(rng, e.def.home, 15) : jitter(rng, p, m));
        // Prepare
        checklist(job, e, "PJ-GEN", clock, phoneAt(here, 5));
        for (const need of job.parts) {
          const have = e.stock.get(need.code) ?? 0;
          if (have < need.qty) {
            const qty = need.qty - have;
            const at = addMinutes(clock, 3);
            move({ code: need.code, fromType: "supplier", toType: "van", toVan: e.vanId, qty, unitCost: need.unitCost, jobId: job.id, reason: "Collected from trade counter for this job", at, user: e.userId, device: e.def.phone });
            e.stock.set(need.code, have + qty);
            recordPurchase(at, round2(qty * (need.unitCost ?? C(need.code))), `Trade counter collection, van ${e.def.van.registration}`);
            clock = addMinutes(clock, 20);
          }
        }
        // Travel
        clock = addMinutes(clock, rng.int(2, 6));
        event(job, e, "travel_start", clock, phoneAt(here, 8));
        const travel = Math.round((distanceKm(here, job.site.point) / 38) * 60 + rng.int(6, 14));
        clock = addMinutes(clock, travel);
        // Arrive
        const ap = job.site.primaryAp.point;
        job.arrivedEventId = event(job, e, "arrived", clock, phoneAt(ap, 18), { access_point_id: job.site.primaryAp.id, method: "gps" });
        clock = addMinutes(clock, rng.int(4, 9));
        checklist(job, e, preTaskTemplate(job.asset.type).code, clock, phoneAt(ap, 25));
        // Work
        clock = addMinutes(clock, rng.int(1, 4));
        job.workStart = clock;
        job.workStartEventId = event(job, e, "work_start", clock, phoneAt(ap, 25));
        const workEnd = addMinutes(clock, job.workMinutes);
        if (!fake) event(job, e, "photo_added", addMinutes(clock, 4), phoneAt(ap, 25), { caption: "Before", photo_url: `/placeholders/photos/${job.id}-before.jpg`, sha256: rng.hex(64) });
        const reading = sensorValueAtVisit(job.asset);
        if (reading && !fake) event(job, e, "reading_recorded", addMinutes(clock, 10), phoneAt(ap, 25), reading);
        job.parts.forEach((need, i) => {
          const at = addMinutes(clock, Math.round((job.workMinutes * (i + 1)) / (job.parts.length + 1)));
          const row = move({ code: need.code, fromType: "van", fromVan: e.vanId, toType: "site", qty: need.qty, unitCost: need.unitCost, jobId: job.id, reason: `Used on job at ${job.site.def.name}`, at, user: e.userId, device: e.def.phone });
          job.movements.push(row);
          e.stock.set(need.code, (e.stock.get(need.code) ?? 0) - need.qty);
          event(job, e, "part_used", at, phoneAt(ap, 25), { stock_movement_id: row.id, catalogue_code: need.code, quantity: need.qty });
        });
        if (!fake) event(job, e, "photo_added", addMinutes(workEnd, -3), phoneAt(ap, 25), { caption: "After", photo_url: `/placeholders/photos/${job.id}-after.jpg`, sha256: rng.hex(64) });
        clock = workEnd;
        job.workEnd = clock;
        job.workEndEventId = event(job, e, "work_end", clock, phoneAt(ap, 25), { notes: job.parts.length ? "Faulty components replaced and tested." : "Inspection complete, no defects found." });
        // Sign off and leave
        clock = addMinutes(clock, rng.int(3, 7));
        checklist(job, e, "PO-GEN", clock, phoneAt(ap, 25));
        clock = addMinutes(clock, rng.int(2, 5));
        job.signedOffAt = clock;
        event(job, e, "signed_off", clock, phoneAt(ap, 25), { customer_name: rng.pick(job.site.def.contacts).replace(/ \(.*\)$/, ""), signature_ref: `sig-${rng.hex(12)}`, signature_sha256: rng.hex(64) });
        const materials = round2(job.movements.reduce((s, m) => s + Number(m.quantity) * Number(m.unit_cost), 0));
        if (materials > 0) post([{ account: "5100", debit: materials }, { account: "1300", credit: materials }], { at: clock, user: e.userId, device: e.def.phone, reason: "Materials used on job", jobId: job.id });
        clock = addMinutes(clock, rng.int(2, 6));
        event(job, e, "departed", clock, phoneAt(ap, 25));
        here = fake ? e.def.home : ap;
      }
    }
  }

  return { move };
}

/** The jobs rows (references from refStart, in order reported) and parts still needed for future jobs. */
export function writeJobRows(k: FieldKit, refStart: number) {
  const { t, today, U, P } = k;
  const scheduler = U(k.schedulerKey);
  const sortedJobs = [...k.jobs].sort((a, b) => a.reportedAt.getTime() - b.reportedAt.getTime());
  sortedJobs.forEach((j, i) => {
    const day = must(j.day, "day");
    const completed = day < today && !j.cancelled;
    const startMin = j.fixedStart ?? 8 * 60;
    const schedStart = j.workStart && j.fixedStart === undefined
      ? new Date(Math.floor((j.workStart.getTime() - 20 * 60_000) / (15 * 60_000)) * 15 * 60_000)
      : londonInstant(day, startMin);
    const schedEnd = addMinutes(schedStart, Math.ceil((j.workMinutes + 30) / 15) * 15);
    const ref = `NG-${String(refStart + i).padStart(6, "0")}`;
    j.reference = ref;
    t.jobs.push({
      id: j.id, reference: ref, site_id: j.site.id, asset_id: j.asset.id, job_type: j.jobType, priority: j.priority,
      status: j.cancelled ? "cancelled" : completed ? "completed" : "scheduled", title: j.title, description: j.description,
      reported_at: j.reportedAt, scheduled_engineer_id: must(j.engineer, "engineer").id, scheduled_start: schedStart, scheduled_end: schedEnd,
      scheduled_by: j.scheduledBy ? U(j.scheduledBy) : scheduler, sla_due: new Date(j.reportedAt.getTime() + SLA_HOURS[j.priority] * 3_600_000),
      created_at: j.reportedAt, created_by: j.scheduledBy ? U(j.scheduledBy) : scheduler, updated_at: j.signedOffAt ?? j.reportedAt,
    });
    if (day >= today) for (const p of j.parts) t.job_parts_required.push({ job_id: j.id, part_id: P(p.code), quantity: p.qty });
  });
}

/** Van stock rows, derived from the simulated movements. */
export function writeVanStock(k: FieldKit) {
  for (const e of k.engineers) {
    for (const [code, [min, max]] of e.profile) {
      k.t.van_stock.push({ van_id: e.vanId, part_id: k.P(code), quantity: e.stock.get(code) ?? 0, min_qty: min, max_qty: Math.max(max, 1), updated_at: k.now });
    }
  }
}

