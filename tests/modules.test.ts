// Product modules: the list, switching a module off and on (API refused, then served again, with who/when/device
// recorded), switches surviving a demo reset, and the seed split leaving the generated data unchanged.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { MODULES } from "../server/src/modules.js";
import { seed } from "../server/src/seed/index.js";
import { generate } from "../server/src/seed/generate.js";
import { dayFromIso } from "../server/src/seed/util.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
let hannah: string;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_modules", TODAY_FIXED);
  // A reset keeps module switches, so an interrupted earlier run could have left one off: start from all on.
  await db.owner.query("DELETE FROM module_switches");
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
  }, 240_000); // a full rebuild of the demo data
});

// The tables that existed before the Fleet module. Frozen here so later modules can add tables without moving this.
const PRE_FLEET_TABLES = ["users", "settings", "customers", "contracts", "site_address_lookup", "sites", "access_points", "assets",
  "asset_connections", "compliance_certificates", "parts", "vans", "engineers", "engineer_certifications", "checklist_templates", "library_documents", "ledger_accounts",
  "jobs", "job_parts_required", "sensor_faults", "checklist_responses", "job_events", "stock_movements", "van_stock", "invoices",
  "invoice_lines", "invoice_adjustments", "ledger_entries", "sensor_readings", "alerts"] as const;

describe("seed split", () => {
  it("generates exactly the data it did before modules were split out (fingerprint for 2026-11-25, without the Ireland, fleet, Data IO, fleet F3 and access steps)", () => {
    const data = generate(dayFromIso("2026-11-25"), 20261124, { skip: ["ireland", "fleet", "dataio", "fleet_misuse", "fleet_inspections", "access", "registry", "segments", "ledger", "dataio_load", "dataio_master", "dataio_finance", "dataio_export"] });
    const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
    const lines = PRE_FLEET_TABLES.map((t) => `${t.padEnd(26)} ${String(data.tables[t].length).padStart(7)}  ${sha(data.tables[t]).slice(0, 16)}`);
    lines.push(`${"facts".padEnd(26)} ${"".padStart(7)}  ${sha(data.facts).slice(0, 16)}`);
    // Was b9f45c34… from the single-file generator. Intended changes since, each checked table by table (every other
    // table identical): Fleet F1 renamed the 8 demo vans' makes (983ca550…); slice 8 moved the VAT rate and approval
    // limit from settings to legal_entities, removing those two settings rows (e040ae5b…); roles and capabilities
    // (access part 1) put the over-limit invoice waiting for a second approval in the matrix's order: the client
    // manager gave the first approval and it waits for the Finance director (it was the other way round). Only that
    // invoice and its approval log entry changed: invoices and invoice_adjustments, same row counts (8430fac0…).
    // 3 Dec 2026: a slow payer's job invoices due 31 to 45 days before the demo day stay unpaid, so the Board's
    // "overdue more than 30 days" question always has invoices to link to (it found none on some days). Only
    // ledger_entries changed: three payments (six lines) fewer for this date; the random stream is unchanged (1c17a10a…).
    expect(sha(lines.join("\n"))).toBe("1c17a10ac3803960f1e76d71706ffc614695c1386e1f8c5b4aa0f96ba799a333");
  });

  it("the Ireland, fleet, Data IO, fleet F3 and access steps only add rows: every earlier row is unchanged in the full data", () => {
    const without = generate(dayFromIso("2026-11-25"), 20261124, { skip: ["ireland", "fleet", "dataio", "fleet_misuse", "fleet_inspections", "access", "registry", "segments", "ledger", "dataio_load", "dataio_master", "dataio_finance", "dataio_export"] });
    // The ledger step (part 3b) re-codes every posting on purpose: ledger.test.ts proves its totals are unchanged.
    const full = generate(dayFromIso("2026-11-25"), 20261124, { skip: ["ledger"] });
    const keyOf = (r: Record<string, unknown>) => String(r.id ?? r.key ?? r.uprn ?? r.code ?? JSON.stringify(r));
    for (const t of PRE_FLEET_TABLES) {
      const after = new Map(full.tables[t].map((r) => [keyOf(r), r]));
      for (const row of without.tables[t]) {
        const now = after.get(keyOf(row));
        expect(now, `${t} row ${keyOf(row)} still there`).toBeDefined();
        // Existing rows may gain the new columns (entity_id, currency, fleet columns), but keep every value they had.
        const trimmed = Object.fromEntries(Object.keys(row).map((k) => [k, now?.[k]]));
        if (JSON.stringify(trimmed) !== JSON.stringify(row)) expect(trimmed, `${t} row ${keyOf(row)} unchanged`).toEqual(row);
      }
      // History tables keep their order: the earlier rows appear in the same relative order.
      if (["job_events", "ledger_entries", "stock_movements"].includes(t)) {
        const before = new Set(without.tables[t].map(keyOf));
        expect(full.tables[t].map(keyOf).filter((k) => before.has(k)), `${t} order`).toEqual(without.tables[t].map(keyOf));
      }
    }
    expect(full.facts).toEqual(without.facts);
  });
});
