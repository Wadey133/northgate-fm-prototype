export const gbp = (n: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(n);
export const gbp0 = (n: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(n);
export const dateShort = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" }) : "–";
export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }) : "–";
export const clock = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }) : "–";
export function ago(iso: string, now = Date.now()): string {
  const m = Math.round((now - new Date(iso).getTime()) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}
export const EVENT_LABEL: Record<string, string> = {
  checklist_done: "completed a checklist", part_collected: "collected a part", travel_start: "is on the way", arrived: "arrived",
  work_start: "started work", reading_recorded: "recorded a reading", part_used: "used a part", photo_added: "added a photo",
  note_added: "added a note", work_end: "finished work", signed_off: "got sign-off", departed: "left site", correction: "recorded a correction",
};
export const STATUS_LABEL: Record<string, string> = {
  draft: "Draft", pending_second_approval: "Awaiting second approval", approved: "Approved", sent: "Sent",
};
