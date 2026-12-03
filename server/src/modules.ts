// The product's modules, in one list. Each module owns its API routes (registered here), its screens (listed so
// the web app can hide them) and its seed step (server/src/seed/generate.ts).
//
// Switching a module off (settings panel, stored in fm.module_switches) hides its screens and makes its API answer
// 404 "switched off". Its data stays, because other modules may read it. The shared base (jobs, sites, assets,
// stock, the ledger, records, the live stream) is not a switchable module.
//
// Adding a module: create server/src/<module>/routes.ts and web/src/<module>/, add an entry below, add its screens
// to web/src/App.tsx with <ModuleGate>, and add its seed step.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { engineerRoutes } from "./engineer/routes.js";
import { managerRoutes } from "./billing/routes.js";
import { boardRoutes } from "./board/routes.js";
import { alertRoutes } from "./fraud/alerts.js";
import { auditRoutes } from "./audit/audit.js";
import { buildingRoutes } from "./building/routes.js";
import { fleetRoutes } from "./fleet/routes.js";
import { dataIoRoutes } from "./dataio/routes.js";
import type { LiveHub } from "./live.js";
import type { Translator } from "./board/translator.js";
import type { SensorSimulator } from "./building/simulator.js";
import type { FraudDetector } from "./fraud/detector.js";
import type { DamageAnalyser } from "./fleet/damage.js";

export interface AppDeps {
  /** App role with read-only transactions. */
  read: pg.Pool;
  /** App role (INSERT-only on history tables). */
  write: pg.Pool;
  live?: LiveHub;
  board?: { pool: pg.Pool; translator: Translator | null };
  /** Demo mode only: the owner pool for the simulated tamper. Leave undefined and the demo routes do not exist. */
  demoOwner?: pg.Pool;
  simulator?: SensorSimulator;
  detector?: FraudDetector;
  /** Looks at van photos for damage (Prompt 21a): Claude when there is an API key, a stand-in in tests, else none. */
  damage?: DamageAnalyser | null;
}

export type ModuleKey = "engineer" | "manager" | "board" | "assurance" | "building" | "fleet" | "dataio";

export interface ModuleDef {
  key: ModuleKey;
  name: string;
  description: string;
  /** API path prefixes this module owns; requests to them are refused while it is switched off. */
  api: string[];
  /** Screen path prefixes (web) this module owns. */
  screens: string[];
  register: (app: FastifyInstance, deps: AppDeps) => void;
}

export const MODULES: ModuleDef[] = [
  {
    key: "engineer", name: "Jobs and field service", description: "Engineer's day on the phone: job flow, checklists, parts, photos, sign-off",
    api: ["/api/engineer"], screens: ["/engineer"],
    register: (app, d) => engineerRoutes(app, d.read, d.write),
  },
  {
    key: "manager", name: "Client manager and invoicing", description: "Live customer view, invoices with evidence, approvals",
    api: ["/api/manager"], screens: ["/manager"],
    // Also serves the shared live stream (/api/stream) and documents, which stay available when it is off.
    register: (app, d) => managerRoutes(app, d.read, d.write, d.live),
  },
  {
    key: "board", name: "Board Ask", description: "Headline figures and questions answered from the records",
    api: ["/api/board"], screens: ["/board"],
    // Also serves the read-only /records pages that other modules link to; those stay available when it is off.
    register: (app, d) => { if (d.board) boardRoutes(app, { read: d.read, write: d.write, board: d.board.pool, translator: d.board.translator }); },
  },
  {
    key: "assurance", name: "Fraud, audit and integrity", description: "Fraud alerts, the Auditor screen, evidence packs",
    api: ["/api/alerts", "/api/audit"], screens: ["/auditor"],
    register: (app, d) => { alertRoutes(app, d.read, d.write); auditRoutes(app, d.read, d.write); },
  },
  {
    key: "building", name: "Building record and sensors", description: "Live plant-room schematic, sensor readings, health score",
    api: ["/api/sites"], screens: ["/sites"],
    register: (app, d) => buildingRoutes(app, d.read, d.write, d.simulator),
  },
  {
    key: "fleet", name: "Fleet", description: "500 vans: due dates, defects, lease mileage, and the engineer's van on the phone",
    api: ["/api/fleet"], screens: ["/fleet", "/engineer/van"],
    register: (app, d) => fleetRoutes(app, d.read, d.write, d.damage ?? null),
  },
  {
    key: "dataio", name: "Data IO", description: "Files in (staged, approved, loaded, reversed) and out (logged exports)",
    api: ["/api/imports", "/api/exports"], screens: ["/data/imports", "/data/exports"],
    register: (app, d) => dataIoRoutes(app, d.read, d.write),
  },
];

