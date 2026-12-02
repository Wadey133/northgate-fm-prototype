// Fraud detection, the alert workflow, the auditor's read-only tools and the demo-only tamper control.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { LiveHub } from "../server/src/live.js";
import { FraudDetector } from "../server/src/fraud/detector.js";
import { RULES } from "../server/src/fraud/rules.js";
import { freshDatabase, withDb } from "./helpers.js";
import { completeJob } from "./journey.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let live: LiveHub;
let detector: FraudDetector;
let server: FastifyInstance;
let users: Record<string, string>;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_fraud");
  live = new LiveHub(withDb(process.env.DATABASE_URL as string, "northgate_test_fraud"));
  await live.start();
  detector = new FraudDetector(db.app);
  await detector.start(live);
  server = buildApp({ read: db.read, write: db.app, live, demoOwner: db.owner });
  users = Object.fromEntries((await db.owner.query("SELECT display_name, id FROM users")).rows.map((u) => [u.display_name, u.id]));
});
afterAll(async () => {
  detector?.stop();
  await server?.close();
  await live?.stop();
  await db?.close();
});

const as = (name: string) => ({ "x-acting-user": users[name] as string, "x-device-id": "laptop-test-01" });
const fraudAlerts = async () => (await db.owner.query("SELECT alert_type, summary, dedupe_key, job_id, invoice_id FROM alerts WHERE alert_type LIKE 'fraud%' AND alert_type NOT LIKE 'fraud_van_%' ORDER BY raised_at")).rows; // van misuse checks: fleet-misuse.test.ts
const waitFor = async (fn: () => Promise<boolean>, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
};

