// Fleet seed step (module "fleet", slice F1): 500 vans in 11 batches, made-up makes and models (a third electric),
// about 475 more engineers across UK depots to drive them, assignments with private-use policies, MOT / tax /
// insurance / service due dates, and van history (mileage readings, services, MOTs, defects, the demo engineers'
// pairings). Every make, leasing company, person and registration here is invented.
//
// It draws from its own random stream, so adding it changed no existing row. It only appends rows to users,
// engineers, vans and settings, and sets the new fleet columns on the 8 existing demo vans.

import { coord, dayFromIso, isoFromDay, isWorkingDay, jitter, londonInstant, must, Rng, type Day } from "./util.js";
import type { Row, SeedContext } from "./model.js";
import { ENTITY } from "./ireland.js";
import { finaliseHistory } from "./core.js";
import { seedFleetServicing, type ServicingVan } from "./fleet-servicing.js";

export const FLEET_MANAGER = { key: "bethany", name: "Bethany Croft", device: "laptop-bc-01" } as const;

type Powertrain = "diesel" | "electric";
interface ModelDef {
  key: string; make: string; model: string; powertrain: Powertrain; payload: number; gvw: number;
  battery?: number; range?: number; svcMiles: number; svcMonths: number; wmi: string;
}

/** Made-up manufacturers. The demo engineers drive the "Pennick Tradesman 320 L2" and the "Wenlow Courier L2". */
export const VEHICLE_MODELS: ModelDef[] = [
  { key: "p290", make: "Pennick", model: "Tradesman 290 L1", powertrain: "diesel", payload: 1010, gvw: 2900, svcMiles: 18000, svcMonths: 24, wmi: "XPN" },
  { key: "p320", make: "Pennick", model: "Tradesman 320 L2", powertrain: "diesel", payload: 1250, gvw: 3200, svcMiles: 18000, svcMonths: 24, wmi: "XPN" },
  { key: "pe320", make: "Pennick", model: "e-Tradesman 320 L2", powertrain: "electric", payload: 1050, gvw: 3500, battery: 68, range: 190, svcMiles: 24000, svcMonths: 24, wmi: "XPE" },
  { key: "wl2", make: "Wenlow", model: "Courier L2", powertrain: "diesel", payload: 1100, gvw: 3000, svcMiles: 15000, svcMonths: 12, wmi: "XWL" },
  { key: "we2", make: "Wenlow", model: "Courier Electric L2", powertrain: "electric", payload: 980, gvw: 3100, battery: 75, range: 205, svcMiles: 20000, svcMonths: 24, wmi: "XWE" },
  { key: "nh35", make: "Norvane", model: "Haulmate 3.5t L3H2", powertrain: "diesel", payload: 1400, gvw: 3500, svcMiles: 20000, svcMonths: 12, wmi: "XNV" },
  { key: "nhe", make: "Norvane", model: "Haulmate Electric L3", powertrain: "electric", payload: 1150, gvw: 4000, battery: 89, range: 180, svcMiles: 25000, svcMonths: 24, wmi: "XNE" },
  { key: "v50", make: "Velmora", model: "Volta 50", powertrain: "electric", payload: 760, gvw: 2300, battery: 50, range: 145, svcMiles: 20000, svcMonths: 24, wmi: "XVM" },
  { key: "v75", make: "Velmora", model: "Volta 75", powertrain: "electric", payload: 820, gvw: 2450, battery: 75, range: 215, svcMiles: 20000, svcMonths: 24, wmi: "XVM" },
  { key: "bm1", make: "Brindle", model: "Metro L1", powertrain: "diesel", payload: 800, gvw: 2200, svcMiles: 16000, svcMonths: 12, wmi: "XBR" },
];

interface BatchDef {
  code: string; funding: "purchase" | "lease"; entity?: "IE"; lessor?: string; start: string; term?: number; allowance?: number; rate?: number;
  mix: [string, number][]; meanMiles: number;
}

