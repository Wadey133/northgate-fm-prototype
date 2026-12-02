// Data IO master data files (Prompt 19b): segment values, organisations, sites, parts and certifications. Every row goes
// through the same code as the screens: the registry resolver (a record only ever comes from its source) and the segment
// rules. A row is checked by doing it inside a savepoint that is then undone, in file order, so a value can sit under a
// heading added earlier in the same file. The authority is the approved batch: the loader is the person recorded, and
// the registry and segment logs name the batch and its approver.
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { resolve, type RegistryActor, type ResolveRequest } from "../registry/resolver.js";
import { addValueIn, changeValueIn, type SegmentActor } from "../segments/service.js";
import { addRuleIn, retireRuleIn } from "../segments/rules.js";
import { toCsv, type ImportType, type StagedRow } from "./types.js";

export type MasterCode = "segment_values" | "segment_rules" | "organisations" | "sites" | "parts" | "certifications";
export type Effect = "added" | "role_added" | "renamed" | "retired" | "held" | "posted" | "reversed";
export interface MasterWho { id: string; name: string; device: string; batch?: string; approvedBy?: string }
export interface Applied { effect: Effect; recordType: "segment" | "segment_rule" | "organisation" | "site" | "part" | "certification" | "purchase_invoice" | "journal" | "fuel_statement"; recordKey: string; label: string }
type Raw = Record<string, string>;
type Apply = (c: pg.PoolClient, who: MasterWho, raw: Raw) => Promise<Applied>;

const MAX_ROWS = 500;
const via = (w: MasterWho) => (w.batch ? { batch: w.batch, approved_by: w.approvedBy } : undefined);
const registryPerson = (w: MasterWho): RegistryActor => ({ id: w.id, name: w.name, device: w.device, manage: "all", raise: false, decide: false, requestSupplier: true, via: via(w) });
const segmentPerson = (w: MasterWho): SegmentActor => ({ id: w.id, name: w.name, device: w.device, via: via(w) });
const need = (raw: Raw, ...headers: string[]) => {
  const missing = headers.filter((h) => !raw[h]);
  if (missing.length) throw new JourneyError(`Missing ${missing.join(", ")}`, 422);
};
async function one(c: pg.PoolClient, sql: string, params: unknown[]): Promise<Record<string, unknown> | undefined> {
  return (await c.query(sql, params)).rows[0] as Record<string, unknown> | undefined;
}
/** Resolve a key; "found" means it is already held. Nothing is ever held as an exception from a file. */
async function fromSource(c: pg.PoolClient, who: MasterWho, req: ResolveRequest, source: string) {
  try {
    return await resolve(c, registryPerson(who), { ...req, hold: null });
  } catch (err) {
    if (err instanceof JourneyError && err.status === 404) throw new JourneyError(`${req.key} is not in the ${source}`, 404);
    throw err;
  }
}

// ------------------------------------------------------------------ segment values
const SEGMENTS: Record<string, number> = { "natural account": 2, "cost centre": 3, location: 4, "service line": 5, project: 6 };
const SEGMENT_NAME = Object.fromEntries(Object.entries(SEGMENTS).map(([k, v]) => [v, k]));
const applySegment: Apply = async (c, who, raw) => {
  need(raw, "Segment", "Action");
  const slot = SEGMENTS[raw.Segment!.toLowerCase()];
  if (!slot) throw new JourneyError(`Segment "${raw.Segment}" not recognised (natural account, cost centre, location, service line or project)`, 422);
  const action = raw.Action!.toLowerCase(), a = segmentPerson(who);
  const done = (effect: Effect, code: string, label: string): Applied => ({ effect, recordType: "segment", recordKey: `${slot}:${code}`, label });
  if (action === "add") {
    need(raw, "Name", ...(slot === 6 ? [] : ["Code", "Parent"]));
    if (slot === 6 && raw.Code) throw new JourneyError("A project's code is made by the database: leave Code empty", 422);
    const kind = (raw.Kind || "value").toLowerCase();
    if (kind !== "value" && kind !== "heading") throw new JourneyError(`Kind "${raw.Kind}" not recognised (value or heading)`, 422);
    if (kind === "heading" && slot === 6) throw new JourneyError("A project can't be a heading", 422);
    const r = await addValueIn(c, a, slot, { code: raw.Code, name: raw.Name, parent: raw.Parent || null, like: raw["Rules like"] || null, heading: kind === "heading" });
    return done("added", r.code, raw.Name!);
  }
  if (action !== "rename" && action !== "retire") throw new JourneyError(`Action "${raw.Action}" not recognised (add, rename or retire)`, 422);
  need(raw, "Code", action === "rename" ? "Name" : "Reason");
  const v = await one(c, "SELECT name FROM fm.segment_values WHERE slot = $1 AND code = $2", [slot, raw.Code]);
  if (!v) throw new JourneyError(`No ${SEGMENT_NAME[slot]} has the code ${raw.Code}`, 404);
  if (action === "rename") {
    if (v.name === raw.Name) return done("held", raw.Code!, raw.Name!);
    await changeValueIn(c, a, slot, raw.Code!, { name: raw.Name });
    return done("renamed", raw.Code!, raw.Name!);
  }
  await changeValueIn(c, a, slot, raw.Code!, { retire: true, reason: raw.Reason });
  return done("retired", raw.Code!, String(v.name));
};

