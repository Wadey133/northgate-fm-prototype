// Fleet F3c part 1 (Prompt 21a): AI damage detection on the engineer's photos, before and after.
//
// The engineer photographs one or more sides of the van (a photo check, at any time) or takes the six handover photos.
// "Check for damage" sends the photos, with the same views from the van's previous check, to an analyser: Claude's
// vision through the official SDK, or a stand-in in tests. It suggests marks by panel with its confidence, and says
// whether each looks new. The suggestions are held in memory only: nothing is written until the engineer saves, with
// a decision on every suggestion (agreed, changed or rejected) and any marks they add by hand. A person always
// decides; the AI never writes to the database. Without an API key the screen says so and works by hand.
import { createHash, randomUUID } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type pg from "pg";
import { decodeImage, JourneyError, type Actor } from "../engineer/service.js";
import { vanViewPhoto } from "../demo/images.js";

export const MODEL = "claude-opus-5-5";
/** The sides an engineer can photograph at a photo check. */
export const CHECK_VIEWS = ["front", "rear", "nearside", "offside"] as const;
/** The views the analyser looks at (a handover adds the load area; the dashboard is only for the mileage). */
export const ANALYSED_VIEWS = ["front", "rear", "nearside", "offside", "load_area"] as const;
export const PANELS = ["front", "rear", "nearside", "offside", "roof", "load_area"] as const;
export const KINDS = ["scrape", "dent", "crack", "chip", "broken_light", "other"] as const;
type View = (typeof ANALYSED_VIEWS)[number];
type Panel = (typeof PANELS)[number];
type Kind = (typeof KINDS)[number];

export interface Image { mime: string; data: Buffer }
export interface AiFinding { view: View; panel: Panel; kind: Kind; size_mm: number | null; location: string; confidence: number; is_new: boolean; reason: string }
export interface AnalyseInput {
  registration: string;
  views: { view: View; after: Image; before: (Image & { at: string }) | null }[];
  known: { panel: string; kind: string; note: string }[];
}
export interface DamageAnalyser {
  readonly kind: "claude" | "stand_in";
  readonly model: string | null;
  analyse(input: AnalyseInput): Promise<{ findings: AiFinding[]; refused: boolean }>;
}

// ---------------------------------------------------------------- Claude

const FindingsSchema = z.object({
  findings: z.array(z.object({
    view: z.enum(ANALYSED_VIEWS).describe("Which photo the mark is in"),
    panel: z.enum(PANELS).describe("The panel the mark is on"),
    kind: z.enum(KINDS),
    size_mm: z.number().int().describe("Rough length in millimetres; 0 if you cannot tell"),
    location: z.string().describe("Where on the panel, in a few plain words, e.g. 'sliding door, lower edge'"),
    confidence: z.number().describe("How sure you are that this is real damage, from 0 to 1"),
    is_new: z.boolean().describe("true if it is not in the BEFORE photo of the same view and not in the known damage list"),
    reason: z.string().describe("One short sentence on what you see"),
  })),
});

const INSTRUCTIONS = `You look at photos of a company van for bodywork damage, for the van's driver, who checks every finding before anything is saved.

For each view you get the photo taken now (AFTER) and, where there is one, the same view from the van's previous check (BEFORE), with its date. You also get the damage already on record for this van.

Report each mark of damage you can see in an AFTER photo: scrapes and scratches, dents, cracks, chips, broken lights. For each one say which photo and which panel it is on, roughly how long it is (a van side is about 5 metres long), where on the panel, how confident you are that it is real damage (0 to 1), and whether it is new: not in the BEFORE photo and not in the damage on record. Without a BEFORE photo, judge from the damage on record.

Do not report dirt, reflections, shadows, water, stickers, the van's own design or the grain of the photo. If you see no damage, return an empty list. Report a likely mark with an honest low confidence rather than leave it out: the driver will reject it if it is wrong.`;

export class ClaudeDamageAnalyser implements DamageAnalyser {
  readonly kind = "claude" as const;
  readonly model = MODEL;
  private readonly client: Anthropic;

