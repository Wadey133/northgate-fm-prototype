// Shared types and labels for AI damage detection (Prompt 21a): the phone's photo check and handover, and the
// Fleet screens' damage register.

export const PANEL_LABEL: Record<string, string> = { front: "Front", rear: "Rear", nearside: "Nearside", offside: "Offside", roof: "Roof", load_area: "Load area" };
export const VIEW_LABEL: Record<string, string> = { front: "Front", rear: "Rear", nearside: "Nearside (left)", offside: "Offside (right)", load_area: "Load area", dashboard: "Dashboard",
  roof: "Roof", front_nearside: "Front, nearside corner", front_offside: "Front, offside corner", rear_nearside: "Rear, nearside corner", rear_offside: "Rear, offside corner" };
export const KIND_LABEL: Record<string, string> = { scrape: "Scrape", dent: "Dent", crack: "Crack", chip: "Chip", broken_light: "Broken light", other: "Other damage", damage: "Damage" };
export const PANELS = Object.keys(PANEL_LABEL);
export const KINDS = ["scrape", "dent", "crack", "chip", "broken_light", "other"];
/** Findings below this confidence are shown greyed out: still listed, so the engineer decides on every one. */
export const LOW_CONFIDENCE = 0.5;

export interface AiFinding { id: string; view: string; panel: string; kind: string; sizeMm: number | null; location: string; confidence: number; isNew: boolean; reason: string; beforePhotoId: string | null; beforeAt: string | null }
export interface Analysis { available: boolean; analysisId: string | null; analyser: "claude" | "stand_in" | null; model: string | null; note: string | null; findings: AiFinding[] }
export interface Decision { id: string; decision: "agreed" | "changed" | "rejected"; panel?: string; kind?: string; sizeMm?: number | null; location?: string; isNew?: boolean }
export interface Added { view: string; panel: string; kind: string; sizeMm?: number | null; location?: string; isNew?: boolean }

export interface SavedFinding {
  id: string; view: string; panel: string; kind: string; sizeMm: number | null; location: string; isNew: boolean; source: "ai" | "person" | "provider"; decision: string;
  confidence: number | null; aiSuggestion: Record<string, unknown> | null; photoId: string; beforePhotoId: string | null; beforeAt: string | null;
}
export interface PhotoCheck {
  id: string; vanId: string; registration: string; at: string; who: string; odometer: number; analyser: "claude" | "stand_in" | "by_hand"; model: string | null; analyserNote: string | null;
  photos: { id: string; view: string; sha256: string }[]; findings: SavedFinding[];
}
export interface RegisterMark { panel: string; kind: string; note: string; firstSeen: string; photoId: string | null; who: string; source: "photo_check" | "handover" | "inspection" | "gate"; foundBy: "ai" | "person" | "lane" | "provider"; decision: string }
export interface VanDamage { register: RegisterMark[]; checks: PhotoCheck[]; handoverFindings: SavedFinding[] }
export interface RecentDamage extends SavedFinding { vanId: string; registration: string; depot: string; who: string; at: string }

export const DECISION_LABEL: Record<string, string> = { agreed: "AI found it, engineer agreed", changed: "AI found it, engineer corrected it", rejected: "AI suggested it, engineer said not damage", added: "Marked by the engineer" };
export const markText = (f: { kind: string; panel: string; location?: string; note?: string; sizeMm?: number | null }) =>
  `${KIND_LABEL[f.kind] ?? f.kind} on the ${(PANEL_LABEL[f.panel] ?? f.panel).toLowerCase()}${f.location || f.note ? `, ${f.location || f.note}` : ""}${f.sizeMm ? ` (about ${f.sizeMm} mm)` : ""}`;
