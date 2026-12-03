// Ireland seed step (slice 8): Northgate FM Ireland Ltd, the Dublin subsidiary that trades in euro. Its staff, two
// made-up Irish customers with four sites (Eircodes), three engineers and their vans, euro prices, a year of jobs,
// invoices at the Irish VAT rate, payments and its own ledger, plus daily EUR to GBP exchange rates.
//
// It builds its history with the same generators as the UK (jobs.ts and invoicing.ts) but its own random stream, so
// adding it changed no UK row. It tags the existing UK rows with the UK company (entity_id), which they gain in
// migration 012, and puts the history tables back in time order with the Irish rows included.
//
// Every organisation, person, street, Eircode, company and VAT number here is invented.

import { addEngineer, addSite, finaliseHistory } from "./core.js";
import type { CustomerDef, EngineerDef, SiteDef } from "./reference.js";
import { assignJobs, dayBook, jobPlanner, planRoutineJobs, simulateDays, writeJobRows, writeVanStock, type FieldKit } from "./jobs.js";
import { billJobs, paySuppliers, type BillingKit } from "./invoicing.js";
import { isoFromDay, isWorkingDay, londonInstant, money, must, round2, Rng } from "./util.js";
import type { PlannedJob, SeedContext } from "./model.js";

/** Fixed ids from migration 012. */
export const ENTITY = { UK: "6e6f7274-6867-4174-8500-000000000001", IE: "6e6f7274-6867-4174-8500-000000000002" } as const;

/** Irish euro price list: catalogue cost in pounds, times this, to the cent. */
const EUR_PRICE_FACTOR = 1.18;

export const IE_USERS = [
  { key: "niamh", name: "Niamh Cassidy", email: "niamh.cassidy", role: "client_manager", device: "laptop-nc-01" },
  { key: "declan", name: "Declan Moran", email: "declan.moran", role: "finance", device: "laptop-dm-01" },
  { key: "ciara", name: "Ciara Dunne", email: "ciara.dunne", role: "scheduler", device: "desktop-helpdesk-ie1" },
] as const;

export const IE_ENGINEERS: (EngineerDef & { email: string })[] = [
  { key: "ciaran", name: "Ciarán Brady", email: "ciaran.brady", employeeNumber: "NG2001", skills: ["gas", "hvac", "water_hygiene"], homeArea: "Clondalkin, Dublin", home: { lat: 53.3203, lng: -6.3943 }, van: { registration: "241-D-48213", makeModel: "Pennick Tradesman 320 L2", depot: "Dublin" }, phone: "phone-cb-31a7" },
  { key: "orla", name: "Orla Keane", email: "orla.keane", employeeNumber: "NG2002", skills: ["refrigeration", "hvac", "electrical"], homeArea: "Lucan, Co. Dublin", home: { lat: 53.3573, lng: -6.4487 }, van: { registration: "241-D-10594", makeModel: "Wenlow Courier L2", depot: "Dublin" }, phone: "phone-ok-8d02" },
  { key: "padraig", name: "Pádraig Nolan", email: "padraig.nolan", employeeNumber: "NG2003", skills: ["gas", "hvac", "electrical", "water_hygiene"], homeArea: "Naas, Co. Kildare", home: { lat: 53.2190, lng: -6.6600 }, van: { registration: "241-KE-2207", makeModel: "Pennick Tradesman 320 L2", depot: "Dublin" }, phone: "phone-pn-c4e9" },
];

const IE_CUSTOMERS: CustomerDef[] = [
  { key: "gvh", name: "Glenvarra Health Partnership DAC", companyNumber: "648213", sector: "Healthcare (primary care centres)", clientManager: "niamh", billingEmail: "accounts@glenvarrahealth.example", contract: { hourlyRate: 72, callout: 110, markupPct: 15, termsDays: 30 } },
  { key: "crl", name: "Corrán Logistics Ireland Ltd", companyNumber: "712904", sector: "Logistics and distribution", clientManager: "niamh", billingEmail: "payables@corranlogistics.example", contract: { hourlyRate: 68, callout: 105, markupPct: 12, termsDays: 45 }, slowPayer: true },
];

