// Books seed step (module "books", Prompt 23b): puts the books at the scale of the company. Until now income came from a
// few hundred jobs while the fleet and the payroll were those of a company of nearly 500 engineers, so costs were six
// times income and the bank overdrawn. This step adds what such a company's books hold:
//  * contract-only customers (registered like any other, with sites from the address lookup) whose income is a fixed
//    monthly fee (Prompt 23a): one fee invoice a month, approved by the client manager and Finance, sent, then paid
//    (a few customers pay late);
//  * payroll: engineers' wages shared across the hard FM contracts they maintain, office salaries by cost centre, net
//    pay the same day, PAYE/NI (PAYE/PRSI in Ireland) and pensions the following month;
//  * subcontractors (cleaning and security contracts are delivered by subcontractors, specialists help on hard FM),
//    van leases, rent and rates, software, audit and legal;
//  * the months of fuel before fuel statements came through Data IO, so costs have no step in July;
//  * VAT returns, and opening balances on the first day of the history.
// It runs last, with its own random stream, so leaving it out (generate's skip) gives exactly the data from before.
// Its ledger rows are written on the eight-segment codes directly. The database makes the customer, supplier and
// contract codes as the rows load; this step works them out the same way (in load order) and the tests compare.
// Every company, person and address here is invented.

import { ENTITY, IE_USERS } from "./ireland.js";
import { DEPOT, split } from "./ledger.js";
import { wordsFor } from "../registry/resolver.js";
import { addMinutes, coord, dayFromIso, distanceKm, isoFromDay, isWorkingDay, londonInstant, money, must, offset, Rng, type Day } from "./util.js";
import type { Row, SeedContext } from "./model.js";
import { costCentreFor, DEPARTMENTS, HEAD_OFFICE, FEE_CUSTOMERS, LOCATION_POINTS, STREET_KINDS, STREET_STEMS, SUBCONTRACTORS, TOWNS, type FeeCustomer, type Payer } from "./books-reference.js";

const SERVICE: Record<string, string> = { MEC: "Mechanical and electrical", CLN: "Cleaning", SEC: "Security services" };
const INCOME: Record<string, string> = { MEC: "5110", CLN: "5210", SEC: "5220" };
const NOUN: Record<string, string> = {
  "University campus": "Campus", "Manufacturing and laboratories": "Works", "Office building": "House", "Secondary school": "Academy", "Housing scheme": "Court",
  "Bus and rail interchange": "Interchange", "College campus": "Campus", "Port terminal": "Terminal", "Retail store": "Store", "Studio complex": "Studios",
  "Energy centre": "Energy Centre", "Science campus": "Science Park", "Conference venue": "Conference Centre", "Distribution centre": "Distribution Centre",
  "Business centre": "Business Centre", "Laboratories": "Laboratories", "Retail park": "Retail Park", "Data centre": "Data Centre", "Care home": "Care Home",
  "Hospital": "Hospital", "Clinic": "Clinic", "Leisure centre": "Leisure Centre", "Cold store": "Cold Store", "Hotel": "Hotel", "Factory": "Works", "Shopping centre": "Shopping Centre",
  "Office park": "Office Park", "Logistics park": "Logistics Park",
};

/** The money model, a month, in pence or as rates. Tuned so the UK lands near £48m turnover, 20% gross and 5% operating margin. */
const MODEL = {
  UK: { vat: 0.2, bank: "2510", openingBank: 2_000_000_00, shareCapital: 500_000_00, plant: 950_000_00, it: 380_000_00, vanLease: 395_00, rentDepot: 5_400_00, rentHeadOffice: 18_000_00,
    software: 40_000_00, auditLegal: 15_000_00, specialistShare: 0.04, engineerSalary: [31_000, 43_000], payDay: 25, taxDay: 22, vatEnds: [2, 5, 8, 11], vatPayMonths: 2, vatPayDay: 7 },
  IE: { vat: 0.135, bank: "2520", openingBank: 120_000_00, shareCapital: 25_000_00, plant: 18_000_00, it: 6_000_00, vanLease: 450_00, rentDepot: 1_600_00, rentHeadOffice: 0,
    software: 500_00, auditLegal: 400_00, specialistShare: 0.05, engineerSalary: [38_000, 44_000], payDay: 25, taxDay: 23, vatEnds: [2, 4, 6, 8, 10, 12], vatPayMonths: 1, vatPayDay: 19 },
} as const;
/** What each customer's payment habit adds to the due date, in days. */
const DELAY: Record<Payer, [number, number]> = { prompt: [-6, 2], normal: [-2, 10], slow: [10, 35] };

const monthStart = (d: Day) => dayFromIso(`${isoFromDay(d).slice(0, 7)}-01`);
const addMonths = (first: Day, n: number) => {
  const [y, m] = isoFromDay(first).split("-").map(Number) as [number, number];
  const k = y * 12 + (m - 1) + n;
  return dayFromIso(`${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}-01`);
};
const monthNo = (first: Day) => Number(isoFromDay(first).slice(5, 7));
const monthName = (first: Day) => new Date(first * 86_400_000 + 43_200_000).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const onOrAfter = (d: Day) => { let x = d; while (!isWorkingDay(x)) x++; return x; };
const onOrBefore = (d: Day) => { let x = d; while (!isWorkingDay(x)) x--; return x; };
const dayOf = (at: Date) => Math.floor(at.getTime() / 86_400_000);
const pence = (v: unknown) => Math.round(Number(v) * 100);

