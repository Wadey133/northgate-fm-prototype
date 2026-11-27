// Fleet F2 reference data shared by the seed and the servicing code: the fault rules (urgency, who fixes it, expected
// time and parts), tyre pressure specs and limits, and how walk-round defect categories map to rules.

export type Urgency = "safety" | "urgent" | "routine";
export type SupplierKind = "mobile_tyre" | "mobile_mechanic" | "garage";

export interface FaultRule {
  code: string; label: string; category: string; urgency: Urgency; supplierKind: SupplierKind;
  estMinutes: number; estPartsGbp: number; action: string;
}

export const FAULT_RULES: FaultRule[] = [
  { code: "tyre_pressure_low", label: "Tyre pressure low", category: "tyres", urgency: "urgent", supplierKind: "mobile_tyre", estMinutes: 40, estPartsGbp: 25, action: "Find and repair the slow puncture, or replace the tyre, within 48 hours. Safe to drive meanwhile at normal speeds." },
  { code: "tyre_pressure_critical", label: "Tyre well under pressure", category: "tyres", urgency: "safety", supplierKind: "mobile_tyre", estMinutes: 50, estPartsGbp: 115, action: "Do not drive. Replace the tyre where the van is." },
  { code: "tyre_worn", label: "Tyre worn close to the legal limit", category: "tyres", urgency: "urgent", supplierKind: "mobile_tyre", estMinutes: 40, estPartsGbp: 115, action: "Replace the tyre within 48 hours." },
  { code: "brake_warning", label: "Brake warning light", category: "brakes", urgency: "safety", supplierKind: "garage", estMinutes: 120, estPartsGbp: 180, action: "Do not drive. Recover the van to a garage for brake inspection." },
  { code: "lamp_out", label: "Headlight or brake light out", category: "lights", urgency: "urgent", supplierKind: "mobile_mechanic", estMinutes: 20, estPartsGbp: 15, action: "Replace the bulb or unit within 48 hours; avoid driving after dark meanwhile." },
  { code: "engine_warning", label: "Engine management light", category: "engine", urgency: "urgent", supplierKind: "garage", estMinutes: 90, estPartsGbp: 120, action: "Diagnose and repair within 48 hours." },
  { code: "battery_12v_weak", label: "12-volt battery weak", category: "battery", urgency: "urgent", supplierKind: "mobile_mechanic", estMinutes: 30, estPartsGbp: 140, action: "Test and replace the battery within 48 hours." },
  { code: "ev_charge_fault", label: "Charging fault", category: "charging", urgency: "urgent", supplierKind: "garage", estMinutes: 120, estPartsGbp: 250, action: "Electric van specialist to diagnose the charging system." },
  { code: "windscreen_chip", label: "Windscreen chip", category: "glass", urgency: "routine", supplierKind: "mobile_mechanic", estMinutes: 40, estPartsGbp: 30, action: "Repair the chip before it spreads; join the next planned visit." },
  { code: "minor_repair", label: "Minor repair", category: "bodywork", urgency: "routine", supplierKind: "mobile_mechanic", estMinutes: 60, estPartsGbp: 60, action: "Book in with the next planned visit." },
  { code: "service_due", label: "Service", category: "service", urgency: "routine", supplierKind: "garage", estMinutes: 150, estPartsGbp: 160, action: "Scheduled service at the interval in months or miles." },
  { code: "mot_due", label: "MOT", category: "mot", urgency: "routine", supplierKind: "garage", estMinutes: 60, estPartsGbp: 0, action: "Annual MOT test." },
];

export const ruleOf = (code: string) => FAULT_RULES.find((r) => r.code === code);

/** Recommended tyre pressures (psi) for a loaded van: front and rear. */
export const TYRE_SPEC: Record<string, number> = { tyre_fl_psi: 55, tyre_fr_psi: 55, tyre_rl_psi: 60, tyre_rr_psi: 60 };
export const TYRE_LABEL: Record<string, string> = { tyre_fl_psi: "front left", tyre_fr_psi: "front right", tyre_rl_psi: "rear left", tyre_rr_psi: "rear right" };
/** Below this share of the spec a tyre is low (urgent); below the second, critical (safety). */
export const TYRE_LOW = 0.85;
export const TYRE_CRITICAL = 0.65;

/** A walk-round defect's category, as the rule that fixes it. */
export const DEFECT_RULE: Record<string, string> = {
  lights: "lamp_out", tyres: "tyre_worn", brakes: "brake_warning", warning_light: "engine_warning", windscreen: "windscreen_chip",
  wipers: "minor_repair", mirrors: "minor_repair", bodywork: "minor_repair", racking: "minor_repair", other: "minor_repair",
};

/** Irish costs: the UK figure in euro (parts and rates), as in the Irish price list. */
export const EUR_FACTOR = 1.18;

/** Hours a job needs to leave room for a mobile fitter on site (start after arrival, finish before leaving). */
export const ON_SITE_MARGIN_MINUTES = 15;
