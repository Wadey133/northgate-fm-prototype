// Shapes returned by /api/fleet (server/src/fleet/service.ts).

export interface VanRef { id: string; registration: string; model: string | null; depot: string; driver: string | null; powertrain: string | null }
export interface DueItem extends VanRef { kind: string; label: string; dueOn: string; daysLeft: number; dueMiles: number | null; milesLeft: number | null; status: string }
export interface Defect extends VanRef { eventId: string; at: string; category: string; categoryLabel: string; severity: "safety" | "minor"; description: string; reportedBy: string; photoId: string | null }
export interface Batch {
  id: string; code: string; funding: "purchase" | "lease"; lessor: string | null; startsOn: string; endsOn: string | null; vans: number;
  milesToDate: number; allowanceMiles: number | null; allowanceToDate: number | null; forecastMiles: number | null;
  forecastExcessMiles: number; forecastExcessCost: number; rate: number | null; elapsedPct: number | null; status: "owned" | "over" | "close" | "under";
}
export interface Swap { high: VanRef & { annualMiles: number; batch: string }; low: VanRef & { annualMiles: number; batch: string }; saving: number; milesMoved: number }
export interface VanEventSummary { id: string; seq: number; type: string; at: string; vanId: string; registration: string; who: string; payload: Record<string, unknown> }

export interface FleetHomeData {
  me: { id: string; name: string };
  workOrders: WorkOrder[];
  settings: { trackingHours: { start: string; end: string }; privateMilesPerYear: number; dueSoonDays: number };
  totals: { vans: number; inUse: number; spare: number; offRoad: number; electric: number; models: number; batches: number };
  offRoad: (VanRef & { reason: string; since: string | null })[];
  overdue: DueItem[];
  dueSoon: DueItem[];
  defects: Defect[];
  batches: Batch[];
  swaps: Swap[];
  recent: VanEventSummary[];
}

export interface VanEvent { id: string; seq: number; type: string; at: string; odometer: number | null; hasLocation: boolean; device: string; who: string; engineer: string | null; payload: Record<string, unknown>; hash: string; prevHash: string; photoId: string | null }
export interface VanDetailData {
  van: {
    id: string; registration: string; vin: string; depot: string; status: string; statusReason: string | null; firstRegistered: string;
    make: string; model: string; powertrain: string; rangeMiles: number | null; batteryKwh: number | null; payloadKg: number; grossWeightKg: number;
    serviceIntervalMiles: number; serviceIntervalMonths: number; batch: { id: string; code: string; funding: string; lessor: string | null };
    driver: string | null; usePolicy: string | null; privateMilesPerYear: number | null; assignedSince: string | null;
    odometer: number | null; odometerAt: string | null; annualMiles: number | null;
  };
  due: { kind: string; label: string; dueOn: string; daysLeft: number; dueMiles: number | null; milesLeft: number | null }[];
  openDefects: { eventId: string; at: string; category: string; categoryLabel: string; severity: string; description: string }[];
  assignments: { driver: string; startsOn: string; endsOn: string | null; usePolicy: string; privateMilesPerYear: number | null }[];
  events: VanEvent[];
  readings: Reading[];
  workOrders: WorkOrder[];
}

export interface MyVanData {
  status: { value: string; reason: string | null };
  workOrders: WorkOrder[];
  van: { id: string; registration: string; model: string; powertrain: string; rangeMiles: number | null; depot: string; odometer: number | null };
  home: { lat: number; lng: number };
  paired: { id: string; seq: number; at: string; odometer: number | null; hasLocation: boolean } | null;
  due: { kind: string; label: string; dueOn: string; daysLeft: number; milesLeft: number | null }[];
  openDefects: { eventId: string; at: string; category: string; categoryLabel: string; severity: string; description: string }[];
  categories: { key: string; label: string; severity: "safety" | "minor" }[];
  privacy: { trackingHours: { start: string; end: string }; insideNow: boolean; usePolicy: string | null; privateMilesPerYear: number | null };
}

export interface MyRecordData {
  trackingHours: { start: string; end: string };
  usePolicy: string | null;
  privateMilesPerYear: number | null;
  events: { id: string; seq: number; type: string; at: string; odometer: number | null; hasLocation: boolean; accuracy: number | null; device: string; registration: string; payload: Record<string, unknown> }[];
}

