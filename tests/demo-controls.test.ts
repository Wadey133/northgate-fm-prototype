// Demo-mode controls behind the settings icon: fast forward, trigger fault, trigger fraud alert and reset.
// Also proves the fraud detector stays quiet about seeded history until the trigger, while still checking new activity.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { LiveHub } from "../server/src/live.js";
import { FraudDetector } from "../server/src/fraud/detector.js";
import { SensorSimulator } from "../server/src/building/simulator.js";
import { freshDatabase, withDb } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let live: LiveHub;
let detector: FraudDetector;
let simulator: SensorSimulator;
let server: FastifyInstance;
let seededFaults = 0;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_demo");
  live = new LiveHub(withDb(process.env.DATABASE_URL as string, "northgate_test_demo"));
  await live.start();
  detector = new FraudDetector(db.app, () => undefined, { onlyNewActivity: true });
  await detector.start(live);
  simulator = new SensorSimulator(db.app);
  server = buildApp({ read: db.read, write: db.app, live, detector, simulator, demoOwner: db.owner });
  seededFaults = Number((await db.owner.query("SELECT count(*) n FROM sensor_faults WHERE cleared_at IS NULL")).rows[0].n);
}, 120_000);
afterAll(async () => {
  detector?.stop();
  simulator?.stop();
  await server?.close();
  await live?.stop();
  await db?.close();
});

const post = (path: string) => server.inject({ method: "POST", url: `/api/demo/${path}` });
const count = async (sql: string) => Number((await db.owner.query(sql)).rows[0].n);
// The job and invoice fraud checks (the van misuse checks, fraud_van_*, are seeded already raised: see fleet-misuse.test.ts).
const fraudCount = () => count("SELECT count(*) n FROM alerts WHERE alert_type LIKE 'fraud%' AND alert_type NOT LIKE 'fraud_van_%'");

describe("demo controls", () => {
  it("are only offered in demo mode", async () => {
    const plain = buildApp({ read: db.read, write: db.app });
    expect((await plain.inject({ method: "POST", url: "/api/demo/fast-forward" })).statusCode).toBe(404);
    await plain.close();
  });

  it("keep seeded anomalies dormant until 'Trigger fraud alert', then raise them once", async () => {
    await detector.run();
    expect(await fraudCount()).toBe(0);
    const r = await post("trigger-fraud");
    expect(r.statusCode).toBe(200);
    expect(await fraudCount()).toBeGreaterThanOrEqual(2);
    const again = await post("trigger-fraud");
    expect(again.json().message).toMatch(/^No new/);
  });

  it("fast forward walks Sam's first job through every step, writing real hashed events", async () => {
    const before = await count("SELECT count(*) n FROM job_events");
    const seen: string[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await post("fast-forward");
      expect(r.statusCode).toBe(200);
      const body = r.json() as { job: string; completed: string; next: string | null };
      seen.push(body.completed);
      if (body.next === null || body.completed === "Leave") break;
    }
    expect(seen).toEqual(["Prepare", "Travel", "Arrive", "Checklist", "Work", "Sign off", "Leave"]);
    expect(await count("SELECT count(*) n FROM job_events")).toBeGreaterThan(before + 10);
    expect(await count("SELECT count(*) n FROM job_events WHERE device_id = 'demo-fast-forward'")).toBeGreaterThan(10);
    // Sign-off built the draft invoice and certificate, as a real sign-off would.
    // Sam's first job's reference depends on the day the data was built, so take it from the seed's facts.
    const firstJob = db.facts.samJobRefs[0];
    expect(Number((await db.owner.query("SELECT count(DISTINCT i.id) n FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id JOIN jobs j ON j.id = l.job_id WHERE j.reference = $1", [firstJob])).rows[0].n)).toBe(1);
    const chain = (await db.owner.query("SELECT bool_and(valid) ok FROM verify_chain('job_events')")).rows[0];
    expect(chain.ok).toBe(true);
    // work_end on the boiler clears its seeded lockout (the running simulator does this on the live notification).
    await simulator.clearFinishedFaults();
    expect(await count("SELECT count(*) n FROM sensor_faults f JOIN assets a ON a.id = f.asset_id WHERE a.tag = 'B-01' AND f.cleared_at IS NULL AND a.site_id = (SELECT id FROM sites WHERE name = 'Riverside Medical Centre')")).toBe(0);
  }, 60_000);

  it("trigger fault puts Riverside Boiler 1 into lockout with a critical alert, once", async () => {
    const r = await post("trigger-fault");
    expect(r.statusCode).toBe(200);
    expect(await count("SELECT count(*) n FROM sensor_faults f JOIN assets a ON a.id = f.asset_id WHERE a.tag = 'B-01' AND f.cleared_at IS NULL AND a.site_id = (SELECT id FROM sites WHERE name = 'Riverside Medical Centre')")).toBeGreaterThan(0);
    expect(await count("SELECT count(*) n FROM alerts WHERE alert_type = 'sensor_threshold' AND severity = 'critical'")).toBeGreaterThan(0);
    expect((await post("trigger-fault")).statusCode).toBe(409);
  });

  it("reset rebuilds the day: Sam's jobs back at the start, the seeded faults restored, alerts gone", async () => {
    const r = await post("reset");
    expect(r.statusCode).toBe(200);
    expect(await fraudCount()).toBe(0);
    expect(await count("SELECT count(*) n FROM job_events WHERE device_id = 'demo-fast-forward'")).toBe(0);
    expect(await count("SELECT count(*) n FROM sensor_faults WHERE cleared_at IS NULL")).toBe(seededFaults);
    // The watermark moved: the seeded anomalies stay dormant again after a reset.
    await detector.run();
    expect(await fraudCount()).toBe(0);
  }, 120_000);
});
