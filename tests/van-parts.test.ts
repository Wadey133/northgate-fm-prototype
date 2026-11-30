// The van view's data (Prompt 22): which tyre or panel a record means, what each part shows and when it turns amber or
// rose, the engineer's narrower view, every van in the fleet, and the drawing having a place for every part.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { panelIn, sizeOf, tyreIn, vanParts, type VanParts } from "../server/src/fleet/parts.js";
import { vanShape } from "../web/src/fleet/van3d/shape.js";
import { freshDatabase } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
let sam = "";

beforeAll(async () => {
  db = await freshDatabase("northgate_test_van_parts");
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  sam = (await db.owner.query("SELECT id FROM fm.vans WHERE registration = 'YK73 NGF'")).rows[0].id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const get = async (url: string) => (await server.inject({ method: "GET", url })).json() as VanParts;
const part = (v: VanParts, id: string) => v.parts.find((p) => p.id === id)!;
const IDS = ["tyre_fl", "tyre_fr", "tyre_rl", "tyre_rr", "energy", "dashboard", "cab", "load", "doors", "body"];

describe("reading the records", () => {
  it("knows which tyre is meant, in our words or the trade's", () => {
    expect(tyreIn("front left 41 psi")).toBe("fl");
    expect(tyreIn("Offside front tyre worn close to the legal limit on the outer edge")).toBe("fr");
    expect(tyreIn("Nearside rear tyre")).toBe("rl");
    expect(tyreIn("Slow puncture")).toBeNull();
  });
  it("puts damage on one of the recorded panels", () => {
    expect(panelIn("bodywork", "Scrape along the nearside sliding door")).toBe("nearside");
    expect(panelIn("windscreen", "Stone chip in the windscreen, passenger side")).toBe("front");
    expect(panelIn("lights", "Nearside rear brake light not working")).toBe("nearside");
  });
  it("gives every model a size", async () => {
    const r = (await db.owner.query("SELECT model, gross_weight_kg FROM fm.vehicle_models")).rows;
    const sizes = Object.fromEntries(r.map((m) => [m.model, sizeOf(m.model, Number(m.gross_weight_kg))]));
    expect(sizes).toMatchObject({ "Tradesman 320 L2": "medium", "Metro L1": "small", "Haulmate 3.5t L3H2": "large", "Haulmate Electric L3": "long" });
  });
});

describe("the fleet manager's view", () => {
  it("has ten parts for every van in the fleet, with no location and no driving scores", async () => {
    const vans = (await db.owner.query("SELECT id FROM fm.vans ORDER BY registration")).rows.filter((_, i) => i % 5 === 0);
    expect(vans.length).toBe(100);
    for (const v of vans) {
      const d = await vanParts(db.read, v.id, "fleet");
      expect(d.parts.map((p) => p.id)).toEqual(IDS);
      expect(d.parts.every((p) => p.headline.length > 0)).toBe(true);
      expect(JSON.stringify(d)).not.toMatch(/latitude|longitude|NaN|undefined|"score"|driving/i);
    }
  });

  it("turns the low tyre amber, with its repair, and leaves the rest alone", async () => {
    expect(part(await get(`/api/fleet/vans/${sam}/parts`), "tyre_fl").tone).toBe("ok");
    expect((await server.inject({ method: "POST", url: "/api/demo/van-tyre" })).statusCode).toBe(200);
    const d = await get(`/api/fleet/vans/${sam}/parts`);
    expect(part(d, "tyre_fl")).toMatchObject({ tone: "amber", headline: expect.stringMatching(/^41 psi/) });
    expect(part(d, "tyre_fl").repairs[0]).toMatchObject({ status: "proposed", reference: expect.stringMatching(/^WO-/) });
    for (const id of ["tyre_fr", "tyre_rl", "tyre_rr"]) expect(part(d, id)).toMatchObject({ tone: "ok", repairs: [] });
  });

  it("marks the panel and the worn tyre after an inspection", async () => {
    expect((await server.inject({ method: "POST", url: "/api/demo/inspection-lane" })).statusCode).toBe(200);
    const d = await get(`/api/fleet/vans/${sam}/parts`);
    expect(part(d, "body").panels).toEqual([expect.objectContaining({ panel: "nearside", tone: "amber", text: expect.stringMatching(/^Scrape, 240 mm/) })]);
    expect(part(d, "tyre_rl").tone).not.toBe("ok");
    expect(part(d, "tyre_rl").repairs).toHaveLength(1);
    expect(part(d, "tyre_rr").repairs).toHaveLength(0);
  });

  it("shows a break-in on the rear doors, with the camera still", async () => {
    expect((await server.inject({ method: "POST", url: "/api/demo/van-break-in" })).statusCode).toBe(200);
    const doors = part(await get(`/api/fleet/vans/${sam}/parts`), "doors");
    expect(doors.tone).toBe("rose");
    expect(doors.headline).toMatch(/^Alarm/);
    expect((await server.inject({ method: "GET", url: `/api/fleet/clips/${doors.clipId}` })).statusCode).toBe(200);
  });

  it("answers plainly for a van that does not exist", async () => {
    expect((await server.inject({ method: "GET", url: "/api/fleet/vans/00000000-0000-4000-8000-000000000000/parts" })).statusCode).toBe(404);
    expect((await server.inject({ method: "GET", url: "/api/fleet/vans/nonsense/parts" })).statusCode).toBe(404);
  });
});

describe("the engineer's view", () => {
  it("is their own van, with only what My van already shows", async () => {
    const d = await get("/api/fleet/my-van/parts");
    expect(d.vanId).toBe(sam);
    expect(d.parts.map((p) => p.id)).toEqual(IDS);
    const text = d.parts.flatMap((p) => [p.headline, ...p.lines.map((l) => l.text)]).join(" | ");
    expect(text).not.toMatch(/psi|tread|private this tax year|out of hours|alarm|tagged tool|counted/i);
    expect(d.parts.every((p) => !p.clipId)).toBe(true);
  });

  it("shows a repair on the tyre it is for, and does not claim there is no damage", async () => {
    const d = await get("/api/fleet/my-van/parts");
    expect(part(d, "tyre_fl")).toMatchObject({ tone: "amber", headline: "Repair being arranged" });
    expect(part(d, "body")).toMatchObject({ headline: "Nothing reported", panels: [] });
  });
});

describe("the drawing", () => {
  it("has finite lines and an anchor for every part, in every size", () => {
    for (const size of ["small", "medium", "long", "large"] as const) for (const electric of [true, false]) {
      const s = vanShape(size, electric);
      expect(Object.keys(s.anchors).sort()).toEqual([...IDS].sort());
      expect(s.groups.flatMap((g) => g.segments.flat(2)).every(Number.isFinite)).toBe(true);
      expect(new Set(s.groups.map((g) => g.part).filter(Boolean))).toEqual(new Set(IDS));
      // Nearside is -z (left), offside +z (right); the front is +x.
      expect(s.anchors.tyre_fl![2]).toBeLessThan(0);
      expect(s.anchors.tyre_fr![2]).toBeGreaterThan(0);
      expect(s.anchors.tyre_fl![0]).toBeGreaterThan(s.anchors.tyre_rl![0]);
      expect(s.panels.nearside![2]).toBeLessThan(0);
    }
  });
});
