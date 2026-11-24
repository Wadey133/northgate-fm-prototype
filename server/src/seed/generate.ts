// Builds the full synthetic dataset in memory, in dependency and chronological order.
// The database computes hashes on insert, so this file never writes seq / prev_hash / hash.

import {
  ASSET_TEMPLATES, BUILDING_CONNECTIONS, BUILDING_TEMPLATE, CERTIFICATES, CHECKLIST_TEMPLATES, LIBRARY, LIFECYCLE, ZONE_NAMES, CONNECTIONS, CUSTOMERS, ENGINEERS, LEDGER_ACCOUNTS, MAKES, PARTS, SETTINGS,
  SITES, USERS, VAN_STOCK_PROFILE, type AssetType, type EngineerDef, type SiteDef, type Skill,
} from "./reference.js";
import {
  addMinutes, coord, dayFromIso, dayOfYear, distanceKm, isWorkingDay, isoFromDay, jitter, londonInstant, money, must,
  offset, round2, Rng, weekday, type Day, type LatLng,
} from "./util.js";

export type Row = Record<string, unknown>;

export const TABLE_ORDER = [
  "users", "settings", "customers", "contracts", "site_address_lookup", "sites", "access_points", "assets",
  "asset_connections", "compliance_certificates", "parts", "vans", "engineers", "engineer_certifications", "checklist_templates", "library_documents", "ledger_accounts",
  "jobs", "job_parts_required", "sensor_faults", "checklist_responses", "job_events", "stock_movements", "van_stock", "invoices",
  "invoice_lines", "invoice_adjustments", "ledger_entries", "sensor_readings", "alerts",
] as const;
export type TableName = (typeof TABLE_ORDER)[number];

export interface SeedResult {
  tables: Record<TableName, Row[]>;
  facts: {
    today: string;
    samJobRefs: string[];
    timeClaimAnomalyJob: string;
    approvalLimitAnomalyInvoice: string;
    expiringCertification: string;
  };
}

// ---------------------------------------------------------------- internal model

interface Asset {
  id: string;
  siteKey: string;
  tag: string;
  type: AssetType;
  grade: "A" | "B" | "C" | "D";
  sensors: string[];
  installYear: number;
}

interface Site {
  def: SiteDef;
  id: string;
  point: LatLng;
  primaryAp: { id: string; point: LatLng };
  customerKey: string;
  assets: Asset[];
}

interface Engineer {
  def: EngineerDef;
  id: string;
  userId: string;
  vanId: string;
  stock: Map<string, number>; // part code -> qty on van
  profile: Map<string, [number, number]>;
}

interface PartNeed {
  code: string;
  qty: number;
  unitCost?: number; // supplier price if it differs from the catalogue
}