  constructor(client?: Anthropic) {
    this.client = client ?? new Anthropic({ timeout: 90_000, maxRetries: 1 });
  }

  async analyse({ registration, views, known }: AnalyseInput) {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [{
      type: "text",
      text: `Van ${registration}. Damage on record: ${known.length ? known.map((k) => `${k.kind} on the ${k.panel.replace("_", " ")}${k.note ? ` (${k.note})` : ""}`).join("; ") : "none"}.`,
    }];
    const image = (img: Image): Anthropic.Beta.BetaImageBlockParam => ({
      type: "image", source: { type: "base64", media_type: img.mime as "image/png" | "image/jpeg" | "image/webp", data: img.data.toString("base64") },
    });
    for (const v of views) {
      if (v.before) content.push({ type: "text", text: `View: ${v.view}. BEFORE, from the check on ${v.before.at.slice(0, 10)}:` }, image(v.before));
      content.push({ type: "text", text: `View: ${v.view}. AFTER, taken now${v.before ? "" : " (no earlier photo of this view)"}:` }, image(v.after));
    }
    const response = await this.client.beta.messages.parse({
      model: MODEL,
      max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: betaZodOutputFormat(FindingsSchema) },
      system: INSTRUCTIONS,
      messages: [{ role: "user", content }],
    });
    if (response.stop_reason === "refusal") return { findings: [], refused: true };
    const seen = new Set(views.map((v) => v.view));
    const findings = (response.parsed_output?.findings ?? []).filter((f) => seen.has(f.view)).map((f) => ({
      ...f, size_mm: f.size_mm > 0 ? Math.min(3000, Math.round(f.size_mm)) : null, confidence: Math.max(0, Math.min(1, Math.round(f.confidence * 100) / 100)),
      location: f.location.trim().slice(0, 200), reason: f.reason.trim().slice(0, 300),
    }));
    return { findings, refused: false };
  }
}

/**
 * STAND-IN, for tests and browser checks only (never chosen by the running app): a side whose photo differs from the
 * same view at the previous check gets one new scrape, at a fixed confidence. Real photos always differ, so it is not
 * useful outside tests.
 */
export class StandInDamageAnalyser implements DamageAnalyser {
  readonly kind = "stand_in" as const;
  readonly model = null;
  async analyse({ views }: AnalyseInput) {
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    const findings: AiFinding[] = views.filter((v) => v.before && sha(v.before.data) !== sha(v.after.data)).map((v) => ({
      view: v.view, panel: v.view, kind: "scrape", size_mm: 240, location: "lower edge of the door", confidence: 0.86, is_new: true, reason: "A scrape that is not in the earlier photo.",
    }));
    return { findings, refused: false };
  }
}

// ---------------------------------------------------------------- analyses waiting for the engineer's decision

interface Held {
  vanId: string;
  hashes: Record<string, string>;
  analyser: "claude" | "stand_in" | "provider";
  model: string | null;
  findings: (AiFinding & { id: string; beforePhotoId: string | null })[];
  expires: number;
}
const HOLD_MS = 30 * 60_000;
const held = new Map<string, Held>();
const hold = (h: Omit<Held, "expires">) => {
  const now = Date.now();
  for (const [k, v] of held) if (v.expires < now) held.delete(k);
  const id = randomUUID();
  held.set(id, { ...h, expires: now + HOLD_MS });
  return id;
};

// ---------------------------------------------------------------- reading

async function odometerOf(db: pg.Pool | pg.PoolClient, vanId: string) {
  return Number((await db.query("SELECT value FROM fm.van_readings WHERE van_id = $1 AND metric = 'odometer_miles' ORDER BY recorded_at DESC LIMIT 1", [vanId])).rows[0]?.value ?? 0);
}

