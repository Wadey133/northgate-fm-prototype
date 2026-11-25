// Product modules: the list, switching a module off and on (API refused, then served again, with who/when/device
// recorded), switches surviving a demo reset, and the seed split leaving the generated data unchanged.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { MODULES } from "../server/src/modules.js";
import { seed } from "../server/src/seed/index.js";
import { generate, TABLE_ORDER } from "../server/src/seed/generate.js";
import { dayFromIso } from "../server/src/seed/util.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
let hannah: string;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_modules", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, board: { pool: db.board, translator: null } });
  hannah = (await db.owner.query("SELECT id FROM users WHERE display_name = 'Hannah Lowther'")).rows[0].id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

const get = (url: string) => server.inject({ method: "GET", url });
const flip = (key: string, enabled: boolean) =>
  server.inject({ method: "POST", url: `/api/modules/${key}`, payload: { enabled }, headers: { "x-device-id": "web-test-laptop", "x-acting-user": hannah } });

describe("product modules", () => {
  it("lists every module, all on by default", async () => {
    const r = await get("/api/modules");
    expect(r.statusCode).toBe(200);
    const mods = r.json().modules as { key: string; enabled: boolean }[];
    expect(mods.map((m) => m.key)).toEqual(MODULES.map((m) => m.key));
    expect(mods.every((m) => m.enabled)).toBe(true);
  });

  it("refuses a switched-off module's API, records who switched it, and serves it again when back on", async () => {
    expect((await get("/api/board/headlines")).statusCode).toBe(200);
    const off = await flip("board", false);
    expect(off.statusCode).toBe(200);
    const refused = await get("/api/board/headlines");
    expect(refused.statusCode).toBe(404);
    expect(refused.json()).toMatchObject({ module: "board" });
    // Other modules and the shared base are unaffected.
    expect((await get("/api/engineer/today")).statusCode).not.toBe(404);
    expect((await get("/api/integrity")).statusCode).toBe(200);
    const row = (await db.owner.query("SELECT enabled, changed_by, changed_device FROM module_switches WHERE module_key = 'board'")).rows[0];
    expect(row).toEqual({ enabled: false, changed_by: hannah, changed_device: "web-test-laptop" });
    expect((await flip("board", true)).statusCode).toBe(200);
    expect((await get("/api/board/headlines")).statusCode).toBe(200);
  });

  it("rejects unknown modules and bad input", async () => {
    expect((await flip("payroll", false)).statusCode).toBe(404);
    expect((await server.inject({ method: "POST", url: "/api/modules/board", payload: { enabled: "no" } })).statusCode).toBe(400);
  });

  it("keeps switches through a demo reset", async () => {
    await flip("building", false);
    await seed(db.owner, { today: TODAY_FIXED, log: () => undefined });
    const fresh = buildApp({ read: db.read, write: db.app });
    const mods = (await fresh.inject({ method: "GET", url: "/api/modules" })).json().modules as { key: string; enabled: boolean; changedBy: string | null }[];
    expect(mods.find((m) => m.key === "building")).toMatchObject({ enabled: false, changedBy: "Hannah Lowther" });
    expect((await fresh.inject({ method: "GET", url: "/api/sites/anything" })).statusCode).toBe(404);
    await fresh.close();
    await flip("building", true);
  });
});

describe("seed split", () => {
  it("generates exactly the data it did before modules were split out (fingerprint for 2026-11-25)", () => {
    const data = generate(dayFromIso("2026-11-25"));
    const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
    const lines = TABLE_ORDER.map((t) => `${t.padEnd(26)} ${String(data.tables[t].length).padStart(7)}  ${sha(data.tables[t]).slice(0, 16)}`);
    lines.push(`${"facts".padEnd(26)} ${"".padStart(7)}  ${sha(data.facts).slice(0, 16)}`);
    // Recorded from the single-file generator before the split. Change only when a change to the data is intended.
    expect(sha(lines.join("\n"))).toBe("b9f45c345196c6dac5aaccb90be5fb66b0e76a73f172f29b944cbea6143edd03");
  });
});
