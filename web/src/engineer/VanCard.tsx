// The engineer's van at the top of Today: pair the phone with it at the start of the day, see anything due soon,
// and open the van screen (walk-round defects and what is recorded). Shown only while the Fleet module is on.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postEvent } from "../api";
import { useModuleOn } from "../modules";
import { getFix, getLocationMode } from "./device";
import { slotText, type MyVanData, type VanCheckStatus, type WorkOrder } from "../fleet/types";

/** What the engineer needs to know about a repair on their van, in one line. */
export function repairLine(w: WorkOrder): string {
  const who = w.items[0]?.code.startsWith("tyre") ? "A tyre fitter" : w.chosenOption === "garage" ? "The garage" : "A mechanic";
  if (w.status === "booked" && w.chosenOption === "garage") return `Booked in at ${w.placeLabel} on ${slotText(w.slotStart)}: ${w.items[0]?.label ?? w.title}`;
  if (w.status === "booked") return `${who} will meet you ${w.chosenOption === "on_site" ? `at ${w.placeLabel}` : w.chosenOption === "home_overnight" ? "at home" : "at the van"}, ${slotText(w.slotStart)}: ${w.items[0]?.label ?? w.title}`;
  return `${w.items[0]?.label ?? w.title}: the fleet team is booking a repair`;
}

export async function pairWithVan(v: MyVanData): Promise<void> {
  // Location only matters inside the tracking hours; the server drops it outside them anyway.
  const fix = v.privacy.insideNow ? await getFix(getLocationMode(), v.home) : null;
  await postEvent("/api/fleet/my-van/pair", { location: fix ? { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, method: fix.method } : null });
}

export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });

export function VanCard() {
  const on = useModuleOn("fleet");
  const [v, setV] = useState<MyVanData | null>(null);
  const [check, setCheck] = useState<VanCheckStatus | null>(null);
  const [insp, setInsp] = useState<{ due: boolean; daysSince: number | null; lane: { name: string; words: string } | null } | null>(null);
  const [handover, setHandover] = useState<{ due: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    const load = () => {
      void getJson<MyVanData>("/api/fleet/my-van").then(setV).catch(() => setV(null));
      void getJson<VanCheckStatus>("/api/fleet/my-van/check-status").then(setCheck).catch(() => setCheck(null));
      void getJson<{ due: boolean; daysSince: number | null; lane: { name: string; words: string } | null }>("/api/fleet/my-van/inspection-status").then(setInsp).catch(() => setInsp(null));
      void getJson<{ due: boolean }>("/api/fleet/my-van/handover").then(setHandover).catch(() => setHandover(null));
    };
    void load();
    // No live connection on the phone: pick up a new booking when the screen comes back into view.
    const onShow = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [on]);
  if (!on || !v) return null;

  const pair = async () => {
    setBusy(true);
    setError(null);
    try {
      await pairWithVan(v);
      setV(await getJson<MyVanData>("/api/fleet/my-van"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not pair. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const soon = v.due.filter((d) => d.daysLeft <= 30 || (d.milesLeft !== null && d.milesLeft <= 1000));

  return (
    <section className="mb-4 rounded-card border border-ink-700/60 bg-ink-900 p-4" data-testid="van-card">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Van {v.van.registration}</p>
          <p className="truncate text-xs text-mist-400">
            {v.paired ? `Paired at ${timeOf(v.paired.at)} · ${v.paired.odometer?.toLocaleString("en-GB")} miles` : `${v.van.model} · not paired yet today`}
          </p>
        </div>
        {v.paired ? (
          <span className="rounded-full bg-teal-400/10 px-3 py-1 text-xs text-teal-400" data-testid="van-paired">Paired</span>
        ) : (
          <button onClick={() => void pair()} disabled={busy} data-testid="pair-van"
            className="min-h-11 shrink-0 rounded-full border border-teal-400/50 px-4 text-sm font-medium text-teal-400 transition active:scale-[0.98] disabled:opacity-50">
            {busy ? "Pairing…" : "Pair with van"}
          </button>
        )}
      </div>
      {v.status.value === "off_road" && (
        <p className="mt-2 rounded-xl bg-rose-400/10 px-3 py-2 text-sm text-rose-400" data-testid="van-off-road">Don't drive this van: {v.status.reason}. Your jobs have been moved; the fleet team will be in touch.</p>
      )}
      {v.workOrders.filter((w) => w.status === "booked").map((w) => (
        <p key={w.id} className="mt-2 rounded-xl bg-teal-400/10 px-3 py-2 text-sm text-teal-400" data-testid="van-booking">{repairLine(w)}</p>
      ))}
      {(soon.length > 0 || v.openDefects.length > 0) && (
        <p className="mt-2 text-xs text-amber-400">
          {[...soon.map((d) => `${d.label} due ${d.daysLeft <= 0 ? "now" : `in ${d.daysLeft} days`}`), ...(v.openDefects.length ? [`${v.openDefects.length} open defect${v.openDefects.length > 1 ? "s" : ""}`] : [])].join(" · ")}
        </p>
      )}
      {check?.due && (
        <Link to="/engineer/van/check" data-testid="van-check-due"
          className={`mt-2 flex min-h-11 items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm ${check.reason === "after_alarm" ? "bg-rose-400/10 text-rose-400" : "bg-amber-400/10 text-amber-400"}`}>
          <span>{check.reason === "after_alarm"
            ? `The van's ${check.doors.some((d) => d.type === "alarm") ? "alarm went off" : "load doors opened"} at ${timeOf(check.doors[0]!.at)}${new Date(check.doors[0]!.at).toDateString() === new Date().toDateString() ? "" : " last night"}. Check the parts and tools now.`
            : "Weekly van check due: count the parts and tools."}</span>
          <span aria-hidden="true">→</span>
        </Link>
      )}
      {handover?.due && (
        <Link to="/engineer/van/handover" data-testid="handover-due" className="mt-2 flex min-h-11 items-center justify-between gap-2 rounded-xl bg-amber-400/10 px-3 py-2 text-sm text-amber-400">
          <span>New van: take the six handover photos before you set off.</span><span aria-hidden="true">→</span>
        </Link>
      )}
      {insp?.due && insp.lane && (
        <p className="mt-2 rounded-xl bg-ink-850 px-3 py-2 text-sm text-mist-300" data-testid="inspection-due">
          Monthly inspection due{insp.daysSince !== null ? ` (last one ${insp.daysSince} days ago)` : ""}: drive through <strong className="text-mist-100">{insp.lane.name}</strong> <span className="text-mist-400">{insp.lane.words}</span>. It takes two minutes; the results come straight from the lane.
        </p>
      )}
      {error && <p role="status" className="mt-2 text-xs text-rose-400">{error}</p>}
      <Link to="/engineer/van" className="mt-2 flex min-h-11 items-center justify-between rounded-xl bg-ink-850 px-3 text-sm text-mist-300" data-testid="my-van-link">
        Walk-round defects and what we record <span aria-hidden="true">→</span>
      </Link>
    </section>
  );
}
