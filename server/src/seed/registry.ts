// Master data registry seed step (module "registry"; part 2 of the finance, data, users and master data work). Own
// random stream, run last. The local copies of the four sources (all made up), one organisation per company number
// shared by customers and suppliers, two exceptions (one already matched, one waiting for a second person), and
// entries each source has published that our copy has not taken yet, for the "Refresh source" demo.
// Existing rows gain organisation_id (customers, fleet suppliers) and exception_id (sites); no value they had changes.

import { PROVIDERS } from "../dataio/types.js";
import { ENTITY } from "./ireland.js";
import { coord, isoFromDay, londonInstant, must, Rng } from "./util.js";
import { wordsFor } from "../registry/resolver.js";
import type { Row, SeedContext } from "./model.js";

/** Addresses in the gazetteer with no site yet (made up), for "create from lookup". */
const SPARE_ADDRESSES = [
  { uprn: "910000741902", building: "Beckfoot Business Centre", street: "3 Tenterfield Way", locality: "Armley", town: "Leeds", county: "West Yorkshire", postcode: "LS12 4XQ", lat: 53.79662, lng: -1.58941 },
  { uprn: "910000753318", building: "Saltergate House", street: "22 Weavers Row", locality: null, town: "Harrogate", county: "North Yorkshire", postcode: "HG1 3XD", lat: 53.99541, lng: -1.53872 },
  { uprn: "450012811745", building: "Quayhead Studios", street: "9 Ropewalk Lane", locality: null, town: "Gateshead", county: "Tyne and Wear", postcode: "NE8 1XT", lat: 54.96318, lng: -1.60224 },
];
/** Companies on the register that are nobody's customer or supplier yet (made up). */
const SPARE_COMPANIES = [
  { number: "13590274", name: "Larkholme Water Hygiene Ltd", country: "GB", status: "active" },
  { number: "12047731", name: "Osmondcroft Lift Services Ltd", country: "GB", status: "active" },
  { number: "10846629", name: "Pellerby Roofing Ltd", country: "GB", status: "dissolved" },
  { number: "703458", name: "Carrowmoyle Electrical Ireland Ltd", country: "IE", status: "active" },
];
const SPARE_PARTS = [{ code: "NG-WTR-0901", description: "Thermostatic mixing valve, 22 mm", category: "Water hygiene", cost: "48.60" }];

