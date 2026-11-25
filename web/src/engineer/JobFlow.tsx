import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ApiError, getJson, postEvent } from "../api";
import { PageSkeleton, ErrorNote, Lock } from "../ui/kit";
import { getFix, getLocationMode, setLocationMode as saveLocationMode, type LocationMode } from "./device";
import { EventTrail } from "./EventTrail";
import { ProgressLine } from "./ProgressLine";
import {
  ArriveStep, ChecklistStep, CompleteStep, LeaveStep, PrepareStep, SignOffStep, TravelStep, WorkStep,
  type Recorder, type StepProps,
} from "./steps";
import { STEP_LABELS, type JobDetail, type JobEvent, type Today } from "./types";
import { useModuleOn } from "../modules";

export function JobFlow() {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [d, setD] = useState<JobDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [trailOpen, setTrailOpen] = useState(false);
  const [mode, setMode] = useState<LocationMode>(getLocationMode);
  const [lastFix, setLastFix] = useState<string | null>(null);
  const [nextJob, setNextJob] = useState<string | null>(null);
  const buildingOn = useModuleOn("building");

  const load = useCallback(async () => {
    try {
      setD(await getJson<JobDetail>(`/api/engineer/jobs/${id}`));
      setLoadError(null);
    } catch (err) {
      setLoadError((err as Error).message);
    }
  }, [id]);
  useEffect(() => {
    void load();
    window.scrollTo({ top: 0 });
  }, [load]);

  useEffect(() => {
    if (d?.progress.current === "complete") {
      void getJson<Today>("/api/engineer/today").then((t) => setNextJob(t.nextJobId)).catch(() => undefined);
    }
  }, [d?.progress.current]);

  const setLocationMode = (m: LocationMode) => {
    setMode(m);
    saveLocationMode(m);
  };

  const record: Recorder = async (type, opts) => {
    if (!d) return null;
    setBusy(true);
    setError(null);
    const before = d.progress.current;
    try {
      // Until arrival the engineer is near where they set off from; from arrival on, at the access point.
      const onSite = d.progress.done.travel && (type !== "travel_start");
      const target = onSite ? d.accessPoint : d.travel.origin;
      const fix = await getFix(opts?.forceSimulated ? "simulated" : mode, target);
      setLastFix(fix.method === "gps" ? `GPS ±${fix.accuracy} m` : fix.note ?? "Simulated location");
      const res = await postEvent<{ event: JobEvent }>(`/api/engineer/jobs/${d.job.id}/events`, {
        type, location: { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, method: fix.method }, data: opts?.data ?? {},
      });
      const fresh = await getJson<JobDetail>(`/api/engineer/jobs/${d.job.id}`);
      setD(fresh);
      if (fresh.progress.current !== before) window.scrollTo({ top: 0, behavior: "smooth" });
      return res;
    } catch (err) {
      if (err instanceof ApiError && err.body.code === "outside_geofence") throw err;
      setError(err instanceof Error ? err.message : "Something went wrong");
      return null;
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return <div className="mx-auto max-w-2xl p-4"><ErrorNote message={loadError} /><Link to="/engineer" className="mt-4 inline-block min-h-11 text-teal-400">Back to today</Link></div>;
  if (!d) return <PageSkeleton variant="list" label="Loading job" />;

  const props: StepProps = { d, record, busy, error, setError, locationMode: mode, setLocationMode };
  const step = d.progress.current;

  return (
    <div className="mx-auto max-w-2xl px-4 pt-3" data-testid="job-flow">
      <div className="mb-4 flex items-center gap-2">
        <Link to="/engineer" className="-ml-2 grid min-h-11 min-w-11 place-items-center rounded-full text-mist-300" aria-label="Back to today">←</Link>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{d.site.name}</p>
          <p className="truncate text-xs text-mist-400">{d.job.reference} · {d.asset.tag} · {step === "complete" ? "Complete" : STEP_LABELS[step]}</p>
        </div>
        {buildingOn && <Link to={`/sites/${d.site.id}?as=engineer`} className="inline-flex min-h-11 items-center rounded-full border border-ink-700 px-3 text-xs text-mist-300" data-testid="building-link">Building</Link>}
        <button onClick={() => setTrailOpen(true)} className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-ink-700 px-3 text-xs text-mist-300">
          <span className="text-amber-400"><Lock className="size-3" /></span>Event trail <span className="font-mono text-teal-400">{d.events.length}</span>
        </button>
      </div>

      <div className="mb-5 rounded-card border border-ink-700/60 bg-ink-900 px-2 pt-4 pb-3">
        <ProgressLine progress={d.progress} />
      </div>

      {lastFix && step !== "complete" && <p className="mb-3 text-xs text-mist-400">Last location: {lastFix}</p>}

      <div key={step} className="animate-[rise_.35s_ease-out]">
        {step === "prepare" && <PrepareStep {...props} />}
        {step === "travel" && <TravelStep {...props} />}
        {step === "arrive" && <ArriveStep {...props} />}
        {step === "checklist" && <ChecklistStep {...props} />}
        {step === "work" && <WorkStep {...props} />}
        {step === "signoff" && <SignOffStep {...props} />}
        {step === "leave" && <LeaveStep {...props} />}
        {step === "complete" && (
          <CompleteStep d={d} nextLabel={nextJob ? "Start next job" : "Back to today"}
            onNext={() => navigate(nextJob ? `/engineer/jobs/${nextJob}` : "/engineer")} />
        )}
      </div>

      <EventTrail events={d.events} open={trailOpen} onClose={() => setTrailOpen(false)} />
    </div>
  );
}
