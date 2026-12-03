import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import { demoRoutes } from "./demo/tamper.js";
import { demoControlRoutes } from "./demo/controls.js";
import { registerModules, type AppDeps } from "./modules.js";
import { accessRoutes } from "./access/routes.js";
import { registryRoutes } from "./registry/routes.js";
import { segmentRoutes } from "./segments/routes.js";
import { balancesRoutes, verifyBalances } from "./ledger/balances.js";

const APPEND_ONLY = new Set(["job_events", "ledger_entries", "stock_movements", "van_events", "van_attachments", "import_events", "import_files", "fuel_card_transactions", "stock_counts", "stock_count_lines", "van_camera_clips", "van_handovers", "van_inspections", "van_photos", "driving_scores", "coaching_notes", "van_photo_checks", "damage_findings", "gate_passes", "gate_pass_matches", "recovery_events", "access_events", "role_capabilities", "registry_events", "organisation_roles", "segment_events", "segment_definitions", "account_rules", "ledger_account_map", "purchase_invoices", "purchase_invoice_lines", "journals", "document_reversals", "import_archive_actions", "export_jobs", "export_files", "export_events"]);

const GROUPS: [string, string[]][] = [
  ["Customers and sites", ["customers", "contracts", "site_address_lookup", "sites", "site_addresses", "access_points"]],
  ["Assets", ["assets", "asset_connections", "sensor_readings", "alerts"]],
  ["People and stock", ["users", "engineers", "engineer_certifications", "van_stock", "parts", "stock_movements", "van_stock_reconciliation"]],
  ["People and access", ["roles", "capabilities", "role_capabilities", "role_capabilities_current", "person_roles", "superusers", "role_requests", "access_events"]],
  ["Master data registry", ["registry_sources", "registry_companies", "registry_parts", "registry_certifications", "registry_source_updates", "registry_organisations", "organisation_roles", "registry_exceptions", "registry_events"]],
  ["Segments", ["segment_definitions", "segment_values", "account_rules", "seg1_values", "seg2_values", "seg3_values", "seg4_values", "seg5_values", "seg6_values", "seg7_values", "seg8_values", "segment_sequences", "segment_events", "segment_rules", "segment_rule_values"]],
  ["Data IO", ["import_batches", "import_rows", "import_files", "import_events", "import_archive_actions", "document_reversals", "export_jobs", "export_files", "export_events", "fuel_cards", "fuel_card_transactions"]],
  ["Fleet", ["vans", "vehicle_models", "fleet_batches", "van_assignments", "van_due_dates", "van_events", "van_attachments", "van_readings", "fleet_work_orders", "fleet_suppliers", "fleet_fault_rules", "van_mileage_days", "van_private_miles", "fuel_stations", "tools", "stock_counts", "stock_count_lines", "van_camera_clips", "van_camera_clip_media", "van_handovers", "van_inspections", "van_photos", "van_photo_checks", "damage_findings", "gate_passes", "gate_pass_matches", "recovery_events", "driving_scores", "coaching_notes"]],
  ["Jobs", ["jobs", "job_parts_required", "job_events", "job_time_on_site", "checklist_templates", "checklist_responses"]],
  ["Finance", ["legal_entities", "fx_rates", "invoices", "invoice_lines", "invoice_balances", "account_balances", "journal_types", "purchase_invoices", "purchase_invoice_lines", "journals", "ledger_lines", "ledger_entries", "ledger_accounts", "ledger_account_map", "posting_suppliers", "location_points", "settings"]],
];

interface Relation {
  name: string;
  kind: "table" | "view";
  rows: number;
  appendOnly: boolean;
  group: string;
}