/** The latest photo of each view from an earlier handover or photo check: the "before" for the next check. */
export async function previousPhotos(db: pg.Pool | pg.PoolClient, vanId: string, withContent = false) {
  const r = await db.query(
    `SELECT DISTINCT ON (p.view) p.id, p.view, p.created_at, p.mime_type, p.check_id ${withContent ? ", p.content" : ""}
       FROM fm.van_photos p WHERE p.van_id = $1 AND p.view = ANY($2) AND (p.handover_id IS NOT NULL OR p.check_id IS NOT NULL)
      ORDER BY p.view, p.created_at DESC`, [vanId, [...ANALYSED_VIEWS]]);
  return new Map(r.rows.map((p) => [p.view as string, { id: p.id as string, at: (p.created_at as Date).toISOString(), mime: p.mime_type as string, fromCheck: p.check_id !== null, data: p.content as Buffer | undefined }]));
}

const REGISTER_SQL = `
  WITH marks AS (
    SELECT f.panel, f.kind, f.location AS note, f.created_at AS at, f.photo_id, u.display_name AS who,
           CASE WHEN f.check_id IS NOT NULL THEN 'photo_check' WHEN f.gate_pass_id IS NOT NULL THEN 'gate' ELSE 'handover' END AS source, f.source AS found_by, f.decision
      FROM fm.damage_findings f JOIN fm.users u ON u.id = f.user_id
     WHERE f.van_id = $1 AND f.decision <> 'rejected'
    UNION ALL
    SELECT d ->> 'panel', 'damage', coalesce(d ->> 'note', ''), h.handed_over_at,
           (SELECT p.id FROM fm.van_photos p WHERE p.handover_id = h.id AND p.view = d ->> 'panel'), u.display_name, 'handover', 'person', 'added'
      FROM fm.van_handovers h JOIN fm.users u ON u.id = h.user_id CROSS JOIN LATERAL jsonb_array_elements(h.damage) d
     WHERE h.van_id = $1 AND NOT EXISTS (SELECT 1 FROM fm.damage_findings f WHERE f.handover_id = h.id)
    UNION ALL
    SELECT d ->> 'panel', d ->> 'kind', coalesce(d ->> 'where', ''), i.inspected_at,
           (SELECT p.id FROM fm.van_photos p WHERE p.inspection_id = i.id), s.name, 'inspection', 'lane', 'added'
      FROM fm.van_inspections i JOIN fm.fleet_suppliers s ON s.id = i.lane_id CROSS JOIN LATERAL jsonb_array_elements(i.damage) d
     WHERE i.van_id = $1
  )
  SELECT DISTINCT ON (panel, kind) panel, kind, note, at, photo_id, who, source, found_by, decision
    FROM marks WHERE at > now() - interval '400 days' ORDER BY panel, kind, at`;

/** The van's damage on record: each mark once, when it was first seen. Nothing is repaired in the register yet. */
export async function damageRegister(db: pg.Pool | pg.PoolClient, vanId: string) {
  const r = await db.query(REGISTER_SQL, [vanId]);
  return r.rows.map((m) => ({
    panel: m.panel as string, kind: m.kind as string, note: m.note as string, firstSeen: (m.at as Date).toISOString(), photoId: (m.photo_id as string | null) ?? null,
    who: m.who as string, source: m.source as "photo_check" | "handover" | "inspection" | "gate", foundBy: m.found_by as "ai" | "person" | "lane" | "provider", decision: m.decision as string,
  }));
}

const FINDING_SQL = `
  SELECT f.id, f.panel, f.kind, f.size_mm, f.location, f.is_new, f.source, f.decision, f.confidence, f.ai_suggestion, f.photo_id, f.before_photo_id,
         f.created_at, bp.created_at AS before_at, p.view
    FROM fm.damage_findings f JOIN fm.van_photos p ON p.id = f.photo_id LEFT JOIN fm.van_photos bp ON bp.id = f.before_photo_id`;
