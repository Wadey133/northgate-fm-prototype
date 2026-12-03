// Fleet F3b: handover photos on the phone. When a van is newly assigned, the new driver takes six photos (front,
// rear, both sides, the load area and the dashboard) and ticks any damage they can see, so damage has a date and a
// driver. Write-once. Otherwise the screen shows the photos from the van's latest handover. With an AI key, "Check for
// damage" compares the photos with the van's last handover (Prompt 21a); the driver decides on every mark it suggests.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postEvent, postJson } from "../api";
import { imageToDataUrl } from "./device";
import { DamageReview } from "./DamageReview";
import type { Added, Analysis, Decision } from "../fleet/damage";
import { ErrorNote, PageSkeleton, PrimaryAction, Tick } from "../ui/kit";
import { dateTime } from "../manager/format";

interface HandoverDetail { id: string; at: string; from: string | null; to: string; odometer: number; damage: { panel: string; note: string }[]; photos: { id: string; view: string; sha256: string }[] }
interface Status { aiAvailable?: boolean; due: boolean; assignmentId: string | null; startsOn: string | null; handover: HandoverDetail | null }

const VIEWS: [string, string][] = [["front", "Front"], ["rear", "Rear"], ["nearside", "Nearside (left)"], ["offside", "Offside (right)"], ["load_area", "Load area"], ["dashboard", "Dashboard (mileage)"]];
const PANELS: [string, string][] = [["front", "Front"], ["rear", "Rear"], ["nearside", "Nearside"], ["offside", "Offside"], ["roof", "Roof"], ["load_area", "Load area"]];


