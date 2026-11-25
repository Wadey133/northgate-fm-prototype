// Fleet module (slice F1): the seeded fleet, the fleet manager's home and van pages, the engineer pairing with the
// van and reporting a defect, location kept only inside the tracking hours, and the module switch.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { insideTrackingHours } from "../server/src/fleet/service.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_fleet", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, board: { pool: db.board, translator: null } });
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const get = (url: string) => server.inject({ method: "GET", url });
const post = (url: string, payload: Record<string, unknown>, device = "phone-sp-7c21") =>
  server.inject({ method: "POST", url, payload, headers: { "x-device-id": device } });
const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
// 1x1 transparent PNG
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe("seeded fleet", () => {
  it("has 500 vans in 12 batches (one the Irish company's), a third electric, every van with a model, batch and VIN", async () => {
    const [r] = await q(`SELECT count(*)::int n, count(*) FILTER (WHERE m.powertrain = 'electric')::int ev,
                                count(DISTINCT v.batch_id)::int batches, count(*) FILTER (WHERE v.model_id IS NULL OR v.batch_id IS NULL OR v.vin IS NULL)::int missing
                           FROM vans v LEFT JOIN vehicle_models m ON m.id = v.model_id`);
    expect(r).toMatchObject({ n: 500, batches: 12, missing: 0 });
    expect(r.ev / r.n).toBeGreaterThan(0.25);
    expect(r.ev / r.n).toBeLessThan(0.4);
  });

  it("gives every van in use exactly one open assignment, matching the engineer's current van", async () => {
    const [r] = await q(`SELECT count(*) FILTER (WHERE v.status <> 'spare' AND a.id IS NULL)::int unassigned,
                                count(*) FILTER (WHERE v.status = 'spare' AND a.id IS NOT NULL)::int spare_assigned,
                                count(*) FILTER (WHERE a.id IS NOT NULL AND e.van_id <> v.id)::int mismatched
                           FROM vans v LEFT JOIN van_assignments a ON a.van_id = v.id AND a.ends_on IS NULL
                           LEFT JOIN engineers e ON e.id = a.engineer_id`);
    expect(r).toEqual({ unassigned: 0, spare_assigned: 0, mismatched: 0 });
  });

  it("keeps Sam's van and job data, now with a made-up make, and a service due soon", async () => {
    const [v] = await q(`SELECT v.registration, v.make_model, d.due_on - current_date AS days FROM vans v
                           JOIN van_due_dates d ON d.van_id = v.id AND d.kind = 'service' WHERE v.registration = 'YK73 NGF'`);
    expect(v.make_model).toBe("Pennick Tradesman 320 L2");
    expect(v.days).toBeGreaterThan(0);
    expect(v.days).toBeLessThanOrEqual(30);
  });

  it("uses no real vehicle makes", async () => {
    const [r] = await q(`SELECT count(*)::int n FROM vans WHERE make_model ~* '(ford|vauxhall|transit|vivaro|mercedes|sprinter|volkswagen|renault|peugeot|citro|toyota|nissan|fiat|iveco|maxus)'`);
    expect(r.n).toBe(0);
  });

  it("stores no location outside the tracking hours", async () => {
    const [r] = await q(`SELECT count(*)::int n FROM van_events
                          WHERE latitude IS NOT NULL AND ((occurred_at AT TIME ZONE 'Europe/London')::time < '07:00' OR (occurred_at AT TIME ZONE 'Europe/London')::time >= '19:00')`);
    expect(r.n).toBe(0);
    const [early] = await q(`SELECT count(*)::int n FROM van_events WHERE event_type = 'paired' AND latitude IS NULL`);
    expect(early.n).toBeGreaterThan(0); // Sam's early pairing, kept without a location
  });

  it("rejects changes to van attachments and enforces the van rules", async () => {
    await expect(db.owner.query("TRUNCATE van_attachments")).rejects.toThrow(/append-only/);
    const [v] = await q("SELECT id FROM vans WHERE status = 'in_use' LIMIT 1");
    await expect(db.app.query("UPDATE vans SET status = 'off_road', status_reason = NULL WHERE id = $1", [v.id])).rejects.toThrow(/vans_off_road_reason/);
  });
});