/** meanMiles is the batch's average annual mileage: some leases run over their allowance, most under. */
export const BATCHES: BatchDef[] = [
  { code: "NGB-21A", funding: "purchase", start: "2021-09-01", mix: [["p320", 40], ["wl2", 15]], meanMiles: 16500 },
  { code: "NGB-22A", funding: "purchase", start: "2022-03-01", mix: [["p320", 30], ["bm1", 10]], meanMiles: 15500 },
  { code: "NGB-22B", funding: "lease", lessor: "Brackenmoor Leasing Ltd", start: "2022-09-01", term: 60, allowance: 20000, rate: 0.09, mix: [["p320", 30], ["wl2", 10], ["nh35", 10]], meanMiles: 22600 },
  { code: "NGB-23A", funding: "lease", lessor: "Ivelholt Vehicle Finance Ltd", start: "2023-03-01", term: 48, allowance: 18000, rate: 0.08, mix: [["wl2", 30], ["p290", 15]], meanMiles: 19900 },
  { code: "NGB-23B", funding: "lease", lessor: "Ivelholt Vehicle Finance Ltd", start: "2023-09-01", term: 48, allowance: 18000, rate: 0.08, mix: [["p320", 30], ["v50", 15]], meanMiles: 16200 },
  { code: "NGB-24A", funding: "purchase", start: "2024-03-01", mix: [["nh35", 25], ["p290", 10]], meanMiles: 17000 },
  { code: "NGB-24B", funding: "lease", lessor: "Brackenmoor Leasing Ltd", start: "2024-09-01", term: 36, allowance: 15000, rate: 0.10, mix: [["pe320", 30], ["we2", 15]], meanMiles: 13200 },
  { code: "NGB-25A", funding: "lease", lessor: "Ivelholt Vehicle Finance Ltd", start: "2025-03-01", term: 48, allowance: 18000, rate: 0.08, mix: [["p320", 40], ["v75", 20]], meanMiles: 18600 },
  { code: "NGB-25B", funding: "lease", lessor: "Brackenmoor Leasing Ltd", start: "2025-09-01", term: 36, allowance: 15000, rate: 0.10, mix: [["nhe", 15], ["we2", 20], ["v75", 10]], meanMiles: 12400 },
  { code: "NGB-26A", funding: "purchase", start: "2026-03-01", mix: [["p320", 28], ["bm1", 9]], meanMiles: 16000 },
  // Northgate FM Ireland's vans, bought by the Irish company.
  { code: "NGB-24I", funding: "purchase", entity: "IE", start: "2024-01-15", mix: [["p320", 2], ["wl2", 1]], meanMiles: 15000 },
  { code: "NGB-26B", funding: "lease", lessor: "Ivelholt Vehicle Finance Ltd", start: "2026-09-01", term: 48, allowance: 15000, rate: 0.09, mix: [["pe320", 25], ["v75", 15]], meanMiles: 13800 },
];

/** The demo engineers' vans (8 UK, 3 Irish): registration -> [batch, model]. Each registration carries its batch's age mark. */
const EXISTING: Record<string, [string, string]> = {
  "YJ71 NGW": ["NGB-21A", "wl2"], "NK71 NGT": ["NGB-21A", "p320"], "YK22 NGY": ["NGB-22A", "p320"],
  "YK72 NGB": ["NGB-22B", "p320"], "NK72 NGN": ["NGB-22B", "p320"], "YK23 NGH": ["NGB-23A", "wl2"],
  "NK23 NGD": ["NGB-23A", "wl2"], "YK73 NGF": ["NGB-23B", "p320"],
  "241-D-48213": ["NGB-24I", "p320"], "241-D-10594": ["NGB-24I", "wl2"], "241-KE-2207": ["NGB-24I", "p320"],
};

