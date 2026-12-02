// Segment rules seed step (module "segment_rules", Prompt 20c): the left and right rules the data steward has made, each
// in the sealed segment log. Only rules every line already posted keeps (tests/segment-rules.test.ts proves it), so the
// demo shows them refusing new postings, not history. Made after every earlier entry in the segment log, so that log's
// order is unchanged. Own random stream.
import { londonInstant, Rng } from "./util.js";
import type { SeedContext } from "./model.js";

interface SeedRule { leftSlot: number; left: string; mode: "allow" | "deny"; values: string[]; reason: string }
export const SEED_RULES: SeedRule[] = [
  { leftSlot: 1, left: "NFMUK", mode: "deny", values: ["2520"], reason: "The UK company banks in pounds: the euro account is the Irish company's" },
  { leftSlot: 1, left: "NFMIE", mode: "deny", values: ["2510"], reason: "The Irish company banks in euro: the sterling account is the UK company's" },
  { leftSlot: 3, left: "1110", mode: "allow", values: ["NTH0", "SCO0"], reason: "Engineering North covers the North and Scotland" },
  { leftSlot: 3, left: "1120", mode: "allow", values: ["MID0", "STH0", "WAL0"], reason: "Engineering South covers the Midlands, the South and Wales" },
  { leftSlot: 3, left: "1130", mode: "allow", values: ["IE00"], reason: "Engineering Ireland works in Ireland only" },
];

export function seedSegmentRules(ctx: SeedContext) {
  const { t, today } = ctx;
  const rng = new Rng(ctx.seed ^ 0x5e6b0c);
  // The data steward comes with the access step; without it (a test leaving steps out) there is nobody to make the rules.
  const paul = t.users.find((u) => u.display_name === "Paul Ormerod");
  if (!paul) return;
  const device = "laptop-po-01";
  const after = Math.max(0, ...t.segment_events.map((e) => (e.occurred_at as Date).getTime()));
  SEED_RULES.forEach((r, i) => {
    const at = new Date(Math.max(londonInstant(today - 9, 10 * 60 + 5 * i).getTime(), after + (i + 1) * 60_000));
    const id = rng.uuid(), number = `SR-${String(i + 1).padStart(4, "0")}`; // the database numbers them in this order
    t.segment_rules.push({ id, rule_no: number, left_slot: r.leftSlot, left_code: r.left, right_slot: r.leftSlot + 1, mode: r.mode, reason: r.reason,
      created_at: at, created_by: paul.id, created_device: device, retired_at: null, retired_by: null, retired_reason: null });
    for (const code of r.values) t.segment_rule_values.push({ rule_id: id, code });
    t.segment_events.push({ id: rng.uuid(), event_type: "rule_added", slot: r.leftSlot, code: number, occurred_at: at, user_id: paul.id, device_id: device,
      idempotency_key: `${device}:${rng.uuid()}`, payload: JSON.stringify({ left: r.left, right_slot: r.leftSlot + 1, mode: r.mode, values: r.values, reason: r.reason, earlier_lines_it_would_refuse: 0 }) });
  });
}
