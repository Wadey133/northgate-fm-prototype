// Master data registry: the resolver (find by key, create from a lookup, hold as an exception); who may raise and
// decide, checked in the database; no invoice approval for an unverified site; the re-match when a source refreshes;
// one organisation for customers and suppliers; and the registry log refusing changes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const id: Record<string, string> = {};
const customer: Record<string, string> = {};

beforeAll(async () => {
  db = await freshDatabase("northgate_test_registry", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, board: { pool: db.board, translator: null } });
  for (const u of (await db.owner.query("SELECT id, display_name FROM fm.users")).rows) id[u.display_name] = u.id;
  for (const c of (await db.owner.query("SELECT id, organisation_name FROM fm.customers")).rows) customer[c.organisation_name] = c.id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const post = (url: string, name: string, payload: Record<string, unknown> = {}) =>
  server.inject({ method: "POST", url, headers: { "x-device-id": "laptop-steward-01", "x-acting-user": id[name]! }, payload });
const resolve = (name: string, payload: Record<string, unknown>) => post("/api/registry/resolve", name, payload);
const PAUL = "Paul Ormerod", HANNAH = "Hannah Lowther", CALDER = "Calder Logistics Group plc";
const pin = { latitude: 53.71, longitude: -1.42 };

describe("the seed", () => {
  it("gives every customer and fleet supplier one organisation, keyed on a company number", async () => {
    const [r] = await q(`SELECT (SELECT count(*)::int FROM customers WHERE organisation_id IS NULL) c, (SELECT count(*)::int FROM fleet_suppliers WHERE organisation_id IS NULL) s,
      (SELECT count(*)::int FROM customers c JOIN registry_organisations o ON o.id = c.organisation_id WHERE o.company_number <> c.company_number) wrong`);
    expect(r).toEqual({ c: 0, s: 0, wrong: 0 });
    const both = await q("SELECT o.name FROM registry_organisations o JOIN organisation_roles r ON r.organisation_id = o.id GROUP BY o.id HAVING count(*) = 2");
    expect(both).toEqual([{ name: CALDER }]);
  });

  it("has one exception waiting and one matched, and a valid log", async () => {
    expect(await q("SELECT reference, status FROM registry_exceptions ORDER BY 1")).toEqual([{ reference: "EXC-000001", status: "matched" }, { reference: "EXC-000002", status: "pending" }]);
    expect((await q("SELECT * FROM fm.verify_chain('registry_events')"))[0].valid).toBe(true);
  });
});

describe("the resolver", () => {
  it("finds a record by its key and creates nothing", async () => {
    const before = (await q("SELECT count(*)::int n FROM registry_events"))[0].n;
    expect((await resolve(HANNAH, { kind: "address", key: "910000418273" })).json()).toMatchObject({ outcome: "found", label: "Riverside Medical Centre" });
    expect((await q("SELECT count(*)::int n FROM registry_events"))[0].n).toBe(before);
  });

  it("creates a site from the address lookup, its location from the lookup, and never twice", async () => {
    const r = await resolve(HANNAH, { kind: "address", key: "910000741902", customerId: customer[CALDER], siteName: "Calder Logistics Armley Office" });
    expect(r.statusCode).toBe(201);
    const [s] = await q("SELECT s.name, s.latitude = l.latitude ok FROM sites s JOIN site_address_lookup l USING (uprn) WHERE s.id = $1", [r.json().recordId]);
    expect(s).toEqual({ name: "Calder Logistics Armley Office", ok: true });
    expect((await resolve(HANNAH, { kind: "address", key: "910000741902", customerId: customer[CALDER] })).json().outcome).toBe("found");
  });

  it("creates a supplier from the register, refuses a dissolved company, and reuses a customer's record", async () => {
    expect((await resolve("Maya Thornton", { kind: "company", key: "13590274", role: "supplier" })).json()).toMatchObject({ outcome: "created", label: "Larkholme Water Hygiene Ltd" });
    expect((await resolve(PAUL, { kind: "company", key: "10846629", role: "supplier" })).statusCode).toBe(409);
    const r = await resolve(PAUL, { kind: "company", key: "07784519", role: "supplier" }); // a customer already
    expect(r.json().outcome).toBe("found");
    expect((await q("SELECT array_agg(role ORDER BY role) r FROM organisation_roles WHERE organisation_id = $1", [r.json().recordId]))[0].r).toEqual(["customer", "supplier"]);
  });

  it("creates a part from the catalogue", async () => {
    expect((await resolve(PAUL, { kind: "part", key: "NG-WTR-0901" })).json().outcome).toBe("created");
  });

  it("finds a certification, and adds one once the register publishes it", async () => {
    const [cert] = await q("SELECT c.cert_type, c.reference, c.engineer_id FROM engineer_certifications c JOIN engineers e ON e.id = c.engineer_id JOIN users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel' LIMIT 1");
    const ask = { kind: "certification", engineerId: cert.engineer_id };
    expect((await resolve(PAUL, { ...ask, key: cert.reference, certType: cert.cert_type })).json().outcome).toBe("found");
    expect((await resolve(PAUL, { ...ask, key: "IPAF-40718", certType: "ipaf" })).statusCode).toBe(404);
    expect((await post("/api/registry/sources/certification/refresh", PAUL)).json()).toMatchObject({ entries: 1 });
    expect((await resolve(PAUL, { ...ask, key: "IPAF-40718", certType: "ipaf" })).json().outcome).toBe("created");
  });

  it("never creates from typed text, and only for people whose roles allow it", async () => {
    expect((await resolve(PAUL, { kind: "address", key: "910000999999", customerId: customer[CALDER] })).statusCode).toBe(404);
    expect((await resolve("Priya Raman", { kind: "address", key: "910000753318", customerId: customer[CALDER] })).statusCode).toBe(403); // another manager's customer
    expect((await resolve(HANNAH, { kind: "company", key: "12047731", role: "customer" })).statusCode).toBe(403);
    expect((await resolve("Leanne Garside", { kind: "company", key: "12047731", role: "supplier" })).statusCode).toBe(403);
  });
});

describe("the controlled exception route", () => {
  const ask = (o: Record<string, unknown> = {}) => ({ kind: "address", customerId: customer[CALDER], hold: { name: "Calder Logistics Castleford Yard", reason: "New yard, reference not published", ...pin, ...o } });

  it("needs a reason, a map pin and somebody allowed to raise it", async () => {
    expect((await resolve(HANNAH, ask({ reason: "new" }))).statusCode).toBe(422);
    expect((await resolve(HANNAH, ask({ latitude: null }))).statusCode).toBe(422);
    expect((await resolve("Imran Sadiq", ask())).statusCode).toBe(403);
    await expect(db.app.query("INSERT INTO fm.registry_exceptions (reference, kind, proposed_name, reason, raised_by, raised_device) VALUES ('EXC-999999', 'part', 'Direct insert', 'Going round the screen', $1, 'x')", [id["Imran Sadiq"]]))
      .rejects.toThrow(/exception.decide/);
  });

  it("holds the site at its pin, unverified, and blocks its invoices until a second person approves", async () => {
    const r = await resolve(HANNAH, ask());
    expect(r.json()).toMatchObject({ outcome: "held", exception: "EXC-000003" });
    const site = r.json().recordId as string;
    const [s] = await q("SELECT uprn, latitude::float lat, exception_id FROM sites WHERE id = $1", [site]);
    expect(s).toMatchObject({ uprn: null, lat: pin.latitude });
    // An invoice for the site: a seeded draft moved to it, approved by Helen, inside a transaction that is rolled back.
    const [inv] = await q("SELECT id FROM invoices WHERE currency = 'GBP' AND status = 'draft' AND net_total BETWEEN 1 AND 4000 LIMIT 1");
    expect(inv).toBeDefined();
    const tryApprove = async () => {
      const c = await db.owner.connect();
      try {
        await c.query("BEGIN");
        await c.query("UPDATE fm.invoices SET site_id = $2 WHERE id = $1", [inv.id, site]);
        await c.query("UPDATE fm.invoices SET status = 'approved', approved_by = $2, approved_at = now(), issue_date = current_date, due_date = current_date + 30 WHERE id = $1", [inv.id, id["Helen Ackroyd"]]);
        return "approved";
      } catch (err) {
        return (err as Error).message;
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
    };
    expect(await tryApprove()).toMatch(/unverified \(EXC-000003, pending\)/);
    expect((await post(`/api/registry/exceptions/${s.exception_id}/approve`, HANNAH)).statusCode).toBe(403);
    expect((await post(`/api/registry/exceptions/${s.exception_id}/approve`, PAUL)).statusCode).toBe(200);
    expect(await tryApprove()).toBe("approved");
  });

  it("is checked in the database: nobody decides their own, only a steward decides, and a decision stands", async () => {
    const [x] = await q("SELECT id FROM registry_exceptions WHERE reference = 'EXC-000002'");
    const decide = (who: string) => db.app.query("UPDATE fm.registry_exceptions SET status = 'approved', decided_by = $2, decided_at = now(), decided_device = 'x' WHERE id = $1", [x.id, id[who]]);
    await expect(decide(HANNAH)).rejects.toThrow(/data steward|check/);
    await expect(decide("Gareth Milburn")).rejects.toThrow(/data steward/);
    await expect(db.app.query("UPDATE fm.registry_exceptions SET status = 'rejected', decision_note = 'changed my mind' WHERE reference = 'EXC-000003'")).rejects.toThrow(/already been decided/);
    await expect(db.owner.query("DELETE FROM fm.registry_exceptions")).rejects.toThrow(/append-only/);
    await expect(db.owner.query("UPDATE fm.sites SET uprn = NULL WHERE name = 'Riverside Medical Centre'")).rejects.toThrow(/cannot become unverified/);
  });

  it("a rejection needs a reason and keeps the invoice block", async () => {
    const r = await resolve(HANNAH, ask({ name: "Calder Logistics Pontefract Yard", latitude: 53.69 }));
    const [x] = await q("SELECT exception_id id FROM sites WHERE id = $1", [r.json().recordId]);
    expect((await post(`/api/registry/exceptions/${x.id}/reject`, PAUL, { note: "no" })).statusCode).toBe(422);
    expect((await post(`/api/registry/exceptions/${x.id}/reject`, PAUL, { note: "The pin is in a field" })).statusCode).toBe(200);
    expect((await q("SELECT fm.site_invoice_block($1) w", [r.json().recordId]))[0].w).toMatch(/rejected/);
  });
});

describe("refreshing a source", () => {
  it("is for a data steward", async () => {
    expect((await post("/api/registry/sources/address/refresh", HANNAH)).statusCode).toBe(403);
  });

  it("takes the published addresses and matches the exception waiting for its key", async () => {
    const r = await post("/api/registry/sources/address/refresh", PAUL);
    expect(r.json()).toEqual({ version: 2, entries: 2, matched: ["EXC-000002"], conflicts: [] });
    const [s] = await q("SELECT s.uprn, s.latitude = l.latitude ok, fm.site_invoice_block(s.id) w FROM sites s JOIN site_address_lookup l USING (uprn) WHERE s.name = 'Calder Logistics Normanton Parcel Hub'");
    expect(s).toEqual({ uprn: "910000768450", ok: true, w: null });
    expect((await post("/api/registry/sources/address/refresh", PAUL)).json()).toMatchObject({ entries: 0, matched: [] });
  });

  it("leaves an exception open when its key already belongs to another record", async () => {
    await resolve(HANNAH, { kind: "address", customerId: customer[CALDER], hold: { name: "Calder Logistics Duplicate Yard", reason: "Thinks the reference is new", expectedKey: "910000418273", latitude: 53.6, longitude: -1.4 } });
    const r = (await post("/api/registry/sources/address/refresh", PAUL)).json();
    expect(r.matched).toEqual([]);
    expect(r.conflicts[0].why).toMatch(/already has a site/);
  });

  it("renames an organisation when the register does, logging the old and new names", async () => {
    expect((await post("/api/registry/sources/company/refresh", PAUL)).json().entries).toBe(2);
    const [e] = await q("SELECT payload FROM registry_events WHERE event_type = 'entry_changed'");
    expect(e.payload.before.name).toMatch(/Commercial Garage Ltd$/);
    expect(e.payload.after.name).toMatch(/Fleet Garage Ltd$/);
    expect((await q("SELECT count(*)::int n FROM registry_organisations WHERE name = $1", [e.payload.after.name]))[0].n).toBe(1);
  });
});

describe("the registry log and the screen", () => {
  it("is append-only and stays valid through all of this", async () => {
    await expect(db.owner.query("UPDATE fm.registry_events SET payload = '{}'")).rejects.toThrow(/append-only/);
    await expect(db.app.query("DELETE FROM fm.registry_events")).rejects.toThrow(/permission denied/);
    const chains = (await server.inject({ method: "GET", url: "/api/integrity" })).json().chains as { table_name: string; valid: boolean }[];
    expect(chains.map((c) => c.table_name)).toContain("registry_events");
    expect(chains.every((c) => c.valid)).toBe(true);
  });

  it("serves the overview and search", async () => {
    const d = (await server.inject({ method: "GET", url: "/api/registry" })).json();
    expect(d.sources).toHaveLength(4);
    expect(d.people.find((p: { name: string }) => p.name === PAUL)).toMatchObject({ manage: "all", decide: true });
    const s = (await server.inject({ method: "GET", url: "/api/registry/search?kind=company&q=osmond" })).json();
    expect(s.results).toEqual([expect.objectContaining({ key: "12047731", record: null })]);
  });
});
