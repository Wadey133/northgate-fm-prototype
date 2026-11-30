// Segments seed step (module "segments"; part 3a of the finance, data, users and master data work). The lists, the chart
// and the account rules are reference data in migration 019, and every employee, supplier, customer, van, contract and job
// code is made by the database as its record is loaded. This step only adds a little history made by people: a project and
// a service line that was added, renamed and later retired, each in the sealed segment log. Own random stream.
import { londonInstant, must, Rng } from "./util.js";
import type { SeedContext } from "./model.js";

export function seedSegments(ctx: SeedContext) {
  const { t, today } = ctx;
  const rng = new Rng(ctx.seed ^ 0x5e6a11);
  const paul = must(t.users.find((u) => u.display_name === "Paul Ormerod"), "Paul Ormerod");
  const device = "laptop-po-01";
  const event = (type: string, slot: number, code: string, at: Date, payload: Record<string, unknown>) =>
    t.segment_events.push({ id: rng.uuid(), event_type: type, slot, code, occurred_at: at, user_id: paul.id, device_id: device, idempotency_key: `${device}:${rng.uuid()}`, payload: JSON.stringify(payload) });

  const added = londonInstant(today - 120, 10 * 60), renamed = londonInstant(today - 96, 14 * 60), project = londonInstant(today - 45, 11 * 60 + 30), retired = londonInstant(today - 12, 9 * 60 + 40);
  t.seg5_values.push({ code: "GRN", name: "Grounds maintenance", parent_code: "SFM", created_at: added, created_by: paul.id, created_device: device, retired_at: retired, retired_by: paul.id });
  event("value_added", 5, "GRN", added, { name: "Grounds care", parent: "SFM" });
  event("value_renamed", 5, "GRN", renamed, { from: "Grounds care", to: "Grounds maintenance" });
  // The database gives a project its code: the first is P00000001.
  t.seg6_values.push({ code: "P00000001", name: "Riverside plant room refurbishment", parent_code: "P00000000", sub_type: "P", created_at: project, created_by: paul.id, created_device: device });
  event("value_added", 6, "P00000001", project, { name: "Riverside plant room refurbishment" });
  event("value_retired", 5, "GRN", retired, { name: "Grounds maintenance", reason: "Grounds work is not offered" });
}
