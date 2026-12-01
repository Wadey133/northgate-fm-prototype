// Data IO finance files (Prompt 19c): purchase invoices and journals, one row per line, one company per file. A document
// stands or falls whole: if one of its rows fails, all its rows fail, so they are excluded together. Loading numbers each
// document (NGP- or JNL-, no gaps) and posts it, on the day it is loaded, through ledger/post.ts in the loader's name; the
// database checks each document against its lines and its posting. The document's own date is kept as a record.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { ACCOUNT, post, supplierCode, type Line } from "../ledger/post.js";
import type { Applied } from "./master.js";
import { toCsv, type ImportType, type StagedRow } from "./types.js";

export type FinanceCode = "purchase_invoices" | "journals";
type Raw = Record<string, string>;
export interface LoadContext { id: string; device: string; batchId: string; entityId: string }
export interface LoadRow { row_no: number; raw: Raw; mapped: Record<string, any> } // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Loaded { rows: Map<number, Applied>; totals: Record<string, number> }

const cents = (v: string | undefined) => (v !== undefined && /^\d{1,9}(\.\d{1,2})?$/.test(v.trim()) ? Math.round(Number(v) * 100) : null);
const money = (c: number) => (c / 100).toFixed(2);
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s;
const londonToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());

const SEGMENTS = ["Cost centre", "Location", "Service line", "Sub-analysis", "Contract or job"] as const;
/** Other processes post these: an invoice for them here would count the cost twice. */
const POSTED_ELSEWHERE: Record<string, string> = {
  "2110": "van stock", "2130": "van stock", "6210": "parts used on jobs", "6230": "stock counts", "6410": "the fuel card files", "6430": "fleet repairs",
};
const BANK = ["2510", "2520", "2530"], VAT = ["2420", "3310"], INTERCOMPANY = ["2440", "3510", "5320"];
const SALES = ["5110", "5120", "5130", "5210", "5220"]; // sales only come from invoices whose lines cite a job event or stock movement
const VAT_RATES: Record<string, number[]> = { GB: [0, 5, 20], IE: [0, 9, 13.5, 23] };

interface Company { id: string; code: string; seg1: string; currency: string; country: string }
interface Account { code: string; type: string | null; control: string | null; supplierOnly: boolean }

async function companies(db: pg.Pool | pg.PoolClient): Promise<Map<string, Company>> {
  const r = await db.query("SELECT e.id, e.code, e.currency, e.country_code, v.code AS seg1 FROM fm.legal_entities e JOIN fm.seg1_values v ON v.entity_id = e.id");
  return new Map(r.rows.map((x) => [x.code as string, { id: x.id, code: x.code, seg1: x.seg1, currency: x.currency, country: x.country_code } as Company]));
}
async function accounts(db: pg.Pool | pg.PoolClient): Promise<Map<string, Account>> {
  const r = await db.query(
    `SELECT v.code, v.account_type, v.control, EXISTS (SELECT 1 FROM fm.account_rules a WHERE a.account_code = v.code AND a.slot = 6 AND a.limit_type = 'S' AND a.rule = 'required') AS s
       FROM fm.seg2_values v WHERE v.posting`);
  return new Map(r.rows.map((x) => [x.code as string, { code: x.code, type: x.account_type, control: x.control, supplierOnly: x.s } as Account]));
}

/** The one company a file is for: its Company column, the same on every row. */
async function fileCompany(db: pg.Pool | pg.PoolClient, rows: Raw[]): Promise<string> {
  const codes = [...new Set(rows.map((r) => r.Company ?? ""))];
  if (codes.length !== 1) throw new JourneyError("One company per file: every row needs the same Company", 422);
  const c = (await companies(db)).get(codes[0]!);
  if (!c) throw new JourneyError(`Company "${codes[0]}" not recognised (NGFM-UK or NGFM-IE)`, 422);
  return c.id;
}

/** Every problem the account rules find with each line's code. Asked of the database in one go. */
async function segmentProblems(db: pg.Pool | pg.PoolClient, codes: (string | null)[][]): Promise<(string | null)[]> {
  if (!codes.length) return [];
  const r = await db.query(
    "SELECT fm.segment_problem(ARRAY[x ->> 0, x ->> 1, x ->> 2, x ->> 3, x ->> 4, x ->> 5, x ->> 6, x ->> 7]) AS p FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS t(x, n) ORDER BY n", [JSON.stringify(codes)]);
  return r.rows.map((x) => x.p as string | null);
}