/** read: app role with read-only transactions. write: app role (INSERT-only on history tables). */
export function buildApp(pools: AppDeps): FastifyInstance {
  const db = pools.read;
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? "info" }, bodyLimit: 8 * 1024 * 1024 });
  // Every product module's routes, the module switches and their guard (see modules.ts).
  registerModules(app, pools);
  accessRoutes(app, pools.read, pools.write); // always on: access control is part of the shared base
  balancesRoutes(app, pools.read); // always on: the books are part of the shared base
  registryRoutes(app, pools.read, pools.write); // always on: reference data is part of the shared base
  segmentRoutes(app, pools.read, pools.write); // always on: the ledger is coded with them
  if (pools.demoOwner) {
    demoRoutes(app, pools.demoOwner);
    demoControlRoutes(app, { read: pools.read, write: pools.write, owner: pools.demoOwner, live: pools.live, detector: pools.detector, simulator: pools.simulator });
  } else {
    // Outside demo mode the screens still ask, so answer plainly instead of with a 404.
    app.get("/api/demo/status", async () => ({ enabled: false, active: [] }));
  }

  async function relations(): Promise<Map<string, { kind: "table" | "view" }>> {
    const res = await db.query<{ table_name: string; table_type: string }>(
      `SELECT table_name, table_type FROM information_schema.tables
        WHERE table_schema = 'fm' AND table_name NOT IN ('schema_migrations', 'chain_heads')`,
    );
    return new Map(res.rows.map((r) => [r.table_name, { kind: r.table_type === "VIEW" ? "view" : "table" }]));
  }

  app.get("/api/health", async () => {
    const r = await db.query<{ now: Date }>("SELECT now()");
    return { ok: true, database: "postgresql", time: r.rows[0]?.now };
  });

  app.get("/api/tables", async (): Promise<{ groups: { name: string; tables: Relation[] }[] }> => {
    const rels = await relations();
    const out: { name: string; tables: Relation[] }[] = [];
    for (const [group, names] of GROUPS) {
      const tables: Relation[] = [];
      for (const name of names) {
        const rel = rels.get(name);
        if (!rel) continue;
        const c = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM fm.${quoteIdent(name)}`);
        tables.push({ name, kind: rel.kind, rows: c.rows[0]?.n ?? 0, appendOnly: APPEND_ONLY.has(name), group });
      }
      out.push({ name: group, tables });
    }
    return { groups: out };
  });

  app.get<{ Params: { name: string }; Querystring: { limit?: string; offset?: string; sort?: string; dir?: string; col?: string; val?: string } }>(
    "/api/tables/:name",
    async (req, reply) => {
      const { name } = req.params;
      const rels = await relations();
      if (!rels.has(name)) return reply.code(404).send({ error: `Unknown table ${name}` });
      const cols = await db.query<{ column_name: string; data_type: string }>(
        `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'fm' AND table_name = $1 ORDER BY ordinal_position`,
        [name],
      );
      const columnNames = new Set(cols.rows.map((c) => c.column_name));
      const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 500);
      const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
      const defaultSort = columnNames.has("seq") ? "seq" : columnNames.has("recorded_at") ? "recorded_at" : null;
      const sort = req.query.sort && columnNames.has(req.query.sort) ? req.query.sort : defaultSort;
      const dir = req.query.dir === "desc" ? "DESC" : "ASC";
      const params: unknown[] = [];
      let where = "";
      if (req.query.col && columnNames.has(req.query.col) && req.query.val !== undefined) {
        params.push(req.query.val);
        where = `WHERE ${quoteIdent(req.query.col)}::text = $1`;
      }
      const order = sort ? `ORDER BY ${quoteIdent(sort)} ${dir}` : "";
      const total = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM fm.${quoteIdent(name)} ${where}`, params);
      const rows = await db.query(`SELECT * FROM fm.${quoteIdent(name)} ${where} ${order} LIMIT ${limit} OFFSET ${offset}`, params);
      return {
        name,
        kind: rels.get(name)?.kind,
        appendOnly: APPEND_ONLY.has(name),
        columns: cols.rows.map((c) => ({ name: c.column_name, type: c.data_type })),
        total: total.rows[0]?.n ?? 0,
        limit,
        offset,
        rows: rows.rows,
      };
    },
  );

  app.get("/api/integrity", async () => {
    const res = await db.query(
      `SELECT * FROM fm.verify_chain('job_events') UNION ALL SELECT * FROM fm.verify_chain('ledger_entries') UNION ALL SELECT * FROM fm.verify_chain('stock_movements') UNION ALL SELECT * FROM fm.verify_chain('van_events') UNION ALL SELECT * FROM fm.verify_chain('import_events') UNION ALL SELECT * FROM fm.verify_chain('access_events') UNION ALL SELECT * FROM fm.verify_chain('registry_events') UNION ALL SELECT * FROM fm.verify_chain('segment_events') UNION ALL SELECT * FROM fm.verify_chain('export_events') UNION ALL SELECT * FROM fm.verify_chain('recovery_events')`,
    );
    return { checkedAt: new Date().toISOString(), chains: res.rows, balances: await verifyBalances(db) };
  });

  app.get("/api/summary", async () => {
    const today = await db.query(
      `SELECT j.reference, to_char(j.scheduled_start, 'HH24:MI') AS start, j.priority, j.job_type, j.title, s.name AS site, a.tag AS asset
         FROM fm.jobs j JOIN fm.engineers e ON e.id = j.scheduled_engineer_id JOIN fm.users u ON u.id = e.user_id
         JOIN fm.sites s ON s.id = j.site_id LEFT JOIN fm.assets a ON a.id = j.asset_id
        WHERE u.display_name = 'Sam Patel' AND j.scheduled_start::date = current_date ORDER BY j.scheduled_start`,
    );
    const finance = await db.query(
      `SELECT (SELECT count(*)::int FROM fm.invoices) AS invoices,
              (SELECT coalesce(sum(fm.to_gbp(net_total, currency, coalesce(issue_date, created_at::date))), 0) FROM fm.invoices WHERE status <> 'draft') AS billed_net,
              (SELECT coalesce(sum(fm.to_gbp(b.outstanding, i.currency, current_date)), 0) FROM fm.invoice_balances b JOIN fm.invoices i ON i.id = b.invoice_id) AS debtors,
              (SELECT count(*)::int FROM fm.invoice_balances WHERE is_overdue) AS overdue`,
    );
    return { samToday: today.rows, finance: finance.rows[0] };
  });

  // Serve the built front end when it exists (production / `npm start`).
  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/web");
  if (existsSync(webDist)) {
    void app.register(fastifyStatic, { root: webDist });
    app.setNotFoundHandler((req, reply) => (req.url.startsWith("/api/") ? reply.code(404).send({ error: "Not found" }) : reply.sendFile("index.html")));
  }

  return app;
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}
