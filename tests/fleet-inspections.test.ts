// Fleet F3b: the seeded inspections, handovers and driving scores; exactly the planted damage and overload alerts;
// damage that was reported or noted at handover raising nothing; Sam's van through the inspection lane (an
// unreported scrape becomes an alert, a low tyre a work order with booking options); handover photos on the phone;
// driving style as coaching with a kept note; and the new history refusing changes.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { runRules } from "../server/src/fraud/rules.js";
import { VAN_RULES } from "../server/src/fleet/misuse-rules.js";
import { freshDatabase } from "./helpers.js";

process.env.LOG_LEVEL = "silent";
process.env.DEMO_MODE = "true";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_fleet_inspections"); // built for today: Sam's inspection is due today
  await db.owner.query("DELETE FROM fm.module_switches");
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const H = { "x-device-id": "phone-sp-7c21" };
const get = (url: string) => server.inject({ method: "GET", url, headers: H });
const post = (url: string, payload: Record<string, unknown> = {}, headers = H) => server.inject({ method: "POST", url, headers, payload });
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

describe("seeded F3b data", () => {
  it("has an inspection lane per depot and a monthly inspection for every van, each with its event", async () => {
    const [r] = await q(`SELECT (SELECT count(*)::int FROM fleet_suppliers WHERE kind = 'inspection_lane') lanes,
                                (SELECT count(*)::int FROM van_inspections) n,
                                (SELECT count(*)::int FROM van_inspections i JOIN van_events e ON e.id = i.van_event_id AND e.event_type = 'inspection') linked,
                                (SELECT count(DISTINCT van_id)::int FROM van_inspections WHERE inspected_at > now() - interval '35 days') recent,
                                (SELECT count(*)::int FROM vans WHERE status = 'in_use' AND first_registered < current_date - 60) vans`);
    expect(r.lanes).toBe(21);
    expect(r.linked).toBe(r.n);
    expect(r.recent).toBeGreaterThanOrEqual(r.vans);
  });

  it("raises exactly the planted damage and overload, not damage that was reported or noted at handover", async () => {
    const rows = await q(`SELECT alert_type, count(*)::int n FROM alerts WHERE alert_type IN ('fraud_van_damage', 'fraud_van_overload') GROUP BY 1 ORDER BY 1`);
    expect(rows).toEqual([{ alert_type: "fraud_van_damage", n: 4 }, { alert_type: "fraud_van_overload", n: 1 }]);
    const [known] = await q(`SELECT count(DISTINCT i.van_id)::int n FROM van_inspections i WHERE jsonb_array_length(i.damage) > 0`);
    expect(known.n).toBeGreaterThan(4); // reported and handover damage is found too, and raises nothing
    expect(Object.values(await runRules(db.app, null, VAN_RULES)).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it("keeps handover photos for every handover, write-once with their SHA-256", async () => {
    const [r] = await q(`SELECT count(*)::int n, bool_and((SELECT count(*) FROM van_photos p WHERE p.handover_id = h.id) = 6) six FROM van_handovers h`);
    expect(r.n).toBeGreaterThan(20);
    expect(r.six).toBe(true);
  });

  it("lists engineers whose driving dropped, for coaching, and raises no alert for it", async () => {
    const r = (await get("/api/fleet/coaching")).json().engineers as { name: string; recent: number; before: number; lastNote: unknown }[];
    expect(r).toHaveLength(4);
    expect(r.every((c) => c.before - c.recent >= 12)).toBe(true);
    expect(r.filter((c) => c.lastNote)).toHaveLength(1);
    expect((await q("SELECT 1 FROM alerts WHERE alert_type LIKE '%driving%'")).length).toBe(0);
  });
});

describe("Sam's van through the inspection lane", () => {
  it("is due today, at his nearest lane", async () => {
    const s = (await get("/api/fleet/my-van/inspection-status")).json();
    expect(s).toMatchObject({ due: true, lane: { name: "Leeds Drive-Through Inspection Lane" } });
    expect(s.daysSince).toBeGreaterThanOrEqual(30);
  });

  it("records the results, raises a tyre work order for the low tread, and the unreported scrape as an alert", async () => {
    const r = await post("/api/demo/inspection-lane");
    expect(r.statusCode).toBe(200);
    expect(r.json().workOrder).toMatch(/^WO-\d{6}$/);
    const [wo] = await q("SELECT rule_code, urgency, status, jsonb_array_length(options) n FROM fleet_work_orders WHERE reference = $1", [r.json().workOrder]);
    expect(wo).toMatchObject({ rule_code: "tyre_worn", urgency: "urgent", status: "proposed" });
    expect(wo.n).toBeGreaterThan(0);
    const raised = await runRules(db.app, null, VAN_RULES);
    expect(raised.fraud_van_damage).toBe(1);
    const [a] = await q(`SELECT summary, evidence FROM alerts WHERE dedupe_key = 'van_damage:' || $1`, [r.json().id]);
    expect(a.summary).toMatch(/YK73 NGF \(Sam Patel\): scrape on the nearside/);
    const photo = await get(`/api/fleet/van-photos/${a.evidence.scanner_photo}`);
    expect(photo.statusCode).toBe(200);
    expect(createHash("sha256").update(photo.rawPayload).digest("hex")).toBe(photo.headers["x-content-sha256"]);
    expect((await get("/api/fleet/my-van/inspection-status")).json().due).toBe(false);
    expect((await post("/api/demo/inspection-lane")).statusCode).toBe(409);
  });

  it("shows on the van page", async () => {
    const van = (await q("SELECT van_id FROM engineers e JOIN users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel'"))[0].van_id;
    const d = (await get(`/api/fleet/vans/${van}/inspections`)).json();
    expect(d.inspections[0]).toMatchObject({ tread: { rl: 2.1 }, damage: [{ panel: "nearside", kind: "scrape" }] });
    expect(d.handovers.length).toBeGreaterThan(0);
  });
});

describe("handover photos on the phone", () => {
  it("are due for a newly assigned van, need all six, and are kept with the damage ticked", async () => {
    // Give Sam a new assignment of his van today (the old one ends yesterday), as if he had just taken it over.
    await db.owner.query(`UPDATE fm.van_assignments SET ends_on = current_date - 1 WHERE engineer_id = (SELECT e.id FROM fm.engineers e JOIN fm.users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel') AND ends_on IS NULL`);
    await db.owner.query(`INSERT INTO fm.van_assignments (van_id, engineer_id, starts_on, use_policy, private_miles_per_year, created_by, created_device)
                          SELECT e.van_id, e.id, current_date, 'private_allowed', 1000, (SELECT id FROM fm.users WHERE role = 'fleet_manager'), 'laptop-bc-01'
                            FROM fm.engineers e JOIN fm.users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel'`);
    expect((await get("/api/fleet/my-van/handover")).json().due).toBe(true);
    const five = { front: PNG, rear: PNG, nearside: PNG, offside: PNG, load_area: PNG };
    expect((await post("/api/fleet/my-van/handover", { idempotencyKey: "test-handover-1", photos: five, damage: [] })).statusCode).toBe(422);
    const body = { idempotencyKey: "test-handover-2", photos: { ...five, dashboard: PNG }, damage: [{ panel: "rear" }] };
    const r = await post("/api/fleet/my-van/handover", body);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ to: "Sam Patel", damage: [{ panel: "rear" }] });
    expect(r.json().photos).toHaveLength(6);
    expect((await post("/api/fleet/my-van/handover", body)).statusCode).toBe(200); // replay
    expect((await get("/api/fleet/my-van/handover")).json().due).toBe(false);
  });
});

describe("driving style coaching notes", () => {
  it("are kept with who wrote them, and need a few words", async () => {
    const c = (await get("/api/fleet/coaching")).json().engineers[0];
    const LH = { "x-device-id": "laptop-bc-01" };
    expect((await post("/api/fleet/coaching", { engineerId: c.engineerId, note: "ok" }, LH)).statusCode).toBe(422);
    expect((await post("/api/fleet/coaching", { engineerId: c.engineerId, note: "Talked it through: tired after the long Leeds runs. Agreed earlier starts." }, LH)).statusCode).toBe(201);
    const after = (await get("/api/fleet/coaching")).json().engineers.find((x: { engineerId: string }) => x.engineerId === c.engineerId);
    expect(after.lastNote).toMatchObject({ by: "Bethany Croft" });
  });
});

describe("the new history can't be changed", () => {
  it("rejects UPDATE and DELETE on inspections, handovers, photos, scores and notes", async () => {
    for (const t of ["van_inspections", "van_handovers", "van_photos", "driving_scores", "coaching_notes"]) {
      await expect(db.owner.query(`DELETE FROM fm.${t}`)).rejects.toThrow(/append-only|not allowed|reject/i);
    }
    await expect(db.owner.query("UPDATE fm.van_inspections SET weight_kg = 1000")).rejects.toThrow(/append-only|not allowed|reject/i);
    await expect(db.app.query("UPDATE fm.driving_scores SET score = 100")).rejects.toThrow(/permission denied/);
  });
  it("the van history chain still verifies", async () => {
    expect((await q("SELECT * FROM fm.verify_chain('van_events')"))[0].valid).toBe(true);
  });
});