export function Handover() {
  const [s, setS] = useState<Status | null>(null);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [damage, setDamage] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [checking, setChecking] = useState(false);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [added, setAdded] = useState<Added[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { getJson<Status>("/api/fleet/my-van/handover").then(setS).catch((e: Error) => setError(e.message)); }, []);
  if (error && !s) return <div className="mx-auto max-w-2xl p-4"><ErrorNote message={error} /></div>;
  if (!s) return <PageSkeleton variant="list" label="Loading handover" />;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await postEvent<HandoverDetail>("/api/fleet/my-van/handover", { photos, damage: Object.entries(damage).filter(([, v]) => v).map(([panel]) => ({ panel })), analysisId: analysis?.analysisId ?? null, decisions: Object.values(decisions), added });
      setS({ ...s, due: false, handover: r });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the handover. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const taken = VIEWS.filter(([v]) => photos[v]).length;
  const undecided = analysis?.findings.filter((f) => !decisions[f.id]).length ?? 0;
  const check = async () => {
    setChecking(true);
    setError(null);
    try {
      setAnalysis(await postJson<Analysis>("/api/fleet/my-van/damage-check", { photos }));
      setDecisions({});
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not check the photos. Try again.");
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl px-4 pt-5 pb-40 sm:pb-10" data-testid="handover">
      <Link to="/engineer/van" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← My van</Link>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">Handover photos</h1>

      {s.due ? (
        <>
          <p className="mt-1 text-sm text-mist-300">You've taken over this van. Photograph it now, and tick any damage you can see: it's then on record as already there.</p>
          <ul className="mt-4 grid grid-cols-2 gap-3">
            {VIEWS.map(([v, label]) => (
              <li key={v}>
                <label className={`flex aspect-[4/3] cursor-pointer flex-col items-center justify-center overflow-hidden rounded-xl border text-center text-sm ${photos[v] ? "border-teal-400/50" : "border-dashed border-ink-600 bg-ink-900"}`}>
                  {photos[v] ? <img src={photos[v]} alt={`${label} photo`} className="h-full w-full object-cover" /> : <span className="px-2 text-mist-300">{label}<span className="block text-xs text-mist-400">Tap to take</span></span>}
                  <input type="file" accept="image/*" capture="environment" className="sr-only" aria-label={`${label} photo`}
                    onChange={async (e) => { const file = e.target.files?.[0]; if (file) { setPhotos({ ...photos, [v]: await imageToDataUrl(file, 1600) }); setAnalysis(null); setDecisions({}); setAdded([]); } }} />
                </label>
              </li>
            ))}
          </ul>
          {s.aiAvailable && taken === 6 && !analysis && (
            <button type="button" onClick={() => void check()} disabled={checking} data-testid="handover-ai-check"
              className="mt-4 min-h-12 w-full rounded-xl border border-teal-400/50 px-4 text-sm font-medium text-teal-400 disabled:opacity-50">{checking ? "Checking the photos…" : "Check for damage with the AI"}</button>
          )}
          {analysis?.note && <p className="mt-4 rounded-xl bg-ink-850 px-4 py-3 text-sm text-mist-300">{analysis.note}</p>}
          {analysis?.analysisId && (
            <section className="mt-6">
              <h2 className="mb-2 text-xs font-medium uppercase tracking-[0.12em] text-mist-400">What the AI found · {analysis.findings.length}</h2>
              <DamageReview findings={analysis.findings} decisions={decisions} onDecide={(d) => setDecisions({ ...decisions, [d.id]: d })}
                added={added} onAdd={(a) => setAdded([...added, a])} onRemoveAdded={(i) => setAdded(added.filter((_, j) => j !== i))}
                photos={photos} beforeUrl={(id) => `/api/fleet/van-photos/${id}`} views={VIEWS.map(([v]) => v).filter((v) => v !== "dashboard")} />
            </section>
          )}
          <h2 className="mt-6 mb-2 text-xs font-medium uppercase tracking-[0.12em] text-mist-400">Damage you can see</h2>
          <div className="flex flex-wrap gap-2">
            {PANELS.map(([p, label]) => (
              <button key={p} type="button" aria-pressed={!!damage[p]} onClick={() => setDamage({ ...damage, [p]: !damage[p] })}
                className={`min-h-11 rounded-xl px-4 text-sm ${damage[p] ? "bg-amber-400/15 text-amber-400" : "bg-ink-800 text-mist-300"}`}>{label}</button>
            ))}
          </div>
          {error && <div className="mt-4"><ErrorNote message={error} /></div>}
          <PrimaryAction label={taken < 6 ? `Take all six photos (${taken} of 6)` : undecided ? `Decide on ${undecided} more mark${undecided === 1 ? "" : "s"}` : "Save the handover"} onClick={() => void save()} busy={busy} disabled={taken < 6 || undecided > 0}
            hint="Saved with the time, your phone and the van's mileage. Photos can't be changed afterwards." />
        </>
      ) : s.handover ? (
        <div className="mt-3" data-testid="handover-done">
          <p className="flex items-center gap-2 text-sm text-teal-400"><Tick className="size-4" /> Handed over to {s.handover.to} on {dateTime(s.handover.at)}{s.handover.from ? `, from ${s.handover.from}` : ""} · {s.handover.odometer.toLocaleString("en-GB")} miles</p>
          {s.handover.damage.length > 0 && <p className="mt-1 text-sm text-amber-400">Damage noted: {s.handover.damage.map((d) => d.panel.replace("_", " ")).join(", ")}</p>}
          <ul className="mt-4 grid grid-cols-2 gap-3">
            {s.handover.photos.map((p) => (
              <li key={p.id}>
                <figure>
                  <img src={`/api/fleet/van-photos/${p.id}`} alt={`${p.view.replace("_", " ")} at handover`} className="aspect-[8/5] w-full rounded-xl bg-ink-900 object-cover" />
                  <figcaption className="mt-1 text-xs text-mist-400">{VIEWS.find(([v]) => v === p.view)?.[1]}</figcaption>
                </figure>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-3 text-sm text-mist-400">No handover photos for this van: it was assigned to you before handover photos began. They're taken whenever a van changes hands.</p>
      )}
    </div>
  );
}