export const IE_SITES: SiteDef[] = [
  { key: "gtl", code: "GTL", customer: "gvh", name: "Glenvarra Primary Care Centre Tallaght", siteType: "Primary care centre", template: "heating",
    address: { uprn: "950000318406", building: "Glenvarra Primary Care Centre", street: "7 Kilnamanagh Way", locality: "Tallaght", town: "Dublin 24", county: "Co. Dublin", postcode: "D24 K7X2", lat: 53.29051, lng: -6.36512 },
    contacts: ["Aisling Feeney (Practice Manager)"],
    accessPoints: [{ label: "Service yard gate", north: -30, east: 18, words: "///granite.meadow.lantern", instructions: "Gate code from the helpdesk. Plant room is the grey door beside the bin store." }] },
  { key: "gsw", code: "GSW", customer: "gvh", name: "Glenvarra Primary Care Centre Swords", siteType: "Primary care centre", template: "heating",
    address: { uprn: "950000427719", building: "Glenvarra Primary Care Centre", street: "21 Brackenwood Crescent", locality: "Swords", town: "Swords", county: "Co. Dublin", postcode: "K67 T2R9", lat: 53.46102, lng: -6.22351 },
    contacts: ["Seán Hegarty (Facilities)"],
    accessPoints: [{ label: "Staff entrance, east side", north: 12, east: 26, words: "///pewter.harbour.sketch", instructions: "Sign in at the staff entrance. Plant room on the roof: use the stair core, not the lift." }] },
  { key: "cbn", code: "CBN", customer: "crl", name: "Corrán Distribution Centre Ballycoolin", siteType: "Distribution centre", template: "cooling",
    address: { uprn: "950000536201", building: "Corrán Distribution Centre", street: "Unit 4, Cloonmore Business Campus", locality: "Ballycoolin", town: "Dublin 15", county: "Co. Dublin", postcode: "D15 W8P4", lat: 53.40263, lng: -6.36120 },
    contacts: ["Gráinne Walsh (Site Manager)"],
    accessPoints: [{ label: "Gatehouse, goods in", north: -45, east: -12, words: "///copper.estuary.window", instructions: "Report to the gatehouse with photo ID. High-visibility vest required in the yard." }] },
  { key: "cns", code: "CNS", customer: "crl", name: "Corrán Logistics Hub Naas", siteType: "Distribution centre", template: "heating",
    address: { uprn: "950000649835", building: "Corrán Logistics Hub", street: "Unit 12, Ardrinagh Enterprise Park", locality: "Naas", town: "Naas", county: "Co. Kildare", postcode: "W91 KX36", lat: 53.21402, lng: -6.66105 },
    contacts: ["Eoin Fitzgerald (Operations)"],
    accessPoints: [{ label: "Reception and visitor parking", north: 20, east: 8, words: "///willow.quarry.ember", instructions: "Visitor bays at the front. Plant room through the warehouse: escort required." }] },
];

