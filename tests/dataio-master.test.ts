// Data IO master data (Prompt 19b): the seeded file waiting for approval; who may stage, approve and load master data and
// who may not; segment values (a heading and its value in one file, projects, rename, retire); organisations, sites, parts
// and certifications only from their sources; what each row did traced to its record; the logs naming the batch and its
// approver; a load that fails changing nothing; the database's own rules.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { importType, toCsv } from "../server/src/dataio/types.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const people: Record<string, string> = {};

beforeAll(async () => {
  db = await freshDatabase("northgate_test_dataio_master", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  for (const u of (await db.owner.query("SELECT id, display_name FROM fm.users")).rows) people[u.display_name] = u.id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const H = { "x-device-id": "laptop-test-01" };
const get = async (url: string) => (await server.inject({ method: "GET", url, headers: H })).json();
const act = (url: string, who: string, body: Record<string, unknown> = {}) => server.inject({ method: "POST", url: `/api/imports${url}`, headers: H, payload: { actingUserId: people[who], ...body } });
const upload = async (type: string, rows: string[][], who = "Joanne Kettlewell", loadReference = "") =>
  act("", who, { type, fileName: `${type}.csv`, content: toCsv(importType(type)!.headers, rows), loadReference });
const seg = (...c: string[]) => [...c, ...Array(8 - c.length).fill("")];
const approve = async (id: string) => expect((await act(`/${id}/approve`, "Paul Ormerod")).statusCode).toBe(200);
const load = (term: string, who = "Rebecca Lund") => act("/load", who, { term });
const snapshot = async () => (await q(`SELECT (SELECT count(*) FROM segment_values)::int AS segments, (SELECT count(*) FROM registry_organisations)::int AS orgs, (SELECT count(*) FROM sites)::int AS sites, (SELECT count(*) FROM parts)::int AS parts,
  (SELECT count(*) FROM engineer_certifications)::int AS certs, (SELECT count(*) FROM registry_events)::int AS reg, (SELECT count(*) FROM segment_events)::int AS seg`))[0];

describe("the seeded segment values file", () => {
  it("waits for approval, staged exactly as the checks would stage it today", async () => {
    const [b] = await q("SELECT * FROM import_batches WHERE load_reference = 'SEGMENTS-NEXT-YEAR'");
    expect(b).toMatchObject({ status: "staged", import_type: "segment_values", row_count: 6, ok_rows: 5, error_rows: 1 });
    const rows = await q("SELECT raw, mapped, outcome, messages FROM import_rows WHERE batch_id = $1 ORDER BY row_no", [b.id]);
    const before = await snapshot();
    const c = await db.app.connect();
    try {
      await c.query("BEGIN");
      const again = await importType("segment_values")!.stage(c, rows.map((r) => r.raw), { id: people["Joanne Kettlewell"]!, name: "Joanne Kettlewell", device: "laptop-test-01" });
      expect(again.map(({ outcome, messages, mapped }) => ({ outcome, messages, mapped }))).toEqual(rows.map(({ outcome, messages, mapped }) => ({ outcome, messages, mapped })));
      await c.query("COMMIT"); // the check undoes its own work, so committing leaves nothing
    } finally {
      c.release();
    }
    expect(await snapshot()).toEqual(before);
  });

  it("goes through exclude, approve and load, and each row traces to its record", async () => {
    const [b] = await q("SELECT id, reference FROM import_batches WHERE load_reference = 'SEGMENTS-NEXT-YEAR'");
    expect((await act(`/${b.id}/exclude`, "Paul Ormerod", { rows: "all", reason: "2300 is Technology already" })).statusCode).toBe(200);
    expect((await get(`/api/imports/${b.id}`)).changes).toEqual([{ effect: "added", n: 4 }, { effect: "renamed", n: 1 }]);
    await approve(b.id);
    const look = await get("/api/imports/lookup?term=segments-next-year");
    expect(look).toMatchObject({ toLoad: 5, excluded: 1, currency: null, changes: [{ effect: "added", n: 4 }, { effect: "renamed", n: 1 }] });
    expect((await load("SEGMENTS-NEXT-YEAR")).json()).toMatchObject({ loaded: 5, already: false });
    const d = await get(`/api/imports/${b.id}`);
    const byRow = Object.fromEntries(d.rows.map((r: { rowNo: number }) => [r.rowNo, r]));
    expect(byRow[1]).toMatchObject({ effect: "added", recordType: "segment", recordKey: "3:2600", loaded: true });
    expect(byRow[4].recordKey).toMatch(/^6:P\d{8}$/);
    expect(byRow[6]).toMatchObject({ effect: null, recordKey: null, loaded: false });
    const vals = await q("SELECT code, name, parent_code, posting, created_by FROM seg3_values WHERE code IN ('1200', '2600', '2610') ORDER BY code");
    expect(vals.map((v) => [v.code, v.name, v.parent_code, v.posting])).toEqual([["1200", "Helpdesk and service desk", "1000", true], ["2600", "Group services", "2000", false], ["2610", "Health and safety", "2600", true]]);
    expect(vals[2].created_by).toBe(people["Rebecca Lund"]);
    const ev = await q("SELECT event_type, code, user_id, payload FROM segment_events WHERE payload ->> 'batch' = $1 ORDER BY seq", [b.reference]);
    expect(ev.map((e) => e.event_type)).toEqual(["value_added", "value_added", "value_added", "value_added", "value_renamed"]);
    expect(ev.every((e) => e.user_id === people["Rebecca Lund"] && e.payload.approved_by === "Paul Ormerod")).toBe(true);
    expect((await load("SEGMENTS-NEXT-YEAR")).json()).toMatchObject({ already: true });
    expect((await q("SELECT count(*)::int n FROM segment_events WHERE payload ->> 'batch' = $1", [b.reference]))[0].n).toBe(5);
  });
});

describe("who may take each step", () => {
  it("keeps master data and transactions apart, except for operators", async () => {
    const row = [seg("Project", "add", "", "Roof access survey")];
    for (const who of ["Maya Thornton", "Helen Ackroyd", "Daniel Ibbotson", "Rebecca Lund"]) expect((await upload("segment_values", row, who)).statusCode).toBe(403);
    expect((await upload("segment_values", row, "Ciara Dunne")).statusCode).toBe(201); // group-wide: no company check
    const fx = toCsv(importType("fx_rates")!.headers, [["2031-01-01", "EUR", "GBP", "0.85"]]);
    expect((await act("", "Paul Ormerod", { type: "fx_rates", fileName: "x.csv", content: fx })).statusCode).toBe(403);
    const b = (await upload("segment_values", row)).json();
    for (const who of ["Helen Ackroyd", "Rebecca Lund", "Daniel Ibbotson"]) expect((await act(`/${b.id}/approve`, who)).statusCode).toBe(403);
    expect((await act(`/${b.id}/approve`, "Joanne Kettlewell")).statusCode).toBe(409);
    const own = (await upload("segment_values", row, "Paul Ormerod")).json();
    expect((await act(`/${own.id}/approve`, "Paul Ormerod")).statusCode).toBe(409); // a steward can't approve what they staged
    await approve(b.id);
    expect((await load(b.reference, "Daniel Ibbotson")).statusCode).toBe(403);
    const fuel = (await q("SELECT reference FROM import_batches WHERE load_reference = 'NORTHWAY-INTERIM'"))[0];
    expect((await load(fuel.reference, "Rebecca Lund")).statusCode).toBe(403);
    expect((await load(b.reference)).statusCode).toBe(200);
  });

  it("is enforced by the database, which refuses a type it does not know", async () => {
    const b = (await upload("parts", [["NG-ZZZ-0001"], ["NG-WTR-0901"]])).json();
    await expect(db.app.query("UPDATE fm.import_batches SET status = 'approved', decided_by = $2, decided_at = now() WHERE id = $1", [b.id, people["Helen Ackroyd"]])).rejects.toThrow(/batch.approve_master/);
    await expect(db.app.query("UPDATE fm.import_rows SET effect = 'added', record_type = 'part', record_key = 'x' WHERE batch_id = $1 AND row_no = 2", [b.id])).rejects.toThrow(/recorded once|import_rows_effect/);
    await expect(db.owner.query("SELECT fm.import_subject('not_a_file_type')")).rejects.toThrow(/Unknown kind of import/);
    expect(await q("SELECT fm.import_subject('fx_rates') a, fm.import_subject('sites') b")).toEqual([{ a: "transaction", b: "master" }]);
  });
});

describe("segment values", () => {
  it("says what is wrong with each bad row", async () => {
    const b = (await upload("segment_values", [
      seg("Colour", "add", "X", "X", "X"), seg("Cost centre", "change", "1300", "X"), seg("Cost centre", "add", "2700", "No parent"), seg("Cost centre", "add", "26 00", "Bad code", "2000"),
      seg("Service line", "add", "GRN", "Grounds again", "SFM"), seg("Service line", "retire", "LIF"), seg("Service line", "rename", "ZZZ", "Nothing"), seg("Project", "add", "P123", "Typed code"),
      seg("Natural account", "add", "6999", "No rules", "6000"), seg("Project", "add", "", "Heading project", "", "heading"), seg("Cost centre", "retire", "1000", "", "", "", "", "Still in use"),
    ])).json();
    expect(b).toMatchObject({ rows: 11, ok: 0, errors: 11 });
    const text = (await get(`/api/imports/${b.id}`)).rows.map((r: { messages: string[] }) => r.messages[0]);
    const want = [/not recognised/, /Action "change"/, /Missing Parent/, /capital letters/, /codes are never reused/, /Missing Reason/, /No service line/, /leave Code empty/, /copy the type and rules|live summary/, /can't be a heading/, /Retire the values under it first/];
    want.forEach((w, i) => expect(text[i]).toMatch(w));
  });

  it("a value whose heading's row is excluded can't load, so the same file fails its check", async () => {
    const b = (await upload("segment_values", [seg("Cost centre", "add", "1000", "Clash", "2000", "heading"), seg("Cost centre", "add", "4100", "Orphan", "4000")])).json();
    expect(b).toMatchObject({ ok: 0, errors: 2 });
  });

  it("adds a natural account with another's rules, and retires a value with a reason", async () => {
    const [like] = await q("SELECT code, parent_code, account_type FROM seg2_values WHERE code = '6410'");
    const b = (await upload("segment_values", [seg("Natural account", "add", "6415", "Charging subscriptions", like.parent_code, "value", "6410"), seg("Service line", "retire", "FIT", "", "", "", "", "Fit-out is not offered")], "Joanne Kettlewell", "ACCOUNTS-1")).json();
    expect(b).toMatchObject({ ok: 2, errors: 0 });
    await approve(b.id);
    expect((await load("accounts-1")).statusCode).toBe(200);
    expect((await q("SELECT account_type FROM seg2_values WHERE code = '6415'"))[0].account_type).toBe(like.account_type);
    expect((await q("SELECT count(*)::int n FROM account_rules WHERE account_code = '6415'"))[0].n).toBe(6);
    expect((await q("SELECT retired_at IS NOT NULL r FROM seg5_values WHERE code = 'FIT'"))[0].r).toBe(true);
  });

  it("the screen's own add and rename still need a data steward and can't add headings", async () => {
    const r = await server.inject({ method: "POST", url: "/api/segments/3/values", headers: { ...H, "x-acting-user": people["Paul Ormerod"]! }, payload: { code: "2800", name: "Screen made", parent: "2000", heading: true } });
    expect(r.statusCode).toBe(201);
    expect((await q("SELECT posting FROM seg3_values WHERE code = '2800'"))[0].posting).toBe(true);
    expect((await server.inject({ method: "POST", url: "/api/segments/3/values", headers: { ...H, "x-acting-user": people["Rebecca Lund"]! }, payload: { code: "2810", name: "No", parent: "2000" } })).statusCode).toBe(403);
  });
});

describe("registry files only take what the sources hold", () => {
  it("organisations: added, a new role, already held, dissolved and unknown", async () => {
    const [free] = await q("SELECT company_number n, name FROM registry_companies c WHERE status = 'active' AND NOT EXISTS (SELECT 1 FROM registry_organisations o WHERE o.company_number = c.company_number) ORDER BY 1 LIMIT 1");
    const [only] = await q("SELECT o.company_number n FROM registry_organisations o JOIN organisation_roles r ON r.organisation_id = o.id WHERE o.company_number IS NOT NULL GROUP BY o.id HAVING bool_and(r.role = 'supplier') ORDER BY 1 LIMIT 1");
    const [gone] = await q("SELECT company_number n FROM registry_companies WHERE status = 'dissolved' LIMIT 1");
    const b = (await upload("organisations", [[free.n, "supplier"], [only.n, "customer"], [only.n, "supplier"], [gone.n, "supplier"], ["99999999", "supplier"], [free.n, "friend"]])).json();
    expect(b).toMatchObject({ ok: 2, warnings: 1, errors: 3 });
    const before = await snapshot();
    await act(`/${b.id}/exclude`, "Paul Ormerod", { rows: "all", reason: "Not in the register" });
    await approve(b.id);
    expect((await snapshot()).orgs).toBe(before.orgs);
    expect((await load(b.reference)).statusCode).toBe(200);
    const rows = await q("SELECT row_no, effect, record_key FROM import_rows WHERE batch_id = $1 AND loaded ORDER BY row_no", [b.id]);
    expect(rows.map((r) => r.effect)).toEqual(["added", "role_added", "held"]);
    expect((await q("SELECT name FROM registry_organisations WHERE id = $1", [rows[0].record_key]))[0].name).toBe(free.name);
    expect((await q("SELECT code FROM seg6_values WHERE organisation_id = $1", [rows[0].record_key]))[0].code).toMatch(/^S\d{8}$/); // the database made its code
    const ev = await q("SELECT user_id, payload FROM registry_events WHERE payload ->> 'batch' = $1", [b.reference]);
    expect(ev.length).toBe(3); // the organisation, its role, and the other's new role
    expect(ev.every((e) => e.user_id === people["Rebecca Lund"] && e.payload.approved_by === "Paul Ormerod")).toBe(true);
  });

  it("every type's sample has good and bad rows; sites, parts and certifications load from their sources", async () => {
    for (const type of ["segment_values", "organisations", "sites", "parts", "certifications"]) {
      const csv = (await server.inject({ method: "GET", url: `/api/imports/samples/${type}` })).body;
      const r = (await act("", "Joanne Kettlewell", { type, fileName: "s.csv", content: csv })).json();
      expect(r.errors, type).toBeGreaterThan(0);
      if (type === "segment_values") expect(r.ok).toBe(4);
    }
    const [addr] = await q("SELECT uprn, latitude FROM site_address_lookup l WHERE NOT EXISTS (SELECT 1 FROM sites s WHERE s.uprn = l.uprn) ORDER BY 1 LIMIT 1");
    const [taken] = await q("SELECT s.uprn FROM sites s JOIN customers k ON k.id = s.customer_id JOIN seg6_values v ON v.organisation_id = k.organisation_id AND v.sub_type = 'C' WHERE s.uprn IS NOT NULL AND v.code <> 'C00000005' LIMIT 1");
    const s = (await upload("sites", [[addr.uprn, "C00000005", "New unit", "Warehouse"], [taken.uprn, "C00000005", "", ""], ["999999999999", "C00000005", "", ""], [addr.uprn, "C99999999", "", ""]])).json();
    expect(s).toMatchObject({ ok: 1, errors: 3 });
    await act(`/${s.id}/exclude`, "Paul Ormerod", { rows: "all", reason: "Wrong addresses" });
    await approve(s.id);
    expect((await load(s.reference)).statusCode).toBe(200);
    const [site] = await q("SELECT s.name, s.latitude, (SELECT count(*)::int FROM access_points a WHERE a.site_id = s.id) ap FROM sites s WHERE uprn = $1", [addr.uprn]);
    expect(site).toMatchObject({ name: "New unit", latitude: addr.latitude, ap: 1 });
    const [cert] = await q("SELECT r.cert_type t, r.reference f, r.employee_number n FROM registry_certifications r JOIN engineers e ON e.employee_number = r.employee_number JOIN engineer_certifications c ON c.engineer_id = e.id AND c.cert_type = r.cert_type AND c.reference = r.reference LIMIT 1");
    const c = (await upload("certifications", [[cert.t, cert.f, cert.n], ["gas_safe", "000000", cert.n], ["gas_safe", "1", "NG9999"]])).json();
    expect(c).toMatchObject({ ok: 0, warnings: 1, errors: 2 });
  });
});

describe("a load that fails", () => {
  it("changes nothing when a row no longer passes", async () => {
    const b = (await upload("segment_values", [seg("Project", "add", "", "Boiler study"), seg("Cost centre", "add", "2900", "Estates", "2000")], "Joanne Kettlewell", "FAIL-1")).json();
    await approve(b.id);
    await server.inject({ method: "POST", url: "/api/segments/3/values", headers: { ...H, "x-acting-user": people["Paul Ormerod"]! }, payload: { code: "2900", name: "Taken by hand", parent: "2000" } });
    const before = await snapshot();
    const r = await load("FAIL-1");
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toMatch(/row 2 \(2900 already exists\)/);
    expect(await snapshot()).toEqual(before);
    expect((await get(`/api/imports/${b.id}`)).import.status).toBe("failed");
  });

  it("the codes stay unbroken, and every chain verifies", async () => {
    const codes = (await q("SELECT code FROM seg6_values WHERE sub_type = 'P' AND posting ORDER BY code")).map((r) => Number(r.code.slice(1)));
    expect(codes).toEqual(codes.map((_, i) => i + 1)); // checking a file uses up no project codes
    for (const t of ["import_events", "registry_events", "segment_events"]) expect((await q("SELECT valid FROM fm.verify_chain($1)", [t]))[0].valid).toBe(true);
  });

  it("limits a file to 500 rows", async () => {
    const r = await upload("parts", Array.from({ length: 501 }, () => ["NG-WTR-0901"]));
    expect(r.statusCode).toBe(422);
  });
});