// ------------------------------------------------------------------ segment rules (Prompt 20c)
const RULE_SEGMENTS: Record<string, number> = { company: 1, "natural account": 2, "cost centre": 3, location: 4, "service line": 5, "sub-analysis": 6, "contract or job": 7 };
const applySegmentRule: Apply = async (c, who, raw) => {
  need(raw, "Action");
  const action = raw.Action!.toLowerCase(), a = segmentPerson(who);
  if (action === "retire") {
    need(raw, "Rule", "Reason");
    const r = await retireRuleIn(c, a, raw.Rule!, raw.Reason);
    return { effect: "retired", recordType: "segment_rule", recordKey: r.number, label: r.number };
  }
  if (action !== "add") throw new JourneyError(`Action "${raw.Action}" not recognised (add or retire)`, 422);
  if (raw.Rule) throw new JourneyError("A new rule's number is made by the database: leave Rule empty", 422);
  need(raw, "When segment", "When value", "Then", "Values", "Reason");
  const leftSlot = RULE_SEGMENTS[raw["When segment"]!.toLowerCase()];
  if (!leftSlot) throw new JourneyError(`Segment "${raw["When segment"]}" not recognised (company, natural account, cost centre, location, service line, sub-analysis or contract or job)`, 422);
  const r = await addRuleIn(c, a, { leftSlot, leftCode: raw["When value"], mode: raw.Then, values: raw.Values!.split(/[;s]+/), reason: raw.Reason });
  return { effect: "added", recordType: "segment_rule", recordKey: r.number, label: r.breaks ? `${r.number}: ${r.breaks.toLocaleString("en-GB")} earlier line${r.breaks === 1 ? "" : "s"} would break it (they stay as posted)` : r.number };
};

// ------------------------------------------------------------------ registry records
const applyOrganisation: Apply = async (c, who, raw) => {
  need(raw, "Company number", "Role");
  const role = raw.Role!.toLowerCase();
  if (role !== "customer" && role !== "supplier") throw new JourneyError(`Role "${raw.Role}" not recognised (customer or supplier)`, 422);
  const had = await one(c, "SELECT 1 FROM fm.registry_organisations o JOIN fm.organisation_roles r ON r.organisation_id = o.id WHERE o.company_number = $1 AND r.role = $2", [raw["Company number"], role]);
  const r = await fromSource(c, who, { kind: "company", key: raw["Company number"], role }, "company register");
  return { effect: r.outcome === "created" ? "added" : had ? "held" : "role_added", recordType: "organisation", recordKey: r.recordId!, label: `${r.label} (${role})` };
};
const applySite: Apply = async (c, who, raw) => {
  need(raw, "Address reference", "Customer");
  const customer = await one(c, "SELECT k.id FROM fm.seg6_values v JOIN fm.customers k ON k.organisation_id = v.organisation_id WHERE v.sub_type = 'C' AND v.code = $1", [raw.Customer]);
  if (!customer) throw new JourneyError(`No customer has the code ${raw.Customer}`, 422);
  const other = await one(c, "SELECT name FROM fm.sites WHERE uprn = $1 AND customer_id <> $2", [raw["Address reference"], customer.id]);
  if (other) throw new JourneyError(`This address is already ${String(other.name)}, for another customer`, 409);
  const r = await fromSource(c, who, { kind: "address", key: raw["Address reference"], customerId: customer.id as string, siteName: raw["Site name"] || null, siteType: raw["Site type"] || null }, "address gazetteer");
  return { effect: r.outcome === "created" ? "added" : "held", recordType: "site", recordKey: r.recordId!, label: r.label };
};
const applyPart: Apply = async (c, who, raw) => {
  need(raw, "Catalogue code");
  const r = await fromSource(c, who, { kind: "part", key: raw["Catalogue code"] }, "parts catalogue");
  return { effect: r.outcome === "created" ? "added" : "held", recordType: "part", recordKey: r.recordId!, label: r.label };
};
const applyCertification: Apply = async (c, who, raw) => {
  need(raw, "Scheme", "Reference", "Employee number");
  const e = await one(c, "SELECT id FROM fm.engineers WHERE employee_number = $1", [raw["Employee number"]]);
  if (!e) throw new JourneyError(`No engineer has the number ${raw["Employee number"]}`, 422);
  const r = await fromSource(c, who, { kind: "certification", key: raw.Reference, certType: raw.Scheme, engineerId: e.id as string }, "certification registers for this engineer");
  return { effect: r.outcome === "created" ? "added" : "held", recordType: "certification", recordKey: r.recordId!, label: r.label };
};

