// Fleet F3a: the van check on the phone. Count every part the van carries and tick off each tagged tool. Due weekly,
// and straight away after an out-of-hours door opening or alarm. Anything short is written off and goes to a reviewer
// (with the door or alarm event and the camera clip, if there was one). One primary action: save the count.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postEvent } from "../api";
import { ErrorNote, PageSkeleton, PrimaryAction, Tick } from "../ui/kit";
import { getFix, getLocationMode } from "./device";
import { timeOf } from "./VanCard";

interface Form {
  due: boolean; reason: "weekly" | "after_alarm" | null; lastCountAt: string | null; daysSince: number | null;
  doors: { id: string; type: string; at: string; clipId: string | null }[];
  van: { id: string; registration: string };
  home: { lat: number; lng: number };
  parts: { partId: string; code: string; description: string; category: string; expected: number }[];
  tools: { toolId: string; qr: string; description: string; category: string }[];
}
interface Result { id: string; partsShort: number; partsValue: number; toolsMissing: number; missing: { description: string; qr: string | null; short: number }[] }

function Stepper({ value, onChange, label }: { value: number; onChange: (n: number) => void; label: string }) {
  return (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label={label}>
      <button type="button" onClick={() => onChange(Math.max(0, value - 1))} aria-label={`One fewer ${label}`} className="size-11 rounded-xl bg-ink-800 text-lg">−</button>
      <span className="w-9 text-center font-mono text-lg" aria-live="polite">{value}</span>
      <button type="button" onClick={() => onChange(value + 1)} aria-label={`One more ${label}`} className="size-11 rounded-xl bg-ink-800 text-lg">+</button>
    </div>
  );
}

