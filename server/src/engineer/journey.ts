// The engineer job flow as a pure state machine. The server uses it to refuse out-of-order events;
// the phone uses the same progress shape to light the current step.

export const STEPS = ["prepare", "travel", "arrive", "checklist", "work", "signoff", "leave"] as const;
export type Step = (typeof STEPS)[number];

export const JOURNEY_EVENT_TYPES = [
  "checklist_done", "part_collected", "travel_start", "arrived", "work_start", "reading_recorded", "part_used",
  "photo_added", "note_added", "work_end", "signed_off", "departed",
] as const;
export type JourneyEventType = (typeof JOURNEY_EVENT_TYPES)[number];

export type ChecklistPhase = "pre_journey" | "pre_task" | "post_task";

export interface EventLike {
  event_type: string;
  payload: Record<string, unknown>;
}

export interface Progress {
  done: Record<Step, boolean>;
  current: Step | "complete";
  checklists: Record<ChecklistPhase, boolean>;
  workStarted: boolean;
  photos: { before: boolean; after: boolean };
}

export function progress(events: EventLike[]): Progress {
  const has = (type: string) => events.some((e) => e.event_type === type);
  const checklist = (phase: ChecklistPhase) => events.some((e) => e.event_type === "checklist_done" && e.payload.phase === phase);
  const photo = (kind: string) => events.some((e) => e.event_type === "photo_added" && e.payload.kind === kind);
  const done: Record<Step, boolean> = {
    prepare: checklist("pre_journey"),
    travel: has("travel_start"),
    arrive: has("arrived"),
    checklist: checklist("pre_task"),
    work: has("work_end"),
    signoff: has("signed_off"),
    leave: has("departed"),
  };
  const current = STEPS.find((s) => !done[s]) ?? "complete";
  return {
    done,
    current,
    checklists: { pre_journey: done.prepare, pre_task: done.checklist, post_task: checklist("post_task") },
    workStarted: has("work_start"),
    photos: { before: photo("before"), after: photo("after") },
  };
}

/** Returns why an event is not allowed now, or null if it is. */
export function checkAllowed(events: EventLike[], type: JourneyEventType, phase?: ChecklistPhase): string | null {
  const p = progress(events);
  if (p.done.leave) return "This job is complete. Corrections are recorded as new events by the office.";
  switch (type) {
    case "checklist_done":
      if (phase === "pre_journey") return p.done.prepare ? "Pre-journey check already done" : p.done.travel ? "Travel has already started" : null;
      if (phase === "pre_task") return !p.done.arrive ? "Confirm arrival before the safety checklist" : p.done.checklist ? "Safety checklist already done" : null;
      if (phase === "post_task") return !p.done.work ? "Finish work before the post-task check" : p.checklists.post_task ? "Post-task check already done" : null;
      return "Unknown checklist phase";
    case "part_collected":
      return p.done.work ? "Work has finished" : null;
    case "travel_start":
      return !p.done.prepare ? "Complete the pre-journey check first" : p.done.travel ? "Travel already started" : null;
    case "arrived":
      return !p.done.travel ? "Start travel first" : p.done.arrive ? "Arrival already confirmed" : null;
    case "work_start":
      return !p.done.checklist ? "Complete the safety checklist first" : p.workStarted ? "Work already started" : null;
    case "reading_recorded":
    case "part_used":
    case "photo_added":
    case "note_added":
      return !p.workStarted ? "Start work first" : p.done.work ? "Work has finished" : null;
    case "work_end":
      if (!p.workStarted) return "Start work first";
      if (p.done.work) return "Work already finished";
      if (!p.photos.before || !p.photos.after) return "Add a before and an after photo first";
      return null;
    case "signed_off":
      return !p.checklists.post_task ? "Complete the post-task check first" : p.done.signoff ? "Already signed off" : null;
    case "departed":
      return !p.done.signoff ? "Get the customer's sign-off first" : null;
  }
}

/** Job status follows the events; it is never set directly by the phone. */
export const STATUS_AFTER: Partial<Record<JourneyEventType, string>> = {
  travel_start: "travelling",
  arrived: "on_site",
  work_start: "in_progress",
  departed: "completed",
};

export const REQUIRED_CERTS: Record<string, { type: string; label: string }[]> = {
  boiler: [{ type: "gas_safe", label: "Gas Safe registration" }],
  water_heater: [{ type: "legionella_control", label: "Legionella control" }],
  chiller: [{ type: "f_gas_cat1", label: "F-Gas Category 1" }],
  ahu: [],
  pump: [],
  heat_exchanger: [],
  pressurisation_unit: [],
};
export const ALWAYS_REQUIRED = [{ type: "asbestos_awareness", label: "Asbestos awareness" }];

export const TOOLS: Record<string, string[]> = {
  boiler: ["Flue gas analyser (in calibration)", "Digital manometer", "Gas leak detector", "Multimeter", "System fill hose and key"],
  water_heater: ["Calibrated thermometer probe", "FFP3 mask", "Drain hose", "Multimeter"],
  chiller: ["F-Gas leak detector", "Refrigerant gauges", "Recovery machine and cylinder", "Multimeter"],
  pump: ["Vibration meter", "Bearing puller", "Torque wrench", "Lock-off kit"],
  ahu: ["Manometer (filter pressure drop)", "Belt tension gauge", "Lock-off kit", "Podium step"],
  heat_exchanger: ["Surface thermometer", "Torque wrench", "Lock-off kit"],
  pressurisation_unit: ["Tyre-type pressure gauge", "Digital manometer", "Lock-off kit"],
};

export const METRIC_UNITS: Record<string, { label: string; unit: string }> = {
  flow_temp_c: { label: "Flow temperature", unit: "°C" },
  return_temp_c: { label: "Return temperature", unit: "°C" },
  system_pressure_bar: { label: "System pressure", unit: "bar" },
  chw_flow_temp_c: { label: "Chilled water flow", unit: "°C" },
  vibration_mm_s: { label: "Vibration", unit: "mm/s" },
  supply_air_temp_c: { label: "Supply air", unit: "°C" },
  filter_dp_pa: { label: "Filter pressure drop", unit: "Pa" },
  stored_temp_c: { label: "Stored temperature", unit: "°C" },
  zone_temp_c: { label: "Room temperature", unit: "°C" },
  outlet_temp_c: { label: "Outlet temperature", unit: "°C" },
};

export const READING_METRICS: Record<string, string[]> = {
  boiler: ["flow_temp_c", "return_temp_c", "system_pressure_bar"],
  water_heater: ["stored_temp_c", "return_temp_c"],
  chiller: ["chw_flow_temp_c"],
  pump: ["vibration_mm_s"],
  ahu: ["filter_dp_pa", "supply_air_temp_c"],
  heat_exchanger: ["flow_temp_c", "return_temp_c"],
  pressurisation_unit: ["system_pressure_bar"],
};
