// The van view (Prompt 22): what each part of a van shows, gathered from the records fleet slices F1 to F3 already keep.
// No new data. No location and no driving scores. The fleet manager sees everything below; the engineer's own van (phone)
// shows only what My van already does: due dates, mileage, range, open defects, repairs, pairing and the use policy.
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { DEFECT_CATEGORIES, vanDetail } from "./service.js";
import { vanInspections } from "./inspections.js";
import { vanMisuse } from "./misuse.js";
import { ruleOf, TYRE_CRITICAL, TYRE_LOW } from "./rules.js";

export type Tone = "ok" | "amber" | "rose";
export type Viewer = "fleet" | "engineer";
export interface PartLine { text: string; tone: Tone }
export interface Repair { reference: string; title: string; status: string; when: string | null; place: string | null }
export interface Part { id: string; label: string; headline: string; tone: Tone; lines: PartLine[]; repairs: Repair[]; panels?: { panel: string; text: string; tone: Tone }[]; clipId?: string | null }
export interface VanParts { vanId: string; registration: string; electric: boolean; size: "small" | "medium" | "long" | "large"; parts: Part[] }

const TYRES = [["fl", "Front left tyre", "front left"], ["fr", "Front right tyre", "front right"], ["rl", "Rear left tyre", "rear left"], ["rr", "Rear right tyre", "rear right"]] as const;
const PANEL: Record<string, string> = { front: "Front", rear: "Rear", nearside: "Nearside", offside: "Offside", roof: "Roof" };
const RANK: Record<Tone, number> = { ok: 0, amber: 1, rose: 2 };
const worst = (a: Tone, b: Tone): Tone => (RANK[b] > RANK[a] ? b : a);
const miles = (n: number) => `${Math.round(n).toLocaleString("en-GB")} miles`;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });
const dayYear = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/London" });
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Our size classes, from the model name and gross weight (made-up models). */
export function sizeOf(model: string, grossKg: number): VanParts["size"] {
  if (grossKg >= 3500 && /L3H2|3\.5t/.test(model)) return "large";
  if (/\bL3\b/.test(model)) return "long";
  if (/\bL1\b|\b50\b/.test(model)) return "small";
  return "medium";
}

/** Which tyre a description means: our own labels, or the trade's nearside (left) and offside (right). */
export function tyreIn(text: string): string | null {
  const t = text.toLowerCase();
  const end = /\bfront\b/.test(t) ? "f" : /\brear\b/.test(t) ? "r" : null;
  const side = /\b(left|nearside)\b/.test(t) ? "l" : /\b(right|offside)\b/.test(t) ? "r" : null;
  return end && side ? end + side : null;
}

/** Which panel a defect's words mean. Records hold six areas, never an exact spot. */
export function panelIn(category: string, text: string): string {
  const t = text.toLowerCase();
  if (category === "windscreen" || category === "wipers") return "front";
  for (const p of ["nearside", "offside", "rear", "roof", "front"]) if (new RegExp(`\\b${p}\\b`).test(t)) return p;
  return "front";
}