interface Draft { raw: Raw; doc: string; errors: string[]; mapped: Record<string, unknown>; code: (string | null)[] }
const segs = (raw: Raw) => SEGMENTS.map((h) => raw[h] || null);

/** Turn drafts into staged rows: a document with a failed row fails whole. */
async function settle(db: pg.Pool | pg.PoolClient, drafts: Draft[], noun: string): Promise<StagedRow[]> {
  const problems = await segmentProblems(db, drafts.map((d) => d.code));
  drafts.forEach((d, i) => { if (problems[i] && !d.errors.length) d.errors.push(problems[i]!); });
  const bad = new Set(drafts.filter((d) => d.errors.length).map((d) => d.doc));
  return drafts.map((d, i) => {
    const failed = bad.has(d.doc);
    return {
      rowNo: i + 1, raw: d.raw, outcome: failed ? "error" : "ok", mapped: failed ? null : d.mapped,
      messages: d.errors.length ? d.errors : failed ? [`Another row of this ${noun} failed, so the whole ${noun} is left out`] : [],
    };
  });
}
const group = <T,>(list: T[], key: (x: T) => string) => {
  const out = new Map<string, T[]>();
  for (const x of list) out.set(key(x), [...(out.get(key(x)) ?? []), x]);
  return out;
};
async function nextNumber(c: pg.PoolClient, table: FinanceCode, prefix: string): Promise<(() => string)> {
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`fm.${table}.number`]);
  let n = (await c.query(`SELECT coalesce(max(substr(number, 5)::int), 0) AS n FROM fm.${table}`)).rows[0].n as number;
  return () => `${prefix}-${String(++n).padStart(6, "0")}`;
}

