import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { resolveActor } from "../billing/manager.js";
import { demoEngineer } from "../engineer/service.js";
import { METRIC_UNITS } from "../engineer/journey.js";
import { healthReport } from "./health.js";
import { layoutSchematic, NODE_H, NODE_W } from "./layout.js";
import type { SensorSimulator } from "./simulator.js";
import { evaluate, worst, type ReadingState } from "./thresholds.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DEMO_ENGINEER = process.env.DEMO_ENGINEER ?? "Sam Patel";

class BuildingError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

interface Viewer { userId: string; name: string; device: string; kind: "engineer" | "manager"; siteAllowed: (siteId: string) => Promise<boolean> }

function deviceOf(req: FastifyRequest): string {
  const d = req.headers["x-device-id"];
  return typeof d === "string" && /^[a-zA-Z0-9._-]{6,64}$/.test(d) ? d : "web-unknown";
}

async function viewer(read: pg.Pool, req: FastifyRequest, as: unknown): Promise<Viewer> {
  if (as === "engineer") {
    const e = await demoEngineer(read, DEMO_ENGINEER);
    return {
      userId: e.userId, name: e.name, device: deviceOf(req), kind: "engineer",
      siteAllowed: async (siteId) => (await read.query("SELECT 1 FROM fm.jobs WHERE site_id = $1 AND scheduled_engineer_id = $2 LIMIT 1", [siteId, e.engineerId])).rowCount === 1,
    };
  }
  const h = req.headers["x-acting-user"];
  const a = await resolveActor(read, typeof h === "string" ? h : undefined, deviceOf(req));
  return {
    userId: a.id, name: a.name, device: a.device, kind: "manager",
    siteAllowed: async (siteId) => a.role === "finance" || (await read.query("SELECT 1 FROM fm.sites s JOIN fm.customers c ON c.id = s.customer_id WHERE s.id = $1 AND c.client_manager_id = $2", [siteId, a.id])).rowCount === 1,
  };
}

const HOT = new Set(["heating_flow", "dhw_primary_flow"]);

