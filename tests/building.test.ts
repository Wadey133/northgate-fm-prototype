// Building view: schematic layout for every site, reading rules, the simulator's fault story, Raise job, health score.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { layoutSchematic } from "../server/src/building/layout.js";
import { SensorSimulator } from "../server/src/building/simulator.js";
import { evaluate } from "../server/src/building/thresholds.js";
import { freshDatabase } from "./helpers.js";
import { completeJob } from "./journey.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
let sim: SensorSimulator;
let sites: Record<string, string>;
let users: Record<string, string>;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_building");
  sim = new SensorSimulator(db.app);
  await sim.tick("all");
  server = buildApp({ read: db.read, write: db.app, simulator: sim });
  sites = Object.fromEntries((await db.owner.query("SELECT name, id FROM sites")).rows.map((s) => [s.name, s.id]));
  users = Object.fromEntries((await db.owner.query("SELECT display_name, id FROM users")).rows.map((u) => [u.display_name, u.id]));
});
afterAll(async () => {
  sim?.stop();
  await server?.close();
  await db?.close();
});

const as = (name: string) => ({ "x-acting-user": users[name] as string, "x-device-id": "laptop-test-02" });
const building = async (site: string, who = "Hannah Lowther") => (await server.inject({ method: "GET", url: `/api/sites/${sites[site]}/building`, headers: as(who) })).json();
const node = (b: { nodes: { tag: string }[] }, tag: string) => b.nodes.find((n) => n.tag === tag) as unknown as { state: string; readings: { metric: string; value: number; state: string }[]; openJob: { reference: string; via: string | null } | null };

describe("schematic layout", () => {
  it("places every plant and distribution component on every site, without overlaps, and routes every pipe", async () => {
    for (const siteId of Object.values(sites)) {
      const assets = (await db.owner.query("SELECT id, tag, asset_type AS type FROM assets WHERE site_id = $1 AND asset_class <> 'building'", [siteId])).rows;
      const conns = (await db.owner.query("SELECT id, from_asset_id AS from, to_asset_id AS to, medium FROM asset_connections WHERE site_id = $1", [siteId])).rows;
      const l = layoutSchematic(assets, conns);
      expect(l.placed.size).toBe(assets.length);
      expect(l.routed.length).toBe(conns.length);
      const boxes = [...l.placed.values()];
      for (const a of boxes) {
        expect(a.x + a.w).toBeLessThanOrEqual(l.width);
        expect(a.y + a.h).toBeLessThanOrEqual(l.height);
        for (const b of boxes) if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
      }
    }
  });
});

describe("reading rules", () => {
  const winterMorning = new Date("2026-11-24T10:00:00Z");
  it("classifies readings", () => {
    expect(evaluate("system_pressure_bar", 0.55, winterMorning).state).toBe("alarm");
    expect(evaluate("system_pressure_bar", 1.5, winterMorning).state).toBe("ok");
    expect(evaluate("flow_temp_c", 19, winterMorning).state).toBe("alarm");
    expect(evaluate("flow_temp_c", 19, new Date("2026-11-24T23:00:00Z")).state).toBe("idle");
    expect(evaluate("stored_temp_c", 56.4, winterMorning).state).toBe("alarm");
    expect(evaluate("vibration_mm_s", 3.1, winterMorning).state).toBe("warning");
    expect(evaluate("zone_temp_c", 17.6, winterMorning).state).toBe("warning");
  });
});

describe("the Riverside story", () => {
  it("shows B-01 in fault, linked to Sam's job; B-02 and the cool rooms point at the same job", async () => {
    const b = await building("Riverside Medical Centre");
    const b01 = node(b, "B-01");
    expect(b01.readings.find((r) => r.metric === "system_pressure_bar")?.state).toBe("alarm");
    expect(b01.openJob?.reference).toMatch(/^NG-\d{6}$/);
    expect(node(b, "B-02").openJob).toMatchObject({ reference: b01.openJob!.reference, via: "B-01" });
    if (node(b, "Z-01").state !== "ok") expect(node(b, "Z-01").openJob?.via).toBe("B-01");
  });

  it("clears the fault, resolves the sensor alert and recovers readings when Sam's work ends", async () => {
    const jobs = (await server.inject({ method: "GET", url: "/api/engineer/today" })).json().jobs;
    await completeJob(server, jobs[0].id, { parts: [{ code: "NG-BLR-0101", qty: 1 }] });
    const cleared = await sim.clearFinishedFaults();
    expect(cleared).toContain(sites["Riverside Medical Centre"]);
    await sim.tick([sites["Riverside Medical Centre"]!]);
    const b = await building("Riverside Medical Centre");
    expect(node(b, "B-01").readings.find((r) => r.metric === "system_pressure_bar")!.value).toBeGreaterThan(1.3);
    expect(node(b, "B-02").state).not.toBe("alarm");
    const alert = (await db.owner.query("SELECT a.status FROM alerts a JOIN assets x ON x.id = a.asset_id JOIN sites s ON s.id = x.site_id WHERE s.name = 'Riverside Medical Centre' AND x.tag = 'B-01' AND a.alert_type = 'sensor_threshold' ORDER BY a.raised_at DESC LIMIT 1")).rows[0];
    expect(alert.status).toBe("resolved");
  });
});

