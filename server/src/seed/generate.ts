// Builds the full synthetic dataset in memory, in dependency and chronological order.
// The database computes hashes on insert, so the seed never writes seq / prev_hash / hash.
//
// Each product module owns one seed step in its own file. They run in the order below and share one SeedContext
// (see model.ts). The order matters: the steps share one random stream, so `npm run seed:fingerprint` must show the
// same fingerprint before and after any change that is meant to leave existing data alone.
//
// Adding a module: write `seed/<module>.ts` exporting `seed<Module>(ctx)`, give it its own Rng (as building.ts does
// for its components) so it never shifts anyone else's data, and add it to SEED_STEPS after the steps it reads from.

import { finaliseHistory, seedCore } from "./core.js";
import { seedJobs } from "./jobs.js";
import { seedInvoicing } from "./invoicing.js";
import { seedBuilding } from "./building.js";
import { seedFleet } from "./fleet.js";
import { seedIreland } from "./ireland.js";
import { seedDataIo } from "./dataio.js";
import { seedDataIoLoad } from "./dataio-load.js";
import { seedDataIoExport } from "./dataio-export.js";
import { seedDataIoFinance } from "./dataio-finance.js";
import { seedDataIoMaster } from "./dataio-master.js";
import { seedFleetMisuse } from "./fleet-misuse.js";
import { seedFleetInspections } from "./fleet-inspections.js";
import { seedAccess } from "./access.js";
import { seedRegistry } from "./registry.js";
import { seedSegments } from "./segments.js";
import { seedLedger } from "./ledger.js";
import { seedBooks } from "./books.js";
import { seedSegmentRules } from "./segment-rules.js";
import { seedDamageChecks } from "./damage-checks.js";
import { seedRecoveryGate } from "./recovery-gate.js";
import { isoFromDay, type Day } from "./util.js";
import type { SeedContext, SeedResult } from "./model.js";

export { TABLE_ORDER, type Row, type SeedResult, type TableName } from "./model.js";

/** module key (as in server/src/modules.ts, or "core") -> its seed step. */
export const SEED_STEPS: { module: string; run: (ctx: SeedContext) => void }[] = [
  { module: "engineer", run: seedJobs }, // jobs and field service, stock control, health and safety
  { module: "manager", run: seedInvoicing }, // invoicing, approvals and payments
  { module: "core", run: finaliseHistory }, // history tables in time (hash-chain) order
  { module: "building", run: seedBuilding }, // sensor history, sensor alerts, building components and certificates
  { module: "ireland", run: seedIreland }, // slice 8: the Irish company, its customers, staff, a year of history in euro, and FX rates
  { module: "fleet", run: seedFleet }, // vehicle models, batches, 500 vans, their drivers, due dates and van history; F2 servicing
  { module: "dataio", run: seedDataIo }, // fuel cards and forecourts, six months of imported fuel card statements, the exchange rates as a past import
  { module: "fleet_misuse", run: seedFleetMisuse }, // fleet F3a: tool register, daily mileage, van checks, door events and camera clips
  { module: "fleet_inspections", run: seedFleetInspections }, // fleet F3b: inspection lanes, monthly inspections, handover photos, driving scores
  { module: "access", run: seedAccess }, // roles and capabilities, every person's roles, Superusers and the access log (after everyone else's people)
  { module: "registry", run: seedRegistry }, // master data registry: source copies, organisations, exceptions (after every module's records)
  { module: "segments", run: seedSegments }, // part 3a: a project and a retired service line (the lists and the codes come from the database)
  { module: "ledger", run: seedLedger }, // part 3b: re-codes every ledger row to its segments (it reads every module's postings)
  { module: "dataio_load", run: seedDataIoLoad }, // 19a: one approved batch waiting for a loader (posts nothing)
  { module: "dataio_master", run: seedDataIoMaster }, // 19b: one segment values file waiting for approval
  { module: "dataio_finance", run: seedDataIoFinance }, // 19c: purchase invoices waiting to load, journals waiting for approval (posts nothing)
  { module: "dataio_export", run: seedDataIoExport }, // 19d: one past export, and the two oldest fuel statements archived
  { module: "books", run: seedBooks }, // 23b: the books at the company's scale: contract-only customers and fees, payroll, subcontractors, overheads, VAT, opening balances
  { module: "segment_rules", run: seedSegmentRules }, // 20c: the left and right rules between neighbouring segments, in the segment log
  { module: "damage_checks", run: seedDamageChecks }, // 21a: past photo checks, looked at by the AI and decided on by the engineer
  { module: "damage_recovery", run: seedRecoveryGate }, // 21b: recovery decisions on those marks, and a gate pass whose plate matched no van
];

/** opts.skip leaves steps out (tests use it to prove a new step changes no existing data). */
export function generate(today: Day, seed = 20261124, opts: { skip?: string[] } = {}): SeedResult {
  const ctx = seedCore(today, seed);
  for (const step of SEED_STEPS) if (!opts.skip?.includes(step.module)) step.run(ctx);
  const { samJobs, fakeJob } = ctx.story;
  return {
    tables: ctx.t,
    facts: {
      today: isoFromDay(today),
      samJobRefs: samJobs.map(ctx.refOf),
      timeClaimAnomalyJob: fakeJob ? ctx.refOf(fakeJob) : "",
      approvalLimitAnomalyInvoice: ctx.facts.approvalLimitAnomalyInvoice ?? "",
      expiringCertification: ctx.facts.expiringCertification ?? "",
    },
  };
}