const findingOut = (f: Record<string, unknown>) => ({
  id: f.id as string, view: f.view as string, panel: f.panel as string, kind: f.kind as string, sizeMm: f.size_mm === null ? null : Number(f.size_mm), location: f.location as string,
  isNew: f.is_new as boolean, source: f.source as "ai" | "person" | "provider", decision: f.decision as string, confidence: f.confidence === null ? null : Number(f.confidence),
  aiSuggestion: (f.ai_suggestion as Record<string, unknown> | null) ?? null, photoId: f.photo_id as string, beforePhotoId: (f.before_photo_id as string | null) ?? null,
  beforeAt: f.before_at ? (f.before_at as Date).toISOString() : null,
});

export async function photoCheckDetail(db: pg.Pool | pg.PoolClient, id: string) {
  const c = (await db.query(
    `SELECT c.*, u.display_name AS who, v.registration FROM fm.van_photo_checks c JOIN fm.users u ON u.id = c.user_id JOIN fm.vans v ON v.id = c.van_id WHERE c.id = $1`, [id])).rows[0];
  if (!c) return null;
  const [photos, findings] = await Promise.all([
    db.query("SELECT id, view, sha256 FROM fm.van_photos WHERE check_id = $1", [id]),
    db.query(`${FINDING_SQL} WHERE f.check_id = $1 ORDER BY f.created_at, f.panel`, [id]),
  ]);
  return {
    id: c.id as string, vanId: c.van_id as string, registration: c.registration as string, at: (c.checked_at as Date).toISOString(), who: c.who as string, odometer: Number(c.odometer_miles),
    analyser: c.analyser as "claude" | "stand_in" | "by_hand", model: (c.model as string | null) ?? null, analyserNote: (c.analyser_note as string | null) ?? null,
    photos: CHECK_VIEWS.map((v) => photos.rows.find((p) => p.view === v)).filter(Boolean).map((p) => ({ id: p!.id as string, view: p!.view as string, sha256: p!.sha256 as string })),
    findings: findings.rows.map(findingOut),
  };
}

/** The van page: the damage register, and the latest photo checks and handovers with their findings. */
export async function vanDamage(db: pg.Pool, vanId: string) {
  const [register, checks, handoverFindings] = await Promise.all([
    damageRegister(db, vanId),
    db.query("SELECT id FROM fm.van_photo_checks WHERE van_id = $1 ORDER BY checked_at DESC LIMIT 6", [vanId]),
    db.query(`${FINDING_SQL} WHERE f.van_id = $1 AND f.handover_id IS NOT NULL ORDER BY f.created_at DESC LIMIT 20`, [vanId]),
  ]);
  return {
    register,
    checks: (await Promise.all(checks.rows.map((c) => photoCheckDetail(db, c.id as string)))).filter(Boolean),
    handoverFindings: handoverFindings.rows.map(findingOut),
  };
}

/** Fleet home: new damage confirmed in the last 14 days, with the photos before and after. */
export async function recentNewDamage(db: pg.Pool) {
  const r = await db.query(
    `${FINDING_SQL.replace("FROM fm.damage_findings f", ", v.id AS van_id, v.registration, v.depot, u.display_name AS who FROM fm.damage_findings f JOIN fm.vans v ON v.id = f.van_id JOIN fm.users u ON u.id = f.user_id")}
      WHERE f.is_new AND f.decision <> 'rejected' AND f.created_at > now() - interval '14 days' ORDER BY f.created_at DESC LIMIT 30`);
  return r.rows.map((f) => ({ ...findingOut(f), vanId: f.van_id as string, registration: f.registration as string, depot: f.depot as string, who: f.who as string, at: (f.created_at as Date).toISOString() }));
}

// ---------------------------------------------------------------- analysing

export interface AnalyseResult {
  available: boolean;
  analysisId: string | null;
  analyser: "claude" | "stand_in" | null;
  model: string | null;
  note: string | null;
  findings: { id: string; view: string; panel: string; kind: string; sizeMm: number | null; location: string; confidence: number; isNew: boolean; reason: string; beforePhotoId: string | null; beforeAt: string | null }[];
}

