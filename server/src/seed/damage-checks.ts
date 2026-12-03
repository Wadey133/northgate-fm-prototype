// Damage checks seed step (module "damage_checks", Prompt 21a): a few weeks of photo checks by engineers on their vans,
// each looked at by the AI and decided on by the engineer. Most find nothing; five find a fresh scrape on the
// nearside the engineer agreed with, one the engineer corrected, and two the engineer rejected (a reflection). Each
// check is a van event with its photos (write-once, with their SHA-256) and its findings, the AI's suggestion kept
// beside the decision. Only vans that changed hands in the last year (so there is a handover photo to compare with),
// never the demo engineers' vans, and always after the van's latest inspection, so no earlier alert changes. Own
// random stream; it only adds rows.
import { createHash } from "node:crypto";
import { vanViewPhoto } from "../demo/images.js";
import { londonInstant, Rng, type Day } from "./util.js";
import type { Row, SeedContext } from "./model.js";

const MODEL = "claude-opus-5-5";
const VIEWS = ["front", "rear", "nearside", "offside"];
type Case = "none" | "agreed" | "changed" | "rejected";
const CASES: Case[] = ["agreed", "agreed", "agreed", "agreed", "agreed", "changed", "rejected", "rejected", ...Array<Case>(10).fill("none")];
const PLACES = ["sliding door, lower edge", "behind the front wheel arch", "rear quarter panel, low down", "sliding door, by the handle"];