// ------------------------------------------------------------------ checking rows by doing them, then undoing them
/** What a failed row says. Database refusals (a duplicate, a broken rule) are the row's problem; anything else is ours. */
function problem(err: unknown): string {
  if (err instanceof JourneyError) return err.message;
  const e = err as { code?: string; message?: string };
  if (typeof e.code === "string" && (e.code.startsWith("23") || e.code === "P0001")) return e.code === "23505" ? "This is already held" : String(e.message);
  throw err;
}

async function rehearse(c: pg.PoolClient, rows: Raw[], apply: Apply, who: MasterWho): Promise<StagedRow[]> {
  if (rows.length > MAX_ROWS) throw new JourneyError(`Up to ${MAX_ROWS} rows per master data file, please`, 422);
  const out: StagedRow[] = [];
  await c.query("SAVEPOINT rehearsal");
  for (const [i, raw] of rows.entries()) {
    await c.query("SAVEPOINT rehearsal_row");
    try {
      const r = await apply(c, who, raw);
      await c.query("RELEASE SAVEPOINT rehearsal_row");
      const held = r.effect === "held", breaks = r.recordType === "segment_rule" && r.label.includes("would break it");
      out.push({ rowNo: i + 1, raw, outcome: held || breaks ? "warning" : "ok", messages: held ? [`${r.label} is already held: nothing to change`] : breaks ? [r.label.replace(/^SR-d+: /, "")] : [], mapped: { effect: r.effect, record_type: r.recordType, label: r.label } });
    } catch (err) {
      await c.query("ROLLBACK TO SAVEPOINT rehearsal_row");
      out.push({ rowNo: i + 1, raw, outcome: "error", messages: [problem(err)], mapped: null });
    }
  }
  await c.query("ROLLBACK TO SAVEPOINT rehearsal");
  return out;
}

// ------------------------------------------------------------------ the types
function masterType(code: MasterCode, label: string, description: string, headers: string[], apply: Apply, sample: (db: pg.Pool) => Promise<string[][]>): ImportType {
  return {
    code, label, description, headers, subject: "master", entityCode: null, provider: null,
    async stage(db, rows, who) {
      if (!who) throw new Error("Master data is checked as a person");
      return rehearse(db as pg.PoolClient, rows, apply, who); // always inside the caller's transaction
    },
    apply,
    sample: async (db) => toCsv(headers, await sample(db)),
  };
}

