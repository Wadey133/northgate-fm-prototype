// When a live reading is normal, worth watching (warning) or out of range (alarm). One place, used by the
// simulator, the schematic API, "Raise job" and the health score.

export type ReadingState = "ok" | "warning" | "alarm" | "idle";
export interface Verdict { state: ReadingState; rule: string }

const london = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "numeric", month: "numeric", hourCycle: "h23" });
export function londonClock(at: Date) {
  const p = Object.fromEntries(london.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return { hour: p.hour ?? 12, month: p.month ?? 1 };
}
export const isOccupied = (at: Date) => { const h = londonClock(at).hour; return h >= 7 && h < 19; };
export const isHeatingSeason = (at: Date) => { const m = londonClock(at).month; return m >= 10 || m <= 4; };
export const isCoolingSeason = (at: Date) => { const m = londonClock(at).month; return m >= 5 && m <= 9; };

export function evaluate(metric: string, value: number, at: Date): Verdict {
  const occupied = isOccupied(at);
  switch (metric) {
    case "system_pressure_bar":
      if (value < 0.8 || value > 2.8) return { state: "alarm", rule: "System pressure outside 0.8 to 2.8 bar" };
      if (value < 1.0 || value > 2.5) return { state: "warning", rule: "System pressure outside 1.0 to 2.5 bar" };
      return { state: "ok", rule: "System pressure 1.0 to 2.5 bar" };
    case "flow_temp_c":
      if (!isHeatingSeason(at) || !occupied) return { state: value < 30 ? "idle" : "ok", rule: "Heating not called for" };
      if (value < 35) return { state: "alarm", rule: "Flow below 35 °C while the building needs heat" };
      if (value < 50) return { state: "warning", rule: "Flow below 50 °C while the building needs heat" };
      return { state: "ok", rule: "Flow 50 °C or more in the heating season" };
    case "vibration_mm_s":
      if (value > 4.5) return { state: "alarm", rule: "Vibration above 4.5 mm/s (ISO 10816 zone C)" };
      if (value > 2.8) return { state: "warning", rule: "Vibration above 2.8 mm/s (ISO 10816 zone B)" };
      return { state: "ok", rule: "Vibration 2.8 mm/s or less" };
    case "stored_temp_c":
      if (value < 60) return { state: "alarm", rule: "Stored hot water below 60 °C (legionella control, HSG274)" };
      if (value < 61) return { state: "warning", rule: "Stored hot water within 1 °C of 60 °C" };
      return { state: "ok", rule: "Stored hot water 60 °C or more" };
    case "outlet_temp_c":
      if (value < 50) return { state: "alarm", rule: "Hot outlet below 50 °C (legionella control, HSG274)" };
      if (value < 52) return { state: "warning", rule: "Hot outlet within 2 °C of 50 °C" };
      return { state: "ok", rule: "Hot outlet 50 °C or more" };
    case "filter_dp_pa":
      if (value > 250) return { state: "alarm", rule: "Filter pressure drop above 250 Pa (filters blocked)" };
      if (value > 200) return { state: "warning", rule: "Filter pressure drop above 200 Pa" };
      return { state: "ok", rule: "Filter pressure drop 200 Pa or less" };
    case "chw_flow_temp_c":
      if (!isCoolingSeason(at) || !occupied) return { state: "ok", rule: "Cooling not called for" };
      if (value > 10) return { state: "alarm", rule: "Chilled water above 10 °C while cooling" };
      if (value > 8) return { state: "warning", rule: "Chilled water above 8 °C while cooling" };
      return { state: "ok", rule: "Chilled water 8 °C or less" };
    case "supply_air_temp_c":
      if (value < 14 || value > 27) return { state: "alarm", rule: "Supply air outside 14 to 27 °C" };
      if (value < 16 || value > 24) return { state: "warning", rule: "Supply air outside 16 to 24 °C" };
      return { state: "ok", rule: "Supply air 16 to 24 °C" };
    case "zone_temp_c":
      if (!occupied) return { state: "ok", rule: "Building unoccupied (setback)" };
      if (value < 16) return { state: "alarm", rule: "Room below 16 °C while occupied" };
      if (value < 18.5) return { state: "warning", rule: "Room below 18.5 °C while occupied" };
      if (value > 26) return { state: "warning", rule: "Room above 26 °C" };
      return { state: "ok", rule: "Room 18.5 to 26 °C" };
    default:
      return { state: "ok", rule: "No rule for this reading" };
  }
}

const RANK: Record<ReadingState, number> = { idle: 0, ok: 1, warning: 2, alarm: 3 };
export const worst = (states: ReadingState[]): ReadingState => states.reduce<ReadingState>((w, s) => (RANK[s] > RANK[w] ? s : w), "ok");

/** Which readings each kind of asset reports (the simulator writes these). */
export const METRICS_BY_TYPE: Record<string, string[]> = {
  boiler: ["flow_temp_c", "system_pressure_bar"],
  pump: ["vibration_mm_s"],
  water_heater: ["stored_temp_c"],
  ahu: ["supply_air_temp_c", "filter_dp_pa"],
  chiller: ["chw_flow_temp_c"],
  heating_zone: ["zone_temp_c"],
  dhw_outlet: ["outlet_temp_c"],
};