/** Depots: real towns for realism. weight = share of the new vans; area = first letter(s) for registrations. */
export const DEPOTS: { name: string; lat: number; lng: number; weight: number; area: string[] }[] = [
  { name: "Leeds", lat: 53.7997, lng: -1.5492, weight: 26, area: ["YA", "YB", "YC", "YD", "YE"] },
  { name: "Wakefield", lat: 53.6833, lng: -1.4977, weight: 14, area: ["YF", "YG", "YH"] },
  { name: "York", lat: 53.9590, lng: -1.0815, weight: 14, area: ["YJ", "YK", "YL"] },
  { name: "Hull", lat: 53.7676, lng: -0.3274, weight: 12, area: ["YM", "YN", "YO"] },
  { name: "Sheffield", lat: 53.3811, lng: -1.4701, weight: 24, area: ["YP", "YR", "YS", "YT"] },
  { name: "Newcastle", lat: 54.9783, lng: -1.6178, weight: 24, area: ["NA", "NB", "NC", "ND"] },
  { name: "Teesside", lat: 54.5742, lng: -1.2350, weight: 14, area: ["NE", "NF", "NG"] },
  { name: "Manchester", lat: 53.4808, lng: -2.2426, weight: 40, area: ["MA", "MB", "MC", "MD", "ME"] },
  { name: "Liverpool", lat: 53.4084, lng: -2.9916, weight: 24, area: ["MF", "MG", "MH", "MJ"] },
  { name: "Birmingham", lat: 52.4862, lng: -1.8904, weight: 40, area: ["BA", "BB", "BC", "BD", "BE"] },
  { name: "Nottingham", lat: 52.9548, lng: -1.1581, weight: 22, area: ["FA", "FB", "FC", "FD"] },
  { name: "Leicester", lat: 52.6369, lng: -1.1398, weight: 16, area: ["FE", "FF", "FG"] },
  { name: "Bristol", lat: 51.4545, lng: -2.5879, weight: 26, area: ["WA", "WB", "WD", "WF"] },
  { name: "Cardiff", lat: 51.4816, lng: -3.1791, weight: 18, area: ["CA", "CB", "CC", "CD"] },
  { name: "London North", lat: 51.5900, lng: -0.1100, weight: 36, area: ["LA", "LB", "LC", "LD", "LE"] },
  { name: "London South", lat: 51.4200, lng: -0.0900, weight: 32, area: ["LF", "LG", "LH", "LJ", "LK"] },
  { name: "Southampton", lat: 50.9097, lng: -1.4044, weight: 16, area: ["HA", "HB", "HC", "HD"] },
  { name: "Norwich", lat: 52.6309, lng: 1.2974, weight: 12, area: ["AA", "AB", "AC", "AD"] },
  { name: "Glasgow", lat: 55.8642, lng: -4.2518, weight: 22, area: ["SA", "SB", "SC", "SD"] },
  { name: "Edinburgh", lat: 55.9533, lng: -3.1883, weight: 18, area: ["SF", "SG", "SH", "SJ"] },
];

const FIRST = ["Adam", "Ahmed", "Alex", "Amelia", "Andrew", "Aaron", "Bilal", "Ben", "Callum", "Carl", "Chloe", "Connor", "Craig", "Daniel", "Darren", "Dean", "Declan",
  "Emily", "Ethan", "Faisal", "Fraser", "Gavin", "George", "Hamza", "Harry", "Hollie", "Imran", "Isaac", "Jack", "Jake", "James", "Jamie", "Jasmine", "Jordan", "Joseph",
  "Josh", "Kane", "Karl", "Kyle", "Laura", "Lewis", "Lucy", "Luke", "Mark", "Martin", "Matthew", "Megan", "Mohammed", "Nathan", "Neil", "Niamh", "Oliver", "Omar",
  "Owen", "Paul", "Phil", "Rachel", "Reece", "Rhys", "Richard", "Rob", "Ryan", "Sadia", "Scott", "Sean", "Shane", "Sophie", "Stuart", "Tariq", "Thomas", "Usman",
  "Wayne", "Will", "Yusuf", "Zara", "Zak"];
const LAST = ["Abbott", "Akhtar", "Ashcroft", "Bains", "Barraclough", "Beresford", "Birkett", "Blackburn", "Bramley", "Brook", "Calvert", "Cawthorne", "Chaudhry",
  "Coates", "Crossley", "Dawson", "Denby", "Dobson", "Eastwood", "Fairclough", "Farrar", "Fenwick", "Garside", "Gill", "Greenwood", "Haigh", "Halliwell", "Hardcastle",
  "Hartley", "Holroyd", "Hussain", "Iqbal", "Jagger", "Kaur", "Kershaw", "Lockwood", "Lumb", "Malik", "Marsden", "Metcalfe", "Midgley", "Mistry", "Naylor", "Nuttall",
  "Oldroyd", "Parkin", "Pearson", "Pickles", "Pollard", "Quinn", "Rafiq", "Rhodes", "Riaz", "Robshaw", "Sagar", "Schofield", "Sharma", "Shaw", "Smales", "Sowden",
  "Stansfield", "Sugden", "Sutcliffe", "Swales", "Tetley", "Thewlis", "Uttley", "Varley", "Waddington", "Walmsley", "Whiteley", "Wilkinson", "Womersley", "Yeadon"];

/** First-and-last combinations that belong to well-known people: never generated. */
const FAMOUS = new Set(["Luke Shaw", "Harry Brook", "Ben Shaw", "Ryan Shaw", "Joe Root", "Harry Kane", "Jack Leach", "Reece James", "Callum Wilson", "Ben Stokes",
  "Mark Wood", "James Hartley", "Paul Hollywood", "Mohammed Hussain", "Laura Kenny"]);