export function VanCheck() {
  const [f, setF] = useState<Form | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [present, setPresent] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Result | null>(null);

  useEffect(() => {
    getJson<Form>("/api/fleet/my-van/check").then((x) => {
      setF(x);
      setCounts(Object.fromEntries(x.parts.map((p) => [p.partId, p.expected])));
      setPresent(Object.fromEntries(x.tools.map((t) => [t.toolId, true])));
    }).catch((e: Error) => setError(e.message));
  }, []);

  const differences = useMemo(() => (f ? f.parts.filter((p) => (counts[p.partId] ?? p.expected) < p.expected).length + f.tools.filter((t) => present[t.toolId] === false).length : 0), [f, counts, present]);

  if (error && !f) return <div className="mx-auto max-w-2xl p-4"><ErrorNote message={error} /></div>;
  if (!f) return <PageSkeleton variant="list" label="Loading the van check" />;

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const fix = await getFix(getLocationMode(), f.home).catch(() => null);
      const r = await postEvent<Result>("/api/fleet/my-van/check", {
        location: fix ? { lat: fix.lat, lng: fix.lng, accuracy: fix.accuracy, method: fix.method } : null,
        parts: f.parts.map((p) => ({ partId: p.partId, counted: counts[p.partId] ?? p.expected })),
        tools: f.tools.map((t) => ({ toolId: t.toolId, present: present[t.toolId] !== false })),
      });
      setDone(r);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save the count. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    const clean = done.partsShort === 0 && done.toolsMissing === 0;
    return (
      <div className="mx-auto max-w-2xl px-4 pt-5 pb-10" data-testid="van-check-done">
        <div className={`rounded-card border p-5 ${clean ? "border-teal-400/40 bg-teal-400/5" : "border-amber-400/40 bg-amber-400/5"}`}>
          <p className={`flex items-center gap-2 text-lg font-semibold ${clean ? "text-teal-400" : "text-amber-400"}`}>{clean ? <><Tick className="size-5" /> Everything is on the van</> : "Saved: the differences have gone to the fleet team"}</p>
          {!clean && (
            <ul className="mt-3 space-y-1 text-sm">
              {done.missing.map((m, i) => <li key={i}>{m.qr ? `${m.description} (${m.qr}): missing` : `${m.description}: ${m.short} short`}</li>)}
            </ul>
          )}
          <p className="mt-3 text-sm text-mist-300">{clean ? "Thanks. The next check is due in a week." : "Parts found short are written off from the van's stock so your van record matches what is on it. Someone will review what happened; you'll see the record under What we record."}</p>
        </div>
        <Link to="/engineer" className="mt-4 flex min-h-12 items-center justify-center rounded-2xl bg-ink-800 text-sm font-medium">Back to Today</Link>
      </div>
    );
  }

  const groups = [...new Set(f.parts.map((p) => p.category))];
  return (
    <div className="mx-auto max-w-2xl px-4 pt-5 pb-40 sm:pb-10" data-testid="van-check">
      <Link to="/engineer" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← Today</Link>
      <h1 className="mt-1 text-2xl font-semibold tracking-tight">Van check</h1>
      <p className="mt-1 text-sm text-mist-300">Van {f.van.registration} · {f.parts.length} parts and {f.tools.length} tagged tools</p>
      {f.reason === "after_alarm" ? (
        <p className="mt-3 rounded-xl bg-rose-400/10 px-3 py-2 text-sm text-rose-400" data-testid="van-check-alarm">
          {f.doors.map((d) => `${d.type === "alarm" ? "Alarm" : "Load doors opened"} at ${timeOf(d.at)}`).join(", ")}{f.doors.some((d) => d.clipId) ? ". The load-area camera saved a clip." : "."} Count everything before you set off.
        </p>
      ) : (
        <p className="mt-3 text-sm text-mist-400">{f.lastCountAt ? `Last counted ${f.daysSince === 0 ? "today" : `${f.daysSince} day${f.daysSince === 1 ? "" : "s"} ago`}.` : "Not counted yet."} Change a number only if it differs from what's on the van.</p>
      )}

      {groups.map((g) => (
        <section key={g} className="mt-5">
          <h2 className="mb-2 text-xs font-medium uppercase tracking-[0.12em] text-mist-400">{g}</h2>
          <ul className="divide-y divide-ink-800 rounded-card border border-ink-700/60 bg-ink-900">
            {f.parts.filter((p) => p.category === g).map((p) => {
              const n = counts[p.partId] ?? p.expected;
              return (
                <li key={p.partId} className="flex items-center gap-3 px-4 py-2.5" data-part={p.code}>
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] leading-snug">{p.description}</p>
                    <p className={`text-xs ${n < p.expected ? "text-amber-400" : "text-mist-400"}`}>{p.code} · record says {p.expected}{n < p.expected ? ` · ${p.expected - n} short` : ""}</p>
                  </div>
                  <Stepper value={n} onChange={(v) => setCounts({ ...counts, [p.partId]: v })} label={p.description} />
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {f.tools.length > 0 && (
        <section className="mt-5">
          <h2 className="mb-2 text-xs font-medium uppercase tracking-[0.12em] text-mist-400">Tagged tools</h2>
          <ul className="divide-y divide-ink-800 rounded-card border border-ink-700/60 bg-ink-900">
            {f.tools.map((t) => {
              const here = present[t.toolId] !== false;
              return (
                <li key={t.toolId} className="flex items-center gap-3 px-4 py-2.5" data-tool={t.qr}>
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] leading-snug">{t.description}</p>
                    <p className="text-xs text-mist-400">{t.qr}</p>
                  </div>
                  <button type="button" onClick={() => setPresent({ ...present, [t.toolId]: !here })} aria-pressed={!here}
                    className={`min-h-11 shrink-0 rounded-xl px-3 text-sm font-medium ${here ? "bg-teal-400/10 text-teal-400" : "bg-rose-400/15 text-rose-400"}`}>
                    {here ? "On the van" : "Missing"}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {error && <div className="mt-4"><ErrorNote message={error} /></div>}
      <PrimaryAction label={differences ? `Save the count (${differences} difference${differences === 1 ? "" : "s"})` : "Save: everything is on the van"} onClick={() => void save()} busy={busy}
        hint="Counted now, by you, on this phone. The count can't be changed afterwards." />
    </div>
  );
}
