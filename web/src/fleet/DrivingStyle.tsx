// Fleet F3b: driving style for coaching (not misuse). Engineers whose scores dropped over the last two weeks, or who
// had a very low day, with their last eight weeks; the fleet manager records a supportive conversation (kept).
import { useCallback, useEffect, useState } from "react";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { ErrorNote } from "../ui/kit";
import { dateTime } from "../manager/format";
import { plateClass } from "./types";

interface Coach {
  engineerId: string; name: string; registration: string | null; depot: string | null; recent: number; before: number | null; lowest: number;
  days: { day: string; score: number }[]; lastNote: { at: string; note: string; by: string } | null;
}

function Spark({ days }: { days: { day: string; score: number }[] }) {
  const w = 160, h = 36;
  const pts = days.map((d, i) => `${(i / Math.max(1, days.length - 1)) * w},${h - ((Math.max(30, d.score) - 30) / 70) * h}`).join(" ");
  return <svg viewBox={`0 0 ${w} ${h}`} className="h-9 w-40 shrink-0" role="img" aria-label="Daily scores over eight weeks"><polyline points={pts} fill="none" stroke="var(--color-amber-400)" strokeWidth={1.5} /></svg>;
}

export function DrivingStyle() {
  const [list, setList] = useState<Coach[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => getJson<{ engineers: Coach[] }>("/api/fleet/coaching").then((r) => setList(r.engineers)).catch(() => undefined), []);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "coaching_notes")) void load(); });
  if (!list) return null;
  const save = async (id: string) => {
    setError(null);
    try {
      await postJson("/api/fleet/coaching", { engineerId: id, note });
      setOpen(null);
      setNote("");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the note");
    }
  };
  return (
    <section className="mt-4 rounded-card border border-ink-700/60 bg-ink-900" data-testid="driving-style">
      <header className="flex flex-wrap items-baseline gap-x-3 border-b border-ink-800 px-5 py-4">
        <h2 className="text-sm font-medium text-mist-300">Driving style: worth a conversation</h2>
        <span className="text-xs text-mist-400">Coaching, not misuse · last two weeks against the six before</span>
      </header>
      <ul className="divide-y divide-ink-800">
        {list.length === 0 && <li className="px-5 py-6 text-sm text-mist-400">Nobody's driving has dropped.</li>}
        {list.map((c) => (
          <li key={c.engineerId} className="px-5 py-3.5" data-testid="coach-row">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-medium">{c.name} {c.registration && <span className={plateClass()}>{c.registration}</span>}</p>
                <p className="text-xs text-mist-400">{c.depot} · score {c.before ?? "–"} → <span className="text-amber-400">{c.recent}</span> · lowest day {c.lowest}</p>
                {c.lastNote && <p className="mt-1 text-xs text-teal-400">Talked through {dateTime(c.lastNote.at)} by {c.lastNote.by}: “{c.lastNote.note}”</p>}
              </div>
              <Spark days={c.days} />
              <button onClick={() => { setOpen(open === c.engineerId ? null : c.engineerId); setNote(""); }} className="min-h-11 rounded-xl border border-ink-600 bg-ink-850 px-4 text-sm">
                {c.lastNote ? "Add a note" : "Record a conversation"}
              </button>
            </div>
            {open === c.engineerId && (
              <div className="mt-3 space-y-2 rounded-xl bg-ink-850 p-3">
                <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} aria-label="Note of the conversation" placeholder="What you talked about and agreed (kept permanently)"
                  className="w-full rounded-lg border border-ink-600 bg-ink-900 p-3 text-sm" />
                <ErrorNote message={error} />
                <div className="flex justify-end gap-2">
                  <button onClick={() => setOpen(null)} className="min-h-11 px-4 text-sm text-mist-300">Cancel</button>
                  <button onClick={() => void save(c.engineerId)} disabled={note.trim().length < 10} className="min-h-11 rounded-xl bg-ink-700 px-4 text-sm font-medium text-teal-400 disabled:opacity-40">Save note</button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