export const VAN_EVENT_LABEL: Record<string, string> = {
  assigned: "Assigned to a driver", unassigned: "Unassigned", paired: "Phone paired with the van tablet", odometer: "Mileage reading",
  walkround_ok: "Walk-round check: no defects", defect_reported: "Defect reported", defect_cleared: "Defect fixed",
  service_completed: "Service completed", mot_passed: "MOT passed", status_changed: "Status changed", correction: "Correction",
  fault_detected: "Fault reported by the van's tablet", fault_cleared: "Fault cleared", work_order_raised: "Work order raised",
  work_order_booked: "Repair booked", work_completed: "Repair completed", jobs_reassigned: "Jobs moved to other engineers",
  door_opened: "Load-area door opened out of hours", alarm: "Van alarm went off", stock_count: "Van check: parts and tools counted",
  handover: "Handed over: photos taken", inspection: "Drive-through inspection", photo_check: "Photo check", gate_pass: "Through the camera gate",
};

/** F3a: whether a van check is due on the engineer's phone, and why. */
export interface VanCheckStatus {
  due: boolean; reason: "weekly" | "after_alarm" | null; lastCountAt: string | null; daysSince: number | null;
  doors: { id: string; type: string; at: string; clipId: string | null }[];
}

export interface BookingOption {
  option: "on_site" | "home_overnight" | "at_van" | "garage"; label: string; supplierId: string; supplierName: string; slotStart: string; slotEnd: string;
  placeLabel: string; jobReference: string | null; estCost: number; lostHours: number; lostCost: number; total: number; feasible: boolean; suggested: boolean; why: string;
}
export interface WorkOrder {
  id: string; reference: string; status: "proposed" | "booked" | "done" | "cancelled"; urgency: "safety" | "urgent" | "routine"; title: string;
  items: { code: string; label: string; detail?: string }[]; options: BookingOption[]; dueBy: string; chosenOption: string | null;
  slotStart: string | null; slotEnd: string | null; placeLabel: string | null; estCost: number | null; lostHours: number | null; actualCost: number | null; currency: string;
  createdAt: string; vanId: string; registration: string; depot: string | null; vanStatus: string | null; supplier: string | null; jobReference: string | null; driver: string | null;
  completedAt: string | null;
}
export interface Reading { metric: string; value: number; at: string; spec: number | null; label: string | null }

export const URGENCY: Record<string, { label: string; tone: "rose" | "amber" | "neutral" }> = {
  safety: { label: "Safety: off the road", tone: "rose" }, urgent: { label: "Within 48 hours", tone: "amber" }, routine: { label: "Routine", tone: "neutral" },
};
/** "Fri 27 Nov, 14:30" in London time. */
export const slotText = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }) : "–");

export const POLICY_LABEL: Record<string, string> = {
  business_commute: "Business and commuting only",
  private_allowed: "Private use allowed",
};
/** The policy in words, with the yearly private allowance when there is one. */
export const policyText = (policy: string | null, milesPerYear: number | null) =>
  !policy ? "None set" : policy === "private_allowed" && milesPerYear ? `Private use allowed, up to ${new Intl.NumberFormat("en-GB").format(milesPerYear)} miles a year` : POLICY_LABEL[policy] ?? policy;

export const miles = (n: number | null | undefined) => (n === null || n === undefined ? "–" : `${new Intl.NumberFormat("en-GB").format(n)} mi`);
export const big = (n: number) => new Intl.NumberFormat("en-GB", { notation: n >= 100_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(n);
export const dayLabel = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
export const whenDue = (daysLeft: number) => (daysLeft < 0 ? `${-daysLeft} day${daysLeft === -1 ? "" : "s"} overdue` : daysLeft === 0 ? "due today" : `in ${daysLeft} day${daysLeft === 1 ? "" : "s"}`);

/** A number plate: white on the front of a UK van. */
export function plateClass(size: "sm" | "lg" = "sm") {
  return `inline-flex items-center rounded-md border border-[#0B1720]/25 bg-[#F4F7F8] font-mono font-bold tracking-wider text-[#0B1720] ${size === "lg" ? "px-3 py-1 text-xl" : "px-1.5 py-0.5 text-[12px]"}`;
}
