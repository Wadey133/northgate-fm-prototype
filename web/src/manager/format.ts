/** An amount in its currency (GBP for Northgate FM Ltd, EUR for Northgate FM Ireland), to the penny or cent. */
export const money = (n: number, currency = "GBP") => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(n);
/** The same, rounded to whole pounds or euro. */
export const money0 = (n: number, currency = "GBP") => new Intl.NumberFormat("en-GB", { style: "currency", currency, maximumFractionDigits: 0 }).format(n);
export const currencySymbol = (currency = "GBP") => (currency === "EUR" ? "€" : "£");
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
  checklist_done: "completed a checklist", part_collected: "collected a part", reassigned: "had a job moved to them", travel_start: "is on the way", arrived: "arrived",
  work_start: "started work", reading_recorded: "recorded a reading", part_used: "used a part", photo_added: "added a photo",
  note_added: "added a note", work_end: "finished work", signed_off: "got sign-off", departed: "left site", correction: "recorded a correction",
};
export const STATUS_LABEL: Record<string, string> = {
  draft: "Draft", pending_second_approval: "Awaiting second approval", approved: "Approved", sent: "Sent",
};