describe("Raise job", () => {
  it("creates a job with the readings attached, then links to it instead of duplicating", async () => {
    const site = sites["Northcliffe Lodge Care Home"]!;
    const b = await building("Northcliffe Lodge Care Home", "Priya Raman");
    const wh = b.nodes.find((n: { tag: string }) => n.tag === "WH-01");
    expect(wh.state).toBe("alarm");
    const first = await server.inject({ method: "POST", url: `/api/sites/${site}/assets/${wh.id}/raise-job`, headers: as("Priya Raman"), payload: {} });
    expect(first.statusCode).toBe(201);
    const ref = first.json().job.reference;
    const attached = (await db.owner.query("SELECT r.metric, r.state FROM job_source_readings r JOIN jobs j ON j.id = r.job_id WHERE j.reference = $1", [ref])).rows;
    expect(attached).toContainEqual({ metric: "stored_temp_c", state: "alarm" });
    const again = await server.inject({ method: "POST", url: `/api/sites/${site}/assets/${wh.id}/raise-job`, headers: as("Priya Raman"), payload: {} });
    expect(again.json()).toMatchObject({ existing: true, job: { reference: ref } });
    const ok = b.nodes.find((n: { tag: string }) => n.tag === "P-01");
    expect((await server.inject({ method: "POST", url: `/api/sites/${site}/assets/${ok.id}/raise-job`, headers: as("Priya Raman"), payload: {} })).statusCode).toBe(409);
    await expect(db.owner.query("UPDATE job_source_readings SET value = 70")).rejects.toThrow(/append-only/);
  });

  it("limits each person to their own sites", async () => {
    expect((await server.inject({ method: "GET", url: `/api/sites/${sites["Northcliffe Lodge Care Home"]}/building`, headers: as("Hannah Lowther") })).statusCode).toBe(403);
    expect((await server.inject({ method: "GET", url: `/api/sites/${sites["Riverside Medical Centre"]}/building?as=engineer` })).statusCode).toBe(200);
    expect((await server.inject({ method: "GET", url: `/api/sites/${sites["Lantern Hotel Durham"]}/building?as=engineer` })).statusCode).toBe(403);
  });
});

describe("health score", () => {
  it("scores 0 to 100 across five systems, with a 12-month trend, three risks, costed actions and a 5-year forecast", async () => {
    const h = (await server.inject({ method: "GET", url: `/api/sites/${sites["Riverside Medical Centre"]}/health`, headers: as("Hannah Lowther") })).json();
    expect(h.score).toBeGreaterThanOrEqual(0);
    expect(h.score).toBeLessThanOrEqual(100);
    expect(h.systems.map((s: { system: string }) => s.system)).toEqual(["heating", "water_hygiene", "electrical", "fire", "fabric"]);
    for (const s of h.systems) expect(s.score).toBeGreaterThanOrEqual(0);
    expect(h.trend).toHaveLength(12);
    expect(h.risks).toHaveLength(3);
    expect(h.actions.length).toBeGreaterThan(0);
    expect(h.actions.every((a: { cost: number }) => a.cost >= 0)).toBe(true);
    expect(h.forecast).toHaveLength(5);
    for (const f of h.forecast) expect(f.total).toBe(f.planned + f.reactive + f.replacements + f.compliance);
    expect(h.systems.find((s: { system: string }) => s.system === "fire").inputs.compliance.detail).toMatch(/due within 30 days/);
  });

  it("drops a system's compliance score when its certificate lapses", async () => {
    const site = sites["Riverside Medical Centre"]!;
    const before = (await server.inject({ method: "GET", url: `/api/sites/${site}/health`, headers: as("Hannah Lowther") })).json();
    const c = await db.owner.connect();
    try {
      // Simulate the EICR having lapsed (rolled back): an append-only table, so delete inside a transaction with the trigger off.
      await c.query("BEGIN");
      await c.query("ALTER TABLE compliance_certificates DISABLE TRIGGER append_only");
      await c.query("DELETE FROM compliance_certificates WHERE site_id = $1 AND cert_type = 'eicr' AND expires_on > current_date", [site]);
      const { healthReport } = await import("../server/src/building/health.js");
      const after = await healthReport(c as unknown as import("pg").Pool, site);
      const el = (x: { systems: { system: string; score: number }[] }) => x.systems.find((s) => s.system === "electrical")!.score;
      expect(el(after)).toBeLessThan(el(before));
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});