export function seedIreland(ctx: SeedContext) {
  const { t, today, start, now, setupAt } = ctx;
  const rng = new Rng(ctx.seed ^ 0x1e1a4d); // own stream: never shifts UK data

  // ------------------------------------------------------------ the UK rows belong to the UK company
  for (const r of t.customers) r.entity_id = ENTITY.UK;
  for (const r of t.contracts) Object.assign(r, { entity_id: ENTITY.UK, currency: "GBP" });
  for (const r of t.invoices) Object.assign(r, { entity_id: ENTITY.UK, currency: "GBP" });
  for (const r of ctx.ledger) r.entity_id = ENTITY.UK;
  for (const r of t.site_address_lookup) r.country_code = "GB";
  for (const r of t.users) r.entity_id = ["engineer", "client_manager", "finance", "scheduler"].includes(String(r.role)) ? ENTITY.UK : null;

  // ------------------------------------------------------------ Irish staff
  const ieUser = new Map<string, { id: string; device: string }>();
  for (const u of IE_USERS) {
    const id = rng.uuid();
    ieUser.set(u.key, { id, device: u.device });
    t.users.push({ id, display_name: u.name, email: `${u.email}@northgatefm.example`, role: u.role, created_at: setupAt, entity_id: ENTITY.IE });
  }
  for (const e of IE_ENGINEERS) {
    const id = rng.uuid();
    ieUser.set(e.key, { id, device: e.phone });
    t.users.push({ id, display_name: e.name, email: `${e.email}@northgatefm.example`, role: "engineer", created_at: setupAt, entity_id: ENTITY.IE });
  }
  const U = (key: string) => ieUser.get(key)?.id ?? ctx.U(key);
  const D = (key: string) => ieUser.get(key)?.device ?? ctx.D(key);
  const idem = (device: string) => `${device}:${rng.uuid()}`;

  // ------------------------------------------------------------ customers, contracts and sites
  const customerId = new Map<string, string>();
  const contractId = new Map<string, string>();
  for (const [i, c] of IE_CUSTOMERS.entries()) {
    const id = rng.uuid();
    customerId.set(c.key, id);
    t.customers.push({ id, organisation_name: c.name, company_number: c.companyNumber, sector: c.sector, client_manager_id: U(c.clientManager), billing_email: c.billingEmail, created_at: setupAt, created_by: U("ciara"), updated_at: setupAt, entity_id: ENTITY.IE });
    const cid = rng.uuid();
    contractId.set(c.key, cid);
    t.contracts.push({ id: cid, customer_id: id, reference: `NGC-IE-${String(2601 + i)}`, starts_on: isoFromDay(start - 30), ends_on: isoFromDay(start - 30 + 3 * 365), hourly_rate: money(c.contract.hourlyRate), callout_fee: money(c.contract.callout), parts_markup_pct: money(c.contract.markupPct), payment_terms_days: c.contract.termsDays, updated_at: setupAt, entity_id: ENTITY.IE, currency: "EUR" });
  }
  const serials = new Set(t.assets.map((a) => String(a.serial_number)));
  // No sensors on the Irish plant yet: the Building module's sensor history covers the UK estate.
  const sites = IE_SITES.map((s) => addSite({ rng, t, setupAt, createdBy: U("ciara"), customerId: must(customerId.get(s.customer), s.customer), serials, country: "IE", sensors: false }, s));
  const engineers = IE_ENGINEERS.map((e) => addEngineer({ rng, t, today, setupAt, userId: U(e.key), gasCert: "rgii" }, e));

  // ------------------------------------------------------------ the Irish company's own ledger, in euro
  const purchasesByMonth = new Map<string, number>();
  const post: SeedContext["post"] = (lines, meta) => {
    const group = rng.uuid();
    for (const l of lines) {
      ctx.ledger.push({ id: rng.uuid(), entry_group: group, account_code: l.account, debit: money(l.debit ?? 0), credit: money(l.credit ?? 0), job_id: meta.jobId ?? null, invoice_id: meta.invoiceId ?? null, reason: meta.reason, posted_at: meta.at, user_id: meta.user, device_id: meta.device, idempotency_key: idem(meta.device), entity_id: ENTITY.IE });
    }
  };
  const recordPurchase: SeedContext["recordPurchase"] = (at, cost, reason) => {
    post([{ account: "1300", debit: cost }, { account: "2100", credit: cost }], { at, user: U("ciara"), device: D("ciara"), reason });
    const month = isoFromDay(Math.floor(at.getTime() / 86_400_000)).slice(0, 7);
    purchasesByMonth.set(month, round2((purchasesByMonth.get(month) ?? 0) + cost));
  };
  const C = (code: string) => round2(ctx.C(code) * EUR_PRICE_FACTOR);

  // ------------------------------------------------------------ a year of jobs, with the UK generators
  const jobs: PlannedJob[] = [];
  const k: FieldKit = {
    rng, t, today, start, now, U, D, idem, P: ctx.P, C, templateId: ctx.templateId, post, recordPurchase,
    allEvents: ctx.allEvents, allMovements: ctx.allMovements, sites, engineers, jobs, schedulerKey: "ciara",
  };
  planRoutineJobs(k);
  // The Irish approval story: a large chiller repair over the EUR 5,750 limit. Niamh (client manager) gave the first
  // approval; it waits for Declan's second approval as Finance director.
  const days = dayBook();
  let bigDay = today - 3;
  while (!isWorkingDay(bigDay)) bigDay--;
  const cbn = must(sites.find((x) => x.def.key === "cbn"), "cbn");
  const orla = must(engineers.find((e) => e.def.key === "orla"), "orla");
  jobPlanner(k).newJob({ site: cbn, asset: must(cbn.assets.find((a) => a.tag === "CH-01"), "CH-01"), jobType: "reactive", priority: "P2", title: "Chiller compressors failed: cold-store dock warming",
    description: "Both compressors on CH-01 tripped and will not reset. Chilled goods-in dock above 8 C; temporary cooling on hire.", reportedAt: londonInstant(bigDay, 6 * 60 + 40), targetDay: bigDay, skill: "refrigeration",
    parts: [{ code: "NG-CHL-0505", qty: 2 }, { code: "NG-CHL-0503", qty: 2 }, { code: "NG-CHL-0501", qty: 9 }, { code: "NG-CHL-0502", qty: 1 }], workMinutes: 540, engineer: orla, special: "pending_second", fixedStart: 7 * 60 + 45, day: bigDay });
  days.book(orla, bigDay, 99);
  assignJobs(k, days);
  simulateDays(k);
  writeJobRows(k, 700001); // NG-700001 onwards: Irish job references
  writeVanStock(k);

  const customerDef = (key: string) => must(IE_CUSTOMERS.find((c) => c.key === key), `Irish customer ${key}`);
  const bk: BillingKit = {
    rng, t, now, today: ctx.today, U, D, P: ctx.P, customerId, contractId, customerDef, post, purchasesByMonth, jobs,
    limit: 5750, vatRate: 0.135, numberStart: 500001, financeKey: "declan", plantedNearLimit: false,
  };
  billJobs(bk);
  // billJobs fills the invoice rows; they are the Irish company's, in euro.
  for (const r of t.invoices) if (!r.entity_id) Object.assign(r, { entity_id: ENTITY.IE, currency: "EUR" });
  paySuppliers(bk);

  // ------------------------------------------------------------ daily EUR to GBP rates (synthetic)
  let rate = 0.852;
  for (let d = start - 35; d <= today; d++) {
    rate = Math.min(0.89, Math.max(0.82, rate + rng.normal(0, 0.0016)));
    t.fx_rates.push({ rate_date: isoFromDay(d), from_currency: "EUR", to_currency: "GBP", rate: rate.toFixed(6), source: "Synthetic daily reference rate (demo)" });
  }

  // History tables back in time order (the hash-chain order), now with the Irish rows. The sort is stable, so UK
  // rows keep their order relative to each other.
  finaliseHistory(ctx);
}