function shuffle<T>(rng: Rng, items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

export function seedDamageChecks(ctx: SeedContext) {
  const { t, today, now } = ctx;
  const rng = new Rng(ctx.seed ^ 0x21a0d);
  const demoVans = new Set(t.van_stock.map((s) => String(s.van_id)));
  const engById = new Map(t.engineers.map((e) => [String(e.id), e]));
  const lastInspection = new Map<string, number>();
  for (const i of t.van_inspections) lastInspection.set(String(i.van_id), Math.max(lastInspection.get(String(i.van_id)) ?? 0, (i.inspected_at as Date).getTime()));
  const latestOdo = new Map<string, number>();
  for (const r of t.van_readings) if (r.metric === "odometer_miles") latestOdo.set(String(r.van_id), Number(r.value));
  const handoverPhotos = new Map<string, Row[]>(); // van -> its handover photos, latest first
  for (const p of t.van_photos) if (p.handover_id) handoverPhotos.set(String(p.van_id), [...(handoverPhotos.get(String(p.van_id)) ?? []), p]);
  for (const list of handoverPhotos.values()) list.sort((a, b) => (b.created_at as Date).getTime() - (a.created_at as Date).getTime());
  const handoverDamage = new Map(t.van_handovers.map((h) => [String(h.id), (JSON.parse(String(h.damage)) as { panel: string }[]).map((d) => d.panel)]));

  // Current drivers of vans with handover photos, not the demo engineers' vans.
  const candidates = t.van_assignments
    .filter((a) => !a.ends_on && !demoVans.has(String(a.van_id)) && handoverPhotos.has(String(a.van_id)) && engById.has(String(a.engineer_id)))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const chosen = shuffle(rng, [...candidates]).slice(0, CASES.length);

  chosen.forEach((a, n) => {
    const kind = CASES[n]!;
    const van = String(a.van_id);
    const e = engById.get(String(a.engineer_id))!;
    const after = Math.max(lastInspection.get(van) ?? 0, (handoverPhotos.get(van)![0]!.created_at as Date).getTime());
    const firstDay: Day = Math.floor(after / 86_400_000) + 1;
    if (firstDay > today - 1) return;
    const day: Day = firstDay + rng.int(0, Math.max(0, today - 1 - firstDay));
    const at = londonInstant(day, rng.int(7 * 60 + 30, 8 * 60 + 40));
    if (at.getTime() <= after || at >= now) return;
    const views = kind === "none" ? shuffle(rng, [...VIEWS]).slice(0, rng.int(2, 4)) : kind === "rejected" ? ["rear", "nearside", "offside"] : ["front", "nearside", "offside", "rear"];
    const checkId = rng.uuid();
    const eventId = rng.uuid();
    const device = String(e.phone_device_id);
    const user = String(e.user_id);
    const odo = Math.max(10, Math.round((latestOdo.get(van) ?? 1000) - rng.int(40, 600)));
    const findings: Row[] = [];
    const photoIds = new Map<string, string>();
    for (const view of views) {
      const before = handoverPhotos.get(van)!.find((p) => p.view === view);
      const marked = before ? (handoverDamage.get(String(before.handover_id)) ?? []).includes(view) : false;
      const scrape = (kind === "agreed" || kind === "changed") && view === "nearside";
      const content = vanViewPhoto(view, `${checkId}${view}`, marked, scrape);
      const id = rng.uuid();
      photoIds.set(view, id);
      t.van_photos.push({ id, van_id: van, handover_id: null, inspection_id: null, view, mime_type: "image/png", size_bytes: content.length,
        sha256: createHash("sha256").update(content).digest("hex"), content, user_id: user, device_id: device, created_at: at, check_id: checkId });
    }
    const beforeOf = (view: string) => (handoverPhotos.get(van)!.find((p) => p.view === view)?.id as string | undefined) ?? null;
    const finding = (view: string, ai: Record<string, unknown>, decided: { panel: string; kind: string; size_mm: number | null; location: string; is_new: boolean; decision: string }) =>
      findings.push({ id: rng.uuid(), van_id: van, check_id: checkId, handover_id: null, photo_id: photoIds.get(view), before_photo_id: beforeOf(view), ...decided, source: "ai",
        ai_suggestion: JSON.stringify({ ...ai, analyser: "claude", model: MODEL }), confidence: ai.confidence, user_id: user, device_id: device, created_at: at });
    if (kind === "agreed" || kind === "changed") {
      const size = rng.int(12, 40) * 10;
      const where = rng.pick(PLACES);
      const ai = { view: "nearside", panel: "nearside", kind: "scrape", size_mm: size, location: where, confidence: kind === "agreed" ? rng.int(78, 95) / 100 : 0.62, is_new: true,
        reason: "A scrape along the panel that is not in the photo from the handover." };
      finding("nearside", ai, kind === "agreed"
        ? { panel: "nearside", kind: "scrape", size_mm: size, location: where, is_new: true, decision: "agreed" }
        : { panel: "nearside", kind: "dent", size_mm: size, location: `${where}, dented as well as scraped`, is_new: true, decision: "changed" });
    }
    if (kind === "rejected") {
      const ai = { view: "rear", panel: "rear", kind: "scrape", size_mm: 150, location: "rear door, above the bumper", confidence: 0.41, is_new: true, reason: "A pale streak that may be a scrape, or a reflection." };
      finding("rear", ai, { panel: "rear", kind: "scrape", size_mm: 150, location: "rear door, above the bumper", is_new: true, decision: "rejected" });
    }
    const fresh = findings.filter((f) => f.decision !== "rejected").map((f) => ({ panel: f.panel, kind: f.kind }));
    t.van_events.push({ id: eventId, van_id: van, event_type: "photo_check", occurred_at: at, odometer_miles: odo, engineer_id: a.engineer_id, latitude: null, longitude: null, location_accuracy_m: null,
      user_id: user, device_id: device, idempotency_key: `${device}:${rng.uuid()}:event`, payload: JSON.stringify({ views, analyser: "claude", new_damage: fresh, findings: findings.length }), corrects_event_id: null });
    t.van_photo_checks.push({ id: checkId, van_id: van, engineer_id: a.engineer_id, checked_at: at, odometer_miles: odo, analyser: "claude", model: MODEL, analyser_note: null,
      van_event_id: eventId, user_id: user, device_id: device, idempotency_key: `${device}:${rng.uuid()}`, created_at: at });
    t.damage_findings.push(...findings);
  });
}