interface PlannedJob {
  id: string;
  site: Site;
  asset: Asset;
  jobType: "reactive" | "planned";
  priority: "P1" | "P2" | "P3" | "P4";
  title: string;
  description: string;
  reportedAt: Date;
  targetDay: Day;
  skill: Skill;
  parts: PartNeed[];
  workMinutes: number;
  engineer?: Engineer;
  day?: Day;
  special?: "fake_arrival" | "approval_limit" | "over_limit" | "pending_second" | "sam_today";
  scheduledBy?: string; // user key, if not the helpdesk scheduler
  fixedStart?: number; // minutes of day, for hand-made jobs
  cancelled?: boolean;
  // results of simulation
  events: Row[];
  movements: Row[];
  arrivedEventId?: string;
  workStartEventId?: string;
  workEndEventId?: string;
  workStart?: Date;
  workEnd?: Date;
  signedOffAt?: Date;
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

export function generate(today: Day, seed = 20261124): SeedResult {
  const rng = new Rng(seed);
  const t: Record<TableName, Row[]> = Object.fromEntries(TABLE_ORDER.map((n) => [n, []])) as unknown as Record<TableName, Row[]>;
  const start: Day = today - 365;
  const now = londonInstant(today, 7 * 60); // history ends at 07:00 this morning
  const setupAt = londonInstant(start - 30, 9 * 60);

  // ------------------------------------------------------------ users
  const userId = new Map<string, string>();
  const userDevice = new Map<string, string>();
  const email = (name: string) => `${name.toLowerCase().replace(/[^a-z ]/g, "").trim().replace(/ +/g, ".")}@northgatefm.example`;
  for (const u of USERS) {
    const id = rng.uuid();
    userId.set(u.key, id);
    userDevice.set(u.key, u.device);
    t.users.push({ id, display_name: u.name, email: email(u.name), role: u.role, created_at: setupAt });
  }
  for (const e of ENGINEERS) {
    const id = rng.uuid();
    userId.set(e.key, id);
    userDevice.set(e.key, e.phone);
    t.users.push({ id, display_name: e.name, email: email(e.name), role: "engineer", created_at: setupAt });
  }
  const U = (key: string) => must(userId.get(key), `user ${key}`);
  const D = (key: string) => must(userDevice.get(key), `device ${key}`);
  const idem = (device: string) => `${device}:${rng.uuid()}`;

  for (const s of SETTINGS) t.settings.push({ key: s.key, value: JSON.stringify(s.value), description: s.description });

  // ------------------------------------------------------------ customers and contracts
  const customerId = new Map<string, string>();
  const contractId = new Map<string, string>();
  for (const [i, c] of CUSTOMERS.entries()) {
    const id = rng.uuid();
    customerId.set(c.key, id);
    t.customers.push({ id, organisation_name: c.name, company_number: c.companyNumber, sector: c.sector, client_manager_id: U(c.clientManager), billing_email: c.billingEmail, created_at: setupAt, created_by: U("joanne"), updated_at: setupAt });
    const cid = rng.uuid();
    contractId.set(c.key, cid);
    t.contracts.push({ id: cid, customer_id: id, reference: `NGC-${String(2401 + i)}`, starts_on: isoFromDay(start - 30), ends_on: isoFromDay(start - 30 + 3 * 365), hourly_rate: money(c.contract.hourlyRate), callout_fee: money(c.contract.callout), parts_markup_pct: money(c.contract.markupPct), payment_terms_days: c.contract.termsDays, updated_at: setupAt });
  }
  const customerDef = (key: string) => must(CUSTOMERS.find((c) => c.key === key), `customer ${key}`);

  // ------------------------------------------------------------ sites, access points, assets
  const sites: Site[] = [];
  const serials = new Set<string>();
  for (const s of SITES) {
    const a = s.address;
    t.site_address_lookup.push({ uprn: a.uprn, building_name: a.building ?? null, street: a.street, locality: a.locality ?? null, town: a.town, county: a.county, postcode: a.postcode, latitude: coord(a.lat), longitude: coord(a.lng) });
    const id = rng.uuid();
    t.sites.push({ id, uprn: a.uprn, customer_id: must(customerId.get(s.customer), s.customer), name: s.name, site_type: s.siteType, latitude: coord(a.lat), longitude: coord(a.lng), created_at: setupAt, created_by: U("joanne"), updated_at: setupAt });
    const point = { lat: a.lat, lng: a.lng };
    let primaryAp: Site["primaryAp"] | undefined;
    for (const [i, ap] of s.accessPoints.entries()) {
      const apId = rng.uuid();
      const p = offset(point, ap.north, ap.east);
      if (i === 0) primaryAp = { id: apId, point: p };
      t.access_points.push({ id: apId, site_id: id, label: ap.label, latitude: coord(p.lat), longitude: coord(p.lng), three_word_label: ap.words, instructions: ap.instructions, photo_url: `/placeholders/access-points/${s.code.toLowerCase()}-${i + 1}.jpg`, is_primary: i === 0, created_at: setupAt, created_by: U("joanne"), updated_at: setupAt });
    }
    const site: Site = { def: s, id, point, primaryAp: must(primaryAp, `access point for ${s.key}`), customerKey: s.customer, assets: [] };
    for (const slot of ASSET_TEMPLATES[s.template]) {
      const mm = rng.pick(MAKES[slot.type]);
      let year = rng.int(2008, 2023);
      if (s.key === "rmc" && slot.tag === "B-01") year = 2011;
      if (s.key === "cdw" && slot.tag === "P-02") year = 2013;
      const age = 2026 - year;
      const grade = (age < 5 ? rng.pick(["A", "B"]) : age <= 10 ? rng.pick(["B", "B", "C"]) : rng.pick(["C", "C", "D"])) as Asset["grade"];
      let serial = "";
      do serial = `${mm.serialPrefix}${year}${String(rng.int(100000, 999999))}`; while (serials.has(serial));
      serials.add(serial);
      const asset: Asset = { id: rng.uuid(), siteKey: s.key, tag: slot.tag, type: slot.type, grade, sensors: slot.sensors, installYear: year };
      site.assets.push(asset);
      const installDay = dayFromIso(`${year}-${String(rng.int(1, 12)).padStart(2, "0")}-${String(rng.int(1, 28)).padStart(2, "0")}`);
      t.assets.push({ id: asset.id, site_id: id, tag: slot.tag, asset_type: slot.type, name: slot.name, location: slot.location, make: mm.make, model: rng.pick(mm.models), serial_number: serial, install_date: isoFromDay(installDay), condition_grade: grade, qr_code: `NGFM:${s.code}:${slot.tag}`, has_sensors: slot.sensors.length > 0, created_at: setupAt, created_by: U("joanne"), updated_at: setupAt,
        system: LIFECYCLE[slot.type].system, asset_class: "plant", expected_life_years: LIFECYCLE[slot.type].life, replacement_cost: money(LIFECYCLE[slot.type].cost) });
    }
    for (const [from, to, medium] of CONNECTIONS[s.template]) {
      const fa = must(site.assets.find((x) => x.tag === from), from);
      const ta = must(site.assets.find((x) => x.tag === to), to);
      t.asset_connections.push({ id: rng.uuid(), site_id: id, from_asset_id: fa.id, to_asset_id: ta.id, medium, created_at: setupAt });
    }
    sites.push(site);
  }
  const siteByKey = (key: string) => must(sites.find((s) => s.def.key === key), `site ${key}`);
  const assetAt = (siteKey: string, tag: string) => must(siteByKey(siteKey).assets.find((a) => a.tag === tag), `${siteKey} ${tag}`);

  // ------------------------------------------------------------ parts, vans, engineers, certifications
  const partId = new Map<string, string>();
  const partCost = new Map<string, number>();
  for (const p of PARTS) {
    const id = rng.uuid();
    partId.set(p.code, id);
    partCost.set(p.code, p.cost);
    t.parts.push({ id, catalogue_code: p.code, description: p.description, category: p.category, unit_cost: money(p.cost), created_at: setupAt });
  }
  const P = (code: string) => must(partId.get(code), `part ${code}`);
  const C = (code: string) => must(partCost.get(code), `cost ${code}`);

  const engineers: Engineer[] = [];
  const CERT_FOR: Record<Skill, string> = { gas: "gas_safe", refrigeration: "f_gas_cat1", electrical: "18th_edition", water_hygiene: "legionella_control", hvac: "confined_spaces" };
  let expiringCert = "";
  for (const e of ENGINEERS) {
    const vanId = rng.uuid();
    t.vans.push({ id: vanId, registration: e.van.registration, make_model: e.van.makeModel, depot: e.van.depot, created_at: setupAt, updated_at: setupAt });
    const id = rng.uuid();
    t.engineers.push({ id, user_id: U(e.key), employee_number: e.employeeNumber, skills: e.skills, home_area: e.homeArea, home_latitude: coord(e.home.lat), home_longitude: coord(e.home.lng), van_id: vanId, phone_device_id: e.phone, created_at: setupAt, updated_at: setupAt });
    const certTypes = [...new Set([...e.skills.map((s) => CERT_FOR[s]), "asbestos_awareness", "cscs"])];
    for (const ct of certTypes) {
      let expires = today + rng.int(75, 900);
      if (e.key === "tom" && ct === "gas_safe") {
        expires = today + 18;
        expiringCert = `${e.name}: Gas Safe registration expires ${isoFromDay(expires)}`;
      }
      const validYears = ct === "gas_safe" ? 1 : ct === "cscs" ? 5 : 3;
      const issued = expires - validYears * 365;
      const ref = ct === "gas_safe" ? String(rng.int(500000, 599999)) : `${ct.toUpperCase().replace(/_/g, "")}-${rng.int(10000, 99999)}`;
      t.engineer_certifications.push({ id: rng.uuid(), engineer_id: id, cert_type: ct, reference: ref, issued_on: isoFromDay(issued), expires_on: isoFromDay(expires), created_at: setupAt });
    }
    const profile = new Map<string, [number, number]>();
    for (const [code, range] of Object.entries(VAN_STOCK_PROFILE)) {
      const cat = code.slice(3, 6);
      if (cat === "BLR" && !e.skills.includes("gas")) continue;
      if (cat === "CHL" && !e.skills.includes("refrigeration")) continue;
      if (e.key === "sam" && code === "NG-PMP-0201") continue; // Sam's van never carries seal kits (shows "collect from trade counter")
      profile.set(code, range);
    }
    engineers.push({ def: e, id, userId: U(e.key), vanId, stock: new Map(), profile });
  }
  const eng = (key: string) => must(engineers.find((e) => e.def.key === key), `engineer ${key}`);

  // ------------------------------------------------------------ checklist templates, accounts
  const templateId = new Map<string, string>();
  for (const ct of CHECKLIST_TEMPLATES) {
    const id = rng.uuid();
    templateId.set(ct.code, id);
    t.checklist_templates.push({ id, code: ct.code, name: ct.name, phase: ct.phase, asset_type: ct.assetType, version: 1, items: JSON.stringify(ct.items), created_at: setupAt });
  }
  const preTaskTemplate = (type: AssetType) => CHECKLIST_TEMPLATES.find((c) => c.phase === "pre_task" && c.assetType === type) ?? must(CHECKLIST_TEMPLATES.find((c) => c.code === "PT-GEN"), "PT-GEN");
  for (const doc of LIBRARY) {
    t.library_documents.push({ id: rng.uuid(), code: doc.code, asset_type: doc.assetType, title: doc.title, applies_to: doc.appliesTo, summary: doc.summary, steps: JSON.stringify(doc.steps), safety_notes: JSON.stringify(doc.safety), revision: "Rev 3", created_at: setupAt });
  }
  for (const [code, name, type] of LEDGER_ACCOUNTS) t.ledger_accounts.push({ code, name, account_type: type });

  // ------------------------------------------------------------ job planning
  const jobs: PlannedJob[] = [];
  const resolveParts = (chances: PartChance[]): PartNeed[] => {
    const out: PartNeed[] = [];
    for (const [code, chance, minQ, maxQ] of chances) if (rng.chance(chance)) out.push({ code, qty: rng.int(minQ ?? 1, maxQ ?? minQ ?? 1) });
    return out;
  };
  const nextWorkingDay = (d: Day) => { let x = d; while (!isWorkingDay(x)) x++; return x; };
  const newJob = (j: Omit<PlannedJob, "id" | "events" | "movements">): PlannedJob => {
    const job: PlannedJob = { ...j, id: rng.uuid(), events: [], movements: [] };
    jobs.push(job);
    return job;
  };

  // Assets with a hand-made job today: keep their recent history clear so sensor stories make sense.
  const samTodayAssets = new Set([assetAt("rmc", "B-01").id, assetAt("hhc", "WH-01").id, assetAt("cdw", "P-02").id, assetAt("cbs", "AHU-01").id, assetAt("rmc", "PU-01").id]);

  // Planned maintenance
  for (const site of sites) {
    for (const asset of site.assets) {
      const plan = PLANNED[asset.type];
      const period = Math.round(365 / plan.perYear);
      const phase = rng.int(0, period - 1);
      let k = 0;
      for (let d = start + phase; d <= today + 14; d += period, k++) {
        if (samTodayAssets.has(asset.id) && d > today - 110) continue;
        const day = nextWorkingDay(d);
        newJob({ site, asset, jobType: "planned", priority: asset.type === "water_heater" ? "P3" : "P4", title: plan.title(k), description: `Planned maintenance from the PPM schedule (${plan.perYear}x per year).`, reportedAt: londonInstant(day - 28, 9 * 60), targetDay: day, skill: SKILL_FOR[asset.type], parts: resolveParts(plan.parts(k)), workMinutes: rng.int(...plan.minutes(k)), cancelled: day < today && rng.chance(0.02) });
      }
    }
  }

  // Reactive faults, seasonal and worse on older kit
  for (let d = start; d < today; d++) {
    const winter = (1 + Math.cos((2 * Math.PI * (dayOfYear(d) - 15)) / 365)) / 2;
    for (const site of sites) {
      for (const asset of site.assets) {
        if (samTodayAssets.has(asset.id) && d > today - 60) continue;
        if (site.def.key === "lhh" && asset.tag === "WH-01") continue; // its fault is hand-made below
        let p = REACTIVE_BASE[asset.type] * GRADE_FACTOR[asset.grade];
        if (asset.type === "boiler" || asset.type === "heat_exchanger") p *= 0.3 + 1.5 * winter;
        if (asset.type === "chiller") p *= 0.3 + 1.6 * (1 - winter);
        if (!rng.chance(p)) continue;
        const fault = rng.pick(FAULTS[asset.type]);
        const vulnerable = ["Care home", "GP surgery", "Health centre"].includes(site.def.siteType);
        const priority = asset.type === "boiler" && winter > 0.5 ? (vulnerable ? "P1" : "P2") : asset.type === "water_heater" && fault.title.includes("hot") ? "P2" : rng.pick(["P2", "P3", "P3", "P4"] as const);
        const reportedAt = londonInstant(d, rng.int(6 * 60, 17 * 60));
        const target = priority === "P1" || priority === "P2" ? d : d + rng.int(1, priority === "P3" ? 2 : 5);
        newJob({ site, asset, jobType: "reactive", priority, title: fault.title, description: fault.description, reportedAt, targetDay: nextWorkingDay(target), skill: SKILL_FOR[asset.type], parts: resolveParts(fault.parts), workMinutes: rng.int(...fault.minutes) });
      }
    }
  }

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
  const load = new Map<string, number>();
  const capacity = (e: Engineer, d: Day) => load.get(`${e.id}|${d}`) ?? 0;
  const book = (e: Engineer, d: Day, n = 1) => load.set(`${e.id}|${d}`, capacity(e, d) + n);
  book(eng("dan"), fakeDay);
  book(eng("tom"), limitDay, 99);
  book(sam, today, 99);
  book(eng("liam"), bigDay, 99);
  book(eng("tom"), pendDay, 99);
  pendJob.day = pendDay;
  bigJob.day = bigDay;
  fakeJob.day = fakeDay;
  limitJob.day = limitDay;
  const prio = { P1: 0, P2: 1, P3: 2, P4: 3 };
  for (const job of [...jobs].sort((a, b) => a.targetDay - b.targetDay || prio[a.priority] - prio[b.priority])) {
    if (job.day !== undefined) continue;
    const candidates = engineers.filter((e) => e.def.skills.includes(job.skill) || (job.skill === "water_hygiene" && e.def.skills.includes("gas")))
      .sort((a, b) => distanceKm(a.def.home, job.site.point) - distanceKm(b.def.home, job.site.point));
    const chosen = candidates.length > 1 && rng.chance(0.2) ? must(candidates[1], "candidate") : must(candidates[0], `engineer with ${job.skill}`);
    let d = job.targetDay;
    const cap = job.priority === "P1" || job.priority === "P2" ? 5 : 4;
    while (!isWorkingDay(d) || capacity(chosen, d) >= cap) d++;
    job.engineer = chosen;
    job.day = d;
    book(chosen, d);
  }

  // ------------------------------------------------------------ simulate each engineer's days
  const responses = t.checklist_responses;
  const allEvents: Row[] = [];
  const allMovements: Row[] = [];
  const ledger: Row[] = [];
  const purchasesByMonth = new Map<string, number>();
  const joanne = U("joanne");

  const post = (lines: { account: string; debit?: number; credit?: number }[], meta: { at: Date; user: string; device: string; reason: string; jobId?: string; invoiceId?: string }) => {
    const group = rng.uuid();
    for (const l of lines) {
      ledger.push({ id: rng.uuid(), entry_group: group, account_code: l.account, debit: money(l.debit ?? 0), credit: money(l.credit ?? 0), job_id: meta.jobId ?? null, invoice_id: meta.invoiceId ?? null, reason: meta.reason, posted_at: meta.at, user_id: meta.user, device_id: meta.device, idempotency_key: idem(meta.device) });
    }
  };
  const recordPurchase = (at: Date, cost: number, reason: string) => {
    post([{ account: "1300", debit: cost }, { account: "2100", credit: cost }], { at, user: joanne, device: D("joanne"), reason });
    const month = isoFromDay(Math.floor(at.getTime() / 86_400_000)).slice(0, 7);
    purchasesByMonth.set(month, round2((purchasesByMonth.get(month) ?? 0) + cost));
  };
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
      move({ code, fromType: "supplier", toType: "van", toVan: e.vanId, qty: max, reason: "Opening van stock", at: opening, user: joanne, device: D("joanne") });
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
            move({ code, fromType: "supplier", toType: "van", toVan: e.vanId, qty: max - have, reason: "Weekly van restock", at, user: joanne, device: D("joanne") });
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
        move({ code, fromType: "supplier", toType: "van", toVan: sam.vanId, qty: qty - have, reason: "Top-up for today's jobs", at, user: joanne, device: D("joanne") });
        sam.stock.set(code, qty);
        cost += (qty - have) * C(code);
      }
    }
    if (cost > 0) recordPurchase(at, round2(cost), `Top-up, van ${sam.def.van.registration}`);
  }

  // ------------------------------------------------------------ jobs rows
  const scheduler = joanne;
  const sortedJobs = [...jobs].sort((a, b) => a.reportedAt.getTime() - b.reportedAt.getTime());
  sortedJobs.forEach((j, i) => {
    const day = must(j.day, "day");
    const completed = day < today && !j.cancelled;
    const startMin = j.fixedStart ?? 8 * 60;
    const schedStart = j.workStart && j.fixedStart === undefined
      ? new Date(Math.floor((j.workStart.getTime() - 20 * 60_000) / (15 * 60_000)) * 15 * 60_000)
      : londonInstant(day, startMin);
    const schedEnd = addMinutes(schedStart, Math.ceil((j.workMinutes + 30) / 15) * 15);
    const ref = `NG-${String(240001 + i).padStart(6, "0")}`;
    (j as PlannedJob & { reference?: string }).reference = ref;
    t.jobs.push({
      id: j.id, reference: ref, site_id: j.site.id, asset_id: j.asset.id, job_type: j.jobType, priority: j.priority,
      status: j.cancelled ? "cancelled" : completed ? "completed" : "scheduled", title: j.title, description: j.description,
      reported_at: j.reportedAt, scheduled_engineer_id: must(j.engineer, "engineer").id, scheduled_start: schedStart, scheduled_end: schedEnd,
      scheduled_by: j.scheduledBy ? U(j.scheduledBy) : scheduler, sla_due: new Date(j.reportedAt.getTime() + SLA_HOURS[j.priority] * 3_600_000),
      created_at: j.reportedAt, created_by: j.scheduledBy ? U(j.scheduledBy) : scheduler, updated_at: j.signedOffAt ?? j.reportedAt,
    });
    if (day >= today) for (const p of j.parts) t.job_parts_required.push({ job_id: j.id, part_id: P(p.code), quantity: p.qty });
  });
  const refOf = (j: PlannedJob) => must((j as PlannedJob & { reference?: string }).reference, "reference");

  // ------------------------------------------------------------ invoices
  const limit = 5000;
  const invoiceDrafts: { job: PlannedJob; created: Date; row: Row; lines: Row[] }[] = [];
  for (const job of jobs) {
    if (!job.signedOffAt || !job.workStart || !job.workEnd) continue;
    const cust = customerDef(job.site.customerKey);
    const rate = cust.contract.hourlyRate;
    const markup = 1 + cust.contract.markupPct / 100;
    const invoiceId = rng.uuid();
    const lines: Row[] = [];
    const add = (l: { type: string; desc: string; qty: number; price: number; eventId?: string; movementId?: string }) => {
      lines.push({ id: rng.uuid(), invoice_id: invoiceId, line_no: lines.length + 1, job_id: job.id, line_type: l.type, description: l.desc, quantity: money(l.qty), unit_price: money(l.price), line_total: money(round2(l.qty * l.price)), job_event_id: l.eventId ?? null, stock_movement_id: l.movementId ?? null });
    };
    if (job.jobType === "reactive") add({ type: "callout", desc: "Call-out (reactive attendance)", qty: 1, price: cust.contract.callout, eventId: job.arrivedEventId });
    const hours = Math.max(0.5, Math.ceil(((job.workEnd.getTime() - job.workStart.getTime()) / 3_600_000) * 4) / 4);
    add({ type: "labour", desc: `Labour: ${hours.toFixed(2)} h (from work start and work end events)`, qty: hours, price: rate, eventId: job.workEndEventId });
    for (const m of job.movements) {
      const code = must(PARTS.find((p) => P(p.code) === m.part_id), "part").code;
      add({ type: "parts", desc: must(PARTS.find((p) => p.code === code), code).description, qty: Number(m.quantity), price: round2(Number(m.unit_cost) * markup), movementId: String(m.id) });
    }
    const net = round2(lines.reduce((s, l) => s + Number(l.line_total), 0));
    if (job.special === "approval_limit" && net !== 4985) throw new Error(`approval-limit anomaly invoice is ${net}, expected 4985.00`);
    const vat = round2(net * 0.2);
    const created = addMinutes(job.signedOffAt, rng.int(1, 4));
    const row: Row = { id: invoiceId, customer_id: must(customerId.get(job.site.customerKey), "customer"), site_id: job.site.id, contract_id: must(contractId.get(job.site.customerKey), "contract"), status: "draft", issue_date: null, due_date: null, net_total: money(net), vat_rate: "0.2000", vat_total: money(vat), gross_total: money(round2(net + vat)), approved_by: null, approved_at: null, second_approved_by: null, second_approved_at: null, sent_at: null, created_at: created, created_by: U("platform"), updated_at: created };
    invoiceDrafts.push({ job, created, row, lines });
  }

  invoiceDrafts.sort((a, b) => a.created.getTime() - b.created.getTime());
  let limitInvoiceNumber = "";
  invoiceDrafts.forEach(({ job, row, lines }, i) => {
    const number = `INV-${String(100001 + i)}`;
    row.invoice_number = number;
    t.invoice_lines.push(...lines);
    const cust = customerDef(job.site.customerKey);
    const cm = cust.clientManager;
    const net = Number(row.net_total);
    const gross = Number(row.gross_total);
    const signedDay = Math.floor((job.signedOffAt as Date).getTime() / 86_400_000);
    let approveDay = signedDay + rng.int(2, 6);
    while (!isWorkingDay(approveDay)) approveDay++;
    if (job.special === "approval_limit") approveDay = nextWorkingDay(signedDay + 2);
    const approvedAt = londonInstant(approveDay, rng.int(9 * 60, 16 * 60 + 30));
    if (job.special === "approval_limit") limitInvoiceNumber = number;
    const logAction = (action: string, user: string, at: Date) =>
      t.invoice_adjustments.push({ id: rng.uuid(), invoice_id: row.id, line_id: null, action, field: "status", old_value: null, new_value: null, reason: null, user_id: U(user), device_id: D(user), created_at: at });
    if (job.special === "pending_second") {
      const at = londonInstant(nextWorkingDay(signedDay + 1), 11 * 60 + 20);
      Object.assign(row, { status: "pending_second_approval", approved_by: U("gareth"), approved_at: at, updated_at: at, updated_by: U("gareth"), updated_device: D("gareth") });
      logAction("approved", "gareth", at);
      t.invoices.push(row);
      return;
    }
    if (approvedAt >= now) { t.invoices.push(row); return; }
    row.status = "approved";
    row.approved_by = U(cm);
    row.approved_at = approvedAt;
    row.issue_date = isoFromDay(approveDay);
    row.due_date = isoFromDay(approveDay + cust.contract.termsDays);
    row.updated_at = approvedAt;
    row.updated_by = U(cm);
    row.updated_device = D(cm);
    let postAt = approvedAt;
    if (net > limit) {
      const second = addMinutes(approvedAt, rng.int(40, 300));
      if (second >= now) { row.status = "draft"; row.approved_by = null; row.approved_at = null; row.issue_date = null; row.due_date = null; t.invoices.push(row); return; }
      row.second_approved_by = U("gareth");
      row.second_approved_at = second;
      logAction("second_approved", "gareth", second);
      row.updated_at = second;
      postAt = second;
    }
    logAction("approved", cm, approvedAt);
    const sentAt = addMinutes(postAt, rng.int(10, 26 * 60));
    if (sentAt < now) {
      row.status = "sent";
      row.sent_at = sentAt;
      row.updated_at = sentAt;
      logAction("sent", cm, sentAt);
    }
    post([
      { account: "1100", debit: gross },
      { account: job.jobType === "reactive" ? "4000" : "4010", credit: net },
      { account: "2200", credit: Number(row.vat_total) },
    ], { at: postAt, user: net > limit ? U("gareth") : U(cm), device: net > limit ? D("gareth") : D(cm), reason: `Invoice ${number} approved`, jobId: job.id, invoiceId: String(row.id) });
    if (row.status === "sent") {
      const due = approveDay + cust.contract.termsDays;
      const payDay = due + (cust.slowPayer ? rng.int(12, 55) : rng.int(-14, 6));
      const payAt = londonInstant(payDay, 10 * 60 + rng.int(0, 300));
      if (payAt < now && job.special !== "approval_limit") {
        post([{ account: "1200", debit: gross }, { account: "1100", credit: gross }], { at: payAt, user: U("gareth"), device: D("gareth"), reason: `Payment received for ${number} (BACS)`, jobId: job.id, invoiceId: String(row.id) });
      }
    }
    t.invoices.push(row);
  });

  // No other invoice may sit in the GBP 4,900-5,000 band, so the anomaly is the only one there.
  const nearLimit = t.invoices.filter((r) => Number(r.net_total) >= 4900 && Number(r.net_total) <= limit);
  if (nearLimit.length !== 1) throw new Error(`Expected exactly one near-limit invoice, found ${nearLimit.length}. Change the seed.`);

  // Supplier payments: each month's purchases are paid on the 28th of the next month.
  for (const [month, total] of purchasesByMonth) {
    const [y, m] = month.split("-").map(Number) as [number, number];
    const payDay = dayFromIso(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-28`);
    const at = londonInstant(payDay, 11 * 60);
    if (at < now) post([{ account: "2100", debit: total }, { account: "1200", credit: total }], { at, user: U("gareth"), device: D("gareth"), reason: `Supplier payment: parts purchased ${month}` });
  }

  // ------------------------------------------------------------ van stock (derived from movements)
  for (const e of engineers) {
    for (const [code, [min, max]] of e.profile) {
      t.van_stock.push({ van_id: e.vanId, part_id: P(code), quantity: e.stock.get(code) ?? 0, min_qty: min, max_qty: Math.max(max, 1), updated_at: now });
    }
  }

  // ------------------------------------------------------------ history tables in time order (this is chain order)
  const byTime = (field: string) => (a: Row, b: Row) => (a[field] as Date).getTime() - (b[field] as Date).getTime();
  t.job_events = allEvents.sort(byTime("occurred_at"));
  t.stock_movements = allMovements.sort(byTime("occurred_at"));
  t.ledger_entries = ledger.sort(byTime("posted_at"));

  // ------------------------------------------------------------ sensor readings
  const faultWindows = new Map<string, { from: Date; to: Date; type: AssetType }[]>();
  const filterChanges = new Map<string, Date[]>();
  for (const j of jobs) {
    if (!j.workEnd) continue;
    if (j.jobType === "reactive") faultWindows.set(j.asset.id, [...(faultWindows.get(j.asset.id) ?? []), { from: j.reportedAt, to: j.workEnd, type: j.asset.type }]);
    if (j.asset.type === "ahu" && j.jobType === "planned") filterChanges.set(j.asset.id, [...(filterChanges.get(j.asset.id) ?? []), j.workEnd]);
  }
  const rmcB1 = assetAt("rmc", "B-01").id, rmcB2 = assetAt("rmc", "B-02").id, cdwP2 = assetAt("cdw", "P-02").id, cbsAhu = assetAt("cbs", "AHU-01").id, lhhWh = assetAt("lhh", "WH-01").id;
  const lhhFrom = addMinutes(lhhJob.reportedAt, -30 * 60);
  const STEP_H = 4;
  const outdoor = (at: Date) => {
    const day = Math.floor(at.getTime() / 86_400_000);
    const hour = at.getUTCHours();
    return 10.5 - 6.5 * Math.cos((2 * Math.PI * (dayOfYear(day) - 20)) / 365) + 3 * Math.sin((2 * Math.PI * (hour - 9)) / 24);
  };
  for (const site of sites) {
    for (const asset of site.assets) {
      for (const metric of asset.sensors) {
        const ids: string[] = [], metrics: string[] = [], times: Date[] = [], values: string[] = [];
        const windows = faultWindows.get(asset.id) ?? [];
        const changes = (filterChanges.get(asset.id) ?? []).sort((a, b) => a.getTime() - b.getTime());
        const firstAt = londonInstant(start, 0).getTime();
        for (let ms = firstAt; ms <= now.getTime(); ms += STEP_H * 3_600_000) {
          const at = new Date(ms);
          const tout = outdoor(at) + rng.normal(0, 1.2);
          const hourLocal = (at.getUTCHours() + 24) % 24;
          const occupied = hourLocal >= 6 && hourLocal <= 20;
          const inFault = windows.some((w) => at >= w.from && at <= w.to);
          const daysToNow = (now.getTime() - ms) / 86_400_000;
          let v = 0;
          switch (metric) {
            case "flow_temp_c": {
              const demand = Math.min(1, Math.max(0, (15.5 - tout) / 15));
              const lag = asset.tag === "B-02" ? 0.6 : 1;
              v = demand > 0.05 && occupied ? 50 + 28 * demand * lag + rng.normal(0, 1.5) : 24 + 6 * demand + rng.normal(0, 1);
              if (inFault) v = 21 + rng.normal(0, 1.5);
              if (asset.id === rmcB1 && daysToNow < 0.75) v = 19 + rng.normal(0, 1);
              break;
            }
            case "system_pressure_bar": {
              v = 1.5 + rng.normal(0, 0.03);
              if (inFault) v = 0.75 + rng.normal(0, 0.05);
              if ((asset.id === rmcB1 || asset.id === rmcB2) && daysToNow < 12) v = 0.55 + 0.9 * (daysToNow / 12) + rng.normal(0, 0.02);
              break;
            }
            case "chw_flow_temp_c": {
              const cooling = tout > 13 && occupied;
              v = cooling ? 6.5 + rng.normal(0, 0.4) : 11 + Math.max(0, tout - 5) * 0.3 + rng.normal(0, 0.6);
              if (inFault) v = 14.5 + rng.normal(0, 1);
              break;
            }
            case "vibration_mm_s": {
              v = 1.8 + rng.normal(0, 0.15);
              for (const w of windows) {
                const before = (w.from.getTime() - ms) / 86_400_000;
                if (before >= 0 && before < 12) v += 3.2 * (1 - before / 12);
                if (at >= w.from && at <= w.to) v += 3.2;
              }
              if (asset.id === cdwP2 && daysToNow < 35) v = 2.0 + 4.9 * (1 - daysToNow / 35) + rng.normal(0, 0.15);
              break;
            }
            case "supply_air_temp_c": {
              v = 19 + rng.normal(0, 0.6) + (tout > 20 ? 1.5 : 0);
              if (inFault) v = 13 + rng.normal(0, 1.2);
              break;
            }
            case "filter_dp_pa": {
              const last = changes.filter((c) => c.getTime() <= ms).pop();
              const since = last ? (ms - last.getTime()) / 86_400_000 : (ms - firstAt) / 86_400_000 + 40;
              v = 85 + since * 1.7 + rng.normal(0, 4);
              break;
            }
            case "stored_temp_c": {
              v = 62 + rng.normal(0, 0.6) - (hourLocal >= 7 && hourLocal <= 9 ? 3 : 0);
              if (asset.id === lhhWh && at >= lhhFrom && at <= (lhhJob.workEnd as Date)) v = 52 + rng.normal(0, 1);
              else if (inFault) v = 54 + rng.normal(0, 1.5);
              break;
            }
          }
          ids.push(asset.id); metrics.push(metric); times.push(at); values.push(v.toFixed(3));
        }
        for (let i = 0; i < ids.length; i++) t.sensor_readings.push({ asset_id: ids[i], metric: metrics[i], recorded_at: times[i], value: values[i] });
      }
    }
  }

  // ------------------------------------------------------------ alerts (sensor-driven; fraud alerts are left for detection later)
  for (const j of jobs) {
    if (j.jobType !== "reactive" || !j.workEnd || j.special) continue;
    const metric = { boiler: "flow_temp_c", chiller: "chw_flow_temp_c", pump: "vibration_mm_s", ahu: "supply_air_temp_c", water_heater: "stored_temp_c" }[j.asset.type as string];
    if (!metric || !j.asset.sensors.includes(metric)) continue;
    t.alerts.push({ id: rng.uuid(), alert_type: "sensor_threshold", severity: j.priority === "P1" ? "high" : "medium", status: "resolved", title: `${j.site.def.name} ${j.asset.tag}: ${j.title.toLowerCase()}`, evidence: JSON.stringify({ metric, rule: "outside normal band for 2+ readings", job_reference: refOf(j) }), asset_id: j.asset.id, job_id: j.id, engineer_id: null, invoice_id: null, raised_at: addMinutes(j.reportedAt, -35), resolved_at: j.workEnd, resolved_by: must(j.engineer, "e").userId, updated_at: j.workEnd });
  }
  t.alerts.push({ id: rng.uuid(), alert_type: "sensor_threshold", severity: "high", status: "resolved", title: "Larkspur House WH-01: stored hot water below 60 C (legionella control)", evidence: JSON.stringify({ metric: "stored_temp_c", min_value: 50.9, threshold: 60, hours_below: 26, job_reference: refOf(lhhJob) }), asset_id: lhhWh, job_id: lhhJob.id, engineer_id: null, invoice_id: null, raised_at: lhhFrom, resolved_at: lhhJob.workEnd, resolved_by: must(lhhJob.engineer, "e").userId, updated_at: lhhJob.workEnd });
  const [j1, , j3, j4] = samJobs;
  t.alerts.push({ id: rng.uuid(), alert_type: "sensor_threshold", severity: "critical", status: "open", title: "Riverside Medical Centre B-01: low system pressure lockout", evidence: JSON.stringify({ metric: "system_pressure_bar", latest: 0.55, threshold: 0.8, trend: "falling for 12 days", boiler_flow_temp_c: 19 }), asset_id: rmcB1, job_id: must(j1, "j1").id, engineer_id: null, invoice_id: null, raised_at: londonInstant(today, 6 * 60 + 31), resolved_at: null, resolved_by: null, updated_at: londonInstant(today, 6 * 60 + 31) });
  t.alerts.push({ id: rng.uuid(), alert_type: "sensor_trend", severity: "medium", status: "acknowledged", title: "Calder DC Wakefield P-02: vibration rising (bearing wear)", evidence: JSON.stringify({ metric: "vibration_mm_s", latest: 6.9, baseline: 1.9, trend_days: 35, iso_10816_zone: "C" }), asset_id: cdwP2, job_id: must(j3, "j3").id, engineer_id: null, invoice_id: null, raised_at: londonInstant(today - 6, 9 * 60 + 12), resolved_at: null, resolved_by: null, updated_at: londonInstant(today - 1, 14 * 60 + 25) });
  t.alerts.push({ id: rng.uuid(), alert_type: "sensor_threshold", severity: "low", status: "acknowledged", title: "Calder Bank Surgery AHU-01: filter pressure drop high", evidence: JSON.stringify({ metric: "filter_dp_pa", threshold: 250, note: "Filter change booked" }), asset_id: cbsAhu, job_id: must(j4, "j4").id, engineer_id: null, invoice_id: null, raised_at: londonInstant(today - 12, 8 * 60), resolved_at: null, resolved_by: null, updated_at: londonInstant(today - 12, 10 * 60) });

  // ------------------------------------------------------------ Building view: components, pipework, certificates, faults
  // A separate random stream, so adding building data does not change any of the data generated above.
  const brng = new Rng(seed ^ 0x5eed);
  for (const site of sites) {
    const zones = ZONE_NAMES[site.def.siteType] ?? ["Ground floor", "First floor"];
    const tagId = new Map(site.assets.map((a) => [a.tag, a.id]));
    for (const slot of BUILDING_TEMPLATE) {
      const year = brng.int(slot.yearRange[0], slot.yearRange[1]);
      const life = LIFECYCLE[slot.type];
      const used = (2026 - year) / life.life;
      const grade = used < 0.4 ? brng.pick(["A", "B"]) : used < 0.75 ? brng.pick(["B", "B", "C"]) : brng.pick(["C", "C", "D"]);
      const id = brng.uuid();
      tagId.set(slot.tag, id);
      t.assets.push({
        id, site_id: site.id, tag: slot.tag, asset_type: slot.type, name: slot.name(zones), location: slot.location, make: slot.make, model: slot.model,
        serial_number: `${site.def.code}-${slot.tag}-${brng.int(10000, 99999)}`,
        install_date: isoFromDay(dayFromIso(`${year}-${String(brng.int(1, 12)).padStart(2, "0")}-${String(brng.int(1, 28)).padStart(2, "0")}`)),
        condition_grade: grade, qr_code: `NGFM:${site.def.code}:${slot.tag}`, has_sensors: slot.sensors.length > 0,
        created_at: setupAt, created_by: U("joanne"), updated_at: setupAt,
        system: life.system, asset_class: slot.assetClass, expected_life_years: life.life, replacement_cost: money(life.cost),
      });
    }
    for (const [from, to, medium] of BUILDING_CONNECTIONS[site.def.template]) {
      t.asset_connections.push({ id: brng.uuid(), site_id: site.id, from_asset_id: must(tagId.get(from), from), to_asset_id: must(tagId.get(to), to), medium, created_at: setupAt });
    }
    // Certificate history: back-to-back renewals over the last ~18 months; a few lapse or are close to expiry.
    for (const c of CERTIFICATES) {
      if (c.needs && !site.assets.some((a) => a.type === c.needs)) continue;
      const validity = Math.round(c.months * 30.44);
      const roll = brng.next();
      let latestExpiry = today + brng.int(31, validity - 1);
      if (roll < 0.1) latestExpiry = today - brng.int(5, 60);            // lapsed
      else if (roll < 0.2) latestExpiry = today + brng.int(3, 30);       // due soon
      if (site.def.key === "rmc") latestExpiry = c.type === "fire_alarm_service" ? today + 14 : today + 60 + Math.round(roll * (validity - 61));
      if (site.def.key === "rmc" && c.type === "gas_safety") latestExpiry = today + 210;
      let expiry = latestExpiry;
      let n = 0;
      while (expiry - validity > start - 200 || n === 0) {
        const issued = expiry - validity;
        const code = c.type.split("_").map((w) => w[0]!.toUpperCase()).join("");
        t.compliance_certificates.push({
          id: brng.uuid(), site_id: site.id, asset_id: null, cert_type: c.type, system: c.system,
          reference: `${code}-${site.def.code}-${isoFromDay(issued).slice(0, 7).replace("-", "")}`, provider: c.provider,
          issued_on: isoFromDay(issued), expires_on: isoFromDay(expiry),
          outcome: brng.chance(0.15) ? "satisfactory_with_actions" : "satisfactory", created_at: londonInstant(issued, 12 * 60),
        });
        expiry = issued;
        n++;
      }
    }
  }
  // SIMULATION ONLY: faults the live sensor simulator plays out until the cause asset's job finishes work.
  const fault = (siteKey: string, tag: string, metric: string, value: number, causeTag: string, description: string, startedAt: Date) => {
    t.sensor_faults.push({ id: brng.uuid(), asset_id: assetAt(siteKey, tag).id, metric, fault_value: value.toFixed(3), cause_asset_id: assetAt(siteKey, causeTag).id, description, started_at: startedAt, cleared_at: null, cleared_by_job_id: null });
  };
  const lockout = londonInstant(today, 6 * 60 + 31);
  fault("rmc", "B-01", "system_pressure_bar", 0.55, "B-01", "Boiler 1 low-pressure lockout: system pressure falling for 12 days", lockout);
  fault("rmc", "B-01", "flow_temp_c", 19, "B-01", "Boiler 1 locked out: no heat output", lockout);
  fault("rmc", "B-02", "system_pressure_bar", 0.55, "B-01", "Shared system pressure low (same sealed system as Boiler 1)", lockout);
  fault("cdw", "P-02", "vibration_mm_s", 6.9, "P-02", "Chilled water pump bearing wear: vibration in ISO zone C", londonInstant(today - 35, 9 * 60));
  fault("cbs", "AHU-01", "filter_dp_pa", 292, "AHU-01", "Filters blocked: pressure drop above 250 Pa", londonInstant(today - 12, 8 * 60));
  fault("nlc", "WH-01", "stored_temp_c", 56.4, "WH-01", "Calorifier below 60 C: legionella control at risk", londonInstant(today, 5 * 60 + 30));

  return {
    tables: t,
    facts: {
      today: isoFromDay(today),
      samJobRefs: samJobs.map(refOf),
      timeClaimAnomalyJob: refOf(fakeJob),
      approvalLimitAnomalyInvoice: limitInvoiceNumber,
      expiringCertification: expiringCert,
    },
  };
}