export const masterTypes = (): ImportType[] => [
  masterType("segment_values", "Segment values",
    "Add, rename or retire natural accounts, cost centres, locations, service lines and projects. Kind is value or heading. A new natural account copies its rules from another (Rules like). A project's code is made for it.",
    ["Segment", "Action", "Code", "Name", "Parent", "Kind", "Rules like", "Reason"], applySegment, async (db) => {
      const used = new Set((await db.query("SELECT code FROM fm.seg3_values")).rows.map((r) => r.code as string));
      let head = 3000;
      while (used.has(String(head)) || used.has(String(head + 100))) head += 1000;
      const planning = (await db.query("SELECT name FROM fm.seg3_values WHERE code = '1300'")).rows[0]?.name as string | undefined;
      return [
        ["Cost centre", "add", String(head), "Group services", "2000", "heading", "", ""],
        ["Cost centre", "add", String(head + 100), "Health and safety", String(head), "value", "", ""],
        ["Project", "add", "", "Harbour lighting upgrade", "", "", "", ""],
        ["Cost centre", "rename", "1300", planning === "Planning and scheduling" ? "Planning and dispatch" : "Planning and scheduling", "", "", "", ""],
        ["Cost centre", "add", "2100", "Finance operations", "2000", "value", "", ""], // already used
        ["Service line", "add", "WSX", "Waste services", "XXX", "value", "", ""], // no such heading
        ["Service line", "retire", "LIF", "", "", "", "", ""], // no reason
      ];
    }),
  masterType("segment_rules", "Segment rules",
    "Add or retire rules between neighbouring segments: when a segment holds a value (or any value under a heading), Then allow (only these) or deny (never these) values of the next segment. Values are separated by semicolons. A new rule's number is made for it; retire one by its number, with a reason.",
    ["Action", "Rule", "When segment", "When value", "Then", "Values", "Reason"], applySegmentRule, async (db) => {
      const live = (await db.query("SELECT rule_no FROM fm.segment_rules WHERE retired_at IS NULL ORDER BY rule_no DESC LIMIT 1")).rows[0]?.rule_no as string | undefined;
      return [
        ["add", "", "Location", "SCO0", "allow", "MEC;CLN", "Security is not offered in Scotland"],
        ["add", "", "Cost centre", "2400", "allow", "NTH0;MID0;STH0;SCO0;WAL0;IE00", "Fleet management works at every depot"],
        ["add", "", "Cost centre", "9999", "allow", "NTH0", "No such cost centre"], // unknown value
        ["add", "", "Service line", "MEC", "maybe", "C00000001", "Not allow or deny"], // wrong Then
        ["retire", live ?? "SR-0001", "", "", "", "", ""], // no reason
      ];
    }),
  masterType("organisations", "Customers and suppliers", "Organisations by company number, with the role each plays (customer or supplier). Names come from the company register.",
    ["Company number", "Role"], applyOrganisation, async (db) => {
      const free = (await db.query("SELECT company_number n FROM fm.registry_companies c WHERE status = 'active' AND NOT EXISTS (SELECT 1 FROM fm.registry_organisations o WHERE o.company_number = c.company_number) ORDER BY 1 LIMIT 2")).rows;
      const held = (await db.query("SELECT o.company_number n FROM fm.registry_organisations o JOIN fm.organisation_roles r ON r.organisation_id = o.id AND r.role = 'supplier' WHERE o.company_number IS NOT NULL ORDER BY 1 LIMIT 1")).rows;
      const gone = (await db.query("SELECT company_number n FROM fm.registry_companies WHERE status = 'dissolved' ORDER BY 1 LIMIT 1")).rows;
      return [...free.map((r) => [r.n as string, "supplier"]), ...held.map((r) => [r.n as string, "supplier"]), ...gone.map((r) => [r.n as string, "supplier"]), ["99999999", "supplier"]];
    }),
  masterType("sites", "Sites", "Sites by address reference (from the gazetteer) and customer code (such as C00000005). The address, map pin and access point come from the gazetteer.",
    ["Address reference", "Customer", "Site name", "Site type"], applySite, async (db) => {
      const free = (await db.query("SELECT uprn FROM fm.site_address_lookup l WHERE NOT EXISTS (SELECT 1 FROM fm.sites s WHERE s.uprn = l.uprn) ORDER BY 1 LIMIT 2")).rows;
      const held = (await db.query("SELECT s.uprn, v.code FROM fm.sites s JOIN fm.customers k ON k.id = s.customer_id JOIN fm.seg6_values v ON v.organisation_id = k.organisation_id AND v.sub_type = 'C' WHERE s.uprn IS NOT NULL ORDER BY 1 LIMIT 1")).rows[0];
      return [...free.map((r, i) => [r.uprn as string, "C00000005", `Calder Logistics unit ${i + 20}`, "Warehouse"]), ...(held ? [[held.uprn as string, held.code as string, "", ""]] : []), ["999999999999", "C00000005", "Unit 99", "Warehouse"], ...free.slice(0, 1).map((r) => [r.uprn as string, "C99999999", "", ""])];
    }),
  masterType("parts", "Parts", "Parts by catalogue code. The description, category and cost come from the parts catalogue.",
    ["Catalogue code"], applyPart, async (db) => {
      const free = (await db.query("SELECT catalogue_code c FROM fm.registry_parts r WHERE NOT EXISTS (SELECT 1 FROM fm.parts p WHERE p.catalogue_code = r.catalogue_code) ORDER BY 1 LIMIT 3")).rows;
      const held = (await db.query("SELECT catalogue_code c FROM fm.parts ORDER BY 1 LIMIT 1")).rows;
      return [...free, ...held].map((r) => [r.c as string]).concat([["NG-ZZZ-9999"]]);
    }),
  masterType("certifications", "Certifications", "Certifications by scheme, reference and engineer (such as NG0112). The dates come from the certification registers.",
    ["Scheme", "Reference", "Employee number"], applyCertification, async (db) => {
      const rows = (await db.query(
        `SELECT r.cert_type t, r.reference f, r.employee_number n, c.id IS NULL AS free FROM fm.registry_certifications r JOIN fm.engineers e ON e.employee_number = r.employee_number
           LEFT JOIN fm.engineer_certifications c ON c.engineer_id = e.id AND c.cert_type = r.cert_type AND c.reference = r.reference ORDER BY free DESC, 1, 2, 3`)).rows;
      const pick = [...rows.filter((r) => r.free).slice(0, 3), ...rows.filter((r) => !r.free).slice(0, 1)];
      return [...pick.map((r) => [r.t as string, r.f as string, r.n as string]), ["gas_safe", "999999", "NG0112"], ["gas_safe", "535036", "NG9999"]];
    }),
];