interface Line { seg2: string; debit?: number; credit?: number; seg3?: string; seg4?: string; seg5?: string; seg6?: string; seg7?: string }
interface Book { key: "UK" | "IE"; entity: string; currency: "GBP" | "EUR"; m: (typeof MODEL)["UK"] | (typeof MODEL)["IE"]; fin: { id: string; device: string } }
interface Contract { c: FeeCustomer; book: Book; customerId: string; contractId: string; reference: string; sites: { id: string; location: string }[]; costRatio: number; sub?: string }

export function seedBooks(ctx: SeedContext) {
  const { t, today, start, now, setupAt } = ctx;
  // It posts on the eight-segment codes and reads the fuel statements, so it needs the ledger step (tests leave that out).
  if (!t.ledger_entries.length || !("seg2" in t.ledger_entries[0]!)) return;
  const rng = new Rng(ctx.seed ^ 0xb00c5);

  // ------------------------------------------------------------ who does what
  const userByName = (name: string) => String(must(t.users.find((u) => u.display_name === name), name).id);
  const ieDevice = new Map<string, string>(IE_USERS.map((u) => [u.name, u.device]));
  const ukKey: Record<string, string> = { "Hannah Lowther": "hannah", "Marcus Oyelaran": "marcus", "Priya Raman": "priya", "Gareth Milburn": "gareth", "Joanne Kettlewell": "joanne" };
  const person = (name: string) => ({ id: userByName(name), device: ukKey[name] ? ctx.D(must(ukKey[name], name)) : must(ieDevice.get(name), `device of ${name}`) });
  const platform = { id: String(must(t.users.find((u) => u.email === "northgate.platform@northgatefm.example"), "platform").id), device: "platform-core" };
  const books: Record<"UK" | "IE", Book> = {
    UK: { key: "UK", entity: ENTITY.UK, currency: "GBP", m: MODEL.UK, fin: person("Gareth Milburn") },
    IE: { key: "IE", entity: ENTITY.IE, currency: "EUR", m: MODEL.IE, fin: person("Declan Moran") },
  };
  const bookOf = (c: { ie?: boolean }) => books[c.ie ? "IE" : "UK"];

  // ------------------------------------------------------------ rows: append with the keys the first row has
  // The loader takes its columns from each table's first row; a new column is added there (null), so older rows load as before.
  const ensureKeys = (table: Row[], keys: string[]) => { const first = must(table[0], "a first row"); for (const k of keys) if (!(k in first)) first[k] = null; };
  for (const k of t.contracts) Object.assign(k, { monthly_fee: k.monthly_fee ?? "0.00", service_line: k.service_line ?? "MEC" }); // the defaults in 027
  ensureKeys(t.invoice_lines, ["contract_id", "period_month"]);
  ensureKeys(t.ledger_entries, ["seg5", "seg7"]);

  const registryEvents: Row[] = [];
  const companyNumbers = new Set(t.registry_companies.map((c) => String(c.company_number)));
  const newNumber = (ie: boolean, llp = false) => {
    let n = "";
    do n = ie ? String(rng.int(760000, 799999)) : llp ? `OC${rng.int(300000, 459999)}` : `1${rng.int(2, 5)}${rng.int(100000, 999999)}`; while (companyNumbers.has(n));
    companyNumbers.add(n);
    return n;
  };
  const organisation = (name: string, ie: boolean, role: "customer" | "supplier", llp = false) => {
    const id = rng.uuid(), number = newNumber(ie, llp);
    t.registry_companies.push({ company_number: number, name, country_code: ie ? "IE" : "GB", status: "active" });
    t.registry_organisations.push({ id, company_number: number, name, exception_id: null, created_at: setupAt, created_by: platform.id, created_device: platform.device });
    t.organisation_roles.push({ id: rng.uuid(), organisation_id: id, role, starts_at: setupAt, created_by: platform.id, created_device: platform.device });
    registryEvents.push({ id: rng.uuid(), event_type: "organisation_created", kind: "company", subject: name, record_id: id, exception_id: null, occurred_at: setupAt, user_id: platform.id, device_id: platform.device,
      latitude: null, longitude: null, idempotency_key: `${platform.device}:${rng.uuid()}`, payload: JSON.stringify({ company_number: number, role }) });
    return { id, number };
  };

  // ------------------------------------------------------------ customers, contracts and sites
  const uprns = new Set(t.site_address_lookup.map((a) => String(a.uprn)));
  const labels = new Set(t.access_points.map((a) => String(a.three_word_label)));
  const nearest = (lat: number, lng: number, country: string) => Object.entries(LOCATION_POINTS).filter(([, p]) => p.country === country)
    .map(([code, p]) => ({ code, km: distanceKm({ lat, lng }, p) })).sort((a, b) => a.km - b.km);
  const contracts: Contract[] = [];
  const ukRefs = t.contracts.filter((k) => k.entity_id === ENTITY.UK).length, ieRefs = t.contracts.filter((k) => k.entity_id === ENTITY.IE).length;
  let nextUk = 2401 + ukRefs, nextIe = 2601 + ieRefs;
  for (const c of FEE_CUSTOMERS) {
    const book = bookOf(c);
    const ie = !!c.ie;
    const createdBy = userByName(ie ? "Ciara Dunne" : "Joanne Kettlewell");
    const org = organisation(c.name, ie, "customer", c.llp);
    const customerId = rng.uuid();
    const slug = c.short.toLowerCase().replace(/[^a-z]+/g, "");
    t.customers.push({ id: customerId, organisation_name: c.name, company_number: org.number, sector: c.sector, client_manager_id: userByName(c.clientManager), billing_email: `accounts@${slug}.example`,
      created_at: setupAt, created_by: createdBy, updated_at: setupAt, entity_id: book.entity, organisation_id: org.id });
    const contractId = rng.uuid();
    const reference = ie ? `NGC-IE-${nextIe++}` : `NGC-${nextUk++}`;
    const startsOn = start - rng.int(120, 900);
    t.contracts.push({ id: contractId, customer_id: customerId, reference, starts_on: isoFromDay(startsOn), ends_on: isoFromDay(today + rng.int(240, 1100)), hourly_rate: money(rng.int(62, 74)),
      callout_fee: money(rng.pick([95, 100, 110, 120])), parts_markup_pct: money(15), payment_terms_days: c.terms, updated_at: setupAt, entity_id: book.entity, currency: book.currency,
      monthly_fee: money(c.fee), service_line: c.line });
    const sites: Contract["sites"] = [];
    const usedLocalities = new Set<string>();
    for (const loc of c.locations) {
      const town = must(TOWNS[loc], loc), point = must(LOCATION_POINTS[loc], loc);
      const locality = rng.pick(town.localities.filter((l) => !usedLocalities.has(l)));
      usedLocalities.add(locality);
      // 1 to 3 km from the location's point, so the database puts the site at this location.
      let lat = 0, lng = 0;
      for (;;) {
        const km = rng.float(1, 3), bearing = rng.float(0, 2 * Math.PI);
        ({ lat, lng } = offset(point, Math.cos(bearing) * km * 1000, Math.sin(bearing) * km * 1000));
        const n = nearest(lat, lng, point.country);
        if (n[0]!.code === loc && n[1]!.km - n[0]!.km > 2) break;
      }
      let uprn = "";
      do uprn = `${ie ? "95" : "91"}${String(rng.int(0, 9_999_999_999)).padStart(10, "0")}`; while (uprns.has(uprn));
      uprns.add(uprn);
      const noun = NOUN[c.siteType] ?? c.siteType;
      const name = `${c.short} ${noun} ${locality}`;
      const district = rng.pick(town.districts);
      const letters = "ABDEFGHJLNPQRSTUWXY";
      const postcode = ie ? `${district} ${rng.pick([..."ACDEFHKNPRTVWXY"])}${rng.int(1, 9)}${rng.pick([..."ACDEFHKNPRTVWXY"])}${rng.int(1, 9)}`
        : `${district} ${rng.int(1, 9)}${rng.pick([...letters])}${rng.pick([...letters])}`;
      const street = `${rng.pick([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 18, 21, 24, 27, 30])} ${rng.pick(STREET_STEMS)} ${rng.pick(STREET_KINDS)}`;
      const townName = ie && town.town === "Dublin" ? `Dublin ${Number(district.slice(1))}` : town.town;
      t.site_address_lookup.push({ uprn, building_name: `${c.short} ${noun}`, street, locality, town: townName, county: town.county, postcode, latitude: coord(lat), longitude: coord(lng), country_code: ie ? "IE" : "GB" });
      const siteId = rng.uuid();
      t.sites.push({ id: siteId, uprn, customer_id: customerId, name, site_type: c.siteType, latitude: coord(lat), longitude: coord(lng), created_at: setupAt, created_by: createdBy, updated_at: setupAt, exception_id: null });
      const ap = offset({ lat, lng }, rng.int(-50, 50), rng.int(-50, 50));
      let words = wordsFor(ap.lat, ap.lng);
      for (let nudge = 1; labels.has(words); nudge++) words = wordsFor(ap.lat, ap.lng, nudge);
      labels.add(words);
      t.access_points.push({ id: rng.uuid(), site_id: siteId, label: rng.pick(["Main reception", "Service yard gate", "Goods-in gatehouse", "Staff entrance"]), latitude: coord(ap.lat), longitude: coord(ap.lng),
        three_word_label: words, instructions: rng.pick(["Sign in at reception with photo ID. The plant room key is held by security.", "Report to the gatehouse. High-visibility vest required beyond the barrier.",
          "Use the contractor entrance at the side of the building. Escort required in tenant areas."]), photo_url: "/placeholders/access-points/new-site.jpg", is_primary: true,
        created_at: setupAt, created_by: createdBy, updated_at: setupAt });
      sites.push({ id: siteId, location: loc });
    }
    contracts.push({ c, book, customerId, contractId, reference, sites, costRatio: c.line === "MEC" ? 0 : rng.float(0.74, 0.81) });
  }

  // ------------------------------------------------------------ subcontractors
  const subOrg = new Map<string, string>();
  for (const s of SUBCONTRACTORS) subOrg.set(s.key, organisation(s.name, !!s.ie, "supplier").id);
  for (const line of ["CLN", "SEC"] as const) {
    for (const ie of [false, true]) {
      const subs = SUBCONTRACTORS.filter((s) => s.does === line && !!s.ie === ie);
      contracts.filter((k) => k.c.line === line && !!k.c.ie === ie).forEach((k, i) => { k.sub = must(subs[i % subs.length], `${line} subcontractor`).key; });
    }
  }

  // The codes the database will make, in the order the rows load (seg6 by role, seg7 by contract).
  const roleCodes = (role: string, letter: string) => {
    const out = new Map<string, string>();
    for (const r of t.organisation_roles) if (r.role === role) out.set(String(r.organisation_id), `${letter}${String(out.size + 1).padStart(8, "0")}`);
    return out;
  };
  const customerCode = roleCodes("customer", "C"), supplierCode = roleCodes("supplier", "S");
  const contractCode = new Map(t.contracts.map((k, i) => [String(k.id), `K${String(i + 1).padStart(8, "0")}`]));
  const orgOfCustomer = new Map(t.customers.map((c) => [String(c.id), String(c.organisation_id)]));
  const C = (k: Contract) => must(customerCode.get(must(orgOfCustomer.get(k.customerId), "organisation")), `customer code of ${k.c.name}`);
  const K = (k: Contract) => must(contractCode.get(k.contractId), `contract code of ${k.reference}`);
  const S = (key: string) => must(supplierCode.get(must(subOrg.get(key), key)), `supplier code of ${key}`);

  // ------------------------------------------------------------ the ledger
  const rows: Row[] = [];
  const post = (book: Book, at: Date, who: { id: string; device: string }, reason: string, journal: string, lines: Line[], invoiceId: string | null = null) => {
    const live = lines.filter((l) => (l.debit ?? 0) !== 0 || (l.credit ?? 0) !== 0);
    const dr = live.reduce((s, l) => s + (l.debit ?? 0), 0), cr = live.reduce((s, l) => s + (l.credit ?? 0), 0);
    if (dr !== cr || live.some((l) => !Number.isInteger(l.debit ?? 0) || !Number.isInteger(l.credit ?? 0) || (l.debit ?? 0) < 0 || (l.credit ?? 0) < 0)) throw new Error(`Unbalanced posting: ${reason} (${dr} / ${cr})`);
    const group = rng.uuid();
    for (const l of live) {
      rows.push({ id: rng.uuid(), entry_group: group, debit: money((l.debit ?? 0) / 100), credit: money((l.credit ?? 0) / 100), job_id: null, invoice_id: invoiceId, reason, posted_at: at,
        user_id: who.id, device_id: who.device, idempotency_key: `${who.device}:${rng.uuid()}`, entity_id: book.entity, seg2: l.seg2, seg3: l.seg3 ?? null, seg4: l.seg4 ?? null,
        seg6: l.seg6 ?? null, journal_type: journal, seg5: l.seg5 ?? null, seg7: l.seg7 ?? null });
    }
  };
  const vatOf = (book: Book, net: number) => Math.round(net * book.m.vat);
  const firstMonth = monthStart(start);
  const months: Day[] = [];
  for (let m = firstMonth; m <= today; m = addMonths(m, 1)) months.push(m);
  const openingAt = londonInstant(firstMonth, 5);

  // ------------------------------------------------------------ fee invoices and receipts
  const numbers = new Map<string, number>();
  for (const book of Object.values(books)) {
    const base = book.key === "IE" ? 500000 : 100000;
    numbers.set(book.key, Math.max(base, ...t.invoices.filter((i) => i.entity_id === book.entity).map((i) => Number(String(i.invoice_number).slice(4)))));
  }
  const receiptDay = (k: Contract, issued: Day) => onOrAfter(issued + k.c.terms + rng.int(...DELAY[k.c.payer]));
  for (const month of months) {
    const run = onOrAfter(month);
    for (const k of contracts) {
      const { c, book } = k;
      const cm = person(c.clientManager);
      const net = c.fee * 100, vat = vatOf(book, net), gross = net + vat;
      const id = rng.uuid();
      const n = must(numbers.get(book.key), "number") + 1;
      numbers.set(book.key, n);
      const number = `INV-${String(n).padStart(6, "0")}`;
      const created = londonInstant(run, 6 * 60 + rng.int(0, 20));
      const first = londonInstant(run, rng.int(8 * 60 + 30, 11 * 60));
      const second = addMinutes(first, rng.int(30, 180));
      const sent = addMinutes(second, rng.int(10, 90));
      const row: Row = { id, customer_id: k.customerId, site_id: must(k.sites[0], "site").id, contract_id: k.contractId, status: "draft", issue_date: null, due_date: null,
        net_total: money(net / 100), vat_rate: book.m.vat.toFixed(4), vat_total: money(vat / 100), gross_total: money(gross / 100), approved_by: null, approved_at: null,
        second_approved_by: null, second_approved_at: null, sent_at: null, created_at: created, created_by: platform.id, updated_at: created, invoice_number: number,
        updated_by: null, updated_device: null, entity_id: book.entity, currency: book.currency };
      t.invoice_lines.push({ id: rng.uuid(), invoice_id: id, line_no: 1, job_id: null, line_type: "contract_fee", description: `${SERVICE[c.line]}: contract ${k.reference}, ${monthName(month)}`,
        quantity: "1.00", unit_price: money(net / 100), line_total: money(net / 100), job_event_id: null, stock_movement_id: null, contract_id: k.contractId, period_month: isoFromDay(month) });
      t.invoices.push(row);
      if (created >= now) { t.invoices.pop(); t.invoice_lines.pop(); numbers.set(book.key, n - 1); continue; }
      const log = (action: string, who: { id: string; device: string }, at: Date) =>
        t.invoice_adjustments.push({ id: rng.uuid(), invoice_id: id, line_id: null, action, field: "status", old_value: null, new_value: null, reason: null, user_id: who.id, device_id: who.device, created_at: at });
      if (first >= now) continue;
      Object.assign(row, { status: "pending_second_approval", approved_by: cm.id, approved_at: first, updated_at: first, updated_by: cm.id, updated_device: cm.device });
      log("approved", cm, first);
      if (second >= now) continue;
      Object.assign(row, { status: "approved", second_approved_by: book.fin.id, second_approved_at: second, issue_date: isoFromDay(run), due_date: isoFromDay(run + c.terms),
        updated_at: second, updated_by: book.fin.id, updated_device: book.fin.device });
      log("second_approved", book.fin, second);
      const site = must(k.sites[0], "site");
      post(book, second, book.fin, `Invoice ${number} approved`, "SAL", [
        { seg2: "2210", debit: gross, seg6: C(k), seg7: K(k) },
        { seg2: must(INCOME[c.line], c.line), credit: net, seg3: costCentreFor(site.location), seg4: site.location, seg5: c.line, seg6: C(k), seg7: K(k) },
        { seg2: "3310", credit: vat },
      ], id);
      if (sent >= now) continue;
      Object.assign(row, { status: "sent", sent_at: sent, updated_at: sent, updated_by: cm.id, updated_device: cm.device });
      log("sent", cm, sent);
      const payAt = londonInstant(receiptDay(k, run), 10 * 60 + rng.int(0, 300));
      if (payAt < now) post(book, payAt, book.fin, `Payment received for ${number} (BACS)`, "REC", [{ seg2: book.m.bank, debit: gross }, { seg2: "2210", credit: gross, seg6: C(k), seg7: K(k) }], id);
    }
  }

  // ------------------------------------------------------------ the monthly costs
  const engineersOf = (book: Book) => t.engineers.filter((e) => t.users.find((u) => u.id === e.user_id)?.entity_id === book.entity);
  const salaries = new Map<string, number[]>();
  for (const book of Object.values(books)) salaries.set(book.key, engineersOf(book).map(() => rng.int(book.m.engineerSalary[0], book.m.engineerSalary[1])));
  /** One month's payroll for a group of people: gross, employer costs and deductions, in pence. */
  const payroll = (book: Book, heads: number, grossYear: number) => {
    const g = Math.round((grossYear / 12) * 100), per = g / Math.max(heads, 1) / 100;
    const uk = book.key === "UK";
    const erTax = Math.round(heads * 100 * (uk ? 0.15 * Math.max(0, per - 5000 / 12) : 0.1115 * per));
    const pension = (rate: number) => Math.round(heads * 100 * rate * Math.max(0, per - (uk ? 6240 / 12 : 0)));
    const erPension = pension(0.03), eePension = pension(0.05);
    const eeTax = Math.round(heads * 100 * (uk ? 0.28 * Math.max(0, per - 12570 / 12) : 0.29 * per));
    return { cost: g + erTax + erPension, net: g - eeTax - eePension, tax: erTax + eeTax, pension: erPension + eePension };
  };
  const mecContracts = (book: Book) => contracts.filter((k) => k.book === book && k.c.line === "MEC");
  const byFee = (list: Contract[]) => new Map(list.map((k) => [k.contractId, k.c.fee]));
  const contractById = new Map(contracts.map((k) => [k.contractId, k]));
  const contractLines = (seg2: string, total: number, list: Contract[], extra: Partial<Line> = {}): Line[] =>
    split(total, byFee(list)).map(([id, v]) => {
      const k = must(contractById.get(id), id), site = must(k.sites[0], "site");
      return { seg2, debit: v, seg3: costCentreFor(site.location), seg4: site.location, seg5: k.c.line, seg7: K(k), ...extra };
    });
  const vansByDepot = (book: Book) => {
    const out = new Map<string, number>();
    for (const v of t.vans) {
      const code = must(DEPOT[String(v.depot)], String(v.depot));
      if ((code === "DU01" || code === "CK01") !== (book.key === "IE")) continue;
      out.set(code, (out.get(code) ?? 0) + 1);
    }
    return out;
  };
  const owedTax = new Map<string, { tax: number; pension: number }>(); // the payroll taxes and pensions for the month before, per company
  const subInvoices: { book: Book; key: string; ref: string; gross: number; at: Date }[] = [];
  let subNo = 0;

  for (const book of Object.values(books)) {
    const m = book.m;
    const fin = book.fin;
    const engineers = must(salaries.get(book.key), "salaries");
    const depts = DEPARTMENTS.filter((d) => !!d.ie === (book.key === "IE"));
    const monthPayroll = () => {
      const eng = payroll(book, engineers.length, engineers.reduce((s, x) => s + x, 0) * (1 + rng.normal(0, 0.008)));
      const office = depts.map((d) => ({ d, p: payroll(book, d.staff, d.staff * d.salary) }));
      return { eng, office, net: eng.net + office.reduce((s, o) => s + o.p.net, 0), tax: eng.tax + office.reduce((s, o) => s + o.p.tax, 0), pension: eng.pension + office.reduce((s, o) => s + o.p.pension, 0) };
    };
    // Subcontractor invoices for a month: each cleaning and security contract by its subcontractor, specialists across hard FM.
    const subcontractMonth = (month: Day) => {
      const out: { key: string; lines: Line[]; net: number }[] = [];
      for (const k of contracts.filter((x) => x.book === book && x.sub)) {
        const net = Math.round(k.c.fee * 100 * k.costRatio * (1 + rng.normal(0, 0.01)));
        const site = must(k.sites[0], "site");
        out.push({ key: must(k.sub, "sub"), net, lines: [{ seg2: "6310", debit: net, seg3: costCentreFor(site.location), seg4: site.location, seg5: k.c.line, seg6: S(must(k.sub, "sub")), seg7: K(k) }] });
      }
      const specialists = SUBCONTRACTORS.filter((s) => s.does === "specialist" && !!s.ie === (book.key === "IE"));
      const mec = mecContracts(book);
      const pot = Math.round(mec.reduce((s, k) => s + k.c.fee * 100, 0) * m.specialistShare * (1 + rng.normal(0, 0.03)));
      split(pot, new Map(specialists.map((s, i) => [s.key, [40, 35, 25][i] ?? 1]))).forEach(([key, v]) => {
        out.push({ key, net: v, lines: contractLines("6310", v, mec, { seg6: S(key) }) });
      });
      return out;
    };
    const subInvoice = (key: string, at: Date, net: number, lines: Line[], what: string) => {
      const vat = vatOf(book, net);
      const ref = `PI-${String(++subNo).padStart(6, "0")}`;
      const name = must(SUBCONTRACTORS.find((s) => s.key === key), key).name;
      post(book, at, fin, `Purchase invoice ${ref} from ${name}: ${what}`, "PUR", [...lines, { seg2: "2420", debit: vat }, { seg2: "3110", credit: net + vat, seg6: S(key) }]);
      subInvoices.push({ book, key, ref, gross: net + vat, at });
    };

    // ---------------------------------------------------------- opening balances
    const firstPayroll = monthPayroll();
    owedTax.set(book.key, { tax: firstPayroll.tax, pension: firstPayroll.pension });
    const opening: Line[] = [{ seg2: m.bank, debit: m.openingBank }, { seg2: "1120", debit: m.plant }, { seg2: "1130", debit: m.it }];
    // Customers' unpaid fees from the months before: paid in the first months of the history, on account.
    for (const k of contracts.filter((x) => x.book === book)) {
      for (let back = 3; back >= 1; back--) {
        const issued = onOrAfter(addMonths(firstMonth, -back));
        const paid = receiptDay(k, issued);
        if (paid < firstMonth) continue;
        const gross = k.c.fee * 100 + vatOf(book, k.c.fee * 100);
        opening.push({ seg2: "2210", debit: gross, seg6: C(k), seg7: K(k) });
        const at = londonInstant(paid, 10 * 60 + rng.int(0, 300));
        if (at < now) post(book, at, fin, `Payment received: ${k.c.name}, ${monthName(addMonths(firstMonth, -back))} fee (opening balance)`, "REC", [{ seg2: m.bank, debit: gross }, { seg2: "2210", credit: gross, seg6: C(k), seg7: K(k) }]);
      }
    }
    // Subcontractors' invoices for the month before, paid at the first month's payment run.
    const payRun = (month: Day) => londonInstant(onOrBefore(month + 27), 11 * 60);
    for (const s of subcontractMonth(addMonths(firstMonth, -1))) {
      const gross = s.net + vatOf(book, s.net);
      opening.push({ seg2: "3110", credit: gross, seg6: S(s.key) });
      const at = payRun(firstMonth);
      if (at < now) post(book, at, fin, `${must(SUBCONTRACTORS.find((x) => x.key === s.key), s.key).name} paid: ${monthName(addMonths(firstMonth, -1))} invoices (opening balance)`, "PAY", [{ seg2: "3110", debit: gross, seg6: S(s.key) }, { seg2: m.bank, credit: gross }]);
    }
    opening.push({ seg2: "3320", credit: firstPayroll.tax }, { seg2: "3420", credit: firstPayroll.pension });
    // VAT for the part of the open VAT period before the history: estimated from the first month's sales and purchases.
    const estimateVat = () => {
      const sales = contracts.filter((k) => k.book === book).reduce((s, k) => s + vatOf(book, k.c.fee * 100), 0);
      const buys = vatOf(book, contracts.filter((k) => k.book === book && k.sub).reduce((s, k) => s + Math.round(k.c.fee * 100 * k.costRatio), 0)
        + Math.round(mecContracts(book).reduce((s, k) => s + k.c.fee * 100, 0) * m.specialistShare));
      return sales - buys;
    };
    const vatEnd = (month: Day) => { let x = month; while (!(m.vatEnds as readonly number[]).includes(monthNo(x))) x = addMonths(x, 1); return x; };
    const preWindow = new Map<Day, number>(); // VAT period end -> estimated VAT owed for its months before the history
    for (let back = 1; back <= 6; back++) {
      const mo = addMonths(firstMonth, -back), end = vatEnd(mo);
      const payDay = onOrBefore(addMonths(end, m.vatPayMonths) + m.vatPayDay - 1);
      if (payDay >= firstMonth) preWindow.set(end, (preWindow.get(end) ?? 0) + estimateVat());
    }
    const preVat = [...preWindow.values()].reduce((s, v) => s + v, 0);
    opening.push({ seg2: "3310", credit: preVat }, { seg2: "4100", credit: m.shareCapital });
    const dr = opening.reduce((s, l) => s + (l.debit ?? 0), 0), cr = opening.reduce((s, l) => s + (l.credit ?? 0), 0);
    opening.push(dr >= cr ? { seg2: "4200", credit: dr - cr } : { seg2: "4200", debit: cr - dr });
    post(book, openingAt, fin, `Opening balances at ${isoFromDay(firstMonth)}, brought forward`, "JNL", opening);

    // ---------------------------------------------------------- each month
    for (const month of months) {
      const label = monthName(month);
      // Payroll on the 25th (or the working day before); PAYE and pensions for the month before on the 22nd.
      const taxAt = londonInstant(onOrBefore(month + m.taxDay - 1), 10 * 60);
      const owed = must(owedTax.get(book.key), "owed");
      if (taxAt < now) {
        post(book, taxAt, fin, `${book.key === "UK" ? "PAYE and NI" : "PAYE, USC and PRSI"} paid for ${monthName(addMonths(month, -1))}`, "JNL", [{ seg2: "3320", debit: owed.tax }, { seg2: m.bank, credit: owed.tax }]);
        post(book, addMinutes(taxAt, 20), fin, `Pension contributions paid for ${monthName(addMonths(month, -1))}`, "JNL", [{ seg2: "3420", debit: owed.pension }, { seg2: m.bank, credit: owed.pension }]);
      }
      const payAt = londonInstant(onOrBefore(month + m.payDay - 1), 14 * 60);
      const p = month === firstMonth ? firstPayroll : monthPayroll();
      if (payAt < now) {
        post(book, payAt, fin, `Payroll for ${label}`, "JNL", [
          ...contractLines("6110", p.eng.cost, mecContracts(book)),
          ...p.office.map((o) => ({ seg2: "7110", debit: o.p.cost, seg3: o.d.costCentre, seg4: o.d.location ?? HEAD_OFFICE })),
          { seg2: "3410", credit: p.net }, { seg2: "3320", credit: p.tax }, { seg2: "3420", credit: p.pension },
        ]);
        post(book, addMinutes(payAt, 30), fin, `Net pay for ${label} (BACS)`, "JNL", [{ seg2: "3410", debit: p.net }, { seg2: m.bank, credit: p.net }]);
        owedTax.set(book.key, { tax: p.tax, pension: p.pension });
      }

      // Direct debits on the first working day: van leases, rent and rates, software, audit and legal.
      const ddAt = londonInstant(onOrAfter(month), 7 * 60 + 30);
      if (ddAt < now) {
        const vans = vansByDepot(book);
        const lease = [...vans].map(([depot, n]): Line => ({ seg2: "6420", debit: n * m.vanLease, seg3: "2400", seg4: depot }));
        const leaseNet = lease.reduce((s, l) => s + (l.debit ?? 0), 0);
        post(book, ddAt, fin, `Van leases for ${label} (${[...vans.values()].reduce((s, n) => s + n, 0)} vans, direct debit)`, "PAY", [...lease, { seg2: "2420", debit: vatOf(book, leaseNet) }, { seg2: m.bank, credit: leaseNet + vatOf(book, leaseNet) }]);
        const rent: Line[] = [...vans.keys()].map((depot) => ({ seg2: "7210", debit: m.rentDepot, seg3: costCentreFor(depot), seg4: depot }));
        if (m.rentHeadOffice) rent.push({ seg2: "7210", debit: m.rentHeadOffice, seg3: "2100", seg4: HEAD_OFFICE });
        const rentNet = rent.reduce((s, l) => s + (l.debit ?? 0), 0);
        post(book, addMinutes(ddAt, 5), fin, `Rent and rates for ${label} (direct debit)`, "PAY", [...rent, { seg2: "2420", debit: vatOf(book, rentNet) }, { seg2: m.bank, credit: rentNet + vatOf(book, rentNet) }]);
        post(book, addMinutes(ddAt, 10), fin, `Software and licences for ${label} (direct debit)`, "PAY", [{ seg2: "7310", debit: m.software, seg3: "2300", seg4: book.key === "UK" ? HEAD_OFFICE : "DU01" }, { seg2: "2420", debit: vatOf(book, m.software) }, { seg2: m.bank, credit: m.software + vatOf(book, m.software) }]);
        post(book, addMinutes(ddAt, 15), fin, `Audit and legal fees for ${label} (direct debit)`, "PAY", [{ seg2: "7410", debit: m.auditLegal, seg3: "2100", seg4: book.key === "UK" ? HEAD_OFFICE : "DU01" }, { seg2: "2420", debit: vatOf(book, m.auditLegal) }, { seg2: m.bank, credit: m.auditLegal + vatOf(book, m.auditLegal) }]);
      }

      // Subcontractors invoice at the end of the month and are paid at the next month's payment run (the 28th).
      const invAt = londonInstant(onOrBefore(addMonths(month, 1) - 1), 16 * 60);
      if (invAt < now) for (const s of subcontractMonth(month)) subInvoice(s.key, invAt, s.net, s.lines, label);
    }
    for (const inv of subInvoices.filter((x) => x.book === book)) {
      const at = payRun(addMonths(monthStart(dayOf(inv.at)), 1));
      if (at < now) post(book, at, fin, `${must(SUBCONTRACTORS.find((x) => x.key === inv.key), inv.key).name} paid: invoice ${inv.ref}`, "PAY", [{ seg2: "3110", debit: inv.gross, seg6: S(inv.key) }, { seg2: m.bank, credit: inv.gross }]);
    }

    // ---------------------------------------------------------- fuel before Data IO: one statement a month, like the imported ones
    const statements = new Map<string, Row[]>();
    for (const r of t.ledger_entries) if (r.entity_id === book.entity && r.journal_type === "FUE") statements.set(String(r.entry_group), [...(statements.get(String(r.entry_group)) ?? []), r]);
    const groups = [...statements.values()];
    if (groups.length) {
      const fuelMonths = new Set(groups.map((g) => isoFromDay(dayOf(g[0]!.posted_at as Date)).slice(0, 7)));
      const share = new Map<string, number>();
      let net = 0, vat = 0;
      for (const g of groups) for (const r of g) {
        if (r.seg2 === "6410") { share.set(String(r.seg4), (share.get(String(r.seg4)) ?? 0) + pence(r.debit)); net += pence(r.debit); }
        if (r.seg2 === "2420") vat += pence(r.debit);
      }
      const creditor = String(must(groups[0]!.find((r) => r.seg2 === "3110"), "fuel creditor").seg6);
      const provider = /\(([^,]+),/.exec(String(groups[0]![0]!.reason))?.[1] ?? "fuel card provider";
      for (const month of months) {
        if (fuelMonths.has(isoFromDay(month).slice(0, 7))) continue;
        const at = londonInstant(onOrAfter(month + 2), 9 * 60);
        if (at >= now) continue;
        const total = Math.round((net / groups.length) * rng.float(0.95, 1.05)), tax = Math.round((total * vat) / net);
        const lines: Line[] = split(total, share).map(([depot, v]) => ({ seg2: "6410", debit: v, seg3: "2400", seg4: depot }));
        const what = monthName(addMonths(month, -1));
        post(book, at, fin, `Fuel card statement for ${what} (${provider}, monthly total from before Data IO)`, "FUE", [...lines, { seg2: "2420", debit: tax }, { seg2: "3110", credit: total + tax, seg6: creditor }]);
        const paid = londonInstant(onOrAfter(dayOf(at) + 17), 11 * 60);
        if (paid < now) post(book, paid, fin, `${provider} paid: statement for ${what}`, "PAY", [{ seg2: "3110", debit: total + tax, seg6: creditor }, { seg2: m.bank, credit: total + tax }]);
      }
    }

    // ---------------------------------------------------------- VAT returns: each period's output less input, paid after it ends
    const all = [...t.ledger_entries, ...rows].filter((r) => r.entity_id === book.entity && !String(r.reason).startsWith("Opening balances"));
    for (let end = Math.min(vatEnd(firstMonth), ...preWindow.keys()); ; end = vatEnd(addMonths(end, 1))) {
      const payAt = londonInstant(onOrBefore(addMonths(end, m.vatPayMonths) + m.vatPayDay - 1), 12 * 60);
      if (payAt >= now) break;
      const from = Math.max(firstMonth, addMonths(end, -(12 / m.vatEnds.length) + 1)), to = addMonths(end, 1);
      let output = 0, input = 0;
      for (const r of all) {
        const d = dayOf(r.posted_at as Date);
        if (d < from || d >= to) continue;
        if (r.seg2 === "3310") output += pence(r.credit) - pence(r.debit);
        if (r.seg2 === "2420") input += pence(r.debit) - pence(r.credit);
      }
      const owed = output + (preWindow.get(end) ?? 0) - input;
      post(book, payAt, fin, `VAT return for the period to ${monthName(end)} paid to ${book.key === "UK" ? "HMRC" : "the Revenue"}`, "JNL",
        owed >= 0 ? [{ seg2: "3310", debit: output + (preWindow.get(end) ?? 0) }, { seg2: "2420", credit: input }, { seg2: m.bank, credit: owed }]
          : [{ seg2: "3310", debit: output + (preWindow.get(end) ?? 0) }, { seg2: m.bank, debit: -owed }, { seg2: "2420", credit: input }]);
    }
  }

  // ------------------------------------------------------------ into the tables, in time (hash-chain) order
  const byTime = (field: string) => (a: Row, b: Row) => (a[field] as Date).getTime() - (b[field] as Date).getTime();
  t.ledger_entries = [...t.ledger_entries, ...rows].sort(byTime("posted_at"));
  t.registry_events = [...t.registry_events, ...registryEvents].sort(byTime("occurred_at"));

  // The bank never goes overdrawn: check it here, so a change to the model fails the seed rather than the demo.
  for (const book of Object.values(books)) {
    let balance = 0, low = Infinity, when = "";
    for (const r of t.ledger_entries) {
      if (r.entity_id !== book.entity || r.seg2 !== book.m.bank) continue;
      balance += pence(r.debit) - pence(r.credit);
      if (balance < low) { low = balance; when = isoFromDay(dayOf(r.posted_at as Date)); }
    }
    if (low < 0) throw new Error(`The ${book.key} bank goes overdrawn (${(low / 100).toFixed(2)} on ${when}): raise its opening balance in books.ts`);
  }
}