async function building(read: pg.Pool, siteId: string) {
  const site = (await read.query(
    `SELECT s.id, s.name, s.site_type, c.organisation_name AS customer, l.building_name, l.street, l.town, l.postcode
       FROM fm.sites s JOIN fm.customers c ON c.id = s.customer_id LEFT JOIN fm.site_address_lookup l ON l.uprn = s.uprn WHERE s.id = $1`, [siteId])).rows[0];
  if (!site) throw new BuildingError("Site not found", 404);
  const [assets, conns, readings, faults, jobs] = await Promise.all([
    read.query("SELECT id, tag, name, asset_type, system, asset_class, condition_grade, location, make, model FROM fm.assets WHERE site_id = $1 ORDER BY tag", [siteId]),
    read.query("SELECT id, from_asset_id, to_asset_id, medium FROM fm.asset_connections WHERE site_id = $1", [siteId]),
    read.query(`SELECT DISTINCT ON (r.asset_id, r.metric) r.asset_id, r.metric, r.value, r.recorded_at FROM fm.sensor_readings r JOIN fm.assets a ON a.id = r.asset_id
                 WHERE a.site_id = $1 AND r.recorded_at > now() - interval '2 days' ORDER BY r.asset_id, r.metric, r.recorded_at DESC`, [siteId]),
    read.query("SELECT f.asset_id, f.metric, f.description, f.cause_asset_id FROM fm.sensor_faults f JOIN fm.assets a ON a.id = f.asset_id WHERE a.site_id = $1 AND f.cleared_at IS NULL", [siteId]),
    read.query(`SELECT DISTINCT ON (j.asset_id) j.asset_id, j.id, j.reference, j.title, j.status, j.job_type, j.scheduled_start, u.display_name AS engineer
                  FROM fm.jobs j LEFT JOIN fm.engineers e ON e.id = j.scheduled_engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
                 WHERE j.site_id = $1 AND j.status NOT IN ('completed','cancelled') AND (j.job_type = 'reactive' OR j.scheduled_start::date = current_date)
                 ORDER BY j.asset_id, (j.job_type = 'reactive') DESC, j.reported_at DESC`, [siteId]),
  ]);
  const now = new Date();
  const value = (assetId: string, metric: string) => {
    const r = readings.rows.find((x) => x.asset_id === assetId && x.metric === metric);
    return r ? Number(r.value) : null;
  };
  const byType = (t: string) => assets.rows.filter((a) => a.asset_type === t);
  const boilerFlows = byType("boiler").map((b) => value(b.id, "flow_temp_c")).filter((v): v is number => v !== null);
  const hotFlow = boilerFlows.length ? Math.max(...boilerFlows) : null;
  const chw = byType("chiller").map((c) => value(c.id, "chw_flow_temp_c")).find((v) => v !== null) ?? null;
  const stored = byType("water_heater").map((w) => value(w.id, "stored_temp_c")).find((v) => v !== null) ?? null;

  const layout = layoutSchematic(
    assets.rows.map((a) => ({ id: a.id, tag: a.tag, type: a.asset_type })),
    conns.rows.map((c) => ({ id: c.id, from: c.from_asset_id, to: c.to_asset_id, medium: c.medium })));

  // Readings that are a consequence of another component's fault: cool rooms when a boiler is down, cool outlets
  // when the calorifier is. They point at the job on the cause instead of inviting a duplicate job.
  const faultyWithJob = (type: string) => {
    const a = assets.rows.find((x) => x.asset_type === type && faults.rows.some((f) => f.asset_id === x.id && f.cause_asset_id === x.id) && jobs.rows.some((j) => j.asset_id === x.id && j.job_type === "reactive"));
    return a ? { tag: a.tag as string, job: jobs.rows.find((j) => j.asset_id === a.id && j.job_type === "reactive")! } : null;
  };
  const consequence: Record<string, ReturnType<typeof faultyWithJob>> = { heating_zone: faultyWithJob("boiler"), dhw_outlet: faultyWithJob("water_heater") };

  const nodes = assets.rows.filter((a) => layout.placed.has(a.id)).map((a) => {
    const p = layout.placed.get(a.id)!;
    const rs = readings.rows.filter((r) => r.asset_id === a.id).map((r) => {
      const v = evaluate(r.metric, Number(r.value), now);
      return { metric: r.metric, label: METRIC_UNITS[r.metric]?.label ?? r.metric, unit: METRIC_UNITS[r.metric]?.unit ?? "", value: Number(r.value), at: r.recorded_at, state: v.state, rule: v.rule };
    });
    const fault = faults.rows.find((f) => f.asset_id === a.id);
    // A reading caused by another component (shared system pressure) points at that component's job.
    const causeTag = fault && fault.cause_asset_id !== a.id ? assets.rows.find((x) => x.id === fault.cause_asset_id)?.tag ?? null : null;
    const upstream = consequence[a.asset_type] ?? null;
    const job = jobs.rows.find((j) => j.asset_id === a.id) ?? (fault ? jobs.rows.find((j) => j.asset_id === fault.cause_asset_id && j.job_type === "reactive") : undefined)
      ?? (upstream && rs.some((r) => r.state === "warning" || r.state === "alarm") ? upstream.job : undefined);
    return {
      id: a.id, tag: a.tag, name: a.name, type: a.asset_type, system: a.system, grade: a.condition_grade, location: a.location, make: a.make, model: a.model,
      x: p.x, y: p.y, w: NODE_W, h: NODE_H, lane: p.lane,
      readings: rs, state: worst(rs.map((r) => r.state as ReadingState)), fault: fault?.description ?? null,
      openJob: job ? { id: job.id, reference: job.reference, title: job.title, status: job.status, jobType: job.job_type, engineer: job.engineer, scheduledStart: job.scheduled_start, via: job.asset_id !== a.id ? causeTag ?? upstream?.tag ?? null : null } : null,
    };
  });
  const tempFor = (medium: string, fromId: string): number | null => {
    if (medium === "heating_flow" || medium === "dhw_primary_flow") return value(fromId, "flow_temp_c") ?? hotFlow;
    if (medium === "heating_return" || medium === "dhw_primary_return") return hotFlow === null ? null : Math.max(15, hotFlow - 15);
    if (medium === "chilled_water_flow") return chw;
    if (medium === "chilled_water_return") return chw === null ? null : chw + 5;
    if (medium === "dhw_flow") return stored;
    return 10;
  };
  const edges = layout.routed.map((e) => {
    const temp = tempFor(e.medium, e.from);
    const flowing = HOT.has(e.medium) || e.medium === "heating_return" ? (temp ?? 0) >= 35 : e.medium.startsWith("chilled") ? (chw ?? 20) < 10 : e.medium !== "cold_feed";
    return { ...e, tempC: temp === null ? null : Math.round(temp * 10) / 10, flowing };
  });
  const components = assets.rows.filter((a) => a.asset_class === "building").map((a) => ({ id: a.id, tag: a.tag, name: a.name, type: a.asset_type, system: a.system, grade: a.condition_grade }));
  return {
    site: { id: site.id, name: site.name, type: site.site_type, customer: site.customer, address: [site.building_name, site.street, site.town, site.postcode].filter(Boolean).join(", ") },
    generatedAt: now.toISOString(), width: layout.width, height: layout.height, lanes: layout.lanes, nodes, edges, components,
  };
}

