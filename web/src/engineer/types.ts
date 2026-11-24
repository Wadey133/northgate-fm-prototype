export const STEPS = ["prepare", "travel", "arrive", "checklist", "work", "signoff", "leave"] as const;
export type Step = (typeof STEPS)[number];
export const STEP_LABELS: Record<Step, string> = {
  prepare: "Prepare", travel: "Travel", arrive: "Arrive", checklist: "Checklist", work: "Work", signoff: "Sign off", leave: "Leave",
};

export interface TodayJob {
  id: string;
  reference: string;
  title: string;
  description: string;
  priority: string;
  jobType: string;
  status: string;
  windowStart: string;
  windowEnd: string;
  site: string;
  town: string;
  asset: { tag: string; name: string; type: string };
  legDistanceKm: number;
  etaMinutes: number;
  currentStep: Step | "complete";
}

export interface Today {
  engineer: { name: string; van: string };
  date: string;
  jobs: TodayJob[];
  nextJobId: string | null;
}

export interface ChecklistTemplate {
  id: string;
  code: string;
  name: string;
  phase: "pre_journey" | "pre_task" | "post_task";
  items: { key: string; label: string; required: boolean }[];
}

export interface JobEvent {
  id: string;
  seq: number;
  type: string;
  occurredAt: string;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  deviceId: string;
  payload: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

export interface Progress {
  done: Record<Step, boolean>;
  current: Step | "complete";
  checklists: Record<"pre_journey" | "pre_task" | "post_task", boolean>;
  workStarted: boolean;
  photos: { before: boolean; after: boolean };
}

export interface JobDetail {
  job: { id: string; reference: string; title: string; description: string; priority: string; jobType: string; status: string; windowStart: string; windowEnd: string; reportedAt: string };
  site: { id: string; name: string; customer: string; uprn: string; address: string };
  accessPoint: { id: string; label: string; lat: number; lng: number; threeWords: string; instructions: string; photoUrl: string };
  asset: {
    tag: string; name: string; type: string; make: string; model: string; serial: string; installDate: string; grade: string; location: string; qr: string;
    latest: { metric: string; value: number; at: string; label?: string; unit?: string }[];
    readingMetrics: { metric: string; label?: string; unit?: string }[];
  };
  serviceHistory: { reference: string; title: string; jobType: string; hours: number | null; date: string; engineer: string }[];
  library: { code: string; title: string; summary: string; steps: string[]; safety_notes: string[]; revision: string }[];
  parts: { code: string; description: string; needed: number; onVan: number; ok: boolean }[];
  vanStock: { code: string; description: string; quantity: number }[];
  tools: string[];
  certifications: { type: string; label: string; reference: string | null; expiresOn: string | null; daysLeft: number | null; valid: boolean }[];
  checklists: { pre_journey: ChecklistTemplate; pre_task: ChecklistTemplate; post_task: ChecklistTemplate };
  travel: { origin: { lat: number; lng: number; label: string }; distanceKm: number; etaMinutes: number };
  engineer: { name: string; van: string };
  events: JobEvent[];
  progress: Progress;
  timeOnSite: { arrived_at: string | null; work_start_at: string | null; work_end_at: string | null; departed_at: string | null; work_hours: string | null } | null;
}

export const time = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }) : "–";

export const ASSET_LABEL: Record<string, string> = {
  boiler: "Boiler", chiller: "Chiller", pump: "Pump", ahu: "Air handling unit", water_heater: "Water heater",
  heat_exchanger: "Heat exchanger", pressurisation_unit: "Pressurisation unit",
};
