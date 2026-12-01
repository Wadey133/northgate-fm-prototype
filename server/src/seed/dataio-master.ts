// Data IO master data seed (Prompt 19b, module "dataio_master"): one segment values file, staged by Joanne Kettlewell and
// waiting for the data steward (Paul Ormerod): a new cost centre heading with a value under it, a new service line, a
// project and a rename, and one failed row to exclude. Rebecca Lund (the Master data loader) loads it once approved.
// Own random stream; it only adds rows to the import tables.

import { createHash } from "node:crypto";
import { toCsv } from "../dataio/types.js";
import { isoFromDay, londonInstant, must, Rng, type Day } from "./util.js";
import type { SeedContext } from "./model.js";

export const STAGED_LOAD_REFERENCE = "SEGMENTS-NEXT-YEAR";

export function seedDataIoMaster(ctx: SeedContext) {
  const { t, today } = ctx;
  const rng = new Rng(ctx.seed ^ 0x10ad1b);
  const joanne = must(t.users.find((u) => u.display_name === "Joanne Kettlewell"), "Joanne Kettlewell");
  let upDay: Day = today - 1;
  while ([0, 6].includes(new Date(upDay * 86_400_000).getUTCDay())) upDay--;
  const upAt = londonInstant(upDay, 15 * 60 + 20);

  const headers = ["Segment", "Action", "Code", "Name", "Parent", "Kind", "Rules like", "Reason"];
  const rows: { cells: string[]; effect: string | null; label?: string; error?: string }[] = [
    { cells: ["Cost centre", "add", "2600", "Group services", "2000", "heading", "", ""], effect: "added", label: "Group services" },
    { cells: ["Cost centre", "add", "2610", "Health and safety", "2600", "value", "", ""], effect: "added", label: "Health and safety" },
    { cells: ["Service line", "add", "WST", "Waste management", "SFM", "value", "", ""], effect: "added", label: "Waste management" },
    { cells: ["Project", "add", "", "Fleet charging points", "", "", "", ""], effect: "added", label: "Fleet charging points" },
    { cells: ["Cost centre", "rename", "1200", "Helpdesk and service desk", "", "", "", ""], effect: "renamed", label: "Helpdesk and service desk" },
    { cells: ["Cost centre", "add", "2300", "Digital", "2000", "value", "", ""], effect: null, error: "2300 already exists" },
  ];
  const bytes = Buffer.from(toCsv(headers, rows.map((r) => r.cells)), "utf8");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const id = rng.uuid();
  const n = Math.max(...t.import_batches.map((b) => Number(String(b.reference).slice(4)))) + 1;
  const fileName = `segment-values-${isoFromDay(upDay)}.csv`;
  const good = rows.filter((r) => r.effect).length, bad = rows.length - good;
  t.import_batches.push({ id, reference: `IMP-${String(n).padStart(6, "0")}`, import_type: "segment_values", entity_id: null, file_name: fileName, file_sha256: sha, status: "staged",
    row_count: rows.length, ok_rows: good, warning_rows: 0, error_rows: bad, loaded_rows: null,
    uploaded_by: joanne.id, uploaded_at: upAt, uploaded_device: "desktop-helpdesk-02", decided_by: null, decided_at: null, decided_device: null, decision_note: null,
    load_reference: STAGED_LOAD_REFERENCE, loaded_by: null, loaded_at: null, loaded_device: null });
  t.import_files.push({ batch_id: id, mime_type: "text/csv", size_bytes: bytes.length, sha256: sha, content: bytes, created_at: upAt });
  rows.forEach((r, i) => t.import_rows.push({ batch_id: id, row_no: i + 1, raw: JSON.stringify(Object.fromEntries(headers.map((h, k) => [h, r.cells[k]]))),
    mapped: r.effect ? JSON.stringify({ effect: r.effect, record_type: "segment", label: r.label }) : null, outcome: r.effect ? "ok" : "error", messages: JSON.stringify(r.error ? [r.error] : []), loaded: false,
    excluded_by: null, excluded_at: null, excluded_reason: null }));
  t.import_events.push({ id: rng.uuid(), batch_id: id, event_type: "uploaded", occurred_at: upAt, user_id: joanne.id, device_id: "desktop-helpdesk-02", idempotency_key: `desktop-helpdesk-02:${rng.uuid()}`,
    payload: JSON.stringify({ file_name: fileName, file_sha256: sha, rows: rows.length, ok: good, warnings: 0, errors: bad, load_reference: STAGED_LOAD_REFERENCE }) });
  t.import_events.sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());
}