// ------------------------------------------------------------------ purchase invoices
const PURCHASE_HEADERS = ["Company", "Supplier number", "Invoice number", "Invoice date", "Due date", "Description", "Account", ...SEGMENTS, "Net", "VAT rate", "VAT", "Total"];
const purchaseInvoices = (): ImportType => ({
  code: "purchase_invoices", label: "Purchase invoices", subject: "transaction", entityCode: null, provider: null, headers: PURCHASE_HEADERS,
  stageNeeds: "purchase_invoice.enter", documents: "invoice",
  description: "Suppliers' invoices, one row per line, one company per file (NGFM-UK or NGFM-IE), in that company's currency. The supplier is found by company number. Dates yyyy-mm-dd; VAT rate as a percentage.",
  entityOf: fileCompany,
  async stage(db, rows) {
    const [cos, accs] = await Promise.all([companies(db), accounts(db)]);
    const numbers = [...new Set(rows.map((r) => r["Supplier number"] ?? ""))];
    const suppliers = new Map((await db.query(
      `SELECT o.company_number, o.id, o.name, fm.supplier_code(o.id) AS code, EXISTS (SELECT 1 FROM fm.organisation_roles r WHERE r.organisation_id = o.id AND r.role = 'supplier') AS supplier
         FROM fm.registry_organisations o WHERE o.company_number = ANY($1::text[])`, [numbers])).rows.map((x) => [x.company_number as string, x]));
    const held = new Set((await db.query(
      "SELECT organisation_id || '|' || lower(supplier_ref) AS k FROM fm.purchase_invoices p WHERE lower(supplier_ref) = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM fm.document_reversals r WHERE r.purchase_invoice_id = p.id)", [rows.map((r) => (r["Invoice number"] ?? "").toLowerCase())])).rows.map((x) => x.k as string));
    const today = londonToday();
    const drafts = rows.map((raw): Draft => {
      const errors: string[] = [];
      const missing = ["Supplier number", "Invoice number", "Invoice date", "Due date", "Description", "Account", "Net", "VAT rate", "VAT", "Total"].filter((h) => !raw[h]);
      if (missing.length) errors.push(`Missing ${missing.join(", ")}`);
      const co = cos.get(raw.Company ?? "");
      const ref = raw["Invoice number"] ?? "";
      const sup = suppliers.get(raw["Supplier number"] ?? "");
      if (raw["Supplier number"] && !sup) errors.push(`Supplier ${raw["Supplier number"]} is not in the registry: add it there first`);
      else if (sup && !sup.supplier) errors.push(`${sup.name} is not a supplier in the registry`);
      if (ref.length > 40) errors.push("An invoice number is up to 40 characters");
      if (sup && held.has(`${sup.id}|${ref.toLowerCase()}`)) errors.push(`${sup.name} invoice ${ref} is already entered`);
      const on = raw["Invoice date"] ?? "", due = raw["Due date"] ?? "";
      for (const [h, v] of [["Invoice date", on], ["Due date", due]] as const) if (v && !isDate(v)) errors.push(`${h} "${v}" not understood (expected yyyy-mm-dd)`);
      if (isDate(on) && on > today) errors.push("Invoice date is in the future");
      if (isDate(on) && isDate(due) && due < on) errors.push("Due date is before the invoice date");
      if (raw.Description && raw.Description.trim().length < 3) errors.push("Say what the line is for");
      const acc = accs.get(raw.Account ?? "");
      if (acc && POSTED_ELSEWHERE[acc.code]) errors.push(`Account ${acc.code} is posted by ${POSTED_ELSEWHERE[acc.code]}: an invoice would count it twice`);
      else if (acc && (acc.control || BANK.includes(acc.code) || VAT.includes(acc.code) || INTERCOMPANY.includes(acc.code) || (acc.type !== "expense" && acc.type !== "asset"))) errors.push(`Account ${acc.code} can't take a purchase invoice line`);
      const net = cents(raw.Net), vat = cents(raw.VAT), total = cents(raw.Total);
      for (const [h, v] of [["Net", net], ["VAT", vat], ["Total", total]] as const) if (raw[h] && v === null) errors.push(`${h} is not an amount`);
      if (net === 0) errors.push("Net must be more than 0");
      const rate = /^\d{1,2}(\.\d)?$/.test(raw["VAT rate"] ?? "") ? Number(raw["VAT rate"]) : null;
      if (co && raw["VAT rate"] && (rate === null || !VAT_RATES[co.country]?.includes(rate))) errors.push(`VAT rate ${raw["VAT rate"]}% is not used in this company's country (${VAT_RATES[co.country]?.join(", ")})`);
      else if (rate !== null && net !== null && vat !== null && Math.abs(Math.round((net * rate) / 100) - vat) > 1) errors.push(`VAT ${money(vat)} is not ${rate}% of ${money(net)}`);
      if (net !== null && vat !== null && total !== null && net + vat !== total) errors.push(`Net ${money(net)} + VAT ${money(vat)} does not equal the total ${money(total)}`);
      const s = segs(raw);
      const sub = s[3] ?? (acc?.supplierOnly ? ((sup?.code as string | undefined) ?? null) : null); // the supplier's own code, where the account asks for one
      return {
        raw, errors, doc: `${raw["Supplier number"] ?? ""}|${ref.toLowerCase()}`,
        code: [co?.seg1 ?? null, raw.Account || null, s[0]!, s[1]!, s[2]!, sub, s[4]!, null],
        mapped: {
          doc: `${raw["Supplier number"]}|${ref.toLowerCase()}`, label: `${sup?.name ?? ""} ${ref}`, effect: "posted", record_type: "purchase_invoice", organisation_id: sup?.id ?? null, supplier_ref: ref, invoice_date: on, due_date: due, currency: co?.currency ?? null,
          description: raw.Description ?? "", account: raw.Account, seg3: s[0], seg4: s[1], seg5: s[2], seg6: s[3], seg7: s[4], supplier_sub: acc?.supplierOnly ?? false,
          net: net === null ? null : money(net), vat_rate: rate, vat: vat === null ? null : money(vat), gross: total === null ? null : money(total),
        },
      };
    });
    for (const list of group(drafts, (d) => d.doc).values()) {
      if (new Set(list.map((d) => `${d.raw["Invoice date"]}|${d.raw["Due date"]}`)).size > 1) list.forEach((d) => d.errors.push("The rows of this invoice have different dates"));
    }
    return settle(db, drafts, "invoice");
  },
  async load(c, ctx, rows): Promise<Loaded> {
    const next = await nextNumber(c, "purchase_invoices", "NGP");
    const out: Loaded = { rows: new Map(), totals: { invoices: 0, net: 0, vat: 0, gross: 0 } };
    for (const list of group(rows, (r) => String(r.mapped.doc)).values()) {
      const m = list[0]!.mapped, id = randomUUID(), number = next();
      const supplier = await supplierCode(c, { organisationId: m.organisation_id as string });
      if (!supplier) throw new JourneyError("The supplier has no supplier code", 409);
      const sum = (k: "net" | "vat" | "gross") => list.reduce((t, r) => t + Math.round(Number(r.mapped[k]) * 100), 0);
      const net = sum("net"), vat = sum("vat"), gross = sum("gross");
      const sub = (x: Record<string, unknown>) => (x.seg6 as string | null) ?? (x.supplier_sub ? supplier : null);
      const lines: Line[] = list.map((r) => ({ account: r.mapped.account, debit: r.mapped.net, costCentre: r.mapped.seg3, location: r.mapped.seg4, serviceLine: r.mapped.seg5, subAnalysis: sub(r.mapped), contractOrJob: r.mapped.seg7 }));
      const entryGroup = await post(c, {
        type: "PUR", reason: `Purchase invoice ${number}: ${String(m.label)}`, userId: ctx.id, deviceId: ctx.device, entityId: ctx.entityId,
        lines: [...lines, { account: ACCOUNT.vatInput, debit: money(vat) }, { account: ACCOUNT.creditors, credit: money(gross), subAnalysis: supplier }],
      });
      await c.query(
        `INSERT INTO fm.purchase_invoices (id, number, entity_id, organisation_id, supplier_code, supplier_ref, invoice_date, due_date, currency, net, vat, gross, entry_group, batch_id, created_by, created_device)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [id, number, ctx.entityId, m.organisation_id, supplier, m.supplier_ref, m.invoice_date, m.due_date, m.currency, money(net), money(vat), money(gross), entryGroup, ctx.batchId, ctx.id, ctx.device]);
      for (const [i, r] of list.entries()) {
        const x = r.mapped;
        await c.query(
          "INSERT INTO fm.purchase_invoice_lines (invoice_id, line_no, description, seg2, seg3, seg4, seg5, seg6, seg7, net, vat_rate, vat) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)",
          [id, i + 1, x.description, x.account, x.seg3, x.seg4, x.seg5, sub(x), x.seg7, x.net, Number(x.vat_rate) / 100, x.vat]);
        out.rows.set(r.row_no, { effect: "posted", recordType: "purchase_invoice", recordKey: number, label: String(x.label) });
      }
      out.totals.invoices! += 1; out.totals.net! += net / 100; out.totals.vat! += vat / 100; out.totals.gross! += gross / 100;
    }
    for (const k of ["net", "vat", "gross"]) out.totals[k] = Math.round(out.totals[k]! * 100) / 100;
    return out;
  },
  async sample(db) {
    const tail = String(Date.now() % 1_000_000).padStart(6, "0");
    const on = londonToday();
    const due = new Date(Date.parse(`${on}T12:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
    const sup = (await db.query(
      `SELECT o.company_number AS n, o.name FROM fm.registry_organisations o JOIN fm.organisation_roles r ON r.organisation_id = o.id AND r.role = 'supplier'
        WHERE o.company_number ~ '^[0-9]{8}$' AND o.name NOT LIKE '%Mobile Tyres%' AND o.name NOT LIKE '%Van Mechanics%' AND o.name NOT LIKE '%Commercial Garage%' AND o.name NOT LIKE '%Fuel%' ORDER BY o.name LIMIT 3`)).rows.map((r) => r.n as string);
    const job = (await db.query("SELECT v.code FROM fm.seg7_values v JOIN fm.jobs j ON j.id = v.job_id JOIN fm.sites s ON s.id = j.site_id JOIN fm.customers k ON k.id = s.customer_id JOIN fm.legal_entities e ON e.id = k.entity_id WHERE e.code = 'NGFM-UK' AND v.posting ORDER BY v.code DESC LIMIT 1")).rows[0]?.code as string;
    const row = (s: string, ref: string, what: string, acc: string, seg: string[], net: number, rate: number, over: { vat?: string; total?: string } = {}) => {
      const vat = Math.round(net * rate) / 100;
      return ["NGFM-UK", s, `${ref}-${tail}`, on, due, what, acc, ...[...seg, "", "", "", "", ""].slice(0, 5), net.toFixed(2), String(rate), over.vat ?? vat.toFixed(2), over.total ?? (net + vat).toFixed(2)];
    };
    return toCsv(PURCHASE_HEADERS, [
      row(sup[0]!, "A", "Storage unit rent", "7210", ["2400", "LE01"], 640, 20),
      row(sup[0]!, "A", "Storage unit insurance", "7210", ["2400", "LE01"], 85, 0),
      row(sup[1]!, "B", "Specialist lift out of a chiller", "6310", ["1110", "LE01", "MEC", "", job], 1150, 20),
      row(sup[2]!, "C", "Office repairs", "7210", ["2100"], 320, 20, { vat: "32.00", total: "352.00" }), // VAT isn't 20%
      row(sup[2]!, "C", "Office repairs, materials", "7210", ["2100"], 90, 20), // fails with the row above
      row(sup[0]!, "D", "Diesel", "6410", ["2400", "LE01"], 70, 20), // posted by the fuel card files
      row("99999999", "E", "Consultancy", "7410", ["2100"], 500, 20), // unknown supplier
      row(sup[1]!, "F", "Software", "7310", [], 200, 20), // account needs a cost centre
    ]);
  },
});

// ------------------------------------------------------------------ journals
const JOURNAL_HEADERS = ["Company", "Journal", "Date", "Reason", "Account", ...SEGMENTS, "Debit", "Credit"];
const journals = (): ImportType => ({
  code: "journals", label: "Journals", subject: "transaction", entityCode: null, provider: null, headers: JOURNAL_HEADERS,
  stageNeeds: "journal.post", documents: "journal",
  description: "Manual journals, one row per line, one company per file (NGFM-UK or NGFM-IE), in that company's currency. Each journal balances and gives a reason. Posted on the day it is loaded; its date is kept as a record.",
  entityOf: fileCompany,
  async stage(db, rows) {
    const [cos, accs] = await Promise.all([companies(db), accounts(db)]);
    const held = new Set((await db.query("SELECT e.code || '|' || lower(j.reference) AS k FROM fm.journals j JOIN fm.legal_entities e ON e.id = j.entity_id WHERE lower(j.reference) = ANY($1::text[]) AND NOT EXISTS (SELECT 1 FROM fm.document_reversals r WHERE r.journal_id = j.id)", [rows.map((r) => (r.Journal ?? "").toLowerCase())])).rows.map((x) => x.k as string));
    const today = londonToday();
    const drafts = rows.map((raw): Draft & { debit: number; credit: number } => {
      const errors: string[] = [];
      const missing = ["Journal", "Date", "Reason", "Account"].filter((h) => !raw[h]);
      if (missing.length) errors.push(`Missing ${missing.join(", ")}`);
      const co = cos.get(raw.Company ?? "");
      const ref = raw.Journal ?? "";
      if (ref.length > 40) errors.push("A journal reference is up to 40 characters");
      if (held.has(`${raw.Company}|${ref.toLowerCase()}`)) errors.push(`Journal ${ref} is already entered`);
      if (raw.Date && !isDate(raw.Date)) errors.push(`Date "${raw.Date}" not understood (expected yyyy-mm-dd)`);
      else if (raw.Date && raw.Date > today) errors.push("Date is in the future");
      if (raw.Reason && raw.Reason.trim().length < 10) errors.push("Give a reason (at least a few words)");
      const acc = accs.get(raw.Account ?? "");
      if (acc?.control) errors.push(`Account ${acc.code} is a control account: debtors and creditors only come from invoices and payments`);
      else if (acc && BANK.includes(acc.code)) errors.push(`Account ${acc.code} is a bank or cash account: it can't take a journal`);
      else if (acc && VAT.includes(acc.code)) errors.push(`Account ${acc.code} is VAT: it can't take a journal`);
      else if (acc && INTERCOMPANY.includes(acc.code)) errors.push(`Account ${acc.code} is intercompany: both companies' books would be needed`);
      else if (acc && SALES.includes(acc.code)) errors.push(`Account ${acc.code} is sales: it only comes from invoices backed by jobs`);
      else if (acc && (acc.code === "2110" || acc.code === "2130")) errors.push(`Account ${acc.code} is stock: it follows the stock movements`);
      const debit = raw.Debit ? cents(raw.Debit) : 0, credit = raw.Credit ? cents(raw.Credit) : 0;
      if (debit === null) errors.push("Debit is not an amount");
      if (credit === null) errors.push("Credit is not an amount");
      if (debit !== null && credit !== null && (debit > 0) === (credit > 0)) errors.push("Each line is either a debit or a credit");
      const s = segs(raw);
      return {
        raw, errors, doc: ref.toLowerCase(), debit: debit ?? 0, credit: credit ?? 0,
        code: [co?.seg1 ?? null, raw.Account || null, ...s, null],
        mapped: { doc: ref.toLowerCase(), label: `${ref}: ${raw.Reason ?? ""}`, effect: "posted", record_type: "journal", reference: ref, journal_date: raw.Date ?? "", reason: raw.Reason ?? "", currency: co?.currency ?? null,
          account: raw.Account, seg3: s[0], seg4: s[1], seg5: s[2], seg6: s[3], seg7: s[4], debit: money(debit ?? 0), credit: money(credit ?? 0) },
      };
    });
    for (const list of group(drafts, (d) => d.doc).values()) {
      const dr = list.reduce((t, d) => t + d.debit, 0), cr = list.reduce((t, d) => t + d.credit, 0);
      const say = (m: string) => list.forEach((d) => d.errors.push(m));
      if (new Set(list.map((d) => `${d.raw.Date}|${d.raw.Reason}`)).size > 1) say("The rows of this journal have different dates or reasons");
      if (dr !== cr) say(`This journal does not balance: debits ${money(dr)}, credits ${money(cr)}`);
    }
    return settle(db, drafts, "journal");
  },
  async load(c, ctx, rows): Promise<Loaded> {
    const next = await nextNumber(c, "journals", "JNL");
    const out: Loaded = { rows: new Map(), totals: { journals: 0, total: 0 } };
    for (const list of group(rows, (r) => String(r.mapped.doc)).values()) {
      const m = list[0]!.mapped, number = next();
      const total = list.reduce((t, r) => t + Math.round(Number(r.mapped.debit) * 100), 0);
      const entryGroup = await post(c, {
        type: "JNL", reason: `Journal ${number}: ${String(m.reason)}`, userId: ctx.id, deviceId: ctx.device, entityId: ctx.entityId,
        lines: list.map((r) => ({ account: r.mapped.account, debit: r.mapped.debit, credit: r.mapped.credit, costCentre: r.mapped.seg3, location: r.mapped.seg4, serviceLine: r.mapped.seg5, subAnalysis: r.mapped.seg6, contractOrJob: r.mapped.seg7 })),
      });
      await c.query(
        `INSERT INTO fm.journals (number, entity_id, reference, journal_date, reason, currency, total, entry_group, batch_id, created_by, created_device) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [number, ctx.entityId, m.reference, m.journal_date, m.reason, m.currency, money(total), entryGroup, ctx.batchId, ctx.id, ctx.device]);
      for (const r of list) out.rows.set(r.row_no, { effect: "posted", recordType: "journal", recordKey: number, label: String(m.label) });
      out.totals.journals! += 1; out.totals.total! += total / 100;
    }
    out.totals.total = Math.round(out.totals.total! * 100) / 100;
    return out;
  },
  async sample() {
    const tail = String(Date.now() % 1_000_000).padStart(6, "0"), on = londonToday();
    const row = (j: string, reason: string, acc: string, seg: string[], debit: string, credit: string) => ["NGFM-UK", `${j}-${tail}`, on, reason, acc, ...[...seg, "", "", "", "", ""].slice(0, 5), debit, credit];
    return toCsv(JOURNAL_HEADERS, [
      row("ACC", "Accrue the audit fee for the year", "7410", ["2100"], "1800.00", ""),
      row("ACC", "Accrue the audit fee for the year", "3210", [], "", "1800.00"),
      row("DEP", "Monthly depreciation on plant and tools", "7510", ["2100"], "412.50", ""),
      row("DEP", "Monthly depreciation on plant and tools", "1190", [], "", "412.50"),
      row("BAD", "Software prepayment, does not balance", "2410", [], "300.00", ""), // doesn't balance
      row("BAD", "Software prepayment, does not balance", "7310", ["2300"], "", "250.00"),
      row("BNK", "Bank charge posted by hand", "6450", ["2100"], "25.00", ""), // bank can't take a journal
      row("BNK", "Bank charge posted by hand", "2510", [], "", "25.00"),
    ]);
  },
});

export function financeTypes(): ImportType[] {
  return [purchaseInvoices(), journals()];
}

// ------------------------------------------------------------------ the record pages
export async function financeRecord(db: pg.Pool, kind: FinanceCode, number: string) {
  const invoice = kind === "purchase_invoices";
  const r = (await db.query(
    `SELECT d.*, ${invoice ? "o.name AS supplier_name, o.company_number, d.invoice_date::text AS on_date, d.due_date::text AS due" : "d.journal_date::text AS on_date"}, e.name AS company, u.display_name AS loaded_by,
            b.reference AS batch, b.id AS batch_id, b.uploaded_at, b.decided_at, up.display_name AS staged_by, ap.display_name AS approved_by
       FROM fm.${kind} d ${invoice ? "JOIN fm.registry_organisations o ON o.id = d.organisation_id" : ""} JOIN fm.legal_entities e ON e.id = d.entity_id JOIN fm.users u ON u.id = d.created_by
       JOIN fm.import_batches b ON b.id = d.batch_id JOIN fm.users up ON up.id = b.uploaded_by LEFT JOIN fm.users ap ON ap.id = b.decided_by WHERE d.number = $1`, [number])).rows[0];
  if (!r) throw new JourneyError("Record not found", 404);
  const rev = (await db.query(
    `SELECT b.reference, b.id, d.reason, d.created_at, u.display_name AS who FROM fm.document_reversals d JOIN fm.import_batches b ON b.id = d.batch_id JOIN fm.users u ON u.id = d.created_by WHERE d.original_group = $1`, [r.entry_group])).rows[0];
  const [posting, lines] = await Promise.all([
    db.query("SELECT l.seq, l.account, l.account_name, l.code, l.debit, l.credit, l.posted_at, l.hash FROM fm.ledger_lines l WHERE l.entry_group = $1 ORDER BY l.seq", [r.entry_group]),
    invoice ? db.query("SELECT l.*, v.name AS account_name FROM fm.purchase_invoice_lines l JOIN fm.seg2_values v ON v.code = l.seg2 WHERE invoice_id = $1 ORDER BY line_no", [r.id]) : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
  ]);
  return {
    number: r.number as string, company: r.company as string, currency: r.currency as string, date: r.on_date as string, dueDate: (r.due as string | undefined) ?? null,
    supplier: invoice ? { name: r.supplier_name as string, companyNumber: r.company_number as string, code: r.supplier_code as string, reference: r.supplier_ref as string } : null,
    reversal: rev ? { batch: rev.reference as string, batchId: rev.id as string, reason: rev.reason as string, at: (rev.created_at as Date).toISOString(), by: rev.who as string } : null,
    reason: (r.reason as string | undefined) ?? null, reference: (r.reference as string | undefined) ?? null,
    net: invoice ? Number(r.net) : null, vat: invoice ? Number(r.vat) : null, total: Number(invoice ? r.gross : r.total),
    batch: { id: r.batch_id as string, reference: r.batch as string, stagedBy: r.staged_by as string, stagedAt: (r.uploaded_at as Date).toISOString(), approvedBy: r.approved_by as string, approvedAt: (r.decided_at as Date).toISOString(), loadedBy: r.loaded_by as string, loadedAt: (r.created_at as Date).toISOString() },
    lines: lines.rows.map((l) => ({ lineNo: Number(l.line_no), description: String(l.description), account: String(l.seg2), accountName: String(l.account_name), net: Number(l.net), vatRate: Number(l.vat_rate), vat: Number(l.vat) })),
    posting: posting.rows.map((l) => ({ seq: Number(l.seq), account: l.account as string, accountName: l.account_name as string, code: l.code as string, debit: Number(l.debit), credit: Number(l.credit), at: (l.posted_at as Date).toISOString(), hash: l.hash as string })),
  };
}