const SKILLS = ["gas", "hvac", "refrigeration", "electrical", "water_hygiene"] as const;
const PLATE_LETTERS = "ABCDEFGHJKLMNOPRSTUVWXY"; // DVLA does not issue I, Q or Z in the random letters
const VIN_CHARS = "ABCDEFGHJKLMNPRSTUVWXYZ0123456789";

const OPEN_DEFECTS: { category: string; severity: "safety" | "minor"; text: string }[] = [
  { category: "lights", severity: "safety", text: "Nearside rear brake light not working" },
  { category: "tyres", severity: "safety", text: "Offside front tyre worn close to the legal limit on the outer edge" },
  { category: "windscreen", severity: "minor", text: "Stone chip in the windscreen, passenger side, about 5 mm" },
  { category: "bodywork", severity: "minor", text: "Scrape along the nearside sliding door" },
  { category: "lights", severity: "safety", text: "Offside headlight dipped beam out" },
  { category: "mirrors", severity: "minor", text: "Nearside mirror glass cracked" },
  { category: "warning_light", severity: "safety", text: "Engine management light on since yesterday" },
  { category: "bodywork", severity: "minor", text: "Rear bumper dented, reversing at a site" },
  { category: "racking", severity: "minor", text: "Racking shelf bracket loose on the offside" },
  { category: "wipers", severity: "minor", text: "Driver's wiper blade smearing" },
];
const OFF_ROAD = [
  "Failed MOT: front brake discs below minimum; at the garage awaiting parts",
  "Accident damage to the nearside door; at the body shop",
  "Clutch replacement; at the garage",
  "Charging fault; at the dealer for diagnosis",
];

/** Months added to a day, keeping the day of month where possible. */
function addMonths(day: Day, months: number): Day {
  const [y, m, d] = isoFromDay(day).split("-").map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return dayFromIso(`${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`);
}

/** The registration age mark: March to August = the year; September to February = the year + 50. */
function ageMark(day: Day): string {
  const [y, m] = isoFromDay(day).split("-").map(Number) as [number, number];
  const yy = y % 100;
  return m >= 3 && m <= 8 ? String(yy).padStart(2, "0") : String(m >= 9 ? yy + 50 : yy - 1 + 50).padStart(2, "0");
}

