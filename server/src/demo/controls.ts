// DEMO ONLY: presenter controls behind the settings icon (registered only when DEMO_MODE=true).
//  * Reset demo: rebuilds the database exactly as `npm run seed` does, with Sam's schedule at the start of today.
//  * Fast forward: completes the next step of Sam's current job through the normal engineer service and rules.
//    Its events carry device "demo-fast-forward" and a simulated location, so they can't pass for phone activity.
//  * Trigger fault: puts Riverside's Boiler 1 back into its low-pressure lockout and raises the sensor alert.
//  * Trigger fraud alert: runs the fraud checks over the whole history, so the seeded anomalies appear on cue.
//  * Van break-in: Sam's van's tablet reports a load-area door opened and the alarm at 02:14 last night, with a camera clip;
//    his Today screen asks for a van check, and items found missing raise one combined alert on the Fleet screen.
//  * Inspection lane: Sam's van drives through its monthly inspection: a scrape he never reported (an alert) and a
//    rear tyre at 2.1 mm (a tyre work order with booking options).
//  * Van fault: Sam's van's tablet reports a low front-left tyre; the fleet rules raise a work order with booking options.
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type pg from "pg";
import { demoEngineer, jobDetail, recordEvent, today, type EventInput } from "../engineer/service.js";
import { STEP_LABEL_FOR } from "./labels.js";
import { seed } from "../seed/index.js";
import { resetDictionaryCache } from "../board/service.js";
import type { FraudDetector } from "../fraud/detector.js";
import type { SensorSimulator } from "../building/simulator.js";
import type { LiveHub } from "../live.js";
import { demoPhoto, demoSignature } from "./images.js";
import { checkVan } from "../fleet/servicing.js";
import { simulateBreakIn } from "../fleet/misuse.js";
import { simulateLaneVisit } from "../fleet/inspections.js";

const DEVICE = "demo-fast-forward";
const DEMO_ENGINEER = process.env.DEMO_ENGINEER ?? "Sam Patel";

export interface DemoDeps { read: pg.Pool; write: pg.Pool; owner: pg.Pool; live?: LiveHub; detector?: FraudDetector; simulator?: SensorSimulator }

let resetting = false;
export const isResetting = () => resetting;

