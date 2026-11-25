// Core seed step (shared by every module): people, customers and contracts, sites and plant, parts, vans and
// engineers, checklist templates, the method-statement library, the chart of accounts, and the shared ledger helpers.

import {
  ASSET_TEMPLATES, CHECKLIST_TEMPLATES, CONNECTIONS, CUSTOMERS, ENGINEERS, LEDGER_ACCOUNTS, LIBRARY, LIFECYCLE, MAKES, PARTS,
  SETTINGS, SITES, USERS, VAN_STOCK_PROFILE, type EngineerDef, type SiteDef, type Skill,
} from "./reference.js";
import { coord, dayFromIso, isoFromDay, londonInstant, money, must, offset, round2, Rng, type Day } from "./util.js";
import { TABLE_ORDER, type Asset, type Engineer, type Row, type SeedContext, type Site, type Tables } from "./model.js";

/**
 * One site from the address lookup: the lookup row, the site, its access points, its plant (from the template) and
 * how the plant is connected. Shared by the UK core step and the Ireland step. The random draws happen in a fixed
 * order, so the same stream always gives the same site.
 */
export function addSite(o: { rng: Rng; t: Tables; setupAt: Date; createdBy: string; customerId: string; serials: Set<string>; country?: "IE"; sensors?: boolean }, s: SiteDef): Site {
  const { rng, t, setupAt, createdBy } = o;
  const a = s.address;
  t.site_address_lookup.push({ uprn: a.uprn, building_name: a.building ?? null, street: a.street, locality: a.locality ?? null, town: a.town, county: a.county, postcode: a.postcode, latitude: coord(a.lat), longitude: coord(a.lng), ...(o.country ? { country_code: o.country } : {}) });
  const id = rng.uuid();
  t.sites.push({ id, uprn: a.uprn, customer_id: o.customerId, name: s.name, site_type: s.siteType, latitude: coord(a.lat), longitude: coord(a.lng), created_at: setupAt, created_by: createdBy, updated_at: setupAt });
  const point = { lat: a.lat, lng: a.lng };
  let primaryAp: Site["primaryAp"] | undefined;
  for (const [i, ap] of s.accessPoints.entries()) {
    const apId = rng.uuid();
    const p = offset(point, ap.north, ap.east);
    if (i === 0) primaryAp = { id: apId, point: p };
    t.access_points.push({ id: apId, site_id: id, label: ap.label, latitude: coord(p.lat), longitude: coord(p.lng), three_word_label: ap.words, instructions: ap.instructions, photo_url: `/placeholders/access-points/${s.code.toLowerCase()}-${i + 1}.jpg`, is_primary: i === 0, created_at: setupAt, created_by: createdBy, updated_at: setupAt });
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
    do serial = `${mm.serialPrefix}${year}${String(rng.int(100000, 999999))}`; while (o.serials.has(serial));
    o.serials.add(serial);
    const sensors = o.sensors === false ? [] : slot.sensors;
    const asset: Asset = { id: rng.uuid(), siteKey: s.key, tag: slot.tag, type: slot.type, grade, sensors, installYear: year };
    site.assets.push(asset);
    const installDay = dayFromIso(`${year}-${String(rng.int(1, 12)).padStart(2, "0")}-${String(rng.int(1, 28)).padStart(2, "0")}`);
    t.assets.push({ id: asset.id, site_id: id, tag: slot.tag, asset_type: slot.type, name: slot.name, location: slot.location, make: mm.make, model: rng.pick(mm.models), serial_number: serial, install_date: isoFromDay(installDay), condition_grade: grade, qr_code: `NGFM:${s.code}:${slot.tag}`, has_sensors: sensors.length > 0, created_at: setupAt, created_by: createdBy, updated_at: setupAt,
      system: LIFECYCLE[slot.type].system, asset_class: "plant", expected_life_years: LIFECYCLE[slot.type].life, replacement_cost: money(LIFECYCLE[slot.type].cost) });
  }
  for (const [from, to, medium] of CONNECTIONS[s.template]) {
    const fa = must(site.assets.find((x) => x.tag === from), from);
    const ta = must(site.assets.find((x) => x.tag === to), to);
    t.asset_connections.push({ id: rng.uuid(), site_id: id, from_asset_id: fa.id, to_asset_id: ta.id, medium, created_at: setupAt });
  }
  return site;
}

const CERT_FOR: Record<Skill, string> = { gas: "gas_safe", refrigeration: "f_gas_cat1", electrical: "18th_edition", water_hygiene: "legionella_control", hvac: "confined_spaces" };

/**
 * One engineer: their van, engineer record, certifications and van stock profile. Shared by the UK core step and the
 * Ireland step (where the gas registration is RGII rather than Gas Safe). expiryOverride lets a story pin a date.
 */
