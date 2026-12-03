// Fleet F3c (Prompt 21a): the photo check on the phone. At any time, the engineer photographs one or more sides of
// their van. "Check for damage" asks the AI to compare them with the same views from the van's last check; it
// suggests marks, and the engineer agrees, corrects or rejects each one before saving. Without an AI key the screen
// says so and the engineer marks damage by hand. Saved write-once, with who, when, the phone and the mileage.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postEvent, postJson } from "../api";
import { ErrorNote, PageSkeleton, PrimaryAction, Tick } from "../ui/kit";
import { dateTime } from "../manager/format";
import { imageToDataUrl } from "./device";
import { DamageReview } from "./DamageReview";
import { markText, VIEW_LABEL, type Added, type Analysis, type Decision, type PhotoCheck as Saved } from "../fleet/damage";

interface Status { registration: string | null; aiAvailable: boolean; note: string | null; before: { view: string; photoId: string; at: string }[]; last: Saved | null }
const VIEWS = ["front", "rear", "nearside", "offside"];
const photoUrl = (id: string) => `/api/fleet/van-photos/${id}`;

export function PhotoCheck() {
  const [s, setS] = useState<Status | null>(null);
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [added, setAdded] = useState<Added[]>([]);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [busy, setBusy] = useState<"check" | "save" | "sample" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { getJson<Status>("/api/fleet/my-van/photo-check").then(setS).catch((e: Error) => setError(e.message)); }, []);
  if (error && !s) return <div className="mx-auto max-w-2xl p-4"><ErrorNote message={error} /></div>;
  if (!s) return <PageSkeleton variant="list" label="Loading photo check" />;

  const taken = VIEWS.filter((v) => photos[v]);
  const reset = (next: Record<string, string>) => { setPhotos(next); setAnalysis(null); setDecisions({}); setAdded([]); };
  const undecided = analysis?.findings.filter((f) => !decisions[f.id]).length ?? 0;
  // Once the AI has looked (or can't), the engineer reviews; until then the one action is to check.
  const reviewing = analysis !== null || !s.aiAvailable;

  const check = async () => {
    setBusy("check");
    setError(null);
    try {
      const r = await postJson<Analysis>("/api/fleet/my-van/damage-check", { photos });
      setAnalysis(r);
      setDecisions({});
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not check the photos. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    setBusy("save");
    setError(null);
    try {
      const r = await postEvent<Saved>("/api/fleet/my-van/photo-check", { photos, analysisId: analysis?.analysisId ?? null, decisions: Object.values(decisions), added });
      setSaved(r);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the photo check. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const sample = async () => {
    setBusy("sample");
    try {
      reset((await getJson<{ photos: Record<string, string> }>("/api/fleet/my-van/sample-photos")).photos);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not load the sample photos.");
    } finally {
      setBusy(null);
    }
  };

  if (saved) {
    const fresh = saved.findings.filter((f) => f.isNew && f.decision !== "rejected");
    return (
      <div className="mx-auto max-w-2xl px-4 pt-5 pb-10" data-testid="photo-check-saved">
        <Link to="/engineer/van" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← My van</Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Photo check saved</h1>
        <p className="mt-2 flex items-center gap-2 text-sm text-teal-400"><Tick className="size-4" /> {dateTime(saved.at)} · {saved.odometer.toLocaleString("en-GB")} miles · {saved.photos.length} photo{saved.photos.length === 1 ? "" : "s"}</p>
        {fresh.length ? (
          <div className="mt-4 rounded-2xl bg-amber-400/10 px-4 py-3 text-sm text-amber-400" data-testid="new-damage-saved">
            <p className="font-medium">New damage on record</p>
            <ul className="mt-1 list-disc pl-5">{fresh.map((f) => <li key={f.id}>{markText(f)}</li>)}</ul>
            <p className="mt-2 text-xs text-mist-300">The fleet team can see it now. Nothing more to do.</p>
          </div>
        ) : <p className="mt-4 text-sm text-mist-300">No new damage. The photos are on record.</p>}
        <Link to="/engineer/van" className="mt-6 flex min-h-14 items-center justify-center rounded-2xl bg-ink-800 text-base font-medium">Back to my van</Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl px-4 pt-5 pb-40 sm:pb-10" data-testid="photo-check">
      <Link to="/engineer/van" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← My van</Link>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">Photo check</h1>
      <p className="mt-1 text-sm text-mist-300">
        Photograph the sides of {s.registration ?? "your van"} you want on record.{s.aiAvailable ? " The AI compares them with the last photos and points out any damage; you decide what's saved." : ""}
      </p>
      {!s.aiAvailable && s.note && <p className="mt-3 rounded-xl bg-ink-850 px-4 py-3 text-sm text-mist-300" data-testid="ai-off">{s.note}</p>}

      <ul className="mt-4 grid grid-cols-2 gap-3">
        {VIEWS.map((v) => {
          const before = s.before.find((b) => b.view === v);
          return (
            <li key={v}>
              <label className={`flex aspect-[4/3] cursor-pointer flex-col items-center justify-center overflow-hidden rounded-xl border text-center text-sm ${photos[v] ? "border-teal-400/50" : "border-dashed border-ink-600 bg-ink-900"}`}>
                {photos[v] ? <img src={photos[v]} alt={`${VIEW_LABEL[v]} photo`} className="h-full w-full object-cover" />
                  : <span className="px-2 text-mist-300">{VIEW_LABEL[v]}<span className="block text-xs text-mist-400">Tap to take</span></span>}
                <input type="file" accept="image/*" capture="environment" className="sr-only" aria-label={`${VIEW_LABEL[v]} photo`} data-testid={`photo-${v}`}
                  onChange={async (e) => { const file = e.target.files?.[0]; if (file) reset({ ...photos, [v]: await imageToDataUrl(file, 1600) }); }} />
              </label>
              {before && <p className="mt-1 text-xs text-mist-400">Last photo {dateTime(before.at)}</p>}
            </li>
          );
        })}
      </ul>
      {/* DEMO ONLY: the van's own photos, one with a fresh scrape, so the check can be shown without a real van. */}
      <button type="button" onClick={() => void sample()} disabled={busy !== null} data-testid="sample-photos"
        className="mt-3 min-h-11 rounded-xl px-3 text-sm text-mist-400 underline decoration-dotted underline-offset-4">{busy === "sample" ? "Loading…" : "Use sample photos (demo)"}</button>

      {analysis?.note && <p className="mt-4 rounded-xl bg-ink-850 px-4 py-3 text-sm text-mist-300" data-testid="ai-note">{analysis.note}</p>}

      {reviewing && taken.length > 0 && (
        <section className="mt-6">
          <h2 className="mb-2 text-xs font-medium uppercase tracking-[0.12em] text-mist-400">{analysis?.analysisId ? `What the AI found · ${analysis.findings.length}` : "Damage you can see"}</h2>
          <DamageReview findings={analysis?.findings ?? []} decisions={decisions} onDecide={(d) => setDecisions({ ...decisions, [d.id]: d })}
            added={added} onAdd={(a) => setAdded([...added, a])} onRemoveAdded={(i) => setAdded(added.filter((_, j) => j !== i))}
            photos={photos} beforeUrl={photoUrl} views={taken} />
        </section>
      )}

      {error && <div className="mt-4"><ErrorNote message={error} /></div>}
      {!reviewing ? (
        <PrimaryAction label={taken.length ? (busy === "check" ? "Checking the photos…" : "Check for damage") : "Take at least one photo"} onClick={() => void check()} busy={busy === "check"} disabled={!taken.length || busy !== null}
          hint="The AI only suggests. Nothing is saved until you've decided." />
      ) : (
        <PrimaryAction label={!taken.length ? "Take at least one photo" : undecided ? `Decide on ${undecided} more mark${undecided === 1 ? "" : "s"}` : "Save the photo check"}
          onClick={() => void save()} busy={busy === "save"} disabled={!taken.length || undecided > 0 || busy !== null}
          hint="Saved with the time, your phone and the van's mileage. Photos can't be changed afterwards." />
      )}
    </div>
  );
}