export function buildingRoutes(app: FastifyInstance, read: pg.Pool, write: pg.Pool, simulator?: SensorSimulator) {
  const fail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, err: unknown) => {
    if (err instanceof BuildingError) return reply.code(err.status).send({ error: err.message });
    throw err;
  };
  const guard = async (req: FastifyRequest, siteId: string, as: unknown) => {
    if (!UUID.test(siteId)) throw new BuildingError("Site not found", 404);
    const v = await viewer(read, req, as);
    if (!(await v.siteAllowed(siteId))) throw new BuildingError("This site isn't one of yours", 403);
    return v;
  };

  app.get<{ Querystring: { as?: string } }>("/api/sites", async (req, reply) => {
    try {
      const v = await viewer(read, req, req.query.as);
      const r = await read.query(
        `SELECT s.id, s.name, s.site_type, c.organisation_name AS customer, coalesce(l.town, 'Address not verified') AS town FROM fm.sites s JOIN fm.customers c ON c.id = s.customer_id
           LEFT JOIN fm.site_address_lookup l ON l.uprn = s.uprn ORDER BY c.organisation_name, s.name`);
      const allowed = [];
      for (const s of r.rows) if (await v.siteAllowed(s.id)) allowed.push({ id: s.id, name: s.name, type: s.site_type, customer: s.customer, town: s.town });
      return { sites: allowed };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { as?: string } }>("/api/sites/:id/building", async (req, reply) => {
    try {
      await guard(req, req.params.id, req.query.as);
      simulator?.markActive(req.params.id);
      return await building(read, req.params.id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { as?: string } }>("/api/sites/:id/health", async (req, reply) => {
    try {
      await guard(req, req.params.id, req.query.as);
      return await healthReport(read, req.params.id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string; assetId: string }; Body: { as?: string } }>("/api/sites/:id/assets/:assetId/raise-job", async (req, reply) => {
    try {
      const v = await guard(req, req.params.id, req.body?.as);
      if (!UUID.test(req.params.assetId)) throw new BuildingError("Asset not found", 404);
      const b = await building(read, req.params.id);
      const node = b.nodes.find((n) => n.id === req.params.assetId);
      if (!node) throw new BuildingError("Asset not found on this site", 404);
      if (node.openJob && node.openJob.jobType === "reactive") return { existing: true, job: node.openJob };
      const bad = node.readings.filter((r) => r.state === "alarm" || r.state === "warning");
      if (!bad.length) throw new BuildingError("All readings on this component are in range", 409);
      const top = bad.find((r) => r.state === "alarm") ?? bad[0]!;
      const c = await write.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.user_id', $1, true), set_config('app.device_id', $2, true)", [v.userId, v.device]);
        await c.query("SELECT pg_advisory_xact_lock(hashtext('fm.job_reference'))");
        const ref = (await c.query("SELECT 'NG-' || lpad((max(substr(reference, 4)::int) + 1)::text, 6, '0') AS r FROM fm.jobs")).rows[0].r as string;
        const id = randomUUID();
        const priority = top.state === "alarm" ? "P2" : "P3";
        const fmt = (r: typeof top) => `${r.label} ${r.value.toFixed(r.metric === "system_pressure_bar" ? 2 : 1)} ${r.unit}`;
        await c.query(
          `INSERT INTO fm.jobs (id, reference, site_id, asset_id, job_type, priority, status, title, description, reported_at, scheduled_by, sla_due, created_by, updated_device)
           VALUES ($1, $2, $3, $4, 'reactive', $5, 'scheduled', $6, $7, now(), $8, now() + $9::interval, $8, $10)`,
          [id, ref, req.params.id, node.id, priority, `${top.label} out of range on ${node.tag} ${node.name}`,
            `Raised from the live schematic by ${v.name}. ${bad.map((r) => `${fmt(r)} (${r.rule})`).join("; ")}. Awaiting allocation.`,
            v.userId, priority === "P2" ? "24 hours" : "72 hours", v.device]);
        for (const r of node.readings) {
          await c.query("INSERT INTO fm.job_source_readings (job_id, asset_id, metric, value, recorded_at, state, rule) VALUES ($1, $2, $3, $4, $5, $6, $7)",
            [id, node.id, r.metric, r.value, r.at, r.state === "idle" ? "ok" : r.state, r.rule]);
        }
        await c.query("COMMIT");
        return reply.code(201).send({ existing: false, job: { id, reference: ref, title: `${top.label} out of range on ${node.tag} ${node.name}`, status: "scheduled", jobType: "reactive", engineer: null, scheduledStart: null } });
      } catch (err) {
        await c.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        c.release();
      }
    } catch (err) {
      return fail(reply, err);
    }
  });
}