export function addEngineer(o: { rng: Rng; t: Tables; today: Day; setupAt: Date; userId: string; gasCert?: "gas_safe" | "rgii"; expiryOverride?: (certType: string, drawn: Day) => Day }, e: EngineerDef): Engineer {
  const { rng, t, today, setupAt } = o;
  const vanId = rng.uuid();
  t.vans.push({ id: vanId, registration: e.van.registration, make_model: e.van.makeModel, depot: e.van.depot, created_at: setupAt, updated_at: setupAt });
  const id = rng.uuid();
  t.engineers.push({ id, user_id: o.userId, employee_number: e.employeeNumber, skills: e.skills, home_area: e.homeArea, home_latitude: coord(e.home.lat), home_longitude: coord(e.home.lng), van_id: vanId, phone_device_id: e.phone, created_at: setupAt, updated_at: setupAt });
  const gasCert = o.gasCert ?? "gas_safe";
  const certTypes = [...new Set([...e.skills.map((s) => (s === "gas" ? gasCert : CERT_FOR[s])), "asbestos_awareness", "cscs"])];
  for (const ct of certTypes) {
    let expires = today + rng.int(75, 900);
    if (o.expiryOverride) expires = o.expiryOverride(ct, expires);
    const validYears = ct === "gas_safe" || ct === "rgii" ? 1 : ct === "cscs" ? 5 : 3;
    const issued = expires - validYears * 365;
    const ref = ct === "gas_safe" || ct === "rgii" ? String(rng.int(500000, 599999)) : `${ct.toUpperCase().replace(/_/g, "")}-${rng.int(10000, 99999)}`;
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
  return { def: e, id, userId: o.userId, vanId, stock: new Map(), profile };
}

export function seedCore(today: Day, seed: number): SeedContext {
  const rng = new Rng(seed);
  const t = Object.fromEntries(TABLE_ORDER.map((n) => [n, []])) as unknown as Tables;
  const start: Day = today - 365;
  const now = londonInstant(today, 7 * 60); // history ends at 07:00 this morning
  const setupAt = londonInstant(start - 30, 9 * 60);
  const facts: SeedContext["facts"] = {};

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
  for (const sd of SITES) sites.push(addSite({ rng, t, setupAt, createdBy: U("joanne"), customerId: must(customerId.get(sd.customer), sd.customer), serials }, sd));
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
  for (const e of ENGINEERS) {
    engineers.push(addEngineer({ rng, t, today, setupAt, userId: U(e.key), expiryOverride: (ct, drawn) => {
      if (e.key !== "tom" || ct !== "gas_safe") return drawn;
      facts.expiringCertification = `${e.name}: Gas Safe registration expires ${isoFromDay(today + 18)}`;
      return today + 18;
    } }, e));
  }
  const eng = (key: string) => must(engineers.find((e) => e.def.key === key), `engineer ${key}`);

  // ------------------------------------------------------------ checklist templates, library, accounts
  const templateId = new Map<string, string>();
  for (const ct of CHECKLIST_TEMPLATES) {
    const id = rng.uuid();
    templateId.set(ct.code, id);
    t.checklist_templates.push({ id, code: ct.code, name: ct.name, phase: ct.phase, asset_type: ct.assetType, version: 1, items: JSON.stringify(ct.items), created_at: setupAt });
  }
  for (const doc of LIBRARY) {
    t.library_documents.push({ id: rng.uuid(), code: doc.code, asset_type: doc.assetType, title: doc.title, applies_to: doc.appliesTo, summary: doc.summary, steps: JSON.stringify(doc.steps), safety_notes: JSON.stringify(doc.safety), revision: "Rev 3", created_at: setupAt });
  }
  for (const [code, name, type] of LEDGER_ACCOUNTS) t.ledger_accounts.push({ code, name, account_type: type });

  // ------------------------------------------------------------ shared ledger: every module posts through these
  const ledger: Row[] = [];
  const purchasesByMonth = new Map<string, number>();
  const post: SeedContext["post"] = (lines, meta) => {
    const group = rng.uuid();
    for (const l of lines) {
      ledger.push({ id: rng.uuid(), entry_group: group, account_code: l.account, debit: money(l.debit ?? 0), credit: money(l.credit ?? 0), job_id: meta.jobId ?? null, invoice_id: meta.invoiceId ?? null, reason: meta.reason, posted_at: meta.at, user_id: meta.user, device_id: meta.device, idempotency_key: idem(meta.device) });
    }
  };
  const recordPurchase: SeedContext["recordPurchase"] = (at, cost, reason) => {
    post([{ account: "1300", debit: cost }, { account: "2100", credit: cost }], { at, user: U("joanne"), device: D("joanne"), reason });
    const month = isoFromDay(Math.floor(at.getTime() / 86_400_000)).slice(0, 7);
    purchasesByMonth.set(month, round2((purchasesByMonth.get(month) ?? 0) + cost));
  };

  return {
    seed, rng, t, today, start, now, setupAt,
    U, D, idem, customerId, contractId, customerDef, sites, siteByKey, assetAt, P, C, engineers, eng, templateId,
    post, recordPurchase, ledger, purchasesByMonth,
    allEvents: [], allMovements: [],
    jobs: [],
    story: { samJobs: [] },
    refOf: (j) => must(j.reference, "reference"),
    facts,
  };
}

/** Write the history tables in time order: this is the hash-chain order the database will assign. */
export function finaliseHistory(ctx: SeedContext) {
  const byTime = (field: string) => (a: Row, b: Row) => (a[field] as Date).getTime() - (b[field] as Date).getTime();
  ctx.t.job_events = ctx.allEvents.sort(byTime("occurred_at"));
  ctx.t.stock_movements = ctx.allMovements.sort(byTime("occurred_at"));
  ctx.t.ledger_entries = ctx.ledger.sort(byTime("posted_at"));
}