export async function vanParts(db: pg.Pool, vanId: string, viewer: Viewer): Promise<VanParts> {
  const d = await vanDetail(db, vanId);
  const fleet = viewer === "fleet";
  const [insp, misuse, extra] = await Promise.all([
    fleet ? vanInspections(db, vanId) : null,
    fleet ? vanMisuse(db, vanId) : null,
    db.query(
      `SELECT (SELECT count(*)::int FROM fm.tools WHERE van_id = $1 AND status = 'on_van') AS tools,
              (SELECT max(counted_at) FROM fm.stock_counts WHERE van_id = $1) AS counted_at,
              (SELECT occurred_at FROM fm.van_events WHERE van_id = $1 AND event_type = 'paired' ORDER BY occurred_at DESC LIMIT 1) AS paired_at,
              (SELECT jsonb_agg(jsonb_build_object('type', x.event_type, 'at', x.occurred_at) ORDER BY x.occurred_at DESC)
                 FROM (SELECT event_type, occurred_at FROM fm.van_events WHERE van_id = $1 AND event_type IN ('door_opened','alarm') AND occurred_at > now() - interval '30 days' ORDER BY occurred_at DESC LIMIT 4) x) AS doors`, [vanId]),
  ]);
  const x = extra.rows[0];
  if (!x) throw new JourneyError("Van not found", 404);

  const parts = new Map<string, Part>();
  const add = (id: string, label: string): Part => {
    const p: Part = { id, label, headline: "", tone: "ok", lines: [], repairs: [] };
    parts.set(id, p);
    return p;
  };
  const note = (p: Part, text: string, tone: Tone = "ok") => {
    p.lines.push({ text, tone });
    p.tone = worst(p.tone, tone);
  };

  // ------------------------------------------------------------ tyres
  const latest = insp?.inspections[0] ?? null;
  for (const [key, label] of TYRES) {
    const p = add(`tyre_${key}`, label);
    if (!fleet || !insp) continue;
    const r = d.readings.find((y) => y.metric === `tyre_${key}_psi`);
    if (r && r.spec !== null) {
      const tone: Tone = r.value < r.spec * TYRE_CRITICAL ? "rose" : r.value < r.spec * TYRE_LOW ? "amber" : "ok";
      p.headline = `${Math.round(r.value)} psi`;
      note(p, `${Math.round(r.value)} psi of ${r.spec}, ${when(r.at)}`, tone);
    }
    if (latest) {
      const mm = latest.tread[key];
      note(p, `Tread ${mm.toFixed(1)} mm at inspection, ${day(latest.at)}`, mm < insp.limits.treadLegal ? "rose" : mm < insp.limits.treadAction ? "amber" : "ok");
      p.headline = [p.headline, `${mm.toFixed(1)} mm`].filter(Boolean).join(" · ");
    }
  }

  // ------------------------------------------------------------ battery or fuel
  const electric = d.van.powertrain === "electric";
  const energy = add("energy", electric ? "Battery" : "Fuel");
  const level = fleet ? d.readings.find((r) => r.metric === (electric ? "battery_pct" : "fuel_pct")) : undefined;
  if (level) {
    energy.headline = `${Math.round(level.value)}%`;
    note(energy, `${Math.round(level.value)}% at ${when(level.at)}`, level.value < 15 ? "amber" : "ok");
    if (electric && d.van.rangeMiles) note(energy, `About ${miles((d.van.rangeMiles * level.value) / 100)} left of ${d.van.rangeMiles}`);
  } else if (electric && d.van.rangeMiles) {
    energy.headline = `${d.van.rangeMiles} mile range`;
  }

  // ------------------------------------------------------------ dashboard: mileage and due dates
  const dash = add("dashboard", "Dashboard");
  dash.headline = d.van.odometer === null ? "No mileage yet" : miles(d.van.odometer);
  for (const u of d.due) {
    const over = u.daysLeft < 0 || (u.milesLeft !== null && u.milesLeft <= 0);
    note(dash, `${u.label} due ${dayYear(u.dueOn)}${u.milesLeft !== null ? ` or in ${miles(Math.max(0, u.milesLeft))}` : ""}${over ? ": overdue" : ""}`, over ? "rose" : u.daysLeft <= 30 ? "amber" : "ok");
  }

  // ------------------------------------------------------------ cab
  const cab = add("cab", "Cab");
  cab.headline = d.van.driver ?? "No driver (spare)";
  if (x.paired_at) note(cab, `Phone paired ${when((x.paired_at as Date).toISOString())}`);
  if (d.van.usePolicy) note(cab, d.van.usePolicy === "business_commute" ? "Business use and commuting only" : `Private use allowed${d.van.privateMilesPerYear ? `, ${miles(d.van.privateMilesPerYear)} a year` : ""}`);
  const pm = misuse?.privateMiles;
  if (pm) {
    const over = pm.allowance !== null && pm.projected > pm.allowance;
    note(cab, `${miles(pm.miles)} private this tax year${pm.allowance !== null ? ` of ${miles(pm.allowance)}` : ""}${over ? `, on course for ${miles(pm.projected)}` : ""}`, over ? "amber" : "ok");
  }

  // ------------------------------------------------------------ load area and rear doors
  const load = add("load", "Load area");
  const doors = add("doors", "Rear doors");
  if (fleet) {
    load.headline = `${x.tools as number} tagged tool${x.tools === 1 ? "" : "s"}`;
    const counted = x.counted_at as Date | null;
    const days = counted ? Math.floor((Date.now() - counted.getTime()) / 86_400_000) : null;
    note(load, counted ? `Parts and tools counted ${when(counted.toISOString())}` : "No parts count yet", days !== null && days > 9 ? "amber" : "ok");
    const list = (x.doors as { type: string; at: string }[] | null) ?? [];
    const since = list.filter((e) => !counted || new Date(e.at) > counted);
    doors.headline = since.length ? `${since.some((e) => e.type === "alarm") ? "Alarm" : "Opened"} ${day(since[0]!.at)}` : "Nothing to check";
    for (const e of list) note(doors, `${e.type === "alarm" ? "Alarm" : "Opened out of hours"}, ${when(e.at)}`, since.includes(e) ? "rose" : "ok");
    const clip = misuse?.clips.find((c) => (c as { hasMedia?: boolean }).hasMedia);
    doors.clipId = since.length && clip ? (clip as { id: string }).id : null;
  }

  // ------------------------------------------------------------ body: damage by panel, never an exact spot
  const body = add("body", "Body panels");
  body.panels = [];
  const damage = (panel: string, text: string, tone: Tone) => {
    if (panel === "load_area") note(load, text, tone);
    else body.panels!.push({ panel, text, tone });
  };
  if (latest) for (const z of latest.damage) damage(z.panel, `${sentence(z.kind)}, ${z.size_mm} mm${z.where ? `, ${z.where}` : ""} (inspection ${day(latest.at)})`, "amber");
  const hand = (insp?.handovers[0] ?? null) as { at: string; damage: { panel: string; note?: string }[] } | null;
  // Handover damage the latest inspection also found on that panel is the same damage.
  if (hand) for (const z of hand.damage) if (!latest?.damage.some((l) => l.panel === z.panel)) damage(z.panel, `${z.note || "Damage"} (handover ${day(hand.at)})`, "amber");

  // ------------------------------------------------------------ open defects and repairs, on the part they concern
  const place = (category: string, text: string): string[] => {
    if (category === "tyres") { const t = tyreIn(text); return t ? [`tyre_${t}`] : TYRES.map(([k]) => `tyre_${k}`); }
    if (category === "racking") return ["load"];
    if (["bodywork", "mirrors", "windscreen", "wipers", "lights", "glass"].includes(category)) return ["body"];
    if (category === "battery" || category === "charging") return ["energy"];
    return ["dashboard"];
  };
  for (const z of d.openDefects as { category: string; description: string; severity: string; categoryLabel: string }[]) {
    const tone: Tone = z.severity === "safety" ? "rose" : "amber";
    for (const id of place(z.category, z.description)) {
      if (id === "body") damage(panelIn(z.category, z.description), `${z.description} (reported)`, tone);
      else note(parts.get(id)!, `${DEFECT_CATEGORIES[z.category]?.label ?? z.categoryLabel}: ${z.description}`, tone);
    }
  }
  for (const w of d.workOrders.filter((o) => o.status === "proposed" || o.status === "booked")) {
    const text = `${w.title} ${w.items.map((i) => `${i.label} ${i.detail ?? ""}`).join(" ")}`;
    const category = w.items.map((i) => ruleOf(i.code)?.category).find(Boolean) ?? "other";
    // One repair can name several tyres.
    const named = category === "tyres" ? TYRES.filter(([, , l]) => text.toLowerCase().includes(l)).map(([k]) => `tyre_${k}`) : [];
    const slot = w.slotStart ? new Date(w.slotStart as unknown as string).toISOString() : null;
    for (const id of named.length ? named : place(category, text)) {
      const p = parts.get(id)!;
      p.repairs.push({ reference: w.reference, title: w.title, status: w.status, when: slot ? when(slot) : null, place: w.placeLabel ?? null });
      p.tone = worst(p.tone, w.urgency === "safety" ? "rose" : w.urgency === "urgent" ? "amber" : p.tone);
    }
  }
  for (const z of body.panels) body.tone = worst(body.tone, z.tone);
  body.lines = body.panels.map((z) => ({ text: `${PANEL[z.panel] ?? z.panel}: ${z.text}`, tone: z.tone }));
  // The engineer's view has reported defects only, so it must not claim there is no damage.
  const clear = fleet ? "No damage recorded" : "Nothing reported";
  if (!body.panels.length) note(body, clear);
  body.headline = body.panels.length ? `${body.panels.length} mark${body.panels.length === 1 ? "" : "s"}` : clear;
  for (const p of parts.values()) {
    if (!p.headline) p.headline = p.repairs.length ? "Repair under way" : p.tone === "ok" ? "Nothing reported" : "Needs attention";
    if (!fleet && p.repairs.length) p.headline = p.repairs.some((r) => r.status === "booked") ? "Repair booked" : "Repair being arranged";
  }
  return { vanId, registration: d.van.registration as string, electric, size: sizeOf(String(d.van.model), Number(d.van.grossWeightKg)), parts: [...parts.values()] };
}