export function demoControlRoutes(app: FastifyInstance, deps: DemoDeps) {
  app.post("/api/demo/reset", async (_req, reply) => {
    if (resetting) return reply.code(409).send({ error: "A reset is already running" });
    resetting = true;
    const t0 = Date.now();
    deps.live?.broadcast("demo", { state: "resetting" });
    try {
      await seed(deps.owner, { log: () => undefined });
      resetDictionaryCache();
      deps.detector?.resetWatermark();
      await deps.simulator?.tick("all");
      app.log.warn(`DEMO: database reset to the seeded start of day in ${Date.now() - t0} ms`);
      deps.live?.broadcast("demo", { state: "ready" });
      return { ok: true, ms: Date.now() - t0 };
    } catch (err) {
      deps.live?.broadcast("demo", { state: "failed" });
      throw err;
    } finally {
      resetting = false;
    }
  });

  app.post("/api/demo/fast-forward", async (_req, reply) => {
    const actor = await demoEngineer(deps.read, DEMO_ENGINEER);
    const t = await today(deps.read, actor);
    if (!t.nextJobId) return reply.code(409).send({ error: `All of ${actor.name.split(" ")[0]}'s jobs today are complete` });
    const d = await jobDetail(deps.read, actor, t.nextJobId);
    const at = { lat: d.accessPoint.lat, lng: d.accessPoint.lng, accuracy: 6, method: "simulated" as const };
    const from = { lat: d.travel.origin.lat, lng: d.travel.origin.lng, accuracy: 10, method: "simulated" as const };
    const yes = (tpl: { items: unknown } | undefined) => Object.fromEntries(((tpl?.items ?? []) as { key: string }[]).map((i) => [i.key, true]));
    const step = d.progress.current;
    const events: Omit<EventInput, "idempotencyKey">[] = [];
    switch (step) {
      case "prepare":
        for (const p of d.parts.filter((x) => !x.ok)) events.push({ type: "part_collected", location: from, data: { catalogueCode: p.code, quantity: p.needed - p.onVan } });
        events.push({ type: "checklist_done", location: from, data: { phase: "pre_journey", answers: yes(d.checklists.pre_journey) } });
        break;
      case "travel":
        events.push({ type: "travel_start", location: from });
        break;
      case "arrive":
        events.push({ type: "arrived", location: at });
        break;
      case "checklist":
        events.push({ type: "checklist_done", location: at, data: { phase: "pre_task", answers: yes(d.checklists.pre_task) } });
        break;
      case "work": {
        if (!d.progress.workStarted) events.push({ type: "work_start", location: at });
        if (!d.progress.photos.before) events.push({ type: "photo_added", location: at, data: { kind: "before", dataUrl: demoPhoto("before") } });
        const metric = d.asset.readingMetrics[0];
        if (metric) {
          const normal: Record<string, number> = { flow_temp_c: 72, return_temp_c: 58, system_pressure_bar: 1.5, stored_temp_c: 62, vibration_mm_s: 1.8, filter_dp_pa: 95, supply_air_temp_c: 19, chw_flow_temp_c: 7 };
          events.push({ type: "reading_recorded", location: at, data: { metric: metric.metric, value: normal[metric.metric] ?? 1 } });
        }
        for (const p of d.parts) events.push({ type: "part_used", location: at, data: { catalogueCode: p.code, quantity: p.needed } });
        events.push({ type: "note_added", location: at, data: { text: "Completed with demo fast-forward: steps recorded for the presentation, not by an engineer on site." } });
        if (!d.progress.photos.after) events.push({ type: "photo_added", location: at, data: { kind: "after", dataUrl: demoPhoto("after") } });
        events.push({ type: "work_end", location: at });
        break;
      }
      case "signoff":
        if (!d.progress.checklists.post_task) events.push({ type: "checklist_done", location: at, data: { phase: "post_task", answers: yes(d.checklists.post_task) } });
        events.push({ type: "signed_off", location: at, data: { customerName: d.site.name.includes("Riverside") ? "Julie Thwaite" : "Site contact", signatureDataUrl: demoSignature() } });
        break;
      case "leave":
        events.push({ type: "departed", location: at });
        break;
    }
    for (const e of events) await recordEvent(deps.write, actor, d.job.id, DEVICE, { ...e, idempotencyKey: randomUUID() });
    const after = await jobDetail(deps.read, actor, d.job.id);
    return { job: d.job.reference, site: d.site.name, completed: STEP_LABEL_FOR[step] ?? step, next: after.progress.current === "complete" ? "Job complete" : STEP_LABEL_FOR[after.progress.current] ?? after.progress.current, events: events.length };
  });

  app.post("/api/demo/trigger-fault", async (_req, reply) => {
    const ids = (await deps.read.query(
      `SELECT a.tag, a.id, s.id AS site_id FROM fm.assets a JOIN fm.sites s ON s.id = a.site_id WHERE s.name = 'Riverside Medical Centre' AND a.tag IN ('B-01','B-02')`)).rows;
    const b01 = ids.find((x) => x.tag === "B-01"), b02 = ids.find((x) => x.tag === "B-02");
    if (!b01 || !b02) return reply.code(404).send({ error: "Riverside boilers not found" });
    const active = await deps.read.query("SELECT 1 FROM fm.sensor_faults WHERE asset_id = $1 AND cleared_at IS NULL", [b01.id]);
    if (active.rowCount) return reply.code(409).send({ error: "Riverside Boiler 1 is already in fault" });
    const job = (await deps.read.query("SELECT id FROM fm.jobs WHERE asset_id = $1 AND status NOT IN ('completed','cancelled') AND job_type = 'reactive' ORDER BY reported_at DESC LIMIT 1", [b01.id])).rows[0];
    const c = await deps.write.connect();
    try {
      await c.query("BEGIN");
      for (const [assetId, metric, value, text] of [
        [b01.id, "system_pressure_bar", 0.55, "Boiler 1 low-pressure lockout (demo trigger)"],
        [b01.id, "flow_temp_c", 19, "Boiler 1 locked out: no heat output (demo trigger)"],
        [b02.id, "system_pressure_bar", 0.55, "Shared system pressure low (same sealed system as Boiler 1)"],
      ] as const) {
        await c.query("INSERT INTO fm.sensor_faults (asset_id, metric, fault_value, cause_asset_id, description, started_at) VALUES ($1, $2, $3, $4, $5, now())", [assetId, metric, value, b01.id, text]);
      }
      await c.query(
        `INSERT INTO fm.alerts (alert_type, severity, status, title, evidence, asset_id, job_id, raised_at)
         VALUES ('sensor_threshold', 'critical', 'open', 'Riverside Medical Centre B-01: low system pressure lockout', $1, $2, $3, now())`,
        [JSON.stringify({ metric: "system_pressure_bar", latest: 0.55, threshold: 0.8, source: "demo trigger" }), b01.id, job?.id ?? null]);
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
    await deps.simulator?.tick([b01.site_id]);
    return { ok: true, linkedJob: !!job, message: job ? "Boiler 1 is in fault, linked to the open job" : "Boiler 1 is in fault with no open job: the schematic offers Raise job" };
  });

  app.post("/api/demo/van-tyre", async (_req, reply) => {
    const actor = await demoEngineer(deps.read, DEMO_ENGINEER);
    await deps.write.query("INSERT INTO fm.van_readings (van_id, metric, value, recorded_at) VALUES ($1, 'tyre_fl_psi', 41, now()) ON CONFLICT DO NOTHING", [actor.vanId]);
    const raised = await checkVan(deps.write, actor.vanId);
    if (!raised) return reply.code(409).send({ error: `Van ${actor.vanRegistration} already has this fault open (reset the demo to start again)` });
    return { workOrder: raised.reference, message: `${raised.reference}: low tyre on ${actor.vanRegistration}. Booking options are on the Fleet screen.` };
  });

  app.post("/api/demo/van-break-in", async (_req, reply) => {
    const actor = await demoEngineer(deps.read, DEMO_ENGINEER);
    try {
      const r = await simulateBreakIn(deps.write, actor.vanId, actor.engineerId, actor.userId);
      const time = new Date(r.at).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });
      return { ...r, message: `${r.registration}: rear doors opened and the alarm went off at ${time}. ${actor.name.split(" ")[0]}'s phone now asks for a van check.` };
    } catch (err) {
      if ((err as { status?: number }).status === 409) return reply.code(409).send({ error: (err as Error).message });
      throw err;
    }
  });

  app.post("/api/demo/inspection-lane", async (_req, reply) => {
    const actor = await demoEngineer(deps.read, DEMO_ENGINEER);
    try {
      const r = await simulateLaneVisit(deps.write, actor);
      return { ...r, message: `${actor.vanRegistration} through ${r.lane}: a scrape on the nearside door and the rear left tyre at 2.1 mm${r.workOrder ? ` (${r.workOrder} raised)` : ""}.` };
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 409 || status === 404) return reply.code(status).send({ error: (err as Error).message });
      throw err;
    }
  });

  app.post("/api/demo/trigger-fraud", async () => {
    const raised = (await deps.detector?.runFull()) ?? {};
    const total = Object.values(raised).reduce((s, n) => s + n, 0);
    return { raised, message: total ? `${total} fraud alert${total === 1 ? "" : "s"} raised` : "No new alerts: they are already raised (reset the demo to start again)" };
  });
}