describe("fleet manager", () => {
  it("shows what needs doing, what is due soon and the lease forecasts", async () => {
    const r = await get("/api/fleet/home");
    expect(r.statusCode).toBe(200);
    const h = r.json();
    expect(h.me.name).toBe("Bethany Croft");
    expect(h.totals).toMatchObject({ vans: 500, offRoad: 4, spare: 15 });
    expect(h.offRoad.every((v: { reason: string }) => v.reason.length > 5)).toBe(true);
    expect(h.dueSoon.length).toBeGreaterThan(20);
    expect(h.dueSoon.every((d: { daysLeft: number }) => d.daysLeft >= 0 && d.daysLeft <= 31)).toBe(true);
    expect(h.overdue.some((d: { kind: string }) => d.kind === "mot")).toBe(true); // the failed MOT
    const over = h.batches.filter((b: { status: string }) => b.status === "over");
    expect(over.map((b: { code: string }) => b.code).sort()).toEqual(["NGB-22B", "NGB-23A"]);
    for (const b of over) expect(b.forecastExcessCost).toBeGreaterThan(0);
  });

  it("suggests swaps within a depot, from an over-allowance lease into a van with room", async () => {
    const h = (await get("/api/fleet/home")).json();
    expect(h.swaps.length).toBeGreaterThan(0);
    for (const s of h.swaps) {
      expect(s.high.depot).toBe(s.low.depot);
      expect(["NGB-22B", "NGB-23A"]).toContain(s.high.batch);
      expect(s.high.annualMiles).toBeGreaterThan(s.low.annualMiles);
      expect(s.saving).toBeGreaterThan(0);
    }
  });

  it("finds a van and shows its record and history", async () => {
    const found = (await get("/api/fleet/vans?q=yk73ngf")).json().vans;
    expect(found[0].registration).toBe("YK73 NGF");
    const d = (await get(`/api/fleet/vans/${found[0].id}`)).json();
    expect(d.van).toMatchObject({ driver: "Sam Patel", usePolicy: "private_allowed", privateMilesPerYear: 1000, batch: { code: "NGB-23B", funding: "lease" } });
    expect(d.due.map((x: { kind: string }) => x.kind).sort()).toEqual(["insurance", "mot", "service", "tax"]);
    expect(d.events.length).toBeGreaterThan(10);
    expect((await get("/api/fleet/vans/00000000-0000-4000-8000-000000000000")).statusCode).toBe(404);
  });
});