export const NO_KEY_NOTE = "AI damage detection needs an Anthropic API key (ANTHROPIC_API_KEY in .env). Mark any damage you can see by hand.";

/** Decodes the photos the phone sent: any of the given views, at least one. */
function decodeViews(photos: Record<string, unknown> | undefined, allowed: readonly string[], need: number) {
  const out = allowed.filter((v) => photos?.[v]).map((v) => ({ view: v, ...decodeImage(photos![v]) }));
  if (out.length < need) throw new JourneyError(need === 1 ? "Take at least one photo" : `Take all ${need} photos`, 422);
  return out;
}

/** Sends the photos and the same views from the previous check to the analyser. Holds the result until the engineer saves. */
export async function analysePhotos(db: pg.Pool, analyser: DamageAnalyser | null, vanId: string, photos: Record<string, unknown>): Promise<AnalyseResult> {
  const images = decodeViews(photos, ANALYSED_VIEWS, 1);
  if (!analyser) return { available: false, analysisId: null, analyser: null, model: null, note: NO_KEY_NOTE, findings: [] };
  const van = (await db.query("SELECT registration FROM fm.vans WHERE id = $1", [vanId])).rows[0];
  if (!van) throw new JourneyError("Van not found", 404);
  const [before, known] = await Promise.all([previousPhotos(db, vanId, true), damageRegister(db, vanId)]);
  let result: { findings: AiFinding[]; refused: boolean };
  try {
    result = await analyser.analyse({
      registration: van.registration as string,
      known: known.map((k) => ({ panel: k.panel, kind: k.kind, note: k.note })),
      views: images.map((i) => {
        const b = before.get(i.view);
        return { view: i.view as View, after: { mime: i.mime, data: i.bytes }, before: b?.data ? { mime: b.mime, data: b.data, at: b.at } : null };
      }),
    });
  } catch (err) {
    const why = err instanceof Anthropic.APIError ? `the AI service answered ${err.status ?? "with an error"}` : "the AI service could not be reached";
    return { available: true, analysisId: null, analyser: analyser.kind, model: analyser.model, note: `The AI check didn't work this time (${why}). Mark any damage you can see by hand, or try again.`, findings: [] };
  }
  if (result.refused) return { available: true, analysisId: null, analyser: analyser.kind, model: analyser.model, note: "The AI declined to look at these photos. Mark any damage you can see by hand.", findings: [] };
  const findings = result.findings.map((f) => ({ ...f, id: randomUUID(), beforePhotoId: before.get(f.view)?.id ?? null }));
  const analysisId = hold({ vanId, hashes: Object.fromEntries(images.map((i) => [i.view, i.sha256])), analyser: analyser.kind, model: analyser.model, findings });
  return {
    available: true, analysisId, analyser: analyser.kind, model: analyser.model, note: null,
    findings: findings.map((f) => ({ id: f.id, view: f.view, panel: f.panel, kind: f.kind, sizeMm: f.size_mm, location: f.location, confidence: f.confidence, isNew: f.is_new, reason: f.reason, beforePhotoId: f.beforePhotoId, beforeAt: before.get(f.view)?.at ?? null })),
  };
}

/** Holds suggestions from elsewhere (a camera gate provider's own software) for a person to decide on, like the AI's. */
export async function holdSuggestions(db: pg.Pool, vanId: string, images: { view: string; sha256: string }[], provider: string,
  suggestions: { view: string; panel: string; kind: string; size_mm: number | null; location: string; confidence: number }[]): Promise<AnalyseResult> {
  const before = await previousPhotos(db, vanId);
  const findings = suggestions.map((s) => ({ view: s.view as View, panel: s.panel as Panel, kind: s.kind as Kind, size_mm: s.size_mm, location: s.location, confidence: s.confidence,
    is_new: true, reason: `Suggested by the gate provider (${provider})`, id: randomUUID(), beforePhotoId: before.get(s.view)?.id ?? null }));
  const analysisId = hold({ vanId, hashes: Object.fromEntries(images.map((i) => [i.view, i.sha256])), analyser: "provider", model: provider, findings });
  return {
    available: true, analysisId, analyser: null, model: null, note: null,
    findings: findings.map((f) => ({ id: f.id, view: f.view, panel: f.panel, kind: f.kind, sizeMm: f.size_mm, location: f.location, confidence: f.confidence, isNew: f.is_new, reason: f.reason, beforePhotoId: f.beforePhotoId, beforeAt: before.get(f.view)?.at ?? null })),
  };
}

