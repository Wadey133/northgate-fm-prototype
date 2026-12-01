// Data IO exports and archive seed (Prompt 19d, module "dataio_export"): one past export of the import batches by Imran Sadiq
// (Reporting), with its file and log entries, and the two oldest fuel statements archived by Helen Ackroyd. Own random
// stream; it only adds rows, so the ledger and the batches are unchanged.

import { createHash } from "node:crypto";
import { EXPORT_TYPES, safeCsv } from "../dataio/exports.js";
import { ENTITY } from "./ireland.js";
import { londonInstant, must, Rng, type Day } from "./util.js";
import type { Row, SeedContext } from "./model.js";

export function seedDataIoExport(ctx: SeedContext) {
  const { t, today } = ctx;
  const rng = new Rng(ctx.seed ^ 0x10ad1d);
  const user = (name: string) => must(t.users.find((u) => u.display_name === name), name);
  const imran = user("Imran Sadiq"), helen = user("Helen Ackroyd");
  let day: Day = today - 1;
  while ([0, 6].includes(new Date(day * 86_400_000).getUTCDay())) day--;

  // ------------------------------------------------------------ the export, as it would have come out that morning
  const at = londonInstant(day, 8 * 60 + 40);
  const nameOf = new Map(t.users.map((u) => [String(u.id), String(u.display_name)]));
  const type = must(EXPORT_TYPES.find((x) => x.code === "import_batches"), "export type");
  const rows = t.import_batches.filter((b) => b.status === "loaded" && (b.loaded_at as Date) < at && (b.entity_id === ENTITY.UK || b.entity_id === null))
    .sort((a, b) => String(a.reference).localeCompare(String(b.reference)))
    .map((b) => ({ reference: b.reference, type: b.import_type, company: b.entity_id ? "NGFM-UK" : null, file_name: b.file_name, file_sha256: b.file_sha256, status: b.status, rows: b.row_count,
      staged_by: nameOf.get(String(b.uploaded_by)), staged_at: b.uploaded_at, approved_by: nameOf.get(String(b.decided_by)), approved_at: b.decided_at, loaded_by: nameOf.get(String(b.loaded_by)), loaded_at: b.loaded_at }));
  const bytes = Buffer.from(safeCsv(type.columns, rows), "utf8");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const id = rng.uuid();
  const purpose = "Monthly check of who loads the fuel statements";
  const device = "laptop-is-01";
  t.export_jobs.push({ id, reference: "EXP-000001", export_type: "import_batches", entity_id: ENTITY.UK, parameters: "{}", purpose, file_name: "EXP-000001-import-batches.csv", row_count: rows.length, sha256: sha, requested_by: imran.id, requested_at: at, requested_device: device });
  t.export_files.push({ job_id: id, mime_type: "text/csv", size_bytes: bytes.length, content: bytes });
  const ev = (event: string, when: Date, payload: Record<string, unknown>, subject: string) =>
    t.export_events.push({ id: rng.uuid(), event_type: event, job_id: id, batch_id: null, subject, occurred_at: when, user_id: imran.id, device_id: device, idempotency_key: `${device}:${rng.uuid()}`, payload: JSON.stringify(payload) });
  ev("run", at, { purpose, rows: rows.length, sha256: sha }, `EXP-000001 ${type.label}`);
  ev("downloaded", new Date(at.getTime() + 25_000), { sha256: sha }, "EXP-000001");

  // ------------------------------------------------------------ the two oldest statements, archived
  const reason = "More than five months old and settled";
  const oldest = t.import_batches.filter((b) => String(b.import_type).startsWith("fuel_card") && b.status === "loaded").sort((a, b) => String(a.reference).localeCompare(String(b.reference))).slice(0, 2);
  oldest.forEach((b: Row, i) => {
    const when = londonInstant(day, 16 * 60 + 30 + i);
    t.import_archive_actions.push({ id: rng.uuid(), batch_id: b.id, action: "archived", reason, acted_at: when, acted_by: helen.id, device_id: "laptop-ha-01" });
    t.import_events.push({ id: rng.uuid(), batch_id: b.id, event_type: "archived", occurred_at: when, user_id: helen.id, device_id: "laptop-ha-01", idempotency_key: `laptop-ha-01:${rng.uuid()}`, payload: JSON.stringify({ reason }) });
  });
  t.import_events.sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());
}
