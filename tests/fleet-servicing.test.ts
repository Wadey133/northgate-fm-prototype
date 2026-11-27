// Fleet F2: telemetry and servicing. Seeded rules, suppliers, readings and a year of repairs in each company's books;
// a low tyre on Sam's van becoming a booked repair during one of his jobs, then a completed one posted to the
// ledger; a safety-critical fault taking a van off the road and moving its jobs; defects becoming work orders; Irish
// repairs in euro; and Sam's journey still working with a fitter booked during his job.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { checkVan, raise } from "../server/src/fleet/servicing.js";
import { freshDatabase } from "./helpers.js";
import { completeJob } from "./journey.js";

process.env.LOG_LEVEL = "silent";
process.env.DEMO_MODE = "true";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_fleet_servicing"); // built for today: Sam's jobs are today's
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const H = { "x-device-id": "laptop-bc-01" };
const post = (url: string, payload: Record<string, unknown> = {}) => server.inject({ method: "POST", url, headers: H, payload });

describe("seeded servicing", () => {
  it("has the fault rules, suppliers for every depot in both companies, and two weeks of tablet readings", async () => {
    const [r] = await q(`SELECT (SELECT count(*)::int FROM fleet_fault_rules) rules,
                                (SELECT count(DISTINCT depot)::int FROM fleet_suppliers) depots,
                                (SELECT count(*)::int FROM fleet_suppliers s JOIN legal_entities e ON e.id = s.entity_id WHERE e.code = 'NGFM-IE' AND s.kind <> 'inspection_lane') irish,
                                (SELECT count(DISTINCT (recorded_at AT TIME ZONE 'Europe/London')::date)::int FROM van_readings) days`);
    expect(r).toMatchObject({ rules: 12, depots: 21, irish: 3 });
    expect(r.days).toBeGreaterThanOrEqual(14);
  });

  it("puts a year of repairs in each company's books, balanced, in the van's currency", async () => {
    const rows = await q(`SELECT e.code, w.currency, count(*)::int n FROM fleet_work_orders w JOIN legal_entities e ON e.id = w.entity_id WHERE w.status = 'done' GROUP BY 1, 2 ORDER BY 1`);
    expect(rows).toEqual([{ code: "NGFM-IE", currency: "EUR", n: expect.any(Number) }, { code: "NGFM-UK", currency: "GBP", n: expect.any(Number) }]);
    const [l] = await q(`SELECT sum(debit - credit)::numeric bal, sum(debit) FILTER (WHERE account_code = '5200')::numeric spend FROM ledger_entries`);
    expect(Number(l.bal)).toBe(0);
    expect(Number(l.spend)).toBeGreaterThan(100_000);
    const [w] = await q("SELECT sum(actual_cost)::numeric s FROM fleet_work_orders WHERE status = 'done'");
    expect(Number(l.spend)).toBeCloseTo(Number(w.s), 2); // every completed repair is in the books
  });

  it("has repairs already booked for the vans off the road", async () => {
    const [r] = await q(`SELECT count(*)::int n FROM vans v WHERE v.status = 'off_road' AND NOT EXISTS (SELECT 1 FROM fleet_work_orders w WHERE w.van_id = v.id AND w.status = 'booked')`);
    expect(r.n).toBe(0);
  });
});

describe("a low tyre on Sam's van", () => {
  let woId = "";
  it("becomes an urgent work order with options, the cheapest feasible one suggested", async () => {
    const r = await post("/api/demo/van-tyre");
    expect(r.statusCode).toBe(200);
    const home = (await server.inject({ method: "GET", url: "/api/fleet/home" })).json();
    const w = home.workOrders.find((x: { status: string; registration: string }) => x.status === "proposed" && x.registration === "YK73 NGF");
    expect(w).toMatchObject({ urgency: "urgent", currency: "GBP" });
    woId = w.id;
    const options = w.options as { option: string; total: number; feasible: boolean; suggested: boolean }[];
    expect(options.map((o) => o.option)).toEqual(expect.arrayContaining(["home_overnight", "garage"]));
    const suggested = options.filter((o) => o.suggested);
    expect(suggested).toHaveLength(1);
    const cheapest = Math.min(...options.filter((o) => o.feasible).map((o) => o.total));
    expect(suggested[0]?.total).toBe(cheapest);
    // A second trigger finds it already open.
    expect((await post("/api/demo/van-tyre")).statusCode).toBe(409);
  });

  it("is booked by the fleet manager, and Sam's phone sees where and when", async () => {
    const r = await post(`/api/fleet/work-orders/${woId}/book`);
    expect(r.statusCode).toBe(200);
    const my = (await server.inject({ method: "GET", url: "/api/fleet/my-van" })).json();
    expect(my.workOrders).toHaveLength(1);
    expect(my.workOrders[0]).toMatchObject({ status: "booked" });
    expect(my.workOrders[0].placeLabel).toBeTruthy();
    expect((await post(`/api/fleet/work-orders/${woId}/book`)).statusCode).toBe(409);
  });

  it("leaves Sam's journey working: he can still complete his job", async () => {
    const jobs = (await server.inject({ method: "GET", url: "/api/engineer/today" })).json().jobs;
    await completeJob(server, jobs[0].id, { parts: [{ code: "NG-BLR-0101", qty: 1 }] });
    const after = (await server.inject({ method: "GET", url: "/api/engineer/today" })).json().jobs;
    expect(after[0].currentStep).toBe("complete");
  });

  it("when done, posts the cost to the UK books net with reclaimable VAT, and clears the fault", async () => {
    const r = await post(`/api/fleet/work-orders/${woId}/complete`);
    expect(r.statusCode).toBe(200);
    const { reference, cost, vat } = r.json();
    const rows = await q(`SELECT e.code, l.account_code, l.debit::numeric d, l.credit::numeric c FROM ledger_entries l JOIN legal_entities e ON e.id = l.entity_id WHERE l.reason LIKE $1 ORDER BY l.account_code`, [`${reference}%`]);
    expect(rows.map((x) => [x.code, x.account_code])).toEqual([["NGFM-UK", "1400"], ["NGFM-UK", "2100"], ["NGFM-UK", "5200"]]);
    expect(Number(rows[2]?.d)).toBe(cost);
    expect(Number(rows[0]?.d)).toBe(vat);
    const [f] = await q(`SELECT count(*)::int n FROM van_events c WHERE c.event_type = 'fault_cleared'`);
    expect(f.n).toBeGreaterThan(0);
  });
});

