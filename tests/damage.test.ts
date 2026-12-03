// Fleet F3c part 1 (Prompt 21a): AI damage detection on the engineer's photos. Without a key the photo check works by
// hand; with the stand-in analyser (never the real model in tests) a new scrape on the sample nearside photo is found,
// and nothing is saved until the engineer decides on every mark. The AI's suggestion is kept unchanged beside the
// decision; changed photos or an unknown check are refused; the handover uses the same review; damage confirmed on a
// photo check is not later flagged as never reported; and the new tables refuse changes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { runRules } from "../server/src/fraud/rules.js";
import { VAN_RULES } from "../server/src/fleet/misuse-rules.js";
import { StandInDamageAnalyser } from "../server/src/fleet/damage.js";
import { freshDatabase } from "./helpers.js";

process.env.LOG_LEVEL = "silent";
process.env.DEMO_MODE = "true";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let ai: FastifyInstance;
let noKey: FastifyInstance;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_damage"); // built for today: Sam's inspection is due today
  await db.owner.query("DELETE FROM fm.module_switches");
  const deps = { read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } };
  ai = buildApp({ ...deps, damage: new StandInDamageAnalyser() });
  noKey = buildApp({ ...deps, damage: null });
});
afterAll(async () => {
  await ai?.close();
  await noKey?.close();
  await db?.close();
});

const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;
const H = { "x-device-id": "phone-sp-7c21" };
const get = (s: FastifyInstance, url: string) => s.inject({ method: "GET", url, headers: H });
const post = (s: FastifyInstance, url: string, payload: Record<string, unknown> = {}) => s.inject({ method: "POST", url, headers: H, payload });
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
let key = 0;
const save = (s: FastifyInstance, body: Record<string, unknown>) => post(s, "/api/fleet/my-van/photo-check", { idempotencyKey: `test-photo-check-${++key}`, ...body });

describe("the photo check without an AI key", () => {
  it("says so, and saves damage marked by hand", async () => {
    const st = (await get(noKey, "/api/fleet/my-van/photo-check")).json();
    expect(st).toMatchObject({ registration: "YK73 NGF", aiAvailable: false });
    expect(st.note).toMatch(/API key/);
    expect(st.before.map((b: { view: string }) => b.view).sort()).toEqual(["front", "nearside", "offside", "rear"]); // from his handover
    const a = (await post(noKey, "/api/fleet/my-van/damage-check", { photos: { rear: PNG } })).json();
    expect(a).toMatchObject({ available: false, analysisId: null, findings: [] });
    expect((await save(noKey, { photos: {} })).statusCode).toBe(422);
    const r = await save(noKey, { photos: { rear: PNG }, added: [{ view: "rear", panel: "rear", kind: "dent", location: "bumper, near the tow bar" }] });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ analyser: "by_hand", model: null, analyserNote: expect.stringMatching(/No AI key/), photos: [{ view: "rear" }] });
    expect(r.json().findings).toEqual([expect.objectContaining({ panel: "rear", kind: "dent", source: "person", decision: "added", isNew: true, aiSuggestion: null, confidence: null })]);
    const [e] = await q("SELECT e.event_type, e.payload FROM van_photo_checks c JOIN van_events e ON e.id = c.van_event_id WHERE c.id = $1", [r.json().id]);
    expect(e).toMatchObject({ event_type: "photo_check", payload: { analyser: "by_hand", new_damage: [{ panel: "rear", kind: "dent" }] } });
  });
});