export function seedFleet(ctx: SeedContext) {
  const { t, today, now, setupAt } = ctx;
  const rng = new Rng(ctx.seed ^ 0xf1ee7); // own stream: never shifts other modules' data
  const platform = ctx.U("platform");

  // ------------------------------------------------------------ settings and the fleet manager
  t.settings.push(
    { key: "fleet_tracking_hours", value: JSON.stringify({ start: "07:00", end: "19:00" }), description: "Van location is recorded only between these times (Europe/London). Outside them only mileage and alarms are recorded, never the route." },
    { key: "fleet_private_miles_per_year", value: JSON.stringify(1000), description: "Company policy: private use of a van is allowed up to this many miles a year. Miles over it are flagged for review." },
    { key: "fleet_private_excess_rate_gbp", value: JSON.stringify(0.45), description: "Charge per private mile over the yearly allowance, if the review confirms it." },
    { key: "fleet_due_soon_days", value: JSON.stringify(30), description: "MOT, tax, insurance and service dates within this many days show as due soon." },
  );
  const fmId = rng.uuid();
  const fmSince = londonInstant(dayFromIso("2021-06-01"), 9 * 60);
  t.users.push({ id: fmId, display_name: FLEET_MANAGER.name, email: "bethany.croft@northgatefm.example", role: "fleet_manager", created_at: fmSince, entity_id: ENTITY.UK });

  // ------------------------------------------------------------ models and batches
  const modelId = new Map<string, string>();
  for (const m of VEHICLE_MODELS) {
    const id = rng.uuid();
    modelId.set(m.key, id);
    t.vehicle_models.push({ id, make: m.make, model: m.model, powertrain: m.powertrain, payload_kg: m.payload, gross_weight_kg: m.gvw, battery_kwh: m.battery?.toFixed(1) ?? null, range_miles: m.range ?? null, service_interval_miles: m.svcMiles, service_interval_months: m.svcMonths, created_at: fmSince });
  }
  const modelDef = (key: string) => must(VEHICLE_MODELS.find((m) => m.key === key), `model ${key}`);
  const batchId = new Map<string, string>();
  for (const b of BATCHES) {
    const id = rng.uuid();
    batchId.set(b.code, id);
    t.fleet_batches.push({ id, code: b.code, funding: b.funding, lessor: b.lessor ?? null, starts_on: b.start, term_months: b.term ?? null, allowance_miles_per_van_year: b.allowance ?? null, excess_rate_gbp: b.rate?.toFixed(3) ?? null, entity_id: b.entity === "IE" ? ENTITY.IE : ENTITY.UK, created_at: londonInstant(dayFromIso(b.start) - 14, 10 * 60), created_by: fmId });
  }

  // ------------------------------------------------------------ vans (the 8 existing ones keep their ids and plates)
  const existingVan = new Map<string, Row>(t.vans.map((v) => [String(v.registration), v]));
  const usedPlates = new Set(existingVan.keys());
  const usedVins = new Set<string>();
  const vin = (wmi: string) => {
    let v = "";
    do v = wmi + Array.from({ length: 14 }, () => VIN_CHARS[rng.int(0, VIN_CHARS.length - 1)]).join(""); while (usedVins.has(v));
    usedVins.add(v);
    return v;
  };
  const depotPick = () => {
    const total = DEPOTS.reduce((s, d) => s + d.weight, 0);
    let r = rng.int(1, total);
    for (const d of DEPOTS) if ((r -= d.weight) <= 0) return d;
    return DEPOTS[0]!;
  };

  interface FleetVan { row: Row; model: ModelDef; batch: BatchDef; firstReg: Day; annual: number; depot: string; existing: boolean }
  const vans: FleetVan[] = [];
  const unplaced = new Map(Object.entries(EXISTING));
  for (const b of BATCHES) {
    const start = dayFromIso(b.start);
    if (start > today - 14) continue; // built for an earlier date: this batch has not been delivered yet
    for (const [mk, count] of b.mix) {
      const m = modelDef(mk);
      for (let i = 0; i < count; i++) {
        const plateOfExisting = [...unplaced.entries()].find(([, [bc, k]]) => bc === b.code && k === mk)?.[0];
        const firstReg = Math.min(start + rng.int(0, 120), today - rng.int(3, 12)); // delivered over about four months, up to last week
        const spread = m.powertrain === "electric" ? 0.8 : 1;
        let annual = Math.round(rng.normal(b.meanMiles, 3200 * spread));
        annual = Math.max(5500, Math.min(m.powertrain === "electric" ? 24000 : 33000, annual));
        if (plateOfExisting) {
          unplaced.delete(plateOfExisting);
          const row = must(existingVan.get(plateOfExisting), plateOfExisting);
          if (plateOfExisting === "YK73 NGF") annual = 21400; // Sam covers West Yorkshire: above his batch's allowance
          Object.assign(row, { model_id: must(modelId.get(mk), mk), batch_id: must(batchId.get(b.code), b.code), vin: vin(m.wmi), first_registered: isoFromDay(firstReg), status: "in_use", status_reason: null, make_model: `${m.make} ${m.model}` });
          vans.push({ row, model: m, batch: b, firstReg, annual, depot: String(row.depot), existing: true });
          continue;
        }
        const depot = depotPick();
        let plate = "";
        do plate = `${rng.pick(depot.area)}${ageMark(firstReg)} ${Array.from({ length: 3 }, () => PLATE_LETTERS[rng.int(0, PLATE_LETTERS.length - 1)]).join("")}`; while (usedPlates.has(plate));
        usedPlates.add(plate);
        const row: Row = { id: rng.uuid(), registration: plate, make_model: `${m.make} ${m.model}`, depot: depot.name, created_at: londonInstant(firstReg, 9 * 60), updated_at: londonInstant(firstReg, 9 * 60),
          model_id: must(modelId.get(mk), mk), batch_id: must(batchId.get(b.code), b.code), vin: vin(m.wmi), first_registered: isoFromDay(firstReg), status: "in_use", status_reason: null };
        t.vans.push(row);
        vans.push({ row, model: m, batch: b, firstReg, annual, depot: depot.name, existing: false });
      }
    }
  }
  if (unplaced.size) throw new Error(`Seed data missing: no batch slot for demo van ${[...unplaced.keys()].join(", ")}`);
  const anyMissing = t.vans.find((v) => !v.model_id);
  if (anyMissing) throw new Error(`Seed data missing: fleet columns for van ${String(anyMissing.registration)}`);

  // Odometer: linear from 12 miles at registration, at the van's own annual rate.
  const odo = (v: FleetVan, day: Day) => Math.max(0, Math.round(12 + (v.annual * (day - v.firstReg)) / 365));

  // Spares and vans off the road (chosen among new vans, never a demo engineer's).
  const newVans = vans.filter((v) => !v.existing);
  const spares = new Set<FleetVan>();
  while (spares.size < 15) {
    const v = rng.pick(newVans.filter((x) => x.batch.funding === "purchase"));
    spares.add(v);
  }
  for (const v of spares) { v.row.status = "spare"; v.annual = Math.min(v.annual, 9000); }
  const offRoad: FleetVan[] = [];
  while (offRoad.length < OFF_ROAD.length) {
    const v = rng.pick(newVans);
    if (spares.has(v) || offRoad.includes(v)) continue;
    if (offRoad.length === 3 && v.model.powertrain !== "electric") continue; // the charging fault is an electric van
    if (offRoad.length === 0 && today - v.firstReg < 3 * 365 + 30) continue; // the MOT failure needs a van old enough for an MOT
    offRoad.push(v);
  }
  offRoad.forEach((v, i) => { v.row.status = "off_road"; v.row.status_reason = OFF_ROAD[i]; });

  // ------------------------------------------------------------ engineers to drive the new vans
  const usedEmails = new Set(t.users.map((u) => String(u.email)));
  const usedNames = new Set(t.users.map((u) => String(u.display_name)));
  let employeeNo = 1001;
  const engineerOf = new Map<FleetVan, { id: string; userId: string; device: string; existingKey?: string }>();
  // The demo engineers already have vans (UK from core, Irish from the Ireland step).
  for (const v of vans.filter((x) => x.existing)) {
    const row = must(t.engineers.find((e) => e.van_id === v.row.id), `driver of ${String(v.row.registration)}`);
    const demo = ctx.engineers.find((e) => e.id === row.id);
    engineerOf.set(v, { id: String(row.id), userId: String(row.user_id), device: String(row.phone_device_id), existingKey: demo?.def.key ?? "ireland" });
  }
  for (const v of newVans) {
    if (spares.has(v)) continue;
    let name = "";
    do name = `${rng.pick(FIRST)} ${rng.pick(LAST)}`; while (usedNames.has(name) || FAMOUS.has(name));
    usedNames.add(name);
    let email = `${name.toLowerCase().replace(/ /g, ".")}@northgatefm.example`;
    for (let n = 2; usedEmails.has(email); n++) email = `${name.toLowerCase().replace(/ /g, ".")}${n}@northgatefm.example`;
    usedEmails.add(email);
    const depot = must(DEPOTS.find((d) => d.name === v.depot), v.depot);
    const home = jitter(rng, { lat: depot.lat, lng: depot.lng }, 14000);
    const joined = Math.min(v.firstReg, today - 30) - rng.int(5, 400);
    const userId = rng.uuid();
    const id = rng.uuid();
    const initials = name.split(" ").map((p) => p[0]!.toLowerCase()).join("");
    const device = `phone-${initials}-${rng.hex(4)}`;
    const skills = SKILLS.filter(() => rng.chance(0.5));
    if (skills.length === 0) skills.push(rng.pick(SKILLS));
    t.users.push({ id: userId, display_name: name, email, role: "engineer", created_at: londonInstant(joined, 9 * 60), entity_id: ENTITY.UK });
    t.engineers.push({ id, user_id: userId, employee_number: `NG${employeeNo++}`, skills, home_area: depot.name, home_latitude: coord(home.lat), home_longitude: coord(home.lng), van_id: v.row.id, phone_device_id: device, created_at: londonInstant(joined, 9 * 60), updated_at: londonInstant(joined, 9 * 60) });
    engineerOf.set(v, { id, userId, device });
  }

  // ------------------------------------------------------------ history: assignments, mileage, services, MOTs
  const events: Row[] = [];
  const fmDevice = FLEET_MANAGER.device;
  const ev = (v: FleetVan, type: string, at: Date, extra: Partial<Row> & { user?: string; device?: string } = {}) => {
    const { user, device, ...rest } = extra;
    const dev = device ?? fmDevice;
    const row: Row = { id: rng.uuid(), van_id: v.row.id, event_type: type, occurred_at: at, odometer_miles: null, engineer_id: null, latitude: null, longitude: null, location_accuracy_m: null,
      user_id: user ?? fmId, device_id: dev, idempotency_key: `${dev}:${rng.uuid()}`, payload: "{}", corrects_event_id: null, ...rest };
    events.push(row);
    return row;
  };
  // Each van's dashboard tablet reads the van's telemetry (mileage and warnings) and records it.
  const tablet = (v: FleetVan) => `van-tablet-${String(v.row.registration).replace(" ", "").toLowerCase()}`;
  const privateMiles = 1000;
  const setupDay = Math.floor(setupAt.getTime() / 86_400_000);

  for (const v of vans) {
    const reg = v.firstReg;
    // Assignment: from registration (or from when a demo engineer's record starts).
    const who = engineerOf.get(v);
    if (who && v.row.status !== "spare") {
      const startDay = Math.min(who.existingKey ? Math.max(reg, setupDay) : reg + rng.int(1, 6), today - 1);
      // Company policy allows private use up to 1,000 miles a year; a few drivers have opted out of private use.
      const policy = who.existingKey ? "private_allowed" : rng.chance(0.04) ? "business_commute" : "private_allowed";
      const at = londonInstant(startDay, 8 * 60 + rng.int(0, 90));
      t.van_assignments.push({ id: rng.uuid(), van_id: v.row.id, engineer_id: who.id, starts_on: isoFromDay(startDay), ends_on: null, use_policy: policy, private_miles_per_year: policy === "private_allowed" ? privateMiles : null, created_at: at, created_by: fmId, created_device: fmDevice });
      ev(v, "assigned", at, { engineer_id: who.id, odometer_miles: odo(v, startDay), payload: JSON.stringify({ use_policy: policy, private_miles_per_year: policy === "private_allowed" ? privateMiles : null }) });
    }
    // Mileage from the dashboard tablet: the last evening of each month for a year, and last night. Taken outside
    // the tracking hours, so no location.
    for (let m = 12; m >= 1; m--) {
      const monthEnd = addMonths(today, -m + 1) - Number(isoFromDay(addMonths(today, -m + 1)).slice(8, 10));
      if (monthEnd <= reg) continue;
      ev(v, "odometer", londonInstant(monthEnd, 21 * 60 + 30), { odometer_miles: odo(v, monthEnd), user: platform, device: tablet(v) });
    }
    if (today - 1 > reg) ev(v, "odometer", londonInstant(today - 1, 21 * 60 + 30), { odometer_miles: odo(v, today - 1), user: platform, device: tablet(v) });

    // Services: at the interval in months or miles, whichever comes first. A few vans have missed their last one.
    let last = reg;
    let lastMiles = 0;
    let serviceDue: Day = addMonths(reg, v.model.svcMonths);
    let serviceMiles = v.model.svcMiles;
    for (;;) {
      serviceMiles = lastMiles + v.model.svcMiles;
      const byMiles = reg + Math.ceil(((serviceMiles - 12) * 365) / v.annual);
      const due = Math.min(addMonths(last, v.model.svcMonths), byMiles);
      serviceDue = due; // the date limit or the day the mileage limit is reached, whichever comes first
      if (due >= today - 2) break;
      if (due >= today - 60 && rng.chance(0.06)) break; // missed: now overdue
      let day = due - rng.int(0, 12);
      while (!isWorkingDay(day)) day--;
      last = Math.max(day, reg + 30);
      lastMiles = odo(v, last);
      ev(v, "service_completed", londonInstant(last, 15 * 60 + rng.int(0, 120)), { odometer_miles: lastMiles, payload: JSON.stringify({ work: `${v.model.svcMonths}-month service`, garage: "Fleet-approved garage" }) });
    }
    if (who?.existingKey === "sam") { serviceDue = today + 19; serviceMiles = odo(v, today) + 640; } // a service due soon on Sam's van
    // MOT: first at three years, then yearly. One van failed its MOT and is off the road.
    const firstMot = addMonths(reg, 36);
    let motDue = firstMot;
    while (motDue < today) {
      ev(v, "mot_passed", londonInstant(motDue - rng.int(1, 20), 11 * 60), { odometer_miles: odo(v, motDue), payload: JSON.stringify({ test_centre: "Fleet-approved MOT centre" }) });
      motDue = addMonths(motDue, 12);
    }
    if (v === offRoad[0]) motDue = today - 6; // taken early six days ago and failed: off the road until it passes
    // Tax: yearly, from the first day of the registration month. Insurance: the batch's policy anniversary.
    let tax = dayFromIso(`${isoFromDay(reg).slice(0, 8)}01`);
    while (tax < today) tax = addMonths(tax, 12);
    let insurance = dayFromIso(v.batch.start);
    while (insurance < today) insurance = addMonths(insurance, 12);
    const stamp = { updated_at: now, updated_by: fmId, updated_device: fmDevice };
    t.van_due_dates.push(
      { van_id: v.row.id, kind: "mot", due_on: isoFromDay(motDue), due_miles: null, ...stamp },
      { van_id: v.row.id, kind: "tax", due_on: isoFromDay(tax), due_miles: null, ...stamp },
      { van_id: v.row.id, kind: "insurance", due_on: isoFromDay(insurance), due_miles: null, ...stamp },
      { van_id: v.row.id, kind: "service", due_on: isoFromDay(serviceDue), due_miles: serviceMiles, ...stamp },
    );
  }

  // Off the road: when and why.
  offRoad.forEach((v, i) => {
    const day = today - [6, 3, 2, 1][i]!;
    ev(v, "status_changed", londonInstant(day, 10 * 60 + 15), { odometer_miles: odo(v, day), payload: JSON.stringify({ from: "in_use", to: "off_road", reason: OFF_ROAD[i] }) });
  });

  // Defects: cleared ones over the last months, and ten still open from this fortnight's walk-round checks.
  const driven = vans.filter((v) => engineerOf.has(v) && v.row.status === "in_use" && !engineerOf.get(v)?.existingKey);
  const defect = (v: FleetVan, day: Day, d: (typeof OPEN_DEFECTS)[number]) => {
    const who = must(engineerOf.get(v), "driver");
    const at = londonInstant(day, 7 * 60 + 20 + rng.int(0, 70));
    return ev(v, "defect_reported", at, { engineer_id: who.id, user: who.userId, device: who.device, odometer_miles: odo(v, day), payload: JSON.stringify({ category: d.category, severity: d.severity, description: d.text, source: "walk-round check" }) });
  };
  for (let i = 0; i < 40; i++) {
    const v = rng.pick(driven);
    const day = today - rng.int(20, 200);
    if (day <= v.firstReg) continue;
    const d = rng.pick(OPEN_DEFECTS);
    const r = defect(v, day, d);
    ev(v, "defect_cleared", londonInstant(day + rng.int(1, 9), 16 * 60), { payload: JSON.stringify({ defect_event_id: r.id, work: "Repaired at the fleet-approved garage" }) });
  }
  OPEN_DEFECTS.forEach((d, i) => defect(rng.pick(driven), today - (i < 3 ? 1 : rng.int(2, 13)), d));

  // The demo engineers paired with their vans each working morning for four weeks. Inside the tracking hours the
  // phone's location is kept; Sam once paired before 07:00, so that pairing has no location (privacy by design).
  let earlyDay = today - 6;
  while (!isWorkingDay(earlyDay)) earlyDay++;
  for (const e of ctx.engineers) {
    const v = must(vans.find((x) => x.row.id === e.vanId), "demo van");
    for (let day = today - 28; day < today; day++) {
      if (!isWorkingDay(day)) continue;
      const early = e.def.key === "sam" && day === earlyDay;
      const minutes = early ? 6 * 60 + 52 : 7 * 60 + 5 + rng.int(0, 50);
      const home = jitter(rng, { lat: Number(t.engineers.find((x) => x.id === e.id)?.home_latitude), lng: Number(t.engineers.find((x) => x.id === e.id)?.home_longitude) }, 25);
      ev(v, "paired", londonInstant(day, minutes), {
        engineer_id: e.id, user: e.userId, device: e.def.phone, odometer_miles: odo(v, day),
        ...(early ? {} : { latitude: coord(home.lat), longitude: coord(home.lng), location_accuracy_m: "8.0" }),
        payload: JSON.stringify({ via: "van tablet", ...(early ? { location: "not recorded: outside tracking hours" } : { location_method: "gps" }) }),
      });
    }
  }

  // F2: rules, suppliers, tablet readings, a year of repairs with their costs, and bookings already made.
  const sv = new Map<ServicingVan, FleetVan>();
  const servicingVans = vans.map((v) => {
    const s: ServicingVan = { row: v.row, powertrain: v.model.powertrain, svcMonths: v.model.svcMonths, batchEntity: v.batch.entity === "IE" ? "IE" : "UK", firstReg: v.firstReg, depot: v.depot };
    sv.set(s, v);
    return s;
  });
  seedFleetServicing({
    ctx, rng, vans: servicingVans, events, fmId, fmDevice, depots: DEPOTS,
    odo: (s, day) => odo(must(sv.get(s), "van"), day),
    ev: (s, type, at, extra) => ev(must(sv.get(s), "van"), type, at, extra),
  });
  finaliseHistory(ctx); // the repair costs joined the ledger: back into time (hash-chain) order

  // History goes in time order: that is the hash-chain order the database assigns.
  t.van_events = events.filter((e) => (e.occurred_at as Date).getTime() < now.getTime())
    .sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());
}