describe("fraud detection", () => {
  it("flags exactly the two seeded anomalies at start-up", async () => {
    const a = await fraudAlerts();
    expect(a.map((x) => x.alert_type).sort()).toEqual(["fraud_approval_limit", "fraud_time_claim"]);
    const time = a.find((x) => x.alert_type === "fraud_time_claim")!;
    expect(time.summary).toMatch(/Dan Whitaker/);
    expect(time.summary).toMatch(/km from the site/);
    const limit = a.find((x) => x.alert_type === "fraud_approval_limit")!;
    expect(limit.summary).toMatch(/£4,985\.00/);
  });

  it("never raises the same alert twice", async () => {
    const raised = await detector.run();
    expect(Object.values(raised ?? {}).reduce((s, n) => s + n, 0)).toBe(0);
  });

  it("flags a new off-site time claim from the phone within seconds", async () => {
    const jobs = (await server.inject({ method: "GET", url: "/api/engineer/today" })).json().jobs;
    const homeArrival = { lat: 53.8231, lng: -1.5794 }; // Sam's home area, about 2 km from Riverside
    await completeJob(server, jobs[0].id, { arriveAt: homeArrival, parts: [{ code: "NG-BLR-0101", qty: 1 }] });
    const flagged = await waitFor(async () => (await db.owner.query("SELECT 1 FROM alerts WHERE dedupe_key = $1", [`time_claim:${jobs[0].id}`])).rowCount === 1);
    expect(flagged).toBe(true);
  });

  it("flags self-approval and parts with no matching job when those controls are bypassed (rolled back)", async () => {
    const c = await db.owner.connect();
    try {
      await c.query("BEGIN");
      // Rule 3: force an invoice to be approved by the person who scheduled its job.
      await c.query("ALTER TABLE invoices DISABLE TRIGGER enforce_rules");
      await c.query("ALTER TABLE invoices DISABLE TRIGGER enforce_approver_capability"); // the scheduler holds no approval capability either
      const inv = (await c.query(`SELECT i.id, j.scheduled_by FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id JOIN jobs j ON j.id = l.job_id WHERE i.status = 'sent' AND i.second_approved_by IS NULL LIMIT 1`)).rows[0];
      await c.query("UPDATE invoices SET approved_by = $2 WHERE id = $1", [inv.id, inv.scheduled_by]);
      expect((await c.query(RULES.find((r) => r.type === "fraud_self_approval")!.sql, ["-infinity"])).rowCount).toBe(1);
      // Rule 4: a part leaves a van for a job with no part-used event.
      const job = (await c.query(`SELECT j.id, e.van_id, e.user_id FROM jobs j JOIN engineers e ON e.id = j.scheduled_engineer_id WHERE j.status = 'completed' LIMIT 1`)).rows[0];
      await c.query(
        `INSERT INTO stock_movements (part_id, from_type, from_van_id, to_type, quantity, unit_cost, job_id, reason, occurred_at, user_id, device_id, idempotency_key)
         SELECT id, 'van', $2, 'site', 3, unit_cost, $1, 'test', now(), $3, 'test', 'test:' || gen_random_uuid() FROM parts WHERE catalogue_code = 'NG-PMP-0203'`, [job.id, job.van_id, job.user_id]);
      const r = await c.query(RULES.find((r) => r.type === "fraud_orphan_parts")!.sql, ["-infinity"]);
      expect(r.rowCount).toBe(1);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});

describe("alert workflow", () => {
  it("scopes alerts: Hannah sees her customers' alerts, the board sees all", async () => {
    const hannah = (await server.inject({ method: "GET", url: "/api/alerts?scope=manager", headers: as("Hannah Lowther") })).json();
    expect(hannah.alerts.map((a: { type: string }) => a.type)).toContain("fraud_time_claim");
    expect(hannah.alerts.map((a: { type: string }) => a.type)).not.toContain("fraud_approval_limit");
    const board = (await server.inject({ method: "GET", url: "/api/alerts?scope=board" })).json();
    expect(board.alerts.length).toBeGreaterThanOrEqual(2);
    expect(board.alerts.find((a: { type: string }) => a.type === "fraud_time_claim").evidence.arrivals.length).toBeGreaterThan(0);
  });

  it("assigns a reviewer and marks as explained, with a required explanation, and logs both", async () => {
    const board = (await server.inject({ method: "GET", url: "/api/alerts?scope=board" })).json();
    const a = board.alerts.find((x: { type: string }) => x.type === "fraud_approval_limit");
    const reviewers = (await server.inject({ method: "GET", url: "/api/alerts/reviewers" })).json().reviewers;
    const reviewer = reviewers.find((r: { name: string }) => r.name === "Nadia Qureshi"); // the Fraud reviewer (alert.review)
    expect((await server.inject({ method: "POST", url: `/api/alerts/${a.id}/assign`, payload: { scope: "board" } })).statusCode).toBe(422);
    expect((await server.inject({ method: "POST", url: `/api/alerts/${a.id}/assign`, payload: { scope: "board", reviewerId: reviewer.id, note: "Please check the compressor price" } })).statusCode).toBe(200);
    expect((await server.inject({ method: "POST", url: `/api/alerts/${a.id}/explain`, payload: { scope: "board", note: "short" } })).statusCode).toBe(422);
    expect((await server.inject({ method: "POST", url: `/api/alerts/${a.id}/assign`, headers: as("Priya Raman"), payload: { reviewerId: reviewer.id } })).statusCode).toBe(403);
    expect((await server.inject({ method: "POST", url: `/api/alerts/${a.id}/explain`, payload: { scope: "board", note: "Supplier price rise confirmed on the trade counter invoice" } })).statusCode).toBe(200);
    const row = (await db.owner.query("SELECT status, resolution, assigned_to FROM alerts WHERE id = $1", [a.id])).rows[0];
    expect(row).toMatchObject({ status: "resolved", resolution: "explained", assigned_to: reviewer.id });
    const actions = (await db.owner.query("SELECT action FROM alert_actions WHERE alert_id = $1 ORDER BY created_at", [a.id])).rows.map((x) => x.action);
    expect(actions).toEqual(["assigned", "explained"]);
    await expect(db.owner.query("UPDATE alert_actions SET note = 'x'")).rejects.toThrow(/append-only/);
  });
});

describe("auditor", () => {
  it("verifies every job event and ledger entry, with the real count", async () => {
    const v = (await server.inject({ method: "GET", url: "/api/audit/verify" })).json();
    const n = (await db.owner.query("SELECT (SELECT count(*) FROM job_events) + (SELECT count(*) FROM ledger_entries) AS n")).rows[0].n;
    expect(v.valid).toBe(true);
    expect(v.total).toBe(Number(n));
  });

  it("shows a balanced trial balance as at a past date that matches the ledger on that date", async () => {
    const o = (await server.inject({ method: "GET", url: "/api/audit/overview?asAt=2026-06-30" })).json();
    expect(o.totals.debit).toBeCloseTo(o.totals.credit, 2);
    const n = (await db.owner.query("SELECT count(*)::int n FROM ledger_entries WHERE posted_at < ('2026-07-01'::timestamp AT TIME ZONE 'Europe/London')")).rows[0].n;
    expect(o.counts.ledgerEntries).toBe(n);
    expect(o.invoices.reduce((s: number, x: { count: number }) => s + x.count, 0)).toBeGreaterThan(0);
  });

  it("filters the ledger and exports exactly those rows to CSV", async () => {
    const l = (await server.inject({ method: "GET", url: "/api/audit/ledger?account=3310&limit=5" })).json();
    expect(l.rows.every((r: { account_code: string }) => r.account_code === "3310")).toBe(true);
    const file = await server.inject({ method: "GET", url: "/api/audit/ledger.csv?account=3310" });
    expect(file.headers["content-type"]).toMatch(/text\/csv/);
    const lines = file.body.trim().split(/\r\n/);
    expect(lines[0]).toMatch(/^seq,posted_at,entity_code,currency,account_code/);
    expect(lines.length - 1).toBe(l.total);
  });

  it("draws a reproducible sample of 10 with evidence packs, and the pack shows the anomaly's exception", async () => {
    const a = (await server.inject({ method: "GET", url: "/api/audit/sample?seed=777" })).json();
    const b = (await server.inject({ method: "GET", url: "/api/audit/sample?seed=777" })).json();
    expect(a.invoices).toHaveLength(10);
    expect(a.invoices.map((x: { number: string }) => x.number)).toEqual(b.invoices.map((x: { number: string }) => x.number));
    // A job invoice has nine checks or more; a contract fee invoice (23a/23b) has eight, one of them the planned visits.
    for (const inv of a.invoices as { checks: { name: string }[] }[]) {
      const isFee = inv.checks.some((c) => c.name === "Planned maintenance delivered");
      expect(inv.checks.length).toBeGreaterThanOrEqual(isFee ? 8 : 9);
    }
    const timeClaimInvoice = (await db.owner.query("SELECT i.invoice_number FROM alerts a JOIN invoices i ON i.id = a.invoice_id WHERE a.alert_type = 'fraud_time_claim' AND a.status = 'open' AND i.status <> 'draft' LIMIT 1")).rows[0].invoice_number;
    const pack = (await server.inject({ method: "GET", url: `/api/audit/packs/${timeClaimInvoice}` })).json();
    expect(pack.result).toBe("exceptions");
    expect(pack.checks.find((c: { name: string }) => c.name === "Engineer attended the site").status).toBe("fail");
    const csv = await server.inject({ method: "GET", url: "/api/audit/sample.csv?seed=777" });
    expect(csv.body.split(/\r\n/).filter(Boolean)).toHaveLength(11);
  });

  it("cannot write: the auditor's connection is read-only", async () => {
    await expect(db.read.query("INSERT INTO alerts (alert_type, severity, status, title, evidence, raised_at) VALUES ('integrity','low','open','x','{}',now())")).rejects.toThrow(/read-only/);
  });
});

describe("demo tamper control", () => {
  it("does not exist unless demo mode provides the owner pool", async () => {
    const plain = buildApp({ read: db.read, write: db.app });
    expect((await plain.inject({ method: "GET", url: "/api/demo/status" })).json()).toEqual({ enabled: false, active: [] });
    expect((await plain.inject({ method: "POST", url: "/api/demo/tamper" })).statusCode).toBe(404);
    for (const p of ["reset", "fast-forward", "trigger-fault", "trigger-fraud"]) expect((await plain.inject({ method: "POST", url: `/api/demo/${p}` })).statusCode).toBe(404);
    await plain.close();
  });

  it("tampers one ledger row, verification catches it at that row, and restore makes it whole again", async () => {
    const t = (await server.inject({ method: "POST", url: "/api/demo/tamper" })).json();
    expect(t.active).toHaveLength(1);
    const seq = t.active[0].seq;
    expect(t.active[0].after - t.active[0].before).toBeCloseTo(1000, 2);
    const broken = (await server.inject({ method: "GET", url: "/api/audit/verify" })).json();
    expect(broken.valid).toBe(false);
    const ledger = broken.chains.find((c: { table: string }) => c.table === "ledger_entries");
    expect(ledger).toMatchObject({ valid: false, firstBadSeq: seq });
    expect(ledger.problem).toMatch(/altered/);
    expect(ledger.broken.stored_hash).not.toBe(ledger.broken.recomputed_hash);
    expect((await server.inject({ method: "POST", url: "/api/demo/tamper" })).statusCode).toBe(409);
    const r = (await server.inject({ method: "POST", url: "/api/demo/restore" })).json();
    expect(r.restored).toEqual([seq]);
    expect((await server.inject({ method: "GET", url: "/api/audit/verify" })).json().valid).toBe(true);
    // The trigger is back on, and the backup table is invisible to the app.
    await expect(db.owner.query("UPDATE ledger_entries SET credit = credit WHERE seq = $1", [seq])).rejects.toThrow(/append-only/);
    await expect(db.app.query("SELECT * FROM demo_tamper_backups")).rejects.toThrow(/permission denied/);
  });
});