describe("the photo check with the AI", () => {
  let photos: Record<string, string>;
  let analysis: { analysisId: string; findings: { id: string; view: string; panel: string; isNew: boolean; confidence: number; beforePhotoId: string | null }[] };

  it("finds the fresh scrape on the sample nearside photo, compared with the last photo of that side", async () => {
    photos = (await get(ai, "/api/fleet/my-van/sample-photos")).json().photos;
    expect(Object.keys(photos).sort()).toEqual(["front", "nearside", "offside", "rear"]);
    const r = await post(ai, "/api/fleet/my-van/damage-check", { photos });
    expect(r.statusCode).toBe(200);
    analysis = r.json();
    expect(analysis).toMatchObject({ available: true, analyser: "stand_in" });
    // The sample front, rear and offside are the latest photos of those sides (the rear from the check above): unchanged.
    expect(analysis.findings.map((f) => f.view)).toEqual(["nearside"]);
    const near = analysis.findings.find((f) => f.view === "nearside")!;
    expect(near).toMatchObject({ panel: "nearside", isNew: true, confidence: 0.86 });
    const [b] = await q("SELECT handover_id IS NOT NULL AS handover FROM van_photos WHERE id = $1", [near.beforePhotoId]);
    expect(b.handover).toBe(true);
  });

  it("saves nothing until every mark has a decision, and refuses photos that changed after the check", async () => {
    const before = (await q("SELECT count(*)::int n FROM damage_findings"))[0].n;
    const near = analysis.findings.find((f) => f.view === "nearside")!;
    expect((await save(ai, { photos, analysisId: analysis.analysisId, decisions: [] })).statusCode).toBe(422);
    expect((await save(ai, { photos: { ...photos, front: PNG }, analysisId: analysis.analysisId, decisions: [] })).statusCode).toBe(409);
    expect((await save(ai, { photos, analysisId: "8f1c2a7e-0000-4000-8000-000000000000", decisions: [] })).statusCode).toBe(409);
    expect((await save(ai, { photos, analysisId: analysis.analysisId, decisions: [{ id: "made-up", decision: "agreed" }, { id: near.id, decision: "agreed" }] })).statusCode).toBe(422);
    expect((await q("SELECT count(*)::int n FROM damage_findings"))[0].n).toBe(before);
  });

  it("keeps the AI's suggestion beside the engineer's decision, and the marks they added", async () => {
    const near = analysis.findings.find((f) => f.view === "nearside")!;
    const body = { photos, analysisId: analysis.analysisId, decisions: [{ id: near.id, decision: "agreed" }],
      added: [{ view: "offside", panel: "offside", kind: "chip", location: "wing mirror housing", isNew: false }] };
    const r = await save(ai, body);
    expect(r.statusCode).toBe(201);
    const c = r.json();
    expect(c).toMatchObject({ analyser: "stand_in", model: null, analyserNote: null });
    expect(c.photos).toHaveLength(4);
    const byPanel = Object.fromEntries(c.findings.map((f: { panel: string }) => [f.panel, f]));
    expect(byPanel.nearside).toMatchObject({ kind: "scrape", isNew: true, source: "ai", decision: "agreed", confidence: 0.86, aiSuggestion: { panel: "nearside", analyser: "stand_in", is_new: true } });
    expect(byPanel.offside).toMatchObject({ kind: "chip", isNew: false, source: "person", decision: "added" });
    expect(byPanel.nearside.beforePhotoId).toBe(near.beforePhotoId);
    // The held check is used once: saving it again under a new key is refused; the same key is a replay.
    expect((await save(ai, body)).statusCode).toBe(409);
    expect((await post(ai, "/api/fleet/my-van/photo-check", { idempotencyKey: `test-photo-check-${key - 1}`, ...body })).statusCode).toBe(200);
  });

  it("puts the new scrape on the van's damage register and on the fleet home, and the next sample keeps it", async () => {
    const van = (await q("SELECT van_id FROM van_photo_checks ORDER BY created_at DESC LIMIT 1"))[0].van_id;
    const d = (await get(ai, `/api/fleet/vans/${van}/damage`)).json();
    expect(d.register).toEqual(expect.arrayContaining([
      expect.objectContaining({ panel: "nearside", kind: "scrape", source: "photo_check", foundBy: "ai" }),
      expect.objectContaining({ panel: "rear", kind: "dent", foundBy: "person" }),
    ]));
    expect(d.checks).toHaveLength(2);
    const recent = (await get(ai, "/api/fleet/damage/recent")).json().findings;
    // The seeded photo checks of the last 14 days are there too; Sam's two are the newest.
    const sams = recent.filter((f: { registration: string }) => f.registration === "YK73 NGF");
    expect(sams.map((f: { panel: string; kind: string }) => `${f.panel} ${f.kind}`).sort()).toEqual(["nearside scrape", "rear dent"]);
    expect(recent.length).toBeGreaterThan(2);
    expect(recent[0]).toMatchObject({ registration: "YK73 NGF", who: "Sam Patel" });
    // The next sample photos are the ones just saved: nothing new to find.
    const again = (await get(ai, "/api/fleet/my-van/sample-photos")).json().photos;
    expect((await post(ai, "/api/fleet/my-van/damage-check", { photos: again })).json().findings).toEqual([]);
  });

  it("means the lane's later find of that scrape is not flagged as never reported", async () => {
    expect((await post(ai, "/api/demo/inspection-lane")).statusCode).toBe(200);
    const raised = await runRules(db.app, null, VAN_RULES);
    expect(raised.fraud_van_damage ?? 0).toBe(0);
  });
});

