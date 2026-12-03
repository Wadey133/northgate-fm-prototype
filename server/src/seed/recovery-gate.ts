// Recovery and gate seed step (module "damage_recovery", Prompt 21b): the fleet manager's decisions on the new damage
// confirmed at the seeded photo checks (one internal recharge already recovered, one insurance claim with its evidence
// pack sent, one third party, one no recovery and closed, the rest still to decide), and one camera-gate pass at the
// Leeds lane (this morning, or yesterday evening if the seed runs earlier) whose plate matched no van (mud over a letter), held with its photos for the fleet manager.
// Own random stream; it only adds rows.
import { createHash } from "node:crypto";
import { vanViewPhoto } from "../demo/images.js";
import { londonInstant, Rng } from "./util.js";
import type { Row, SeedContext } from "./model.js";
import { FLEET_MANAGER } from "./fleet.js";
import { ENTITY } from "./ireland.js";

type Plan = { route: "recharge" | "insurance" | "third_party" | "none"; steps: ("pack" | "recovered" | "closed")[]; reason: string };
const PLANS: Plan[] = [
  { route: "recharge", steps: ["pack", "recovered"], reason: "Scrape on a site visit the driver did not report; recharged to the depot's repair budget" },
  { route: "insurance", steps: ["pack"], reason: "Too large for the depot budget: claimed on the fleet policy" },
  { route: "third_party", steps: [], reason: "Driver says a delivery lorry clipped it in the customer's yard; their insurer contacted" },
  { route: "none", steps: ["closed"], reason: "Light scuff on the door edge: wear and tear, not worth a repair now" },
];
const GUIDE: Record<string, Record<string, number>> = { GBP: { scrape: 180, dent: 340 }, EUR: { scrape: 210, dent: 395 } };
const GATE_ANGLES = ["front", "rear", "nearside", "offside", "front_nearside", "front_offside", "rear_nearside", "rear_offside"];

export function seedRecoveryGate(ctx: SeedContext) {
  const { t, today, now } = ctx;
  const rng = new Rng(ctx.seed ^ 0x21b0e);
  const manager = t.users.find((u) => u.display_name === FLEET_MANAGER.name);
  const platform = t.users.find((u) => u.email === "northgate.platform@northgatefm.example");
  if (!manager || !platform) return;
  const vanById = new Map(t.vans.map((v) => [String(v.id), v]));
  const batchEntity = new Map(t.fleet_batches.map((b) => [String(b.id), String(b.entity_id)]));
  const currencyOf = new Map<string, string>([[ENTITY.UK, "GBP"], [ENTITY.IE, "EUR"]]);
  const checkEngineer = new Map(t.van_photo_checks.map((c) => [String(c.id), String(c.engineer_id)]));

  // ------------------------------------------------------------ recovery decisions on the seeded marks
  const marks = t.damage_findings.filter((f) => f.is_new && f.decision !== "rejected").sort((a, b) => (a.created_at as Date).getTime() - (b.created_at as Date).getTime());
  const events: Row[] = [];
  marks.slice(0, PLANS.length).forEach((f, n) => {
    const plan = PLANS[n]!;
    const van = vanById.get(String(f.van_id))!;
    const entity = batchEntity.get(String(van.batch_id))!;
    const currency = currencyOf.get(entity)!;
    let at = new Date((f.created_at as Date).getTime() + rng.int(20, 50) * 3_600_000);
    if (at >= now) return;
    const guide = GUIDE[currency]![String(f.kind)] ?? 200;
    const estimate = Math.round(guide * rng.int(90, 130) / 100);
    const base = { finding_id: f.id, van_id: f.van_id, entity_id: entity, currency, user_id: manager.id, device_id: FLEET_MANAGER.device, payload: JSON.stringify({}) };
    const push = (row: Row) => events.push({ id: rng.uuid(), ...base, route: null, driver_engineer_id: null, estimate: null, amount_recovered: null, claim_reference: null,
      occurred_at: at, idempotency_key: `${FLEET_MANAGER.device}:${rng.uuid()}`, ...row });
    push({ event_type: "decided", route: plan.route, driver_engineer_id: plan.route === "recharge" ? checkEngineer.get(String(f.check_id)) ?? null : null,
      estimate: plan.route === "none" ? null : estimate, reason: plan.reason, payload: JSON.stringify({ previous: null }) });
    for (const step of plan.steps) {
      at = new Date(at.getTime() + rng.int(3, 30) * 3_600_000);
      if (at >= now) return;
      if (step === "pack") push({ event_type: "pack_downloaded", reason: plan.route === "insurance" ? "Sent to the fleet insurer with the claim" : "For the depot manager, with the recharge" });
      if (step === "recovered") push({ event_type: "recovered", amount_recovered: estimate, reason: "Charged to the depot's repair budget this month" });
      if (step === "closed") push({ event_type: "closed", reason: "No repair booked; noted on the van's record" });
    }
  });
  events.sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());
  t.recovery_events.push(...events);

  // ------------------------------------------------------------ a gate pass whose plate matched no van
  const lane = t.fleet_suppliers.find((s) => s.kind === "inspection_lane" && s.depot === "Leeds");
  if (!lane) return;
  const plates = new Set(t.vans.map((v) => String(v.registration).toUpperCase().replace(/[^A-Z0-9]/g, "")));
  let plate = "YK72 NHB";
  while (plates.has(plate.replace(/ /g, ""))) plate = `YK72 N${String.fromCharCode(65 + rng.int(0, 25))}B`;
  let captured = londonInstant(today, 7 * 60 + 12);
  if (captured >= now) captured = londonInstant(today - 1, 17 * 60 + 48);
  const id = rng.uuid();
  const held = GATE_ANGLES.map((angle) => {
    const content = vanViewPhoto(angle, `${id}${angle}`, false);
    return { angle, mime: "image/png", sha256: createHash("sha256").update(content).digest("hex"), data: content.toString("base64") };
  });
  const body = JSON.stringify({ provider: "lanecam", event_id: `LC-${rng.int(100000, 999999)}`, lane_id: lane.id, plate, direction: "in", captured_at: captured.toISOString(), angles: GATE_ANGLES.length });
  t.gate_passes.push({ id, provider: "lanecam", provider_event_id: JSON.parse(body).event_id, lane_id: lane.id, plate_read: plate, direction: "in", captured_at: captured,
    angle_count: GATE_ANGLES.length, tread: null, weight_kg: null, provider_findings: JSON.stringify([]), held_images: JSON.stringify(held),
    body_sha256: createHash("sha256").update(body).digest("hex"), user_id: platform.id, device_id: "gate-lanecam", received_at: new Date(captured.getTime() + 4_000) });
}
