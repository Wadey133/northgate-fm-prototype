// Roles and capabilities (access part 1): the matrix from the document held as data; everyone's roles; the database's
// capability check on invoice approvals; a change asked by one Superuser and approved by another, sealed in the access
// log; the rules nobody can get round (own access, own request, six Superusers, an External auditor's end date); and
// the access history refusing changes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { MATRIX } from "../server/src/access/matrix.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const id: Record<string, string> = {};

beforeAll(async () => {
  db = await freshDatabase("northgate_test_access", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, board: { pool: db.board, translator: null } });
  for (const u of (await db.owner.query("SELECT id, display_name FROM fm.users")).rows) id[u.display_name] = u.id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const can = async (name: string, cap: string) => (await q("SELECT fm.can($1, $2) s", [id[name], cap]))[0].s as string | null;
const as = (name: string) => ({ "x-device-id": "laptop-test-01", "x-acting-user": id[name]! });
const post = (url: string, name: string, payload: Record<string, unknown>) => server.inject({ method: "POST", url, headers: as(name), payload });

describe("the matrix", () => {
  it("holds the document's 20 roles plus Fleet manager, 52 capabilities plus one for fleet, one for archiving and two for van damage, and every grant", async () => {
    const [r] = await q("SELECT (SELECT count(*)::int FROM roles) roles, (SELECT count(*)::int FROM capabilities) caps, (SELECT count(*)::int FROM role_capabilities_current WHERE level <> '-') grants");
    expect(r).toEqual({ roles: 21, caps: 56, grants: MATRIX.length });
  });

  it("gives each person the capabilities of their roles", async () => {
    expect(await can("Hannah Lowther", "invoice.approve")).toBe("own");
    expect(await can("Hannah Lowther", "invoice.approve_second")).toBeNull();
    expect(await can("Helen Ackroyd", "invoice.approve")).toBe("all");
    expect(await can("Gareth Milburn", "invoice.approve_second")).toBe("all");
    expect(await can("Gareth Milburn", "invoice.approve")).toBeNull();
    expect(await can("Joanne Kettlewell", "batch.stage_transaction")).toBe("all"); // Scheduler and Data IO operator
    expect(await can("Joanne Kettlewell", "batch.approve_transaction")).toBeNull();
    expect(await can("Oliver Pemberton", "ledger.read")).toBe("sample"); // External auditor
    expect(await can("Fiona Ashworth", "role.grant")).toBe("all"); // Superuser
    expect(await can("Craig Moorhouse", "role.grant")).toBeNull(); // Platform admin cannot grant roles
  });

  it("checks invoice approvals in the database: no first approval from a Finance director, no second from a client manager", async () => {
    const [draft] = await q("SELECT i.id FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.status = 'draft' AND i.currency = 'GBP' AND c.client_manager_id = $1 LIMIT 1", [id["Hannah Lowther"]]);
    await expect(db.app.query("UPDATE fm.invoices SET status = 'approved', approved_by = $2, approved_at = now(), issue_date = current_date, due_date = current_date + 30 WHERE id = $1", [draft.id, id["Gareth Milburn"]]))
      .rejects.toThrow(/invoice.approve/);
    await expect(db.app.query("UPDATE fm.invoices SET status = 'approved', approved_by = $2, approved_at = now(), issue_date = current_date, due_date = current_date + 30 WHERE id = $1", [draft.id, id["Priya Raman"]]))
      .rejects.toThrow(/own customers/);
  });
});

describe("an access change", () => {
  let request = "";
  it("is asked for by one Superuser and waits for another", async () => {
    const r = await post("/api/access/requests", "Fiona Ashworth", { kind: "grant", userId: id["Leanne Garside"], role: "transaction_loader", reason: "Cover for month-end loads" });
    expect(r.statusCode).toBe(201);
    request = r.json().id;
    expect(await can("Leanne Garside", "batch.load_transaction")).toBeNull(); // nothing changes yet
    expect((await post(`/api/access/requests/${request}/approve`, "Fiona Ashworth", {})).statusCode).toBe(409); // not her own request
  });

  it("is applied when the second Superuser approves, and both steps are in the sealed access log", async () => {
    const r = await post(`/api/access/requests/${request}/approve`, "Nikhil Brar", {});
    expect(r.statusCode).toBe(200);
    expect(await can("Leanne Garside", "batch.load_transaction")).toBe("all");
    const log = await q("SELECT event_type, u.display_name who FROM access_events a JOIN users u ON u.id = a.user_id WHERE request_id = $1 ORDER BY seq", [request]);
    expect(log).toEqual([{ event_type: "requested", who: "Fiona Ashworth" }, { event_type: "approved", who: "Nikhil Brar" }, { event_type: "granted", who: "Nikhil Brar" }]);
    expect((await q("SELECT * FROM fm.verify_chain('access_events')"))[0].valid).toBe(true);
  });

  it("can remove a role the same way", async () => {
    const [pr] = await q("SELECT id FROM person_roles WHERE user_id = $1 AND role_code = 'transaction_loader' AND ends_at IS NULL", [id["Leanne Garside"]]);
    const r = await post("/api/access/requests", "Nikhil Brar", { kind: "remove", userId: id["Leanne Garside"], personRoleId: pr.id, reason: "Month-end cover finished" });
    expect((await post(`/api/access/requests/${r.json().id}/approve`, "Fiona Ashworth", {})).statusCode).toBe(200);
    expect(await can("Leanne Garside", "batch.load_transaction")).toBeNull();
  });

  it("can be rejected, with a reason", async () => {
    const [pending] = await q("SELECT id FROM role_requests WHERE status = 'pending'");
    expect((await post(`/api/access/requests/${pending.id}/reject`, "Nikhil Brar", { note: "no" })).statusCode).toBe(422);
    expect((await post(`/api/access/requests/${pending.id}/reject`, "Nikhil Brar", { note: "Ask the Finance director first" })).statusCode).toBe(200);
  });
});

describe("rules nobody gets round", () => {
  it("only Superusers ask, and nobody changes their own access", async () => {
    expect((await post("/api/access/requests", "Craig Moorhouse", { kind: "grant", userId: id["Imran Sadiq"], role: "gl_clerk", reason: "Help at month end" })).statusCode).toBe(403);
    expect((await post("/api/access/requests", "Fiona Ashworth", { kind: "grant", userId: id["Fiona Ashworth"], role: "finance_director", reason: "Just in case" })).statusCode).toBe(409);
    await expect(db.app.query(`INSERT INTO fm.role_requests (reference, kind, user_id, role_code, reason, requested_by, requested_device) VALUES ('ACC-999999', 'grant', $1, 'gl_clerk', 'Direct insert', $2, 'x')`,
      [id["Imran Sadiq"], id["Craig Moorhouse"]])).rejects.toThrow(/Superuser/);
  });

  it("an External auditor's access must have an end date", async () => {
    const r = await post("/api/access/requests", "Fiona Ashworth", { kind: "grant", userId: id["Imran Sadiq"], role: "external_auditor", reason: "Second auditor for the fieldwork" });
    expect(r.statusCode).toBe(422);
    await expect(db.app.query("INSERT INTO fm.person_roles (user_id, role_code, starts_at) VALUES ($1, 'external_auditor', now())", [id["Imran Sadiq"]])).rejects.toThrow(/check/);
  });

  it("no more than six Superusers, enforced by the database", async () => {
    const c = await db.owner.connect();
    try {
      await c.query("BEGIN");
      for (const n of ["Owen Bradshaw", "Paul Ormerod", "Imran Sadiq", "Craig Moorhouse", "Nadia Qureshi"]) await c.query("INSERT INTO fm.superusers (user_id, since) VALUES ($1, now())", [id[n]]);
      await expect(c.query("COMMIT")).rejects.toThrow(/six/);
    } finally {
      await c.query("ROLLBACK").catch(() => undefined);
      c.release();
    }
  });

  it("role grants are never edited or deleted, and the access log is append-only", async () => {
    const [pr] = await q("SELECT id FROM person_roles WHERE user_id = $1 LIMIT 1", [id["Hannah Lowther"]]);
    await expect(db.owner.query("UPDATE fm.person_roles SET role_code = 'finance_director' WHERE id = $1", [pr.id])).rejects.toThrow(/cannot be changed/);
    await expect(db.owner.query("DELETE FROM fm.person_roles WHERE id = $1", [pr.id])).rejects.toThrow(/never deleted/);
    await expect(db.owner.query("UPDATE fm.access_events SET payload = '{}'")).rejects.toThrow(/append-only|not allowed|reject/i);
    await expect(db.app.query("DELETE FROM fm.access_events")).rejects.toThrow(/permission denied/);
  });
});

describe("the screen's data", () => {
  it("lists people with their roles, the Superusers and the waiting requests", async () => {
    const d = (await server.inject({ method: "GET", url: "/api/access" })).json();
    expect(d.superusers.map((s: { name: string }) => s.name).sort()).toEqual(["Fiona Ashworth", "Nikhil Brar"]);
    expect(d.people.find((p: { name: string }) => p.name === "Joanne Kettlewell").roles.map((r: { role: string }) => r.role).sort()).toEqual(["dataio_operator", "scheduler"]);
    expect(d.engineers).toBeGreaterThan(400);
    expect(d.matrix.length).toBe(MATRIX.length);
  });
});