describe("engineer and van", () => {
  it("knows the tracking hours on the London clock", () => {
    const hours = { start: "07:00", end: "19:00" };
    expect(insideTrackingHours(new Date("2026-11-24T06:59:00Z"), hours)).toBe(false); // 06:59 GMT
    expect(insideTrackingHours(new Date("2026-11-24T07:00:00Z"), hours)).toBe(true);
    expect(insideTrackingHours(new Date("2026-07-01T18:30:00Z"), hours)).toBe(false); // 19:30 BST
    expect(insideTrackingHours(new Date("2026-07-01T06:30:00Z"), hours)).toBe(true); // 07:30 BST
  });

  it("pairs once a day, reading the mileage, and keeps location only inside the tracking hours", async () => {
    const fix = { lat: 53.8231, lng: -1.5794, accuracy: 9, method: "simulated" };
    const first = await post("/api/fleet/my-van/pair", { idempotencyKey: "pair-test-0001", location: fix });
    expect(first.statusCode).toBe(201);
    const e = first.json().event;
    expect(e.type).toBe("paired");
    expect(e.odometer).toBeGreaterThan(1000);
    const inside = insideTrackingHours(new Date(e.at), { start: "07:00", end: "19:00" });
    expect(e.hasLocation).toBe(inside);
    // Retry with the same key, and a second pairing later: both return the first.
    expect((await post("/api/fleet/my-van/pair", { idempotencyKey: "pair-test-0001", location: fix })).json().event.id).toBe(e.id);
    const again = await post("/api/fleet/my-van/pair", { idempotencyKey: "pair-test-0002" });
    expect(again.statusCode).toBe(200);
    expect(again.json().event.id).toBe(e.id);
    expect((await get("/api/fleet/my-van")).json().paired.id).toBe(e.id);
  });

  it("reports a defect with a photo, which the fleet manager sees and marks fixed", async () => {
    expect((await post("/api/fleet/my-van/defects", { idempotencyKey: "defect-bad-01", category: "teapot", description: "x" })).statusCode).toBe(400);
    const r = await post("/api/fleet/my-van/defects", { idempotencyKey: "defect-test-01", category: "lights", description: "Offside indicator flickering", photo: PNG });
    expect(r.statusCode).toBe(201);
    const id = r.json().event.id;
    const [att] = await q("SELECT size_bytes, sha256 FROM van_attachments WHERE van_event_id = $1", [id]);
    expect(att.size_bytes).toBeGreaterThan(0);
    const home = (await get("/api/fleet/home")).json();
    const shown = home.defects.find((d: { eventId: string }) => d.eventId === id);
    expect(shown).toMatchObject({ registration: "YK73 NGF", severity: "safety", reportedBy: "Sam Patel" });
    expect(shown.photoId).toBeTruthy();
    expect((await get(`/api/fleet/photos/${shown.photoId}`)).headers["x-content-sha256"]).toBe(att.sha256);

    const clear = await post(`/api/fleet/vans/${shown.id}/defects/${id}/clear`, { idempotencyKey: "clear-test-01", note: "Bulb replaced" }, "laptop-bc-01");
    expect(clear.statusCode).toBe(201);
    expect((await post(`/api/fleet/vans/${shown.id}/defects/${id}/clear`, { idempotencyKey: "clear-test-02" }, "laptop-bc-01")).statusCode).toBe(409);
    const [who] = await q("SELECT u.display_name FROM van_events e JOIN users u ON u.id = e.user_id WHERE e.id = $1", [clear.json().event.id]);
    expect(who.display_name).toBe("Bethany Croft");
    expect((await get("/api/fleet/home")).json().defects.some((d: { eventId: string }) => d.eventId === id)).toBe(false);
  });

  it("shows the engineer only their own records, newest first", async () => {
    const rec = (await get("/api/fleet/my-van/record")).json();
    expect(rec.trackingHours).toEqual({ start: "07:00", end: "19:00" });
    expect(rec.events.length).toBeGreaterThan(5);
    const [sam] = await q("SELECT e.id FROM engineers e JOIN users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel'");
    const [others] = await q("SELECT count(*)::int n FROM van_events WHERE id = ANY($1::uuid[]) AND engineer_id <> $2", [rec.events.map((e: { id: string }) => e.id), sam.id]);
    expect(others.n).toBe(0);
  });

  it("keeps the van history chain valid after the writes", async () => {
    const [r] = await q("SELECT * FROM verify_chain('van_events')");
    expect(r.valid).toBe(true);
  });
});

describe("module switch", () => {
  it("refuses the fleet API while Fleet is switched off", async () => {
    const flip = (enabled: boolean) => server.inject({ method: "POST", url: "/api/modules/fleet", payload: { enabled }, headers: { "x-device-id": "laptop-bc-01" } });
    expect((await flip(false)).statusCode).toBe(200);
    expect((await get("/api/fleet/home")).statusCode).toBe(404);
    expect((await get("/api/fleet/my-van")).statusCode).toBe(404);
    expect((await get("/api/engineer/today")).statusCode).toBe(200); // the engineer's day still works
    expect((await flip(true)).statusCode).toBe(200);
    expect((await get("/api/fleet/home")).statusCode).toBe(200);
  });
});