describe("the handover with the AI", () => {
  it("reviews the six photos the same way, and ticks the confirmed marks", async () => {
    await db.owner.query(`UPDATE fm.van_assignments SET ends_on = current_date - 1 WHERE engineer_id = (SELECT e.id FROM fm.engineers e JOIN fm.users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel') AND ends_on IS NULL`);
    await db.owner.query(`INSERT INTO fm.van_assignments (van_id, engineer_id, starts_on, use_policy, private_miles_per_year, created_by, created_device)
                          SELECT e.van_id, e.id, current_date, 'private_allowed', 1000, (SELECT id FROM fm.users WHERE role = 'fleet_manager'), 'laptop-bc-01'
                            FROM fm.engineers e JOIN fm.users u ON u.id = e.user_id WHERE u.display_name = 'Sam Patel'`);
    const st = (await get(ai, "/api/fleet/my-van/handover")).json();
    expect(st).toMatchObject({ due: true, aiAvailable: true });
    const photos = { front: PNG, rear: PNG, nearside: PNG, offside: PNG, load_area: PNG, dashboard: PNG };
    const a = (await post(ai, "/api/fleet/my-van/damage-check", { photos })).json();
    // Every side differs from the last photo of it except the rear (the same image as the check by hand); the dashboard is not looked at.
    expect(a.findings.map((f: { view: string }) => f.view).sort()).toEqual(["front", "load_area", "nearside", "offside"]);
    const decisions = a.findings.map((f: { id: string; view: string }) => ({ id: f.id, decision: f.view === "front" ? "changed" : "rejected", kind: "dent", location: "bonnet edge" }));
    const r = await post(ai, "/api/fleet/my-van/handover", { idempotencyKey: "test-handover-ai", photos, damage: [], analysisId: a.analysisId, decisions });
    expect(r.statusCode).toBe(201);
    expect(r.json().damage).toEqual([{ panel: "front", note: "dent: bonnet edge" }]);
    const f = await q("SELECT panel, kind, decision, source, ai_suggestion ->> 'kind' AS ai_kind FROM damage_findings WHERE handover_id = $1 ORDER BY panel", [r.json().id]);
    expect(f).toHaveLength(4);
    expect(f[0]).toMatchObject({ panel: "front", kind: "dent", decision: "changed", source: "ai", ai_kind: "scrape" });
    expect(f.slice(1).every((x) => x.decision === "rejected")).toBe(true);
    // Rejected marks are kept, but are not on the register.
    const reg = (await get(ai, `/api/fleet/vans/${(await q("SELECT van_id FROM van_handovers WHERE id = $1", [r.json().id]))[0].van_id}/damage`)).json().register;
    expect(reg.some((m: { panel: string; kind: string }) => m.panel === "load_area")).toBe(false);
  });
});

describe("the new history can't be changed", () => {
  it("rejects UPDATE and DELETE on photo checks and findings, in the database and for the app", async () => {
    for (const t of ["van_photo_checks", "damage_findings"]) {
      await expect(q(`UPDATE ${t} SET device_id = 'x'`)).rejects.toThrow(/append-only/);
      await expect(q(`DELETE FROM ${t}`)).rejects.toThrow(/append-only/);
      await expect(db.app.query(`UPDATE fm.${t} SET device_id = 'x'`)).rejects.toThrow(/permission denied/);
      await expect(db.app.query(`DELETE FROM fm.${t}`)).rejects.toThrow(/permission denied/);
    }
  });
});
