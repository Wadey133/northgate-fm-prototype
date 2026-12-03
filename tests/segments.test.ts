// Nominal segments (part 3a): the chart and its account rules as in the document; one automatic code per record, in order
// and never repeated; values never deleted, re-coded or reused; who may change them; the dotted code and why a
// combination cannot be posted; and the segment log refusing changes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const id: Record<string, string> = {};

beforeAll(async () => {
  db = await freshDatabase("northgate_test_segments", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, board: { pool: db.board, translator: null } });
  for (const u of (await db.owner.query("SELECT id, display_name FROM fm.users")).rows) id[u.display_name] = u.id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const post = (url: string, name: string, payload: Record<string, unknown> = {}) =>
  server.inject({ method: "POST", url, headers: { "x-device-id": "laptop-steward-01", "x-acting-user": id[name]! }, payload });
const get = async (url: string) => (await server.inject({ method: "GET", url })).json();
const problem = async (code: string) => (await get(`/api/segments/check?code=${encodeURIComponent(code)}`)).problem as string | null;
const PAUL = "Paul Ormerod";

describe("the chart and its rules", () => {
  it("holds the document's 64 posting accounts, each with a rule for seg3 to seg8", async () => {
    const [r] = await q("SELECT (SELECT count(*)::int FROM seg2_values WHERE posting) accounts, (SELECT count(*)::int FROM account_rules) rules, (SELECT count(*)::int FROM seg2_values v WHERE posting AND (SELECT count(*) FROM account_rules a WHERE a.account_code = v.code) <> 6) incomplete");
    expect(r).toEqual({ accounts: 64, rules: 384, incomplete: 0 });
    const rules = async (a: string) => (await q("SELECT rule, limit_type FROM account_rules WHERE account_code = $1 ORDER BY slot", [a])).map((x) => `${x.rule[0]}${x.limit_type ?? ""}`).join(" ");
    expect(await rules("5120")).toBe("r r r rC r o"); // reactive income
    expect(await rules("2210")).toBe("n n n rC o n"); // trade debtors control
    expect(await rules("3110")).toBe("n n n rS o n"); // trade creditors control
    expect(await rules("2110")).toBe("n r n n n n"); // van stock
    expect(await rules("6430")).toBe("r r n o n n"); // vehicle maintenance
  });

  it("has every depot as a location", async () => {
    expect(await q("SELECT DISTINCT depot FROM vans WHERE depot NOT IN (SELECT name FROM seg4_values WHERE posting)")).toEqual([]);
  });
});

describe("automatic codes", () => {
  it("gives every record exactly one code, numbered from 1 with no gaps", async () => {
    const [r] = await q(`SELECT (SELECT count(*)::int FROM users WHERE role NOT IN ('admin','system')) users, (SELECT count(*)::int FROM seg6_values WHERE user_id IS NOT NULL) e,
      (SELECT count(*)::int FROM vans) vans, (SELECT count(*)::int FROM seg6_values WHERE van_id IS NOT NULL) v,
      (SELECT count(*)::int FROM organisation_roles) roles, (SELECT count(*)::int FROM seg6_values WHERE organisation_id IS NOT NULL) cs,
      (SELECT count(*)::int FROM jobs) jobs, (SELECT count(*)::int FROM seg7_values WHERE job_id IS NOT NULL) j,
      (SELECT count(*)::int FROM contracts) contracts, (SELECT count(*)::int FROM seg7_values WHERE contract_id IS NOT NULL) k`);
    expect([r.e, r.v, r.cs, r.j, r.k]).toEqual([r.users, r.vans, r.roles, r.jobs, r.contracts]);
    const gaps = await q(`SELECT s.sub_type FROM segment_sequences s JOIN (SELECT sub_type, code FROM seg6_values WHERE posting UNION ALL SELECT sub_type, code FROM seg7_values WHERE posting) v USING (sub_type)
      GROUP BY s.sub_type, s.last_no HAVING count(*) <> s.last_no OR max(right(v.code, 8)::bigint) <> s.last_no`);
    expect(gaps).toEqual([]);
  });

  it("gives employee numbers to everyone but the System identity, and keeps the engineers' NG numbers", async () => {
    expect(await q("SELECT role FROM users WHERE employee_no IS NULL")).toEqual([{ role: "admin" }]);
    expect((await q("SELECT e.employee_number FROM engineers e JOIN users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel'"))[0].employee_number).toBe("NG0112");
    await expect(db.owner.query("UPDATE fm.users SET employee_no = 'E99999999' WHERE display_name = 'Sam Patel'")).rejects.toThrow(/cannot be changed/);
  });

  it("puts each job under its customer's contract", async () => {
    expect(await q(`SELECT 1 FROM seg7_values v JOIN jobs j ON j.id = v.job_id JOIN sites s ON s.id = j.site_id JOIN seg7_values p ON p.code = v.parent_code
      LEFT JOIN contracts k ON k.id = p.contract_id WHERE k.customer_id IS DISTINCT FROM s.customer_id`)).toEqual([]);
  });

  it("codes a new supplier when it is created, and a customer that becomes a supplier gets both", async () => {
    const [{ last_no: before }] = await q("SELECT last_no::int FROM segment_sequences WHERE sub_type = 'S'");
    expect((await post("/api/registry/resolve", PAUL, { kind: "company", key: "13590274", role: "supplier" })).statusCode).toBe(201);
    const [v] = await q("SELECT code, name, parent_code FROM seg6_values WHERE name = 'Larkholme Water Hygiene Ltd'");
    expect(v).toEqual({ code: `S${String(before + 1).padStart(8, "0")}`, name: "Larkholme Water Hygiene Ltd", parent_code: "S00000000" });
    expect((await q("SELECT array_agg(sub_type ORDER BY sub_type) t FROM seg6_values WHERE name = 'Calder Logistics Group plc'"))[0].t).toEqual(["C", "S"]);
  });

  it("follows a renamed organisation, keeping its code", async () => {
    const [was] = await q("SELECT v.code, v.name FROM seg6_values v JOIN registry_organisations o ON o.id = v.organisation_id JOIN registry_source_updates u ON u.key = o.company_number WHERE u.source_code = 'company'");
    expect((await post("/api/registry/sources/company/refresh", PAUL)).statusCode).toBe(200);
    const [now] = await q("SELECT name FROM seg6_values WHERE code = $1", [was.code]);
    expect(was.name).toMatch(/Commercial Garage Ltd$/);
    expect(now.name).toMatch(/Fleet Garage Ltd$/);
  });
});

describe("the dotted code", () => {
  const good = async () => {
    // A job and its own customer: since 20c a contract or job must be the customer's.
    const [r] = await q(`SELECT c.code c, j.code j FROM seg7_values j JOIN jobs jb ON jb.id = j.job_id JOIN sites st ON st.id = jb.site_id JOIN customers cu ON cu.id = st.customer_id
      JOIN seg6_values c ON c.organisation_id = cu.organisation_id AND c.sub_type = 'C' ORDER BY c.code, j.code LIMIT 1`);
    return { c: r.c as string, j: r.j as string };
  };
  it("joins eight segments, a blank as an empty slot", async () => {
    expect((await q("SELECT fm.account_code('NFMUK','2510',NULL,NULL,NULL,NULL,NULL,NULL) c"))[0].c).toBe("NFMUK.2510......");
  });

  it("accepts a code that meets its account's rules", async () => {
    const { c, j } = await good();
    expect(await problem(`NFMUK.5120.1110.LE01.MEC.${c}.${j}.`)).toBeNull();
    expect(await problem("NFMUK.2510......")).toBeNull();
    expect(await problem("NFMUK.2440......NFMIE")).toBeNull();
  });

  it("says why any other cannot be posted", async () => {
    const { c, j } = await good();
    expect(await problem("NFMUK.2510")).toMatch(/eight segments/);
    expect(await problem(".2510......")).toMatch(/Company .* always required/);
    expect(await problem("NFMUK.9999......")).toMatch(/does not exist/);
    expect(await problem("NFMUK.2500......")).toMatch(/summary value/);
    expect(await problem(`NFMUK.5120.1110.LE01.MEC..${j}.`)).toMatch(/needs a customer/);
    expect(await problem(`NFMUK.5120.1110.LE01.MEC.S00000001.${j}.`)).toMatch(/takes a customer/);
    expect(await problem(`NFMUK.5120.1110.LE01.GRN.${c}.${j}.`)).toMatch(/retired/);
    expect(await problem("NFMUK.2510.2100.....")).toMatch(/does not use cost centre/);
    expect(await problem("NFMUK.2440......NFMUK")).toMatch(/partner cannot be the posting company/);
  });
});

describe("changing values", () => {
  it("is for the data steward", async () => {
    expect((await post("/api/segments/3/values", "Leanne Garside", { code: "2600", name: "Legal", parent: "2000" })).statusCode).toBe(403);
  });

  it("adds a list value under a summary value, and an account with another's type and rules", async () => {
    expect((await post("/api/segments/3/values", PAUL, { code: "2600", name: "Legal", parent: "2000" })).statusCode).toBe(201);
    expect((await post("/api/segments/3/values", PAUL, { code: "2601", name: "Contracts", parent: "2600" })).statusCode).toBe(422); // a posting value can't be a parent
    expect((await post("/api/segments/3/values", PAUL, { code: "26.00", name: "Dotted", parent: "2000" })).statusCode).toBe(422);
    expect((await post("/api/segments/2/values", PAUL, { code: "6460", name: "Tolls", parent: "6400", like: "6450" })).statusCode).toBe(201);
    expect(await q("SELECT slot, rule, limit_type FROM account_rules WHERE account_code = '6460' ORDER BY slot")).toEqual(await q("SELECT slot, rule, limit_type FROM account_rules WHERE account_code = '6450' ORDER BY slot"));
  });

  it("gives a project the next code, whatever is asked for", async () => {
    expect((await post("/api/segments/6/values", PAUL, { code: "P55555555", name: "Holmewood boiler replacement" })).json().code).toBe("P00000002");
  });

  it("never lets a person make or change a code that follows a record", async () => {
    expect((await post("/api/segments/7/values", PAUL, { code: "J-000099999", name: "Made up" })).statusCode).toBe(409);
    expect((await post("/api/segments/6/values/E00000001/rename", PAUL, { name: "Somebody else" })).statusCode).toBe(409);
    await expect(db.app.query("INSERT INTO fm.seg6_values (code, name, sub_type, user_id) VALUES ('E99999999', 'Made up', 'E', $1)", [id["Craig Moorhouse"]])).rejects.toThrow(/made automatically/);
    await expect(db.app.query("SELECT fm.next_segment_code('C')")).rejects.toThrow(/permission denied/);
  });

  it("renames, and retires once with a reason; a retired code is never reused", async () => {
    expect((await post("/api/segments/3/values/2600/rename", PAUL, { name: "Legal and compliance" })).statusCode).toBe(200);
    expect((await post("/api/segments/3/values/2600/retire", PAUL, { reason: "no" })).statusCode).toBe(422);
    expect((await post("/api/segments/3/values/2600/retire", PAUL, { reason: "Merged into Finance" })).statusCode).toBe(200);
    expect((await post("/api/segments/3/values/2600/retire", PAUL, { reason: "Once more" })).statusCode).toBe(409);
    expect((await post("/api/segments/3/values", PAUL, { code: "2600", name: "Legal", parent: "2000" })).json().error).toMatch(/never reused/);
    expect((await post("/api/segments/3/values/1100/retire", PAUL, { reason: "Still has teams under it" })).statusCode).toBe(409);
  });

  it("is held to this by the database", async () => {
    await expect(db.owner.query("DELETE FROM fm.seg3_values WHERE code = '2600'")).rejects.toThrow(/never deleted/);
    await expect(db.owner.query("UPDATE fm.seg3_values SET code = '2699' WHERE code = '2600'")).rejects.toThrow(/cannot be changed/);
    await expect(db.owner.query("UPDATE fm.seg3_values SET retired_at = NULL, retired_by = NULL WHERE code = '2600'")).rejects.toThrow(/stays retired/);
    await expect(db.app.query("INSERT INTO fm.seg4_values (code, name) VALUES ('A.B', 'Dotted')")).rejects.toThrow(/check/);
    await expect(db.owner.query("UPDATE fm.account_rules SET rule = 'optional' WHERE account_code = '2210'")).rejects.toThrow(/append-only/);
  });
});

describe("the segment log", () => {
  it("has every change by a person, is append-only, and verifies with the other chains", async () => {
    expect((await q("SELECT array_agg(event_type || ' ' || code ORDER BY seq) e FROM segment_events"))[0].e).toEqual([
      "value_added GRN", "value_renamed GRN", "value_added P00000001", "value_retired GRN",
      "rule_added SR-0001", "rule_added SR-0002", "rule_added SR-0003", "rule_added SR-0004", "rule_added SR-0005", // 20c
      "value_added 2600", "value_added 6460", "value_added P00000002", "value_renamed 2600", "value_retired 2600"]);
    await expect(db.owner.query("UPDATE fm.segment_events SET payload = '{}'")).rejects.toThrow(/append-only/);
    await expect(db.app.query("DELETE FROM fm.segment_events")).rejects.toThrow(/permission denied/);
    const chains = (await get("/api/integrity")).chains as { table_name: string; valid: boolean }[];
    expect(chains).toHaveLength(10);
    expect(chains.every((c) => c.valid)).toBe(true);
  });

  it("serves the overview and a searched list", async () => {
    const d = await get("/api/segments");
    expect(d.definitions.map((x: { name: string }) => x.name)).toEqual(["Company", "Natural account", "Cost centre", "Location", "Service line", "Sub-analysis", "Contract or job", "Intercompany"]);
    const v = await get("/api/segments/6/values?q=Sam%20Patel&type=E");
    expect(v.values.filter((x: { posting: boolean }) => x.posting)).toEqual([expect.objectContaining({ name: "Sam Patel", type: "E" })]);
    // The job list is cut short, but always has the contracts, so every job shows under its own.
    const jobs = (await get("/api/segments/7/values")).values as { code: string; parent: string | null; posting: boolean }[];
    const codes = new Set(jobs.map((x) => x.code));
    expect(jobs.filter((x) => x.code.startsWith("J-") && x.posting && !codes.has(x.parent ?? ""))).toEqual([]);
  });
});