/** Drops a held analysis once its decisions are saved. */
export const forgetAnalysis = (id: string) => { held.delete(id); };

// ---------------------------------------------------------------- the engineer's decisions

export interface Decision { id: string; decision: "agreed" | "changed" | "rejected"; panel?: string; kind?: string; sizeMm?: number | null; location?: string; isNew?: boolean }
export interface Added { view: string; panel: string; kind: string; sizeMm?: number | null; location?: string; isNew?: boolean }
export interface Review { analysisId?: string | null; decisions?: Decision[]; added?: Added[] }

const oneOf = <T extends string>(list: readonly T[], v: unknown, what: string): T => {
  if (!list.includes(v as T)) throw new JourneyError(`Unknown ${what}: ${String(v)}`, 422);
  return v as T;
};
const sizeOf = (v: unknown) => {
  if (v === null || v === undefined || v === "" || v === 0) return null;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 1 || n > 3000) throw new JourneyError("Size must be between 1 and 3000 mm", 422);
  return n;
};

/** Checks the engineer's review against the held analysis. Returns the rows to write, still without photo ids. */
export function resolveReview(vanId: string, images: { view: string; sha256: string }[], review: Review) {
  let analysis: Held | null = null;
  if (review.analysisId) {
    analysis = held.get(review.analysisId) ?? null;
    if (!analysis || analysis.expires < Date.now()) throw new JourneyError("The AI check has expired. Check for damage again, or save without it.", 409);
    if (analysis.vanId !== vanId) throw new JourneyError("That AI check was for another van", 409);
    const same = images.length === Object.keys(analysis.hashes).length && images.every((i) => analysis!.hashes[i.view] === i.sha256);
    if (!same) throw new JourneyError("The photos changed after the AI check. Check for damage again.", 409);
  }
  const decisions = new Map((review.decisions ?? []).map((d) => [d.id, d]));
  for (const id of decisions.keys()) if (!analysis?.findings.some((f) => f.id === id)) throw new JourneyError("A decision refers to a finding the AI did not make", 422);
  const rows: { view: string; panel: Panel; kind: Kind; sizeMm: number | null; location: string; isNew: boolean; source: "ai" | "person" | "provider"; decision: string; ai: Record<string, unknown> | null; confidence: number | null; beforePhotoId: string | null | undefined }[] = [];
  for (const f of analysis?.findings ?? []) {
    const d = decisions.get(f.id);
    if (!d) throw new JourneyError("Agree, change or reject every mark the AI found before saving", 422);
    const decision = oneOf(["agreed", "changed", "rejected"] as const, d.decision, "decision");
    const ai = { view: f.view, panel: f.panel, kind: f.kind, size_mm: f.size_mm, location: f.location, confidence: f.confidence, is_new: f.is_new, reason: f.reason, analyser: analysis!.analyser, model: analysis!.model };
    const changed = decision === "changed";
    rows.push({
      view: f.view, panel: changed ? oneOf(PANELS, d.panel ?? f.panel, "panel") : f.panel, kind: changed ? oneOf(KINDS, d.kind ?? f.kind, "kind") : f.kind,
      sizeMm: changed ? sizeOf(d.sizeMm === undefined ? f.size_mm : d.sizeMm) : f.size_mm, location: (changed ? String(d.location ?? f.location) : f.location).trim().slice(0, 200),
      isNew: changed ? (d.isNew ?? f.is_new) === true : f.is_new, source: analysis!.analyser === "provider" ? "provider" : "ai", decision, ai, confidence: f.confidence, beforePhotoId: f.beforePhotoId,
    });
  }
  for (const a of review.added ?? []) {
    const view = oneOf(images.map((i) => i.view), a.view, "photo");
    rows.push({ view, panel: oneOf(PANELS, a.panel, "panel"), kind: oneOf(KINDS, a.kind, "kind"), sizeMm: sizeOf(a.sizeMm), location: String(a.location ?? "").trim().slice(0, 200),
      isNew: a.isNew !== false, source: "person", decision: "added", ai: null, confidence: null, beforePhotoId: undefined });
  }
  return { analysis, rows };
}

