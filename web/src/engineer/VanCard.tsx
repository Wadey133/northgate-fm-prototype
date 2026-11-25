// The engineer's van at the top of Today: pair the phone with it at the start of the day, see anything due soon,
// and open the van screen (walk-round defects and what is recorded). Shown only while the Fleet module is on.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postEvent } from "../api";
import { useModuleOn } from "../modules";
import { getFix, getLocationMode } from "./device";
import type { MyVanData } from "../fleet/types";

export async function pairWithVan(v: MyVanData): Promise<void> {
  // Location only matters inside the tracking hours; the server drops it outside them anyway.
  const fix = v.privacy.insideNow ? await getFix(getLocationMode(), v.home) : null;
  await postEvent("/api/fleet/my-van/pair", { location: fix ? { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, method: fix.method } : null });
}

export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" });

export function VanCard() {
  const on = useModuleOn("fleet");
  const [v, setV] = useState<MyVanData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return;
    getJson<MyVanData>("/api/fleet/my-van").then(setV).catch(() => setV(null));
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
      {(soon.length > 0 || v.openDefects.length > 0) && (
        <p className="mt-2 text-xs text-amber-400">
          {[...soon.map((d) => `${d.label} due ${d.daysLeft <= 0 ? "now" : `in ${d.daysLeft} days`}`), ...(v.openDefects.length ? [`${v.openDefects.length} open defect${v.openDefects.length > 1 ? "s" : ""}`] : [])].join(" · ")}
        </p>
      )}
      {error && <p role="status" className="mt-2 text-xs text-rose-400">{error}</p>}
      <Link to="/engineer/van" className="mt-2 flex min-h-11 items-center justify-between rounded-xl bg-ink-850 px-3 text-sm text-mist-300" data-testid="my-van-link">
        Walk-round defects and what we record <span aria-hidden="true">→</span>
      </Link>
    </section>
  );
}
