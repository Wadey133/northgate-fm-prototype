import { useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Pill } from "../ui/kit";
import { LiveDot } from "../manager/ActingAs";
import { HealthCompact, HealthPanel, type Health } from "./Health";
import { Schematic, type Building, type SNode } from "./Schematic";

const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }) : "");
const GRADE_TONE = { A: "teal", B: "neutral", C: "amber", D: "rose" } as const;

/** Building view for a site: live schematic and health score. Client manager and engineer (?as=engineer). */
export function BuildingView() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  const as = params.get("as") === "engineer" ? "engineer" : "manager";
  const [b, setB] = useState<Building | null>(null);
  const [h, setH] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<SNode | null>(null);
  const [raised, setRaised] = useState<{ tag: string; reference: string; existing: boolean } | null>(null);
  const [healthOpen, setHealthOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadBuilding = useCallback(() => getJson<Building>(`/api/sites/${id}/building?as=${as}`).then((x) => { setB(x); setError(null); setSelected((s) => (s ? x.nodes.find((n) => n.id === s.id) ?? null : s)); }).catch((e: Error) => setError(e.message)), [id, as]);
  const loadHealth = useCallback(() => getJson<Health>(`/api/sites/${id}/health?as=${as}`).then(setH).catch(() => undefined), [id, as]);
  useEffect(() => { void loadBuilding(); void loadHealth(); }, [loadBuilding, loadHealth]);
  const connected = useLive((changes) => {
    const mine = !changes.length || changes.some((c) => (c.table === "sensor_readings" && c.site_ids?.includes(id)) || c.table === "sensor_faults" || c.table === "jobs" || c.table === "job_events");
    if (mine) void loadBuilding();
    if (!changes.length || changes.some((c) => c.table === "sensor_faults" || c.table === "jobs")) void loadHealth();
  });

  const raise = async (n: SNode) => {
    setBusy(true);
    try {
      const r = await postJson<{ existing: boolean; job: { reference: string } }>(`/api/sites/${id}/assets/${n.id}/raise-job`, { as });
      setRaised({ tag: n.tag, reference: r.job.reference, existing: r.existing });
      await loadBuilding();
      void loadHealth();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not raise the job");
    } finally {
      setBusy(false);
    }
  };

  if (error && !b) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!b) return <div className="grid min-h-[60dvh] place-items-center text-mist-400">Loading building…</div>;
  const issues = b.nodes.filter((n) => n.state === "alarm" || n.state === "warning");

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6">
      <div className="mb-5 flex flex-wrap items-start gap-3">
        <Link to={as === "engineer" ? "/engineer" : "/manager"} className="grid min-h-11 min-w-11 place-items-center rounded-full text-mist-300" aria-label="Back">←</Link>
        <div className="mr-auto min-w-0">
          <p className="text-sm text-mist-400">Building · {b.site.customer}</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{b.site.name}</h1>
          <p className="text-sm text-mist-400">{b.site.address}</p>
        </div>
        <LiveDot connected={connected} />
      </div>

      {raised && (
        <div className="mb-4 rounded-xl border border-teal-400/40 bg-teal-400/10 p-3 text-sm" role="status" data-testid="raised">
          {raised.existing ? `${raised.tag} already has an open job: ${raised.reference}.` : `Job ${raised.reference} raised for ${raised.tag}, with the readings attached. Awaiting allocation.`}
        </div>
      )}
      <ErrorNote message={error} />

      <div className="mb-4 sm:hidden">
        {h && !healthOpen && <HealthCompact h={h} onOpen={() => setHealthOpen(true)} />}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          <Schematic b={b} selected={selected?.id ?? null} onSelect={setSelected} onRaise={(n) => void raise(n)} />
          <p className="mt-2 text-xs text-mist-400">Live readings from the building's sensors (simulated in this prototype), updating every few seconds. Pinch or drag to zoom on a phone.</p>
        </div>
        <div className="space-y-4">
          <Card title={issues.length ? `${issues.length} reading${issues.length === 1 ? " needs" : "s need"} attention` : "All readings in range"}>
            {issues.length === 0 && <p className="text-sm text-teal-400">Every sensor on this site is within its normal range.</p>}
            <ul className="space-y-3" data-testid="issues">
              {issues.map((n) => (
                <li key={n.id} className={`rounded-xl border p-3 ${n.state === "alarm" ? "border-rose-400/50 bg-rose-400/10" : "border-amber-400/40 bg-amber-400/5"}`} data-issue={n.tag}>
                  <p className="text-sm font-medium">{n.tag} · {n.name}</p>
                  {n.readings.filter((r) => r.state === "alarm" || r.state === "warning").map((r) => (
                    <p key={r.metric} className={`text-xs ${r.state === "alarm" ? "text-rose-400" : "text-amber-400"}`}>{r.label} {r.value.toFixed(r.metric === "system_pressure_bar" ? 2 : 1)} {r.unit}: {r.rule}</p>
                  ))}
                  {n.fault && <p className="mt-1 text-xs text-mist-300">{n.fault}</p>}
                  <div className="mt-2">
                    {n.openJob ? (
                      <p className="text-xs text-teal-400">{n.openJob.reference}{n.openJob.via ? ` (fault on ${n.openJob.via})` : ""} · {n.openJob.engineer ?? "awaiting allocation"}{n.openJob.scheduledStart ? ` · ${clock(n.openJob.scheduledStart)}` : ""} · {n.openJob.status.replace("_", " ")}</p>
                    ) : (
                      <button onClick={() => void raise(n)} disabled={busy} className="min-h-11 rounded-xl bg-rose-400 px-4 text-sm font-semibold text-ink-950 disabled:opacity-50" data-testid={`raise-${n.tag}`}>Raise job</button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </Card>
          {selected && (
            <Card title={`${selected.tag} · ${selected.name}`} aside={<button onClick={() => setSelected(null)} className="min-h-11 px-2 text-sm text-mist-400">Close</button>}>
              <p className="text-xs text-mist-400">{selected.make} {selected.model} · {selected.location} · <Pill tone={GRADE_TONE[selected.grade as "A"] ?? "neutral"}>Grade {selected.grade}</Pill></p>
              <ul className="mt-3 space-y-1.5 text-sm">
                {selected.readings.map((r) => (
                  <li key={r.metric}><span className="text-mist-400">{r.label}</span> <span className={`font-mono ${r.state === "alarm" ? "text-rose-400" : r.state === "warning" ? "text-amber-400" : ""}`}>{r.value.toFixed(2)} {r.unit}</span><span className="block text-xs text-mist-400">{r.rule} · {clock(r.at)}</span></li>
                ))}
                {!selected.readings.length && <li className="text-sm text-mist-400">No sensors on this component.</li>}
              </ul>
            </Card>
          )}
          <Card title="Building components">
            <ul className="space-y-1.5 text-sm">
              {b.components.map((c) => (
                <li key={c.id} className="flex items-center gap-2"><span className="w-12 font-mono text-xs text-mist-400">{c.tag}</span><span className="min-w-0 flex-1 truncate">{c.name}</span><Pill tone={GRADE_TONE[c.grade as "A"] ?? "neutral"}>{c.grade}</Pill></li>
              ))}
            </ul>
          </Card>
        </div>
      </div>

      {h && (
        <div className={`mt-6 ${healthOpen ? "" : "hidden sm:block"}`}>
          {healthOpen && <button onClick={() => setHealthOpen(false)} className="mb-3 min-h-11 text-sm text-teal-400 sm:hidden">‹ Hide health details</button>}
          <HealthPanel h={h} />
        </div>
      )}
    </div>
  );
}
