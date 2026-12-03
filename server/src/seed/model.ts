// Shared shapes for the demo-data generator: the tables it fills, the in-memory model, and the SeedContext that
// each module's seed step reads from and adds to. See generate.ts for the order the steps run in.

import type { CUSTOMERS, AssetType, EngineerDef, SiteDef, Skill } from "./reference.js";
import type { Day, LatLng, Rng } from "./util.js";

export type Row = Record<string, unknown>;

export const TABLE_ORDER = [
  "users", "settings", "roles", "capabilities", "role_capabilities", "superusers", "role_requests", "person_roles", "access_events", "import_batches", "import_files", "import_rows", "import_events", "import_archive_actions", "export_jobs", "export_files", "export_events", "registry_companies", "registry_parts", "registry_certifications", "registry_source_updates", "registry_organisations", "organisation_roles", "posting_suppliers", "customers", "contracts", "registry_exceptions", "site_address_lookup", "sites", "access_points", "assets",
  "asset_connections", "compliance_certificates", "parts", "vehicle_models", "fleet_batches", "vans", "engineers",
  "van_assignments", "van_due_dates", "van_events", "van_attachments", "van_readings", "fleet_fault_rules", "fleet_suppliers", "fuel_stations", "fuel_cards", "fuel_card_transactions", "tools", "van_mileage_days", "van_camera_clips", "van_camera_clip_media", "van_handovers", "van_inspections", "van_photo_checks", "gate_passes", "gate_pass_matches", "van_photos", "driving_scores", "coaching_notes", "engineer_certifications", "registry_events", "checklist_templates", "library_documents", "ledger_accounts", "fx_rates",
  "jobs", "job_parts_required", "sensor_faults", "checklist_responses", "job_events", "stock_movements", "van_stock", "stock_counts", "stock_count_lines", "invoices",
  "invoice_lines", "invoice_adjustments", "ledger_entries", "sensor_readings", "alerts", "fleet_work_orders",
  "seg5_values", "seg6_values", "segment_events", "segment_rules", "segment_rule_values", "damage_findings", "recovery_events",
] as const;
export type TableName = (typeof TABLE_ORDER)[number];
export type Tables = Record<TableName, Row[]>;

export interface SeedFacts {
  today: string;
  samJobRefs: string[];
  timeClaimAnomalyJob: string;
  approvalLimitAnomalyInvoice: string;
  expiringCertification: string;
}

export interface SeedResult {
  tables: Tables;
  facts: SeedFacts;
}

// ---------------------------------------------------------------- internal model

export interface Asset {
  id: string;
  siteKey: string;
  tag: string;
  type: AssetType;
  grade: "A" | "B" | "C" | "D";
  sensors: string[];
  installYear: number;
}

export interface Site {
  def: SiteDef;
  id: string;
  point: LatLng;
  primaryAp: { id: string; point: LatLng };
  customerKey: string;
  assets: Asset[];
}

export interface Engineer {
  def: EngineerDef;
  id: string;
  userId: string;
  vanId: string;
  stock: Map<string, number>; // part code -> qty on van
  profile: Map<string, [number, number]>;
}

export interface PartNeed {
  code: string;
  qty: number;
  unitCost?: number; // supplier price if it differs from the catalogue
}

export interface PlannedJob {
  id: string;
  site: Site;
  asset: Asset;
  jobType: "reactive" | "planned";
  priority: "P1" | "P2" | "P3" | "P4";
  title: string;
  description: string;
  reportedAt: Date;
  targetDay: Day;
  skill: Skill;
  parts: PartNeed[];
  workMinutes: number;
  engineer?: Engineer;
  day?: Day;
  special?: "fake_arrival" | "approval_limit" | "over_limit" | "pending_second" | "sam_today";
  scheduledBy?: string; // user key, if not the helpdesk scheduler
  fixedStart?: number; // minutes of day, for hand-made jobs
  cancelled?: boolean;
  reference?: string; // assigned when the jobs rows are written
  // results of simulation
  events: Row[];
  movements: Row[];
  arrivedEventId?: string;
  workStartEventId?: string;
  workEndEventId?: string;
  workStart?: Date;
  workEnd?: Date;
  signedOffAt?: Date;
}

export type CustomerDef = (typeof CUSTOMERS)[number];

export interface LedgerLine { account: string; debit?: number; credit?: number }
export interface LedgerMeta { at: Date; user: string; device: string; reason: string; jobId?: string; invoiceId?: string }

/**
 * Everything one seed step needs from the steps before it. The core step fills the lookups; later steps add rows to
 * `t` and may add their own results (jobs, story jobs, facts).
 *
 * IMPORTANT: every step draws from the same random stream (`rng`), so the order of the steps, and the order of
 * draws inside each step, decides the data. Moving code between steps is safe only if the draws stay in the same
 * order; `npm run seed:fingerprint` proves it. New modules should take their own stream (see building.ts) so adding
 * them never changes existing data.
 */
export interface SeedContext {
  seed: number;
  rng: Rng;
  t: Tables;
  today: Day;
  start: Day; // first day of the year of history
  now: Date; // history ends at 07:00 this morning
  setupAt: Date; // when the reference data was set up

  // core lookups
  U: (userKey: string) => string; // user id
  D: (userKey: string) => string; // that user's device id
  idem: (device: string) => string; // a fresh idempotency key
  customerId: Map<string, string>;
  contractId: Map<string, string>;
  customerDef: (key: string) => CustomerDef;
  sites: Site[];
  siteByKey: (key: string) => Site;
  assetAt: (siteKey: string, tag: string) => Asset;
  P: (code: string) => string; // part id
  C: (code: string) => number; // catalogue unit cost
  engineers: Engineer[];
  eng: (key: string) => Engineer;
  templateId: Map<string, string>;

  // shared ledger (finance core): every module posts through this
  post: (lines: LedgerLine[], meta: LedgerMeta) => void;
  recordPurchase: (at: Date, cost: number, reason: string) => void;
  ledger: Row[];
  purchasesByMonth: Map<string, number>;

  // history rows, put in time (chain) order by finaliseHistory once every step has run
  allEvents: Row[];
  allMovements: Row[];

  // jobs (filled by the jobs step)
  jobs: PlannedJob[];
  story: { samJobs: PlannedJob[]; lhhJob?: PlannedJob; fakeJob?: PlannedJob };
  refOf: (job: PlannedJob) => string;

  facts: Partial<SeedFacts>;
}