describe("a safety-critical fault", () => {
  it("takes the van off the road and moves its remaining jobs today, each recorded in the job's history", async () => {
    const [dan] = await q("SELECT e.id, e.van_id FROM engineers e JOIN users u ON u.id = e.user_id WHERE u.display_name = 'Dan Whitaker'");
    // Give Dan a job later today, not started.
    const [job] = await q(`UPDATE jobs SET scheduled_engineer_id = $1, scheduled_start = now() + interval '2 hours', scheduled_end = now() + interval '4 hours'
                             WHERE id = (SELECT id FROM jobs WHERE status = 'scheduled' AND scheduled_start > now() + interval '1 day' ORDER BY scheduled_start LIMIT 1) RETURNING id`, [dan.id]);
    await db.app.query("INSERT INTO van_readings (van_id, metric, value, recorded_at) VALUES ($1, 'tyre_rr_psi', 30, now())", [dan.van_id]);
    const r = await checkVan(db.app, dan.van_id);
    expect(r?.moved.length).toBe(1);
    const [van] = await q("SELECT status FROM vans WHERE id = $1", [dan.van_id]);
    expect(van.status).toBe("off_road");
    const [ev] = await q("SELECT payload FROM job_events WHERE job_id = $1 AND event_type = 'reassigned'", [job.id]);
    expect(ev.payload.reason).toMatch(/off the road/);
    const [j] = await q("SELECT scheduled_engineer_id FROM jobs WHERE id = $1", [job.id]);
    expect(j.scheduled_engineer_id).not.toBe(dan.id);
    const chains = await q("SELECT valid FROM verify_chain('job_events') UNION ALL SELECT valid FROM verify_chain('van_events') UNION ALL SELECT valid FROM verify_chain('ledger_entries')");
    expect(chains.every((c) => c.valid)).toBe(true);
  });
});

describe("defects and the Irish company", () => {
  it("turns a walk-round defect into a work order", async () => {
    const r = await server.inject({ method: "POST", url: "/api/fleet/my-van/defects", headers: { "x-device-id": "phone-sp-7c21" },
      payload: { idempotencyKey: "defect-f2-0001", category: "windscreen", description: "Chip in the windscreen, driver's side" } });
    expect(r.statusCode).toBe(201);
    expect(r.json().workOrder).toMatch(/^WO-\d{6}$/);
    const [w] = await q("SELECT rule_code, urgency, source_event_id::text s FROM fleet_work_orders WHERE reference = $1", [r.json().workOrder]);
    expect(w).toMatchObject({ rule_code: "windscreen_chip", urgency: "routine", s: r.json().event.id });
  });

  it("costs an Irish van's repair in euro with Irish suppliers, posted to the Irish books", async () => {
    const [van] = await q("SELECT id FROM vans WHERE registration = '241-D-48213'");
    const w = await raise(db.app, { vanId: van.id, ruleCode: "battery_12v_weak", detail: "Slow to start in the mornings" });
    expect(w).not.toBeNull();
    const [row] = await q("SELECT currency, options FROM fleet_work_orders WHERE id = $1", [w?.id]);
    expect(row.currency).toBe("EUR");
    expect((row.options as { supplierName: string }[]).every((o) => o.supplierName.includes("(Dublin)"))).toBe(true);
    expect((await post(`/api/fleet/work-orders/${w?.id}/book`)).statusCode).toBe(200);
    const done = await post(`/api/fleet/work-orders/${w?.id}/complete`, { cost: 160 });
    expect(done.json()).toMatchObject({ currency: "EUR", cost: 160, vat: 21.6 });
    const [l] = await q(`SELECT e.code FROM ledger_entries l JOIN legal_entities e ON e.id = l.entity_id WHERE l.reason LIKE $1 LIMIT 1`, [`${done.json().reference}%`]);
    expect(l.code).toBe("NGFM-IE");
  });

  it("gives the Board van costs in each currency and in pounds", async () => {
    const r = await db.board.query("SELECT entity_code, currency, count(*)::int n, sum(cost_gbp) g FROM van_costs GROUP BY 1, 2 ORDER BY 1");
    expect(r.rows.map((x) => [x.entity_code, x.currency])).toEqual([["NGFM-IE", "EUR"], ["NGFM-UK", "GBP"]]);
    const v = await db.board.query("SELECT count(*)::int n FROM vans WHERE odometer_miles > 0");
    expect(v.rows[0].n).toBeGreaterThan(400);
  });
});
