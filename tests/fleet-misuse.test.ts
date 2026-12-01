// Fleet F3a: the seeded misuse cases and only those; a break-in on Sam's van becoming a van check on his phone and one
// combined theft alert with the camera clip held; write-offs that keep van stock reconciled; footage retention; a
// fuel card purchase that doesn't fit the van raised when its import is approved; the misuse alerts kept to the Fleet
// screen; and the new history tables refusing changes.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { runRules } from "../server/src/fraud/rules.js";
import { VAN_RULES } from "../server/src/fleet/misuse-rules.js";
import { recordDoorEvent, removeExpiredFootage } from "../server/src/fleet/misuse.js";
import { parseCsv, toCsv } from "../server/src/dataio/types.js";
import { freshDatabase } from "./helpers.js";

process.env.LOG_LEVEL = "silent";
process.env.DEMO_MODE = "true";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const people: Record<string, string> = {};

beforeAll(async () => {
  db = await freshDatabase("northgate_test_fleet_misuse"); // built for today: the break-in is "last night"
  await db.owner.query("DELETE FROM fm.module_switches");
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  for (const u of (await db.owner.query("SELECT id, display_name FROM fm.users")).rows) people[u.display_name] = u.id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const H = { "x-device-id": "phone-sp-7c21" };
const get = (url: string) => server.inject({ method: "GET", url, headers: H });
const post = (url: string, payload: Record<string, unknown> = {}) => server.inject({ method: "POST", url, headers: H, payload });

describe("seeded F3a data", () => {
  it("tags only tools worth the threshold or more, and every fuel purchase is at a known forecourt", async () => {
    const [t] = await q(`SELECT count(*)::int n, min(value / CASE currency WHEN 'EUR' THEN 1.18 ELSE 1 END)::numeric low FROM tools`);
    expect(t.n).toBeGreaterThan(1500);
    expect(Number(t.low)).toBeGreaterThanOrEqual(100);
    const [f] = await q(`SELECT count(*)::int n FROM fuel_card_transactions t WHERE NOT EXISTS (SELECT 1 FROM fuel_stations s WHERE s.provider = t.provider AND s.name = t.site_name AND s.postcode = t.site_postcode)`);
    expect(f.n).toBe(0);
  });

  it("splits each day's mileage: business inside the hours, private outside less the commute", async () => {
    const [m] = await q(`SELECT count(*)::int n, bool_and(private_miles = greatest(0, out_of_hours_miles - commute_miles)) ok FROM van_private_miles`);
    expect(m.n).toBeGreaterThan(50_000);
    expect(m.ok).toBe(true);
    const [chain] = await q(`SELECT count(*)::int bad FROM van_mileage_days a JOIN van_mileage_days b ON b.van_id = a.van_id AND b.day = a.day + 1 WHERE b.odometer_start <> a.odometer_next`);
    expect(chain.bad).toBe(0);
  });

  it("raises exactly the planted cases, a few already explained", async () => {
    const rows = await q(`SELECT alert_type, status, count(*)::int n FROM alerts WHERE alert_type IN ('fraud_van_fuel', 'fraud_van_private_miles', 'fraud_van_stock_gap', 'fraud_van_theft') GROUP BY 1, 2 ORDER BY 1, 2`);
    // For the first ten weeks of a tax year nobody has driven enough private miles yet, so that count is not checked then.
    const [ty] = await q(`SELECT (d - make_date(extract(year FROM d)::int - CASE WHEN to_char(d, 'MMDD') < '0406' THEN 1 ELSE 0 END, 4, 6))::int days FROM (SELECT (now() AT TIME ZONE 'Europe/London')::date d) x`);
    const early = ty.days < 70;
    expect(rows.filter((r) => !early || r.alert_type !== "fraud_van_private_miles")).toEqual([
      { alert_type: "fraud_van_fuel", status: "open", n: 9 },
      { alert_type: "fraud_van_fuel", status: "resolved", n: 2 },
      ...(early ? [] : [{ alert_type: "fraud_van_private_miles", status: "open", n: 8 }]),
      { alert_type: "fraud_van_stock_gap", status: "open", n: 1 },
      { alert_type: "fraud_van_theft", status: "resolved", n: 1 },
    ]);
    // Running the checks again finds nothing new.
    const again = await runRules(db.app, null, VAN_RULES);
    expect(Object.values(again).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it("keeps the camera footage the theft alert holds, and the van stock reconciles", async () => {
    const [a] = await q(`SELECT evidence -> 'clip' ->> 'id' AS clip FROM alerts WHERE alert_type = 'fraud_van_theft'`);
    expect(a.clip).toBeTruthy();
    expect((await q("SELECT 1 FROM van_camera_clip_media WHERE clip_id = $1", [a.clip])).length).toBe(1);
    expect((await q("SELECT 1 FROM van_stock_reconciliation WHERE recorded_quantity <> movement_quantity")).length).toBe(0);
  });

  it("doesn't ask Sam for a van check today: he counted two days ago", async () => {
    const r = (await get("/api/fleet/my-van/check-status")).json();
    expect(r).toMatchObject({ due: false, reason: null, daysSince: 2 });
  });
});

describe("a break-in on Sam's van", () => {
  let form: { parts: { partId: string; expected: number; description: string }[]; tools: { toolId: string; description: string }[] };

  it("records the door and the alarm out of hours, with no location, and a camera clip", async () => {
    const r = await post("/api/demo/van-break-in");
    expect(r.statusCode).toBe(200);
    const ev = await q(`SELECT event_type, latitude FROM van_events WHERE id IN ($1, $2)`, [r.json().doorEventId, r.json().alarmEventId]);
    expect(ev.map((e) => e.event_type).sort()).toEqual(["alarm", "door_opened"]);
    expect(ev.every((e) => e.latitude === null)).toBe(true);
    const clip = await get(`/api/fleet/clips/${r.json().clipId}`);
    expect(clip.statusCode).toBe(200);
    expect(createHash("sha256").update(clip.rawPayload).digest("hex")).toBe(clip.headers["x-content-sha256"]);
    expect((await post("/api/demo/van-break-in")).statusCode).toBe(409);
  });

  it("puts a van check on Sam's Today screen", async () => {
    const s = (await get("/api/fleet/my-van/check-status")).json();
    expect(s).toMatchObject({ due: true, reason: "after_alarm" });
    expect(s.doors.map((d: { type: string }) => d.type)).toEqual(["door_opened", "alarm"]);
    form = (await get("/api/fleet/my-van/check")).json();
    expect(form.parts.length).toBeGreaterThan(5);
    expect(form.tools.length).toBeGreaterThan(0);
  });

  it("refuses a count that leaves items out", async () => {
    const r = await post("/api/fleet/my-van/check", { idempotencyKey: "test-count-partial", parts: form.parts.slice(1).map((p) => ({ partId: p.partId, counted: p.expected })), tools: [] });
    expect(r.statusCode).toBe(422);
  });

  it("writes off what's missing and raises one theft alert holding the clip", async () => {
    const short = form.parts.filter((p) => p.expected >= 1).slice(0, 2);
    const before = await q("SELECT part_id, quantity FROM van_stock WHERE van_id = (SELECT van_id FROM engineers e JOIN users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel')");
    const payload = {
      idempotencyKey: "test-count-after-alarm",
      parts: form.parts.map((p) => ({ partId: p.partId, counted: short.includes(p) ? p.expected - 1 : p.expected })),
      tools: form.tools.map((t, i) => ({ toolId: t.toolId, present: i !== 0 })),
    };
    const r = await post("/api/fleet/my-van/check", payload);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ reason: "after_alarm", partsShort: 2, toolsMissing: 1 });
    expect((await post("/api/fleet/my-van/check", payload)).statusCode).toBe(200); // replay
    const after = await q("SELECT part_id, quantity FROM van_stock WHERE van_id = (SELECT van_id FROM engineers e JOIN users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel')");
    const delta = after.reduce((s, a) => s + (Number(before.find((b) => b.part_id === a.part_id)?.quantity) - Number(a.quantity)), 0);
    expect(delta).toBe(2);
    expect((await q("SELECT 1 FROM van_stock_reconciliation WHERE recorded_quantity <> movement_quantity")).length).toBe(0);
    expect((await q("SELECT status, van_id FROM tools WHERE id = $1", [form.tools[0]!.toolId]))[0]).toEqual({ status: "missing", van_id: null });

    const raised = await runRules(db.app, null, VAN_RULES);
    expect(raised.fraud_van_stock_gap).toBe(1);
    const [a] = await q(`SELECT alert_type, evidence FROM alerts WHERE dedupe_key = 'van_count:' || $1`, [r.json().id]);
    expect(a.alert_type).toBe("fraud_van_theft");
    expect(a.evidence.parts).toHaveLength(2);
    expect(a.evidence.tools).toHaveLength(1);
    expect(a.evidence.doors_and_alarms).toHaveLength(2);
    // The clip is held while the alert exists, even past its keep-until date.
    await expect(db.app.query("DELETE FROM fm.van_camera_clip_media WHERE clip_id = $1", [a.evidence.clip.id])).rejects.toThrow(/kept/);
    expect((await get("/api/fleet/my-van/check-status")).json().due).toBe(false);
  });

  it("shows on the Fleet screen only, not to client managers or the Board", async () => {
    const fleet = (await get("/api/alerts?scope=fleet")).json().alerts as { type: string; vanRegistration: string | null }[];
    expect(fleet.length).toBeGreaterThan(0);
    expect(fleet.every((x) => x.type.startsWith("fraud_van_"))).toBe(true);
    expect(fleet.some((x) => x.type === "fraud_van_theft" && x.vanRegistration === "YK73 NGF")).toBe(true);
    const board = (await get("/api/alerts?scope=board")).json().alerts as { type: string }[];
    expect(board.some((x) => x.type.startsWith("fraud_van_"))).toBe(false);
    const reviewers = (await get("/api/alerts/reviewers")).json().reviewers as { role: string }[];
    expect(reviewers.some((r) => r.role === "fleet_manager")).toBe(true);
  });
});

describe("camera footage retention", () => {
  it("removes footage past its keep-until date that no alert holds; the clip record stays", async () => {
    const c = await db.app.connect();
    let clipId = "";
    try {
      await c.query("BEGIN");
      const van = (await c.query("SELECT v.id, v.registration FROM fm.vans v WHERE v.status = 'spare' LIMIT 1")).rows[0];
      const r = await recordDoorEvent(c, { vanId: van.id, engineerId: null, userId: people["Bethany Croft"]!, at: new Date(Date.now() - 40 * 86_400_000), keepDays: 30, registration: van.registration, withAlarm: false, device: "van-tablet-test" });
      clipId = r.clipId;
      await c.query("COMMIT");
    } finally {
      c.release();
    }
    expect(await removeExpiredFootage(db.app)).toBeGreaterThanOrEqual(1);
    expect((await q("SELECT 1 FROM van_camera_clip_media WHERE clip_id = $1", [clipId])).length).toBe(0);
    expect((await q("SELECT sha256 FROM van_camera_clips WHERE id = $1", [clipId]))[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await get(`/api/fleet/clips/${clipId}`)).statusCode).toBe(404);
  });
});

describe("a fuel card purchase that doesn't fit the van", () => {
  it("is flagged once its statement is loaded", async () => {
    const { headers, rows } = parseCsv((await get("/api/imports/samples/fuel_card_uk")).body);
    // The first row becomes shop items (its totals still add up).
    rows[0]!["Product"] = "Shop";
    const ref = rows[0]!["Transaction Ref"]!;
    const content = toCsv(headers, rows.map((r) => headers.map((h) => r[h] ?? "")));
    const up = await server.inject({ method: "POST", url: "/api/imports", headers: { "x-device-id": "desktop-helpdesk-02" }, payload: { type: "fuel_card_uk", fileName: "statement.csv", content, actingUserId: people["Joanne Kettlewell"] } });
    expect(up.statusCode).toBe(201);
    const step = async (path: string, who: string, body: Record<string, unknown> = {}) => expect((await server.inject({ method: "POST", url: `/api/imports/${path}`, headers: { "x-device-id": "laptop-gm-01" }, payload: { actingUserId: people[who], ...body } })).statusCode).toBe(200);
    await step(`${up.json().id}/exclude`, "Gareth Milburn", { rows: "all", reason: "To be corrected by the provider" });
    await step(`${up.json().id}/approve`, "Gareth Milburn");
    await step("load", "Daniel Ibbotson", { term: up.json().reference });
    const raised = await runRules(db.app, null, VAN_RULES);
    expect(raised.fraud_van_fuel).toBe(1);
    const [a] = await q(`SELECT a.evidence FROM alerts a JOIN fuel_card_transactions t ON a.dedupe_key = 'van_fuel:' || t.id WHERE t.provider_ref = $1`, [ref]);
    expect(a.evidence.reasons).toEqual(["Shop items on the fuel card"]);
  });
});

describe("the new history can't be changed", () => {
  it("rejects UPDATE and DELETE on counts, count lines and clip records, even for the owner", async () => {
    await expect(db.owner.query("UPDATE fm.stock_counts SET parts_short = 0")).rejects.toThrow(/append-only|not allowed|reject/i);
    await expect(db.owner.query("DELETE FROM fm.stock_count_lines")).rejects.toThrow(/append-only|not allowed|reject/i);
    await expect(db.owner.query("UPDATE fm.van_camera_clips SET duration_s = 1")).rejects.toThrow(/append-only|not allowed|reject/i);
    await expect(db.owner.query("UPDATE fm.van_camera_clip_media SET mime_type = 'image/png'")).rejects.toThrow(/never changed/);
  });
  it("the van history chain still verifies", async () => {
    const rows = await q("SELECT * FROM fm.verify_chain('van_events') UNION ALL SELECT * FROM fm.verify_chain('stock_movements')");
    expect(rows.every((r) => r.valid)).toBe(true);
  });
});
