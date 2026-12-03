// Fleet F3c part 2 (Prompt 21b): recovering the cost of new van damage, and the camera gate's connection point.
// Recovery: the seeded cases and their states, who had the van, the decision rules, the evidence pack (photos with
// their SHA-256, both chains checked, each download logged), and damage_recovery.review deciding who may read or
// decide. The gate: no secret means no gate; the signature and its time are checked; a resend is the same pass; a
// plate that matches no van is held, then matched by hand; the provider's findings are decided by the fleet manager;
// and the demo lane, now a signed gate pass, still makes the inspection, the tyre work order and the damage alert.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { runRules } from "../server/src/fraud/rules.js";
import { VAN_RULES } from "../server/src/fleet/misuse-rules.js";
import { StandInDamageAnalyser } from "../server/src/fleet/damage.js";
import { signGateBody } from "../server/src/fleet/gate.js";
import { vanViewPhoto } from "../server/src/demo/images.js";
import { freshDatabase } from "./helpers.js";

process.env.LOG_LEVEL = "silent";
process.env.DEMO_MODE = "true";
const SECRET = "test-gate-secret-5d1e0c8a";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let app: FastifyInstance;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_recovery"); // built for today: Sam's inspection is due today
  await db.owner.query("DELETE FROM fm.module_switches");
  app = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null }, damage: new StandInDamageAnalyser() });
});
afterAll(async () => {
  delete process.env.GATE_WEBHOOK_SECRET;
  await app?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const H = { "x-device-id": "laptop-bc-01" };
const as = (userId?: string) => (userId ? { ...H, "x-acting-user": userId } : H);
const get = (url: string, userId?: string) => app.inject({ method: "GET", url, headers: as(userId) });
const post = (url: string, payload: Record<string, unknown> = {}, userId?: string) => app.inject({ method: "POST", url, headers: as(userId), payload });
let k = 0;
const key = () => `test-recovery-${++k}-${Date.now()}`;
const png = (view: string, seed: string, scrape = false) => `data:image/png;base64,${vanViewPhoto(view, seed, false, scrape).toString("base64")}`;

const send = (body: Record<string, unknown> | string, opts: { secret?: string; ts?: number } = {}) => {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  return app.inject({ method: "POST", url: "/api/fleet/gate/results", headers: { "content-type": "application/json", "x-gate-timestamp": ts, "x-gate-signature": signGateBody(opts.secret ?? SECRET, ts, raw) }, payload: raw });
};

describe("recovery: the seeded cases", () => {
  it("lists each confirmed new mark once, with its state, and the recovery log verifies", async () => {
    const r = await get("/api/fleet/recovery");
    expect(r.statusCode).toBe(200);
    const cases = r.json().cases as { status: string; route: string | null; foundAt: string; currency: string }[];
    expect(cases.length).toBe(6); // 5 agreed and 1 changed at the seeded photo checks
    const by = (s: string) => cases.filter((c) => c.status === s).length;
    expect({ to_decide: by("to_decide"), decided: by("decided"), recovered: by("recovered"), closed: by("closed") }).toEqual({ to_decide: 2, decided: 2, recovered: 1, closed: 1 });
    expect(cases[0]!.status).toBe("to_decide");
    expect(cases.every((c) => c.foundAt === "photo_check" && ["GBP", "EUR"].includes(c.currency))).toBe(true);
    const [v] = await q("SELECT * FROM fm.verify_chain('recovery_events')");
    expect(v).toMatchObject({ valid: true });
    expect(Number(v.rows_checked)).toBeGreaterThanOrEqual(7);
    const integrity = (await get("/api/integrity")).json();
    expect(JSON.stringify(integrity)).toContain("recovery_events");
  });

  it("holds a gate pass from this morning whose plate matched no van, with its photos", async () => {
    const g = (await get("/api/fleet/gate")).json();
    expect(g.exceptions).toHaveLength(1);
    expect(g.exceptions[0]).toMatchObject({ provider: "lanecam", lane: "Leeds Drive-Through Inspection Lane", match: null, angles: 8 });
    const d = (await get(`/api/fleet/gate/${g.exceptions[0].id}`)).json();
    expect(d.photos).toHaveLength(8);
    const img = await get(`/api/fleet/gate/${d.id}/held/nearside`);
    expect(img.statusCode).toBe(200);
    expect(createHash("sha256").update(img.rawPayload).digest("hex")).toBe(d.photos.find((p: { angle: string }) => p.angle === "nearside").sha256);
  });
});

describe("recovery: deciding a case", () => {
  let id: string;
  beforeAll(async () => {
    id = (await get("/api/fleet/recovery")).json().cases.find((c: { status: string }) => c.status === "to_decide").findingId;
  });

  it("shows who had the van between the earlier photo and the damage, and a guide in the van's currency", async () => {
    const d = (await get(`/api/fleet/recovery/${id}`)).json();
    expect(d.drivers.length).toBeGreaterThanOrEqual(1);
    expect(d.window.hasBefore).toBe(true);
    expect(d.guide).toBeGreaterThan(0);
    expect(d.mayDecide).toBe(true);
    expect(d.events).toEqual([]);
  });

  it("refuses what is not allowed", async () => {
    expect((await post(`/api/fleet/recovery/${id}/decide`, { route: "fine", reason: "Just because", idempotencyKey: key() })).statusCode).toBe(422);
    expect((await post(`/api/fleet/recovery/${id}/decide`, { route: "recharge", estimate: 150, reason: "no", idempotencyKey: key() })).statusCode).toBe(422);
    const someone = (await q("SELECT e.id FROM engineers e JOIN users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel'"))[0].id;
    const d = (await get(`/api/fleet/recovery/${id}`)).json();
    if (!d.drivers.some((x: { engineerId: string }) => x.engineerId === someone)) {
      const r = await post(`/api/fleet/recovery/${id}/decide`, { route: "recharge", driverEngineerId: someone, estimate: 150, reason: "Recharge to the depot", idempotencyKey: key() });
      expect(r.statusCode).toBe(422);
      expect(r.json().error).toMatch(/did not have the van/);
    }
    expect((await post(`/api/fleet/recovery/${id}/recovered`, { amount: 10, reason: "Too early", idempotencyKey: key() })).statusCode).toBe(409);
    expect((await post(`/api/fleet/recovery/${id}/evidence-pack`, { purpose: "For the depot manager" })).statusCode).toBe(409);
  });

  it("records a recharge, the evidence pack and the money recovered, each a chained event", async () => {
    const d = (await get(`/api/fleet/recovery/${id}`)).json();
    const driver = d.drivers[d.drivers.length - 1].engineerId;
    const k1 = key();
    const r = await post(`/api/fleet/recovery/${id}/decide`, { route: "recharge", driverEngineerId: driver, estimate: 185.5, reason: "Not reported at the time: recharge to the depot", idempotencyKey: k1 });
    expect(r.statusCode).toBe(200);
    expect(r.json().case).toMatchObject({ status: "decided", route: "recharge", estimate: 185.5 });
    expect((await post(`/api/fleet/recovery/${id}/decide`, { route: "recharge", driverEngineerId: driver, estimate: 185.5, reason: "Not reported at the time: recharge to the depot", idempotencyKey: k1 })).json().replayed).toBe(true);

    const p = await post(`/api/fleet/recovery/${id}/evidence-pack`, { purpose: "For the depot manager, with the recharge" });
    expect(p.statusCode).toBe(200);
    const pack = p.json().file;
    expect(pack.mark.findingId).toBe(id);
    const [ph] = await q("SELECT sha256 FROM van_photos WHERE id = $1", [pack.photos.after.photoId]);
    expect(pack.photos.after.sha256).toBe(ph.sha256);
    expect(pack.photos.before.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pack.whoHadTheVan.drivers.length).toBeGreaterThanOrEqual(1);
    expect(pack.chains).toEqual([expect.objectContaining({ table: "van_events", valid: true }), expect.objectContaining({ table: "recovery_events", valid: true })]);
    expect(pack.recoveryLog.map((e: { type: string }) => e.type)).toEqual(["decided", "pack_downloaded"]);

    const done = await post(`/api/fleet/recovery/${id}/recovered`, { amount: 185.5, reason: "Charged to the depot's repair budget", idempotencyKey: key() });
    expect(done.statusCode).toBe(200);
    expect(done.json().case.status).toBe("recovered");
    expect((await post(`/api/fleet/recovery/${id}/decide`, { route: "none", reason: "Changed my mind", idempotencyKey: key() })).statusCode).toBe(409);
    const [v] = await q("SELECT * FROM fm.verify_chain('recovery_events')");
    expect(v.valid).toBe(true);
  });

  it("needs a claim reference to record an insurance recovery", async () => {
    const other = (await get("/api/fleet/recovery")).json().cases.find((c: { status: string }) => c.status === "to_decide").findingId;
    expect((await post(`/api/fleet/recovery/${other}/decide`, { route: "insurance", estimate: 420, reason: "Claim on the fleet policy", idempotencyKey: key() })).statusCode).toBe(200);
    expect((await post(`/api/fleet/recovery/${other}/recovered`, { amount: 420, reason: "Insurer paid", idempotencyKey: key() })).statusCode).toBe(422);
    const r = await post(`/api/fleet/recovery/${other}/recovered`, { amount: 420, claimReference: "FLT-88213", reason: "Insurer paid the claim", idempotencyKey: key() });
    expect(r.statusCode).toBe(200);
    expect(r.json().case.events.at(-1)).toMatchObject({ type: "recovered", claimReference: "FLT-88213", recovered: 420 });
  });

  it("is read-only for the internal auditor and closed to an engineer (damage_recovery.review)", async () => {
    const [auditor] = await q("SELECT u.id FROM users u WHERE fm.holds_level(u.id, 'damage_recovery.review', ARRAY['R']) AND NOT fm.holds_level(u.id, 'damage_recovery.review', ARRAY['W']) LIMIT 1");
    expect(auditor).toBeDefined();
    expect((await get("/api/fleet/recovery", auditor.id)).statusCode).toBe(200);
    expect((await get(`/api/fleet/recovery/${id}`, auditor.id)).json().mayDecide).toBe(false);
    expect((await post(`/api/fleet/recovery/${id}/close`, { reason: "Auditor closing it", idempotencyKey: key() }, auditor.id)).statusCode).toBe(403);
    const [sam] = await q("SELECT id FROM users WHERE display_name = 'Sam Patel'");
    expect((await get("/api/fleet/recovery", sam.id)).statusCode).toBe(403);
  });
});

describe("the camera gate connection point", () => {
  const pass = (over: Record<string, unknown> = {}) => ({
    provider: "lanecam", event_id: `T-${++k}`, lane_id: laneId, plate: plateOf, direction: "in", captured_at: new Date(Date.now() - 60_000).toISOString(),
    images: ["front", "rear", "nearside", "offside"].map((a) => ({ angle: a, data: png(a, `${k}${a}`, a === "offside") })), ...over,
  });
  let laneId: string, plateOf: string, vanId: string;
  beforeAll(async () => {
    laneId = (await q("SELECT id FROM fleet_suppliers WHERE kind = 'inspection_lane' AND depot = 'Leeds'"))[0].id;
    const [v] = await q(`SELECT v.id, v.registration FROM vans v JOIN van_assignments a ON a.van_id = v.id AND a.ends_on IS NULL
                          WHERE v.id NOT IN (SELECT van_id FROM engineers WHERE van_id IS NOT NULL AND user_id IN (SELECT id FROM users WHERE display_name IN ('Sam Patel')))
                            AND v.registration ~ '^[A-Z]{2}[0-9]{2} ' ORDER BY v.registration LIMIT 1`);
    vanId = v.id;
    plateOf = String(v.registration).replace(" ", "-").toLowerCase(); // read with a hyphen, in lower case: still matched
  });

  it("is off until the shared secret is set", async () => {
    delete process.env.GATE_WEBHOOK_SECRET;
    expect((await send(pass())).statusCode).toBe(503);
    process.env.GATE_WEBHOOK_SECRET = SECRET;
  });

  it("checks the signature and its time", async () => {
    expect((await send(pass(), { secret: "not-the-secret" })).statusCode).toBe(401);
    expect((await send(pass(), { ts: Math.floor(Date.now() / 1000) - 600 })).statusCode).toBe(401);
    const raw = JSON.stringify(pass());
    const ts = String(Math.floor(Date.now() / 1000));
    const r = await app.inject({ method: "POST", url: "/api/fleet/gate/results", headers: { "content-type": "application/json", "x-gate-timestamp": ts, "x-gate-signature": signGateBody(SECRET, ts, raw) }, payload: raw.replace("lanecam", "lanecan") });
    expect(r.statusCode).toBe(401);
    expect((await send(pass({ images: [] }))).statusCode).toBe(422);
    expect((await send(pass({ findings: [{ angle: "roof", panel: "roof", kind: "dent", confidence: 0.8 }] }))).statusCode).toBe(422); // no roof image sent
  });

  it("matches the plate, files the photos with the van, and treats a resend as the same pass", async () => {
    const body = pass({ findings: [{ angle: "offside", panel: "offside", kind: "scrape", size_mm: 200, location: "rear door", confidence: 0.88 }] });
    const r = await send(body);
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ replayed: false, matched: true, inspectionId: null });
    const again = await send(body);
    expect(again.json()).toMatchObject({ replayed: true, passId: r.json().passId });
    const [n] = await q("SELECT count(*)::int n FROM van_photos WHERE gate_pass_id = $1", [r.json().passId]);
    expect(n.n).toBe(4);
    const [e] = await q("SELECT e.event_type, e.van_id FROM gate_pass_matches m JOIN van_events e ON e.id = m.van_event_id WHERE m.pass_id = $1", [r.json().passId]);
    expect(e).toMatchObject({ event_type: "gate_pass", van_id: vanId });

    // The fleet manager reviews the gate's own finding: agreed, it becomes a recovery case found at the gate.
    const a = (await post(`/api/fleet/gate/${r.json().passId}/check`, { use: "provider" })).json();
    expect(a.findings).toEqual([expect.objectContaining({ view: "offside", panel: "offside", kind: "scrape", confidence: 0.88 })]);
    expect((await post(`/api/fleet/gate/${r.json().passId}/findings`, { use: "provider", analysisId: a.analysisId, decisions: [] })).statusCode).toBe(422);
    const s = await post(`/api/fleet/gate/${r.json().passId}/findings`, { use: "provider", analysisId: a.analysisId, decisions: [{ id: a.findings[0].id, decision: "agreed" }] });
    expect(s.statusCode).toBe(200);
    expect(s.json().findings).toEqual([expect.objectContaining({ source: "provider", decision: "agreed", isNew: true })]);
    const cases = (await get("/api/fleet/recovery")).json().cases;
    expect(cases.some((c: { foundAt: string; vanId: string }) => c.foundAt === "gate" && c.vanId === vanId)).toBe(true);
    expect((await post(`/api/fleet/gate/${r.json().passId}/findings`, { use: "by_hand", added: [] })).statusCode).toBe(409);
  });

  it("runs our AI on the four sides when asked", async () => {
    const r = await send(pass());
    const a = (await post(`/api/fleet/gate/${r.json().passId}/check`, { use: "ai" })).json();
    expect(a.available).toBe(true);
    expect(a.analyser).toBe("stand_in");
  });

  it("holds a plate that matches no van, until the fleet manager says which van it was", async () => {
    const r = await send(pass({ plate: "ZZ99 ZZZ" }));
    expect(r.json()).toMatchObject({ matched: false, registration: null });
    const id = r.json().passId;
    expect((await get("/api/fleet/gate")).json().exceptions.some((g: { id: string }) => g.id === id)).toBe(true);
    expect((await post(`/api/fleet/gate/${id}/check`, { use: "ai" })).statusCode).toBe(409);
    expect((await post(`/api/fleet/gate/${id}/match`, { registration: "ZZ99 ZZZ", reason: "Guessing" })).statusCode).toBe(422);
    const reg = (await q("SELECT registration FROM vans WHERE id = $1", [vanId]))[0].registration;
    const m = await post(`/api/fleet/gate/${id}/match`, { registration: reg, reason: "Plate dirty; the depot gate log shows this van at 07:12" });
    expect(m.statusCode).toBe(200);
    const d = (await get(`/api/fleet/gate/${id}`)).json();
    expect(d.match).toMatchObject({ registration: reg, method: "by_hand", by: "Bethany Croft" });
    expect(d.photos.every((p: { photoId: string | null }) => p.photoId)).toBe(true);
    expect((await post(`/api/fleet/gate/${id}/match`, { registration: reg, reason: "Again, by mistake" })).statusCode).toBe(409);
  });

  it("the demo lane is a signed gate pass and still makes the inspection, the tyre work order and the damage alert", async () => {
    const r = await post("/api/demo/inspection-lane");
    expect(r.statusCode).toBe(200);
    expect(r.json().workOrder).toMatch(/^WO-\d{6}$/);
    const [g] = await q("SELECT g.provider, g.angle_count, m.method, m.inspection_id FROM gate_passes g JOIN gate_pass_matches m ON m.pass_id = g.id WHERE m.inspection_id = $1", [r.json().id]);
    expect(g).toMatchObject({ provider: "lanecam", angle_count: 8, method: "plate" });
    const raised = await runRules(db.app, null, VAN_RULES);
    expect(raised.fraud_van_damage).toBe(1);
  });
});

describe("the new history can't be changed", () => {
  it("rejects UPDATE and DELETE on gate passes, matches and the recovery log, in the database and for the app", async () => {
    for (const t of ["gate_passes", "gate_pass_matches", "recovery_events"]) {
      await expect(q(`UPDATE ${t} SET device_id = 'x'`)).rejects.toThrow(/append-only/);
      await expect(q(`DELETE FROM ${t}`)).rejects.toThrow(/append-only/);
      await expect(db.app.query(`UPDATE fm.${t} SET device_id = 'x'`)).rejects.toThrow(/permission denied/);
      await expect(db.app.query(`DELETE FROM fm.${t}`)).rejects.toThrow(/permission denied/);
    }
  });
});