export function seedRegistry(ctx: SeedContext) {
  const { t, today, now, setupAt } = ctx;
  const rng = new Rng(ctx.seed ^ 0x3da7a5);
  const user = (name: string) => must(t.users.find((u) => u.display_name === name), name);
  const platform = must(t.users.find((u) => u.email === "northgate.platform@northgatefm.example"), "platform");
  const hannah = user("Hannah Lowther"), paul = user("Paul Ormerod");
  const events: Row[] = [];
  const event = (type: string, kind: string, subject: string, at: Date, by: Row, device: string, o: { record?: string; exception?: string; lat?: string; lng?: string; payload?: Record<string, unknown> } = {}) =>
    events.push({ id: rng.uuid(), event_type: type, kind, subject, record_id: o.record ?? null, exception_id: o.exception ?? null, occurred_at: at, user_id: by.id, device_id: device,
      latitude: o.lat ?? null, longitude: o.lng ?? null, idempotency_key: `${device}:${rng.uuid()}`, payload: JSON.stringify(o.payload ?? {}) });

  // ------------------------------------------------------------ source copies
  for (const a of SPARE_ADDRESSES) {
    t.site_address_lookup.push({ uprn: a.uprn, building_name: a.building, street: a.street, locality: a.locality, town: a.town, county: a.county, postcode: a.postcode, latitude: coord(a.lat), longitude: coord(a.lng), country_code: "GB" });
  }
  for (const p of t.parts) t.registry_parts.push({ catalogue_code: p.catalogue_code, description: p.description, category: p.category, unit_cost: p.unit_cost });
  for (const p of SPARE_PARTS) t.registry_parts.push({ catalogue_code: p.code, description: p.description, category: p.category, unit_cost: p.cost });
  const employee = new Map(t.engineers.map((e) => [e.id, String(e.employee_number)]));
  const seen = new Set<string>();
  for (const c of t.engineer_certifications) {
    const key = `${c.cert_type}|${c.reference}|${employee.get(c.engineer_id)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    t.registry_certifications.push({ cert_type: c.cert_type, reference: c.reference, employee_number: employee.get(c.engineer_id), issued_on: c.issued_on, expires_on: c.expires_on });
  }

  // ------------------------------------------------------------ organisations: customers first, then suppliers
  const numbers = new Set(t.customers.map((c) => String(c.company_number)));
  const newNumber = (ie: boolean) => {
    let n = "";
    do n = ie ? String(rng.int(690000, 759999)) : `1${rng.int(0, 5)}${rng.int(100000, 999999)}`; while (numbers.has(n));
    numbers.add(n);
    return n;
  };
  for (const s of SPARE_COMPANIES) { numbers.add(s.number); t.registry_companies.push({ company_number: s.number, name: s.name, country_code: s.country, status: s.status }); }
  const organisation = (name: string, number: string, country: string, role: "customer" | "supplier", at: Date) => {
    const id = rng.uuid();
    t.registry_companies.push({ company_number: number, name, country_code: country, status: "active" });
    t.registry_organisations.push({ id, company_number: number, name, exception_id: null, created_at: at, created_by: platform.id, created_device: "platform-core" });
    t.organisation_roles.push({ id: rng.uuid(), organisation_id: id, role, starts_at: at, created_by: platform.id, created_device: "platform-core" });
    event("organisation_created", "company", name, at, platform, "platform-core", { record: id, payload: { company_number: number, role } });
    return id;
  };
  for (const c of t.customers) c.organisation_id = organisation(String(c.organisation_name), String(c.company_number), c.entity_id === ENTITY.IE ? "IE" : "GB", "customer", setupAt);
  const supplierOrg = new Map<string, string>();
  for (const f of t.fleet_suppliers) {
    const ie = f.entity_id === ENTITY.IE;
    // Each inspection lane is a branch of one operator per country; the other suppliers are one company each.
    const name = f.kind === "inspection_lane" ? (ie ? "Lanegate Vehicle Inspections Ireland Ltd" : "Lanegate Vehicle Inspections Ltd") : `${String(f.name).replace(" (Dublin)", "")}${ie ? " Ireland" : ""} Ltd`;
    const id = supplierOrg.get(name) ?? organisation(name, newNumber(ie), ie ? "IE" : "GB", "supplier", setupAt);
    supplierOrg.set(name, id);
    f.organisation_id = id;
  }
  // One organisation, one record: Calder Logistics is a customer and also carries our parts.
  const calder = must(t.customers.find((c) => c.company_number === "04621987"), "Calder Logistics");
  const carrierAt = londonInstant(today - 150, 11 * 60);
  t.organisation_roles.push({ id: rng.uuid(), organisation_id: calder.organisation_id, role: "supplier", starts_at: carrierAt, created_by: paul.id, created_device: "laptop-po-01" });
  event("role_added", "company", String(calder.organisation_name), carrierAt, paul, "laptop-po-01", { record: String(calder.organisation_id), payload: { role: "supplier", note: "Overnight parts carrier" } });

  // ------------------------------------------------------------ an exception already closed: a new supplier, since matched
  const glazing = { id: rng.uuid(), org: rng.uuid(), number: newNumber(false), name: "Wharncliffe Bridge Glazing Ltd" };
  const raised = londonInstant(today - 34, 10 * 60 + 20), approved = londonInstant(today - 34, 14 * 60 + 5), matched = londonInstant(today - 20, 9 * 60 + 15);
  t.registry_exceptions.push({ id: glazing.id, reference: "EXC-000001", kind: "company", proposed_name: glazing.name, expected_key: glazing.number,
    reason: "Newly formed company: the number is issued but not on our copy of the register yet. Needed for an urgent re-glaze.", customer_id: null, latitude: null, longitude: null, three_word_label: null,
    details: JSON.stringify({ role: "supplier" }), raised_by: hannah.id, raised_at: raised, raised_device: ctx.D("hannah"), status: "matched", decided_by: paul.id, decided_at: approved, decided_device: "laptop-po-01",
    decision_note: "Certificate of incorporation seen", matched_key: glazing.number, matched_at: matched });
  t.registry_companies.push({ company_number: glazing.number, name: glazing.name, country_code: "GB", status: "active" });
  t.registry_organisations.push({ id: glazing.org, company_number: glazing.number, name: glazing.name, exception_id: glazing.id, created_at: raised, created_by: hannah.id, created_device: ctx.D("hannah") });
  t.organisation_roles.push({ id: rng.uuid(), organisation_id: glazing.org, role: "supplier", starts_at: raised, created_by: hannah.id, created_device: ctx.D("hannah") });
  event("role_added", "company", glazing.name, raised, hannah, ctx.D("hannah"), { record: glazing.org, payload: { role: "supplier" } });
  event("exception_raised", "company", glazing.name, raised, hannah, ctx.D("hannah"), { record: glazing.org, exception: glazing.id, payload: { reference: "EXC-000001", expected_key: glazing.number } });
  event("exception_approved", "company", glazing.name, approved, paul, "laptop-po-01", { exception: glazing.id, payload: { reference: "EXC-000001", note: "Certificate of incorporation seen" } });
  event("source_refreshed", "company", "Company register", matched, paul, "laptop-po-01", { payload: { version: 1, entries: 1 } });
  event("matched", "company", glazing.name, matched, paul, "laptop-po-01", { record: glazing.org, exception: glazing.id, payload: { reference: "EXC-000001", key: glazing.number, how: "refresh" } });

  // ------------------------------------------------------------ the demo: a new unit with no UPRN yet, waiting for a second person
  for (const s of t.sites) s.exception_id = null;
  const unit = { id: rng.uuid(), site: rng.uuid(), name: "Calder Logistics Normanton Parcel Hub", uprn: "910000768450", lat: 53.69874, lng: -1.41236 };
  const at = londonInstant(today - 1, 15 * 60 + 40);
  const words = wordsFor(unit.lat, unit.lng);
  t.registry_exceptions.push({ id: unit.id, reference: "EXC-000002", kind: "address", proposed_name: unit.name, expected_key: unit.uprn,
    reason: "New-build unit handed over this month. The developer has given the reference but the gazetteer has not published it yet.", customer_id: calder.id, latitude: coord(unit.lat), longitude: coord(unit.lng), three_word_label: words,
    details: JSON.stringify({ site_type: "Distribution unit" }), raised_by: hannah.id, raised_at: at, raised_device: ctx.D("hannah"), status: "pending", decided_by: null, decided_at: null, decided_device: null, decision_note: null, matched_key: null, matched_at: null });
  t.sites.push({ id: unit.site, uprn: null, customer_id: calder.id, name: unit.name, site_type: "Distribution unit", latitude: coord(unit.lat), longitude: coord(unit.lng), created_at: at, created_by: hannah.id, updated_at: at, exception_id: unit.id });
  t.access_points.push({ id: rng.uuid(), site_id: unit.site, label: "Main entrance", latitude: coord(unit.lat), longitude: coord(unit.lng), three_word_label: words, instructions: "Gatehouse on the estate road. Ask for the shift manager.",
    photo_url: "/placeholders/access-points/new-site.jpg", is_primary: true, created_at: at, created_by: hannah.id, updated_at: at });
  event("exception_raised", "address", unit.name, at, hannah, ctx.D("hannah"), { record: unit.site, exception: unit.id, lat: coord(unit.lat), lng: coord(unit.lng), payload: { reference: "EXC-000002", expected_key: unit.uprn } });

  // ------------------------------------------------------------ published by each source, not in our copy yet (Refresh source)
  const published = londonInstant(today, 6 * 60);
  const update = (source: string, key: string, payload: Record<string, unknown>) => t.registry_source_updates.push({ id: rng.uuid(), source_code: source, key, payload: JSON.stringify(payload), published_at: published < now ? published : at });
  update("address", unit.uprn, { building_name: "Unit 4, Normanton Parcel Park", street: "Haw Hill Way", locality: null, town: "Normanton", county: "West Yorkshire", postcode: "WF6 1XJ", latitude: coord(unit.lat + 0.0001), longitude: coord(unit.lng - 0.0001), country_code: "GB" });
  update("address", "910000772016", { building_name: "Unit 5, Normanton Parcel Park", street: "Haw Hill Way", locality: null, town: "Normanton", county: "West Yorkshire", postcode: "WF6 1XJ", latitude: coord(unit.lat + 0.0006), longitude: coord(unit.lng + 0.0004), country_code: "GB" });
  update("company", "14921805", { name: "Ingleborne Drainage Ltd", country_code: "GB", status: "active" });
  const garage = must(t.registry_organisations.find((o) => String(o.name).endsWith("Commercial Garage Ltd")), "a garage");
  update("company", String(garage.company_number), { name: String(garage.name).replace("Commercial Garage Ltd", "Fleet Garage Ltd"), country_code: "GB", status: "active" });
  update("part", "NG-WTR-0902", { description: "Thermostatic mixing valve, 28 mm", category: "Water hygiene", unit_cost: "61.20" });
  const sam = must(t.engineers.find((e) => e.phone_device_id === "phone-sp-7c21"), "Sam");
  update("certification", "IPAF-40718", { cert_type: "ipaf", employee_number: sam.employee_number, issued_on: isoFromDay(today - 9), expires_on: isoFromDay(today - 9 + 5 * 365) });

  // Who supplies parts and fuel to each company (the creditor lines name them; part 3b).
  for (const s of [
    { purpose: "parts", entity: ENTITY.UK, name: "Hallowmere Trade Supplies Ltd" }, { purpose: "parts", entity: ENTITY.IE, name: "Hallowmere Trade Supplies Ireland Ltd" },
    { purpose: "fuel", entity: ENTITY.UK, name: `${PROVIDERS.uk} Ltd` }, { purpose: "fuel", entity: ENTITY.IE, name: `${PROVIDERS.ie} Ltd` },
  ]) {
    const ie = s.entity === ENTITY.IE;
    t.posting_suppliers.push({ purpose: s.purpose, entity_id: s.entity, organisation_id: organisation(s.name, newNumber(ie), ie ? "IE" : "GB", "supplier", setupAt) });
  }

  t.registry_events.push(...events.sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime()));
}