const isKey = (k: string): k is ModuleKey => MODULES.some((m) => m.key === k);

export interface ModuleState {
  key: ModuleKey;
  name: string;
  description: string;
  screens: string[];
  enabled: boolean;
  changedAt: string | null;
  changedBy: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Registers every module's routes, the /api/modules endpoints and the guard that refuses a switched-off module's API.
 * The switch state is cached in memory and refreshed whenever it changes (and after a demo reset).
 */
export function registerModules(app: FastifyInstance, deps: AppDeps) {
  for (const m of MODULES) m.register(app, deps);

  let cache: Promise<Map<string, { enabled: boolean; changed_at: Date; changed_by: string | null }>> | null = null;
  const load = () => {
    cache ??= deps.read
      .query<{ module_key: string; enabled: boolean; changed_at: Date; changed_by: string | null }>(
        `SELECT s.module_key, s.enabled, s.changed_at, u.display_name AS changed_by
           FROM fm.module_switches s LEFT JOIN fm.users u ON u.id = s.changed_by`)
      .then((r) => new Map(r.rows.map((x) => [x.module_key, x])))
      .catch((err: unknown) => { cache = null; throw err; });
    return cache;
  };
  // A demo reset rebuilds the database but carries the switches over unchanged, so the cache stays valid.

  const states = async (): Promise<ModuleState[]> => {
    const rows = await load();
    return MODULES.map((m) => {
      const r = rows.get(m.key);
      return { key: m.key, name: m.name, description: m.description, screens: m.screens, enabled: r?.enabled ?? true, changedAt: r ? r.changed_at.toISOString() : null, changedBy: r?.changed_by ?? null };
    });
  };

  app.addHook("onRequest", async (req: FastifyRequest, reply: FastifyReply) => {
    const owner = MODULES.find((m) => m.api.some((p) => req.url === p || req.url.startsWith(`${p}/`) || req.url.startsWith(`${p}?`)));
    if (!owner) return;
    const rows = await load();
    if (rows.get(owner.key)?.enabled === false) {
      return reply.code(404).send({ error: `${owner.name} is switched off`, module: owner.key });
    }
  });

  app.get("/api/modules", async () => ({ modules: await states() }));

  app.post<{ Params: { key: string }; Body: { enabled?: unknown } }>("/api/modules/:key", async (req, reply) => {
    const { key } = req.params;
    if (!isKey(key)) return reply.code(404).send({ error: `Unknown module ${key}` });
    if (typeof req.body?.enabled !== "boolean") return reply.code(400).send({ error: "Send { enabled: true | false }" });
    const acting = req.headers["x-acting-user"];
    const device = String(req.headers["x-device-id"] ?? "").slice(0, 120) || "unknown-device";
    await deps.write.query(
      `INSERT INTO fm.module_switches (module_key, enabled, changed_at, changed_by, changed_device)
       VALUES ($1, $2, now(), (SELECT id FROM fm.users WHERE id::text = $3), $4)
       ON CONFLICT (module_key) DO UPDATE
          SET enabled = EXCLUDED.enabled, changed_at = EXCLUDED.changed_at, changed_by = EXCLUDED.changed_by, changed_device = EXCLUDED.changed_device`,
      [key, req.body.enabled, typeof acting === "string" && UUID.test(acting) ? acting : null, device],
    );
    cache = null;
    const modules = await states();
    deps.live?.broadcast("modules", { modules });
    return { modules };
  });
}
