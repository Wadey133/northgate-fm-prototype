// The engineer journey through the real HTTP API and database: step order, idempotency, stock, attachments,
// status and integrity. Seeds its own database with today's date (Sam's schedule is "today").
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { freshDatabase } from "./helpers.js";

process.env.LOG_LEVEL = "silent";
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const DEVICE = "test-phone-01";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_engineer");
  server = buildApp({ read: db.read, write: db.app });
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const get = async (url: string) => (await server.inject({ method: "GET", url })).json();
async function post(jobId: string, body: Record<string, unknown>, key = randomUUID()) {
  const res = await server.inject({ method: "POST", url: `/api/engineer/jobs/${jobId}/events`, headers: { "x-device-id": DEVICE }, payload: { idempotencyKey: key, ...body } });
  return { status: res.statusCode, body: res.json() };
}
const answers = (tpl: { items: { key: string }[] }) => Object.fromEntries(tpl.items.map((i) => [i.key, true]));

describe("engineer journey", () => {
  let jobId = "";
  let detail: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  let at: { lat: number; lng: number; accuracy: number; method: "gps" };

  it("lists Sam's five jobs in time order, boiler fault first", async () => {
    const t = await get("/api/engineer/today");
    expect(t.engineer.name).toBe("Sam Patel");
    expect(t.jobs).toHaveLength(5);
    expect(t.jobs[0]).toMatchObject({ site: "Riverside Medical Centre", asset: { type: "boiler" }, currentStep: "prepare" });
    expect(t.jobs[0].legDistanceKm).toBeGreaterThan(0);
    expect(t.nextJobId).toBe(t.jobs[0].id);
    jobId = t.jobs[0].id;
    detail = await get(`/api/engineer/jobs/${jobId}`);
    at = { lat: detail.accessPoint.lat, lng: detail.accessPoint.lng, accuracy: 8, method: "gps" };
    expect(detail.progress.current).toBe("prepare");
    expect(detail.certifications.find((c: { type: string }) => c.type === "gas_safe")).toMatchObject({ valid: true });
    expect(detail.library[0].title).toMatch(/lockout/i);
    expect(detail.parts.every((p: { ok: boolean }) => p.ok)).toBe(true);
  });

  it("refuses steps out of order and incomplete checklists", async () => {
    expect((await post(jobId, { type: "travel_start", location: null })).status).toBe(409);
    const bad = await post(jobId, { type: "checklist_done", location: null, data: { phase: "pre_journey", answers: {} } });
    expect(bad.status).toBe(422);
    expect(bad.body.missing.length).toBeGreaterThan(0);
  });

  it("completes the pre-journey check once, even if the phone retries", async () => {
    const key = randomUUID();
    const body = { type: "checklist_done", location: { ...detail.travel.origin, accuracy: 10, method: "gps" }, data: { phase: "pre_journey", answers: answers(detail.checklists.pre_journey) } };
    const first = await post(jobId, body, key);
    const retry = await post(jobId, body, key);
    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.event.seq).toBe(first.body.event.seq);
    expect(first.body.event.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("starts travel and moves the job to travelling", async () => {
    expect((await post(jobId, { type: "travel_start", location: { ...detail.travel.origin, accuracy: 10, method: "gps" } })).status).toBe(201);
    expect((await db.owner.query("SELECT status FROM jobs WHERE id = $1", [jobId])).rows[0].status).toBe("travelling");
  });

  it("challenges an arrival away from the site, then accepts one at the access point", async () => {
    const far = await post(jobId, { type: "arrived", location: { ...detail.travel.origin, accuracy: 10, method: "gps" } });
    expect(far.status).toBe(409);
    expect(far.body.code).toBe("outside_geofence");
    const ok = await post(jobId, { type: "arrived", location: at });
    expect(ok.status).toBe(201);
    expect(ok.body.event.payload).toMatchObject({ within_geofence: true, location_method: "gps" });
  });

  it("keeps work locked until the safety checklist is done", async () => {
    expect((await post(jobId, { type: "work_start", location: at })).status).toBe(409);
    expect((await post(jobId, { type: "checklist_done", location: at, data: { phase: "pre_task", answers: answers(detail.checklists.pre_task) } })).status).toBe(201);
    expect(detail.checklists.pre_task.code).toBe("PT-GAS");
    expect((await post(jobId, { type: "work_start", location: at })).status).toBe(201);
  });

  it("records readings, parts (decrementing van stock), notes and photos", async () => {
    expect((await post(jobId, { type: "work_end", location: at })).status).toBe(409); // photos missing
    const before = (await db.owner.query("SELECT vs.quantity FROM van_stock vs JOIN parts p ON p.id = vs.part_id JOIN engineers e ON e.van_id = vs.van_id WHERE p.catalogue_code = 'NG-BLR-0101' AND e.employee_number = 'NG0112'")).rows[0].quantity;
    expect((await post(jobId, { type: "reading_recorded", location: at, data: { metric: "system_pressure_bar", value: 1.5 } })).status).toBe(201);
    const used = await post(jobId, { type: "part_used", location: at, data: { catalogueCode: "NG-BLR-0101", quantity: 1 } });
    expect(used.status).toBe(201);
    expect(used.body.event.payload.van_quantity_after).toBe(before - 1);
    expect((await post(jobId, { type: "part_used", location: at, data: { catalogueCode: "NG-BLR-0101", quantity: 50 } })).status).toBe(409);
    expect((await post(jobId, { type: "note_added", location: at, data: { text: "Pressure sensor failed open. Replaced and re-pressurised to 1.5 bar." } })).status).toBe(201);
    for (const kind of ["before", "after"]) expect((await post(jobId, { type: "photo_added", location: at, data: { kind, dataUrl: PNG } })).status).toBe(201);
    expect((await post(jobId, { type: "work_end", location: at })).status).toBe(201);
  });

  it("signs off with a signature and leaves; the job is complete and time is derived from events", async () => {
    expect((await post(jobId, { type: "signed_off", location: at, data: { customerName: "Julie Thwaite", signatureDataUrl: PNG } })).status).toBe(409);
    expect((await post(jobId, { type: "checklist_done", location: at, data: { phase: "post_task", answers: answers(detail.checklists.post_task) } })).status).toBe(201);
    expect((await post(jobId, { type: "signed_off", location: at, data: { customerName: "Julie Thwaite", signatureDataUrl: PNG } })).status).toBe(201);
    expect((await post(jobId, { type: "departed", location: at })).status).toBe(201);
    const after = await get(`/api/engineer/jobs/${jobId}`);
    expect(after.job.status).toBe("completed");
    expect(after.progress.current).toBe("complete");
    expect(after.timeOnSite.arrived_at).toBeTruthy();
    expect(after.timeOnSite.departed_at).toBeTruthy();
    expect((await post(jobId, { type: "note_added", location: at, data: { text: "late" } })).status).toBe(409);
    const today = await get("/api/engineer/today");
    expect(today.nextJobId).toBe(today.jobs[1].id);
  });

  it("stores photos and the signature linked to their events, with matching SHA-256", async () => {
    const r = await db.owner.query(`SELECT a.id, a.kind, a.sha256, e.payload FROM job_attachments a JOIN job_events e ON e.id = a.job_event_id WHERE a.job_id = $1`, [jobId]);
    expect(r.rows.map((x) => x.kind).sort()).toEqual(["photo_after", "photo_before", "signature"]);
    for (const row of r.rows) expect([row.payload.sha256, row.payload.signature_sha256]).toContain(row.sha256);
    const file = await server.inject({ method: "GET", url: `/api/attachments/${r.rows[0].id}` });
    expect(createHash("sha256").update(file.rawPayload).digest("hex")).toBe(r.rows[0].sha256);
    await expect(db.owner.query("UPDATE job_attachments SET kind = 'signature' WHERE job_id = $1", [jobId])).rejects.toThrow(/append-only/);
  });

  it("leaves the chains valid, stock reconciled and the ledger balanced", async () => {
    const chains = await db.owner.query("SELECT * FROM verify_chain('job_events') UNION ALL SELECT * FROM verify_chain('stock_movements') UNION ALL SELECT * FROM verify_chain('ledger_entries')");
    expect(chains.rows.map((c) => c.valid)).toEqual([true, true, true]);
    expect((await db.owner.query("SELECT count(*)::int n FROM van_stock_reconciliation WHERE recorded_quantity <> movement_quantity")).rows[0].n).toBe(0);
    expect((await db.owner.query("SELECT (sum(debit) - sum(credit))::text d FROM ledger_entries")).rows[0].d).toBe("0.00");
    const ev = await db.owner.query("SELECT event_type, device_id, user_id IS NOT NULL has_user, latitude IS NOT NULL has_loc FROM job_events WHERE job_id = $1 ORDER BY seq", [jobId]);
    expect(ev.rows.every((e) => e.device_id === `${DEVICE}` && e.has_user && e.has_loc)).toBe(true);
  });
});

describe("trade counter and access control", () => {
  it("shows the missing seal kit in amber and records its collection on the van", async () => {
    const t = await get("/api/engineer/today");
    const pumpJob = t.jobs.find((j: { asset: { type: string } }) => j.asset.type === "pump");
    const d = await get(`/api/engineer/jobs/${pumpJob.id}`);
    const seal = d.parts.find((p: { code: string }) => p.code === "NG-PMP-0201");
    expect(seal).toMatchObject({ ok: false, onVan: 0 });
    expect((await post(pumpJob.id, { type: "part_collected", location: null, data: { catalogueCode: "NG-PMP-0201", quantity: 1 } })).status).toBe(201);
    const d2 = await get(`/api/engineer/jobs/${pumpJob.id}`);
    expect(d2.parts.find((p: { code: string }) => p.code === "NG-PMP-0201")).toMatchObject({ ok: true, onVan: 1 });
    expect((await db.owner.query("SELECT count(*)::int n FROM van_stock_reconciliation WHERE recorded_quantity <> movement_quantity")).rows[0].n).toBe(0);
  });

  it("refuses another engineer's job and requires a device id", async () => {
    const other = (await db.owner.query("SELECT j.id FROM jobs j JOIN engineers e ON e.id = j.scheduled_engineer_id WHERE e.employee_number <> 'NG0112' AND j.status = 'scheduled' LIMIT 1")).rows[0].id;
    expect((await server.inject({ method: "GET", url: `/api/engineer/jobs/${other}` })).statusCode).toBe(403);
    const t = await get("/api/engineer/today");
    const res = await server.inject({ method: "POST", url: `/api/engineer/jobs/${t.jobs[1].id}/events`, payload: { type: "note_added", idempotencyKey: randomUUID() } });
    expect(res.statusCode).toBe(400);
  });
});