/** Writes the findings of a photo check or a handover, inside the caller's transaction. */
export async function writeFindings(c: pg.PoolClient, owner: { checkId?: string; handoverId?: string; gatePassId?: string }, vanId: string, photoIds: Map<string, string>,
  before: Map<string, { id: string }>, rows: ReturnType<typeof resolveReview>["rows"], who: { userId: string; deviceId: string }) {
  for (const r of rows) {
    await c.query(
      `INSERT INTO fm.damage_findings (van_id, check_id, handover_id, photo_id, before_photo_id, panel, kind, size_mm, location, is_new, source, decision, ai_suggestion, confidence, user_id, device_id, gate_pass_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
      [vanId, owner.checkId ?? null, owner.handoverId ?? null, photoIds.get(r.view), r.beforePhotoId === undefined ? (before.get(r.view)?.id ?? null) : r.beforePhotoId,
        r.panel, r.kind, r.sizeMm, r.location, r.isNew, r.source, r.decision, r.ai ? JSON.stringify(r.ai) : null, r.confidence, who.userId, who.deviceId, owner.gatePassId ?? null]);
  }
}

// ---------------------------------------------------------------- the photo check

export interface PhotoCheckInput extends Review { idempotencyKey: string; photos: Record<string, unknown>; aiAvailable: boolean }

/** Saves a photo check: the photos, write-once, and every finding with the engineer's decision. */
export async function savePhotoCheck(db: pg.Pool, actor: Actor, deviceId: string, input: PhotoCheckInput) {
  if (!input.idempotencyKey || input.idempotencyKey.length < 8 || input.idempotencyKey.length > 120) throw new JourneyError("idempotencyKey is required", 400);
  if (!actor.vanId) throw new JourneyError("No van assigned to you", 404);
  const key = `${deviceId}:${input.idempotencyKey}`;
  const images = decodeViews(input.photos, CHECK_VIEWS, 1);
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const replay = (await c.query("SELECT id FROM fm.van_photo_checks WHERE idempotency_key = $1", [key])).rows[0];
    if (replay) { await c.query("COMMIT"); return { ...(await photoCheckDetail(db, replay.id as string))!, replayed: true }; }
    const { analysis, rows } = resolveReview(actor.vanId, images, input);
    const before = await previousPhotos(c, actor.vanId);
    const odo = await odometerOf(c, actor.vanId);
    const now = new Date();
    const analyser = analysis?.analyser ?? "by_hand";
    const note = analysis ? null : input.aiAvailable ? "Saved without the AI check: damage marked by hand." : "No AI key on this system: damage marked by hand.";
    const fresh = rows.filter((r) => r.isNew && r.decision !== "rejected");
    const eventId = randomUUID();
    await c.query(
      `INSERT INTO fm.van_events (id, van_id, event_type, occurred_at, odometer_miles, engineer_id, user_id, device_id, idempotency_key, payload)
       VALUES ($1, $2, 'photo_check', $3, $4, $5, $6, $7, $8, $9)`,
      [eventId, actor.vanId, now, Math.round(odo), actor.engineerId, actor.userId, deviceId, `${key}:event`,
        JSON.stringify({ views: images.map((i) => i.view), analyser, new_damage: fresh.map((r) => ({ panel: r.panel, kind: r.kind })), findings: rows.length })]);
    const id = randomUUID();
    await c.query(
      `INSERT INTO fm.van_photo_checks (id, van_id, engineer_id, checked_at, odometer_miles, analyser, model, analyser_note, van_event_id, user_id, device_id, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [id, actor.vanId, actor.engineerId, now, Math.round(odo), analyser, analysis?.model ?? null, note, eventId, actor.userId, deviceId, key]);
    const photoIds = new Map<string, string>();
    for (const img of images) {
      const p = await c.query(
        `INSERT INTO fm.van_photos (van_id, check_id, view, mime_type, size_bytes, sha256, content, user_id, device_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [actor.vanId, id, img.view, img.mime, img.bytes.length, img.sha256, img.bytes, actor.userId, deviceId]);
      photoIds.set(img.view, p.rows[0].id as string);
    }
    await writeFindings(c, { checkId: id }, actor.vanId, photoIds, before, rows, { userId: actor.userId, deviceId });
    await c.query("COMMIT");
    if (input.analysisId) held.delete(input.analysisId);
    return { ...(await photoCheckDetail(db, id))!, replayed: false };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** What the phone needs before a photo check: the van, whether the AI is on, and the earlier photos to compare with. */
export async function photoCheckStatus(db: pg.Pool, actor: Actor, aiAvailable: boolean) {
  if (!actor.vanId) return { registration: null, aiAvailable, note: aiAvailable ? null : NO_KEY_NOTE, before: [], last: null };
  const [van, before, last] = await Promise.all([
    db.query("SELECT registration FROM fm.vans WHERE id = $1", [actor.vanId]),
    previousPhotos(db, actor.vanId),
    db.query("SELECT id FROM fm.van_photo_checks WHERE van_id = $1 ORDER BY checked_at DESC LIMIT 1", [actor.vanId]),
  ]);
  return {
    registration: (van.rows[0]?.registration as string | undefined) ?? null, aiAvailable, note: aiAvailable ? null : NO_KEY_NOTE,
    before: [...before.entries()].filter(([v]) => (CHECK_VIEWS as readonly string[]).includes(v)).map(([view, p]) => ({ view, photoId: p.id, at: p.at })),
    last: last.rows[0] ? await photoCheckDetail(db, last.rows[0].id as string) : null,
  };
}

/**
 * DEMO ONLY: sample photos of the engineer's own van, for showing the check without a real van. The front, rear and
 * offside are the van's latest photos, unchanged; the nearside is the same picture with a fresh scrape along the
 * lower door (unless the latest nearside photo already has it).
 */
export async function samplePhotos(db: pg.Pool, actor: Actor) {
  if (!actor.vanId) throw new JourneyError("No van assigned to you", 404);
  const before = await previousPhotos(db, actor.vanId, true);
  const url = (mime: string, b: Buffer) => `data:${mime};base64,${b.toString("base64")}`;
  const photos: Record<string, string> = {};
  for (const v of CHECK_VIEWS) {
    const p = before.get(v);
    if (v !== "nearside" && p?.data) { photos[v] = url(p.mime, p.data); continue; }
    if (v !== "nearside") { photos[v] = url("image/png", vanViewPhoto(v, `sample${actor.vanId}${v}`, false)); continue; }
    // A nearside photo from an earlier photo check already shows the scrape (or is a real photo): use it as it is.
    if (p?.data && p.fromCheck) { photos[v] = url(p.mime, p.data); continue; }
    // Draw the van's last handover nearside again, with the scrape. Without a handover, draw a fresh van.
    const h = (await db.query(
      `SELECT h.assignment_id, h.damage FROM fm.van_handovers h WHERE h.van_id = $1 ORDER BY h.handed_over_at DESC LIMIT 1`, [actor.vanId])).rows[0];
    const damaged = !!h && (h.damage as { panel: string }[]).some((d) => d.panel === "nearside");
    photos[v] = url("image/png", vanViewPhoto(v, h ? `${h.assignment_id as string}${v}` : `sample${actor.vanId}${v}`, damaged, true));
  }
  return { photos };
}
