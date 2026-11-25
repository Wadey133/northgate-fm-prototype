import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ApiError } from "../api";
import { Card, CheckRow, ErrorNote, Pill, PrimaryAction, SecondaryButton, Tick } from "../ui/kit";
import { imageToDataUrl, type LocationMode } from "./device";
import { SignaturePad } from "./SignaturePad";
import { ASSET_LABEL, time, type ChecklistTemplate, type JobDetail, type JobEvent } from "./types";
import { Link } from "react-router";
import { useModuleOn } from "../modules";

/** On the pre-journey check: a found problem with the van goes to the fleet team (Fleet module only). */
function DefectLink() {
  if (!useModuleOn("fleet")) return null;
  return (
    <Link to="/engineer/van" className="mt-3 flex min-h-11 items-center justify-between rounded-xl bg-ink-850 px-3 text-sm text-mist-300" data-testid="report-van-defect">
      Found a problem with the van? Report a defect <span aria-hidden="true">→</span>
    </Link>
  );
}

export interface RecordOptions {
  data?: Record<string, unknown>;
  /** Override where the simulated fallback should place the engineer. */
  forceSimulated?: boolean;
}
export type Recorder = (type: string, opts?: RecordOptions) => Promise<{ event: JobEvent } | null>;

export interface StepProps {
  d: JobDetail;
  record: Recorder;
  busy: boolean;
  error: string | null;
  setError: (m: string | null) => void;
  locationMode: LocationMode;
  setLocationMode: (m: LocationMode) => void;
}

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

const duration = (ms: number) => {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
};
const firstEvent = (d: JobDetail, type: string) => d.events.find((e) => e.type === type);
const allChecked = (tpl: ChecklistTemplate, answers: Record<string, boolean>) => tpl.items.every((i) => !i.required || answers[i.key]);

function Checklist({ tpl, answers, setAnswers, disabled }: { tpl: ChecklistTemplate; answers: Record<string, boolean>; setAnswers: (a: Record<string, boolean>) => void; disabled?: boolean }) {
  return (
    <div className="space-y-2">
      {tpl.items.map((i) => (
        <CheckRow key={i.key} label={i.label} required={i.required} checked={!!answers[i.key]} disabled={disabled}
          onChange={(v) => setAnswers({ ...answers, [i.key]: v })} />
      ))}
    </div>
  );
}

function JobSummary({ d }: { d: JobDetail }) {
  return (
    <Card>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Pill tone={d.job.priority === "P1" ? "rose" : d.job.priority === "P2" ? "amber" : "neutral"}>{d.job.priority}</Pill>
        <Pill>{d.job.jobType === "reactive" ? "Reactive" : "Planned"}</Pill>
        <span className="text-xs text-mist-400">{d.job.reference} · {time(d.job.windowStart)}–{time(d.job.windowEnd)}</span>
      </div>
      <h2 className="text-lg font-semibold leading-snug">{d.job.title}</h2>
      <p className="mt-1 text-sm leading-relaxed text-mist-300">{d.job.description}</p>
      <p className="mt-3 text-sm text-mist-400">{d.site.name} · {d.asset.tag} {ASSET_LABEL[d.asset.type]}</p>
    </Card>
  );
}

function MapPlaceholder({ d, travelling }: { d: JobDetail; travelling?: boolean }) {
  return (
    <div className="relative overflow-hidden rounded-card border border-ink-700/60 bg-ink-900">
      <svg viewBox="0 0 360 180" className="block h-44 w-full" role="img" aria-label={`Route from ${d.travel.origin.label} to ${d.site.name}`}>
        <defs>
          <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="var(--color-ink-800)" strokeWidth="1" /></pattern>
        </defs>
        <rect width="360" height="180" fill="url(#grid)" />
        <path d="M-10 130 C 80 120, 120 40, 220 60 S 330 20, 380 30" fill="none" stroke="var(--color-ink-700)" strokeWidth="10" />
        <path d="M40 140 C 110 130, 150 70, 230 80 S 300 60, 320 46" fill="none" stroke="var(--color-teal-400)" strokeWidth="3.5" strokeLinecap="round"
          strokeDasharray={travelling ? "8 8" : undefined} className={travelling ? "animate-[dash_1.2s_linear_infinite]" : undefined} />
        <circle cx="40" cy="140" r="7" fill="var(--color-mist-100)" />
        <circle cx="320" cy="46" r="9" fill="var(--color-teal-400)" />
        <circle cx="320" cy="46" r="16" fill="none" stroke="var(--color-teal-400)" strokeOpacity="0.4" />
      </svg>
      <div className="absolute top-3 left-3 rounded-lg bg-ink-950/80 px-2.5 py-1 text-xs text-mist-300">From {d.travel.origin.label}</div>
      <div className="absolute top-3 right-3 rounded-lg bg-ink-950/80 px-2.5 py-1 text-xs text-teal-400">{d.site.name}</div>
      <div className="absolute bottom-3 left-3 text-[10px] uppercase tracking-wider text-mist-400">Map placeholder</div>
    </div>
  );
}

function AccessPointCard({ d }: { d: JobDetail }) {
  const ap = d.accessPoint;
  return (
    <Card title="Access point">
      <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
        <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-ink-850" role="img" aria-label={`Photo placeholder: ${ap.label}`}>
          <svg viewBox="0 0 160 120" className="h-full w-full">
            <rect width="160" height="120" fill="var(--color-ink-850)" />
            <rect x="0" y="86" width="160" height="34" fill="var(--color-ink-800)" />
            <rect x="34" y="34" width="92" height="52" rx="2" fill="none" stroke="var(--color-mist-400)" strokeWidth="2" />
            {[46, 58, 70, 82, 94, 106, 118].map((x) => <line key={x} x1={x} y1="36" x2={x} y2="86" stroke="var(--color-ink-600)" strokeWidth="2" />)}
            <rect x="74" y="22" width="12" height="8" rx="1" fill="var(--color-teal-400)" />
          </svg>
          <span className="absolute bottom-1.5 left-2 text-[10px] text-mist-400">Photo placeholder</span>
        </div>
        <div>
          <p className="text-base font-semibold">{ap.label}</p>
          <p className="mt-1 font-mono text-[15px] text-teal-400">{ap.threeWords}</p>
          <p className="mt-2 text-sm leading-relaxed text-mist-300">{ap.instructions}</p>
          <p className="mt-2 text-xs text-mist-400">{ap.lat.toFixed(5)}, {ap.lng.toFixed(5)} · {d.site.address}</p>
        </div>
      </div>
    </Card>
  );
}

function LocationSource({ mode, setMode }: { mode: LocationMode; setMode: (m: LocationMode) => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl bg-ink-850 px-4 py-2">
      <span className="text-sm text-mist-300">Location: <strong className="font-medium text-mist-100">{mode === "device" ? "Device GPS" : "Simulated (demo)"}</strong></span>
      <button onClick={() => setMode(mode === "device" ? "simulated" : "device")} className="min-h-11 px-2 text-sm text-teal-400">
        {mode === "device" ? "Use simulated" : "Use device GPS"}
      </button>
    </div>
  );
}

function AssetPanel({ d, compact }: { d: JobDetail; compact?: boolean }) {
  const a = d.asset;
  const [open, setOpen] = useState(!compact);
  return (
    <Card title={`${a.tag} · ${a.name}`} aside={compact ? <button onClick={() => setOpen(!open)} className="min-h-11 px-2 text-sm text-teal-400">{open ? "Hide" : "Details"}</button> : undefined}>
      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span>{a.make} {a.model}</span>
        <span className="text-mist-400">Grade <strong className={a.grade === "C" || a.grade === "D" ? "text-amber-400" : "text-mist-100"}>{a.grade}</strong></span>
      </div>
      {open && (
        <>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
            {[["Serial", a.serial], ["Installed", new Date(a.installDate).getFullYear().toString()], ["Location", a.location], ["QR", a.qr]].map(([k, v]) => (
              <div key={k}><dt className="text-xs text-mist-400">{k}</dt><dd className="break-words">{v}</dd></div>
            ))}
          </dl>
          {a.latest.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {a.latest.map((r) => (
                <span key={r.metric} className="rounded-lg bg-ink-850 px-3 py-1.5 text-xs">
                  <span className="text-mist-400">{r.label ?? r.metric} </span>
                  <span className="font-mono font-medium">{r.value.toFixed(r.unit === "bar" ? 2 : 1)} {r.unit}</span>
                </span>
              ))}
            </div>
          )}
          <h4 className="mt-5 mb-2 text-xs font-medium uppercase tracking-wider text-mist-400">Service history</h4>
          <ul className="space-y-1.5">
            {d.serviceHistory.length === 0 && <li className="text-sm text-mist-400">No previous visits recorded.</li>}
            {d.serviceHistory.map((h) => (
              <li key={h.reference} className="flex flex-wrap items-baseline gap-x-3 text-sm">
                <span className="w-20 shrink-0 font-mono text-xs text-mist-400">{new Date(h.date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" })}</span>
                <span className="min-w-0 flex-1">{h.title}</span>
                <span className="text-xs text-mist-400">{h.engineer.split(" ")[0]} · {h.hours?.toFixed(1)} h</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

function LibraryCard({ d }: { d: JobDetail }) {
  const doc = d.library[0];
  const [open, setOpen] = useState(false);
  if (!doc) return null;
  return (
    <Card title={<span className="inline-flex items-center gap-2"><span className="grid size-6 place-items-center rounded-md bg-teal-400/15 text-xs text-teal-400">L</span>Library</span>}
      aside={<span className="text-xs text-mist-400">{doc.code} · {doc.revision}</span>}>
      <p className="font-medium">{doc.title}</p>
      <p className="mt-1 text-sm text-mist-300">{doc.summary}</p>
      {open && (
        <>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-relaxed marker:text-mist-400">
            {doc.steps.map((s) => <li key={s}>{s}</li>)}
          </ol>
          {doc.safety_notes.length > 0 && (
            <ul className="mt-3 space-y-1 rounded-xl bg-amber-400/10 p-3 text-sm text-amber-400">
              {doc.safety_notes.map((s) => <li key={s}>⚠ {s}</li>)}
            </ul>
          )}
        </>
      )}
      <button onClick={() => setOpen(!open)} className="mt-2 min-h-11 text-sm font-medium text-teal-400">{open ? "Hide procedure" : "Open procedure"}</button>
    </Card>
  );
}

function Screen({ children }: { children: ReactNode }) {
  return <div className="space-y-4 pb-36 sm:pb-6">{children}</div>;
}

// ------------------------------------------------------------------ 1. Prepare

export function PrepareStep({ d, record, busy, error }: StepProps) {
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const tpl = d.checklists.pre_journey;
  const certsOk = d.certifications.every((c) => c.valid);
  const toCollect = d.parts.filter((p) => !p.ok);
  return (
    <Screen>
      <JobSummary d={d} />
      <Card title="Parts for this job" aside={<span className="text-xs text-mist-400">Van {d.engineer.van}</span>}>
        {d.parts.length === 0 && <p className="text-sm text-mist-400">No parts expected for this job.</p>}
        <ul className="space-y-2">
          {d.parts.map((p) => (
            <li key={p.code} className={`flex flex-wrap items-center gap-3 rounded-xl px-3 py-3 ${p.ok ? "bg-ink-850" : "bg-amber-400/10"}`}>
              <span className={`grid size-7 shrink-0 place-items-center rounded-full ${p.ok ? "bg-teal-400 text-ink-950" : "bg-amber-400 text-ink-950"}`}>{p.ok ? <Tick /> : "!"}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm">{p.description} <span className="text-mist-400">× {p.needed}</span></span>
                <span className={`text-xs ${p.ok ? "text-mist-400" : "text-amber-400"}`}>{p.ok ? `${p.onVan} on van` : "Collect from trade counter"} · {p.code}</span>
              </span>
              {!p.ok && (
                <SecondaryButton disabled={busy} onClick={() => void record("part_collected", { data: { catalogueCode: p.code, quantity: p.needed - p.onVan } })}>
                  Collected
                </SecondaryButton>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Tools">
        <div className="flex flex-wrap gap-2">{d.tools.map((t) => <span key={t} className="rounded-lg bg-ink-850 px-3 py-1.5 text-sm">{t}</span>)}</div>
      </Card>
      <Card title="Your certifications for this job">
        <ul className="space-y-2">
          {d.certifications.map((c) => (
            <li key={c.type} className="flex items-center gap-3 text-sm">
              <span className={`grid size-6 place-items-center rounded-full ${c.valid ? "bg-teal-400/15 text-teal-400" : "bg-rose-400/15 text-rose-400"}`}>{c.valid ? <Tick className="size-3.5" /> : "✕"}</span>
              <span className="flex-1">{c.label}</span>
              <span className={`text-xs ${!c.valid ? "text-rose-400" : (c.daysLeft ?? 999) < 30 ? "text-amber-400" : "text-mist-400"}`}>
                {c.expiresOn ? `${c.valid ? "valid to" : "expired"} ${new Date(c.expiresOn).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : "not held"}
              </span>
            </li>
          ))}
        </ul>
      </Card>
      <Card title={tpl.name}>
        <Checklist tpl={tpl} answers={answers} setAnswers={setAnswers} />
        <DefectLink />
      </Card>
      <ErrorNote message={error} />
      <PrimaryAction label="Complete pre-journey check" busy={busy}
        disabled={!allChecked(tpl, answers) || !certsOk}
        hint={!certsOk ? "A required certification is not valid. Call the helpdesk before travelling."
          : toCollect.length ? `${toCollect.length} part${toCollect.length > 1 ? "s" : ""} to collect from the trade counter on the way` : undefined}
        onClick={() => void record("checklist_done", { data: { phase: "pre_journey", answers } })} />
    </Screen>
  );
}

// ------------------------------------------------------------------ 2. Travel

export function TravelStep({ d, record, busy, error }: StepProps) {
  const now = useNow();
  const eta = new Date(now + d.travel.etaMinutes * 60_000);
  const first = d.engineer.name.split(" ")[0];
  return (
    <Screen>
      <MapPlaceholder d={d} />
      <Card>
        <div className="grid grid-cols-3 gap-3 text-center">
          <div><div className="text-2xl font-semibold">{d.travel.distanceKm.toFixed(1)}</div><div className="text-xs text-mist-400">km</div></div>
          <div><div className="text-2xl font-semibold">{d.travel.etaMinutes}</div><div className="text-xs text-mist-400">min</div></div>
          <div><div className="text-2xl font-semibold text-teal-400">{time(eta.toISOString())}</div><div className="text-xs text-mist-400">arrive by</div></div>
        </div>
      </Card>
      <Card title={`${d.site.customer} will see`}>
        <div className="rounded-2xl rounded-tl-sm bg-ink-850 p-4">
          <p className="text-[15px]"><strong>{first} is on the way</strong> to {d.site.name}.</p>
          <p className="mt-1 text-sm text-mist-300">Arriving about {time(eta.toISOString())} at the {d.accessPoint.label.toLowerCase()}.</p>
        </div>
        <p className="mt-2 text-xs text-mist-400">Sent when you start travel. Simulated in the prototype: no message leaves the system.</p>
      </Card>
      <ErrorNote message={error} />
      <PrimaryAction label="Start travel" busy={busy} onClick={() => void record("travel_start")} />
    </Screen>
  );
}

// ------------------------------------------------------------------ 3. Arrive

export function ArriveStep({ d, record, busy, error, setError, locationMode, setLocationMode }: StepProps) {
  const [outside, setOutside] = useState<{ distanceM: number; geofenceM: number } | null>(null);
  const started = firstEvent(d, "travel_start");
  const eta = started ? new Date(new Date(started.occurredAt).getTime() + d.travel.etaMinutes * 60_000) : null;
  const first = d.engineer.name.split(" ")[0];

  const arrive = async (opts?: RecordOptions) => {
    setOutside(null);
    try {
      await record("arrived", opts);
    } catch (err) {
      if (err instanceof ApiError && err.body.code === "outside_geofence") {
        setError(null);
        setOutside({ distanceM: Number(err.body.distanceM), geofenceM: Number(err.body.geofenceM) });
      } else throw err;
    }
  };

  return (
    <Screen>
      <div className="flex items-center gap-3 rounded-card border border-teal-400/30 bg-teal-400/10 p-4">
        <span className="relative flex size-3"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-teal-400 opacity-60" /><span className="relative inline-flex size-3 rounded-full bg-teal-400" /></span>
        <div className="text-sm">
          <p className="font-medium">On the way since {time(started?.occurredAt)} · ETA {time(eta?.toISOString())}</p>
          <p className="text-mist-300">Customer sees “{first} is on the way”</p>
        </div>
      </div>
      <MapPlaceholder d={d} travelling />
      <AccessPointCard d={d} />
      <LocationSource mode={locationMode} setMode={setLocationMode} />
      {outside && (
        <div className="rounded-card border border-amber-400/40 bg-amber-400/10 p-4">
          <p className="font-medium text-amber-400">
            You are {outside.distanceM >= 1000 ? `${(outside.distanceM / 1000).toFixed(1)} km` : `${outside.distanceM} m`} from the {d.accessPoint.label.toLowerCase()}
          </p>
          <p className="mt-1 text-sm text-mist-300">Arrival is checked against a {outside.geofenceM} m geofence. Arrivals recorded outside it are flagged for review.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <SecondaryButton disabled={busy} onClick={() => { setLocationMode("simulated"); void arrive({ forceSimulated: true }); }}>Use simulated location (demo)</SecondaryButton>
            <SecondaryButton disabled={busy} onClick={() => void arrive({ data: { acknowledgeOutsideGeofence: true } })}>Record anyway (flagged)</SecondaryButton>
          </div>
        </div>
      )}
      <ErrorNote message={error} />
      <PrimaryAction label="Confirm arrival" busy={busy} onClick={() => void arrive()} />
    </Screen>
  );
}

// ------------------------------------------------------------------ 4. Checklist

export function ChecklistStep({ d, record, busy, error }: StepProps) {
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const tpl = d.checklists.pre_task;
  const remaining = tpl.items.filter((i) => i.required && !answers[i.key]).length;
  return (
    <Screen>
      <Card title={`${tpl.name} · ${d.asset.tag}`}>
        <p className="mb-4 text-sm text-mist-300">Complete before touching the {ASSET_LABEL[d.asset.type]?.toLowerCase()}. Work stays locked until every required check is ticked.</p>
        <Checklist tpl={tpl} answers={answers} setAnswers={setAnswers} />
      </Card>
      <ErrorNote message={error} />
      <PrimaryAction label={remaining ? `${remaining} check${remaining > 1 ? "s" : ""} to go` : "Confirm safety checks"} busy={busy}
        disabled={remaining > 0} onClick={() => void record("checklist_done", { data: { phase: "pre_task", answers } })} />
    </Screen>
  );
}

// ------------------------------------------------------------------ 5. Work

function PhotoTile({ kind, event, onFile, busy }: { kind: "before" | "after"; event?: JobEvent; onFile: (f: File) => void; busy: boolean }) {
  const id = `photo-${kind}`;
  return (
    <label htmlFor={id} className={`relative grid aspect-[4/3] cursor-pointer place-items-center overflow-hidden rounded-xl border ${event ? "border-teal-400/40" : "border-dashed border-ink-600"} bg-ink-850`}>
      {event ? (
        <img src={`/api/attachments/${String(event.payload.attachment_id)}`} alt={`${kind} photo`} className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <span className="text-center text-sm text-mist-300"><span className="block text-2xl">＋</span>{kind === "before" ? "Before photo" : "After photo"}</span>
      )}
      {event && <span className="absolute bottom-2 left-2 rounded-md bg-ink-950/80 px-2 py-0.5 text-xs">{kind === "before" ? "Before" : "After"} ✓</span>}
      <input id={id} data-testid={id} type="file" accept="image/*" capture="environment" className="sr-only" disabled={busy}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
    </label>
  );
}

export function WorkStep({ d, record, busy, error, setError }: StepProps) {
  const now = useNow(15_000);
  const started = firstEvent(d, "work_start");
  const [readings, setReadings] = useState<Record<string, string>>({});
  const [partCode, setPartCode] = useState("");
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState("");
  const used = d.events.filter((e) => e.type === "part_used");
  const notes = d.events.filter((e) => e.type === "note_added");
  const recorded = d.events.filter((e) => e.type === "reading_recorded");
  const photo = (k: string) => d.events.find((e) => e.type === "photo_added" && e.payload.kind === k);
  const stockItem = d.vanStock.find((p) => p.code === partCode);
  const suggested = useMemo(() => new Set(d.parts.map((p) => p.code)), [d.parts]);

  if (!started) {
    return (
      <Screen>
        <AssetPanel d={d} />
        <LibraryCard d={d} />
        <ErrorNote message={error} />
        <PrimaryAction label="Start work" busy={busy} onClick={() => void record("work_start")} />
      </Screen>
    );
  }

  const addPhoto = async (kind: "before" | "after", file: File) => {
    try {
      const dataUrl = await imageToDataUrl(file);
      await record("photo_added", { data: { kind, dataUrl } });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Screen>
      <div className="flex items-center justify-between rounded-card border border-ink-700/60 bg-ink-900 px-5 py-4">
        <div>
          <p className="text-xs text-mist-400">Working since {time(started.occurredAt)}</p>
          <p className="text-2xl font-semibold tracking-tight">{duration(now - new Date(started.occurredAt).getTime())}</p>
        </div>
        <span className="text-right text-xs text-mist-400">Time comes from<br />events, not typed</span>
      </div>
      <AssetPanel d={d} compact />
      <LibraryCard d={d} />

      <Card title="Readings">
        <div className="space-y-2">
          {d.asset.readingMetrics.map((m) => {
            const last = [...recorded].reverse().find((r) => r.payload.metric === m.metric);
            return (
              <div key={m.metric} className="flex items-center gap-2">
                <label htmlFor={`r-${m.metric}`} className="min-w-0 flex-1 text-sm">{m.label}{last && <span className="block text-xs text-teal-400">Recorded {String(last.payload.value)} {m.unit}</span>}</label>
                <input id={`r-${m.metric}`} inputMode="decimal" value={readings[m.metric] ?? ""} placeholder={m.unit}
                  onChange={(e) => setReadings({ ...readings, [m.metric]: e.target.value })}
                  className="min-h-12 w-24 rounded-xl border border-ink-600 bg-ink-850 px-3 text-right font-mono" />
                <SecondaryButton disabled={busy || !readings[m.metric] || !Number.isFinite(Number(readings[m.metric]))}
                  onClick={() => void record("reading_recorded", { data: { metric: m.metric, value: Number(readings[m.metric]) } }).then((r) => r && setReadings({ ...readings, [m.metric]: "" }))}>Save</SecondaryButton>
              </div>
            );
          })}
        </div>
      </Card>

      <Card title="Parts used" aside={<span className="text-xs text-mist-400">From van {d.engineer.van}</span>}>
        {used.length > 0 && (
          <ul className="mb-3 space-y-1.5">
            {used.map((u) => (
              <li key={u.id} className="flex items-center gap-2 text-sm">
                <span className="text-teal-400"><Tick className="size-3.5" /></span>
                <span className="flex-1">{d.vanStock.find((p) => p.code === u.payload.catalogue_code)?.description ?? String(u.payload.catalogue_code)} × {String(u.payload.quantity)}</span>
                <span className="text-xs text-mist-400">{String(u.payload.van_quantity_after)} left</span>
              </li>
            ))}
          </ul>
        )}
        <select value={partCode} onChange={(e) => { setPartCode(e.target.value); setQty(1); }} aria-label="Part"
          className="min-h-12 w-full rounded-xl border border-ink-600 bg-ink-850 px-3 text-[15px]">
          <option value="">Choose a part from the van…</option>
          {d.vanStock.filter((p) => suggested.has(p.code)).length > 0 && (
            <optgroup label="Expected for this job">
              {d.vanStock.filter((p) => suggested.has(p.code)).map((p) => <option key={p.code} value={p.code}>{p.description} ({p.quantity})</option>)}
            </optgroup>
          )}
          <optgroup label="Everything on the van">
            {d.vanStock.filter((p) => !suggested.has(p.code)).map((p) => <option key={p.code} value={p.code}>{p.description} ({p.quantity})</option>)}
          </optgroup>
        </select>
        {stockItem && (
          <div className="mt-3 flex items-center gap-2">
            <button aria-label="Fewer" onClick={() => setQty(Math.max(1, qty - 1))} className="min-h-12 min-w-12 rounded-xl bg-ink-800 text-lg">−</button>
            <span className="w-10 text-center font-mono text-lg">{qty}</span>
            <button aria-label="More" onClick={() => setQty(Math.min(stockItem.quantity, qty + 1))} className="min-h-12 min-w-12 rounded-xl bg-ink-800 text-lg">+</button>
            <SecondaryButton className="ml-auto" disabled={busy}
              onClick={() => void record("part_used", { data: { catalogueCode: partCode, quantity: qty } }).then((r) => r && setPartCode(""))}>Use part</SecondaryButton>
          </div>
        )}
      </Card>

      <Card title="Notes">
        {notes.map((n) => <p key={n.id} className="mb-2 rounded-xl bg-ink-850 p-3 text-sm"><span className="mr-2 font-mono text-xs text-mist-400">{time(n.occurredAt)}</span>{String(n.payload.text)}</p>)}
        <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="What did you find and do?" aria-label="Note"
          className="w-full rounded-xl border border-ink-600 bg-ink-850 p-3 text-[15px]" />
        <div className="mt-2 flex justify-end">
          <SecondaryButton disabled={busy || !note.trim()} onClick={() => void record("note_added", { data: { text: note } }).then((r) => r && setNote(""))}>Add note</SecondaryButton>
        </div>
      </Card>

      <Card title="Photos">
        <div className="grid grid-cols-2 gap-3">
          <PhotoTile kind="before" event={photo("before")} busy={busy} onFile={(f) => void addPhoto("before", f)} />
          <PhotoTile kind="after" event={photo("after")} busy={busy} onFile={(f) => void addPhoto("after", f)} />
        </div>
      </Card>

      <ErrorNote message={error} />
      <PrimaryAction label="Finish work" busy={busy} disabled={!photo("before") || !photo("after")}
        hint={!photo("before") || !photo("after") ? "Add a before and an after photo to finish" : undefined}
        onClick={() => void record("work_end")} />
    </Screen>
  );
}

// ------------------------------------------------------------------ 6. Sign off

export function SignOffStep({ d, record, busy, error }: StepProps) {
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const [name, setName] = useState("");
  const [signature, setSignature] = useState<string | null>(null);
  const tpl = d.checklists.post_task;
  const postDone = d.progress.checklists.post_task;
  const arrived = firstEvent(d, "arrived");
  const used = d.events.filter((e) => e.type === "part_used");
  const ready = (postDone || allChecked(tpl, answers)) && name.trim().length >= 2 && !!signature;

  const signOff = async () => {
    if (!postDone) {
      const r = await record("checklist_done", { data: { phase: "post_task", answers } });
      if (!r) return;
    }
    await record("signed_off", { data: { customerName: name.trim(), signatureDataUrl: signature } });
  };

  return (
    <Screen>
      <Card title="Summary for the customer">
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div><dt className="text-xs text-mist-400">Arrived</dt><dd>{time(arrived?.occurredAt)}</dd></div>
          <div><dt className="text-xs text-mist-400">Work</dt><dd>{time(firstEvent(d, "work_start")?.occurredAt)}–{time(firstEvent(d, "work_end")?.occurredAt)}</dd></div>
          <div className="col-span-2"><dt className="text-xs text-mist-400">Parts used</dt>
            <dd>{used.length ? used.map((u) => `${String(u.payload.catalogue_code)} × ${String(u.payload.quantity)}`).join(", ") : "None"}</dd></div>
        </dl>
      </Card>
      <Card title={tpl.name}>
        {postDone ? <p className="text-sm text-teal-400">✓ Post-task check recorded</p> : <Checklist tpl={tpl} answers={answers} setAnswers={setAnswers} />}
      </Card>
      <Card title="Customer sign-off">
        <label htmlFor="customer-name" className="mb-1 block text-xs text-mist-400">Customer name</label>
        <input id="customer-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off"
          className="mb-4 min-h-12 w-full rounded-xl border border-ink-600 bg-ink-850 px-3 text-[15px]" />
        <SignaturePad onChange={setSignature} disabled={busy} />
      </Card>
      <ErrorNote message={error} />
      <PrimaryAction label="Sign off" busy={busy} disabled={!ready} onClick={() => void signOff()}
        hint={!ready ? "Checks, customer name and signature needed" : undefined} />
    </Screen>
  );
}

// ------------------------------------------------------------------ 7. Leave

export function LeaveStep({ d, record, busy, error }: StepProps) {
  const now = useNow();
  const arrived = firstEvent(d, "arrived");
  const signed = firstEvent(d, "signed_off");
  return (
    <Screen>
      <Card title="Ready to leave">
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div><dt className="text-xs text-mist-400">Signed by</dt><dd>{String(signed?.payload.customer_name ?? "")}</dd></div>
          <div><dt className="text-xs text-mist-400">On site so far</dt><dd>{arrived ? duration(now - new Date(arrived.occurredAt).getTime()) : "–"}</dd></div>
          <div className="col-span-2"><dt className="text-xs text-mist-400">Access point</dt><dd>{d.accessPoint.label} · <span className="font-mono text-teal-400">{d.accessPoint.threeWords}</span></dd></div>
        </dl>
        <p className="mt-3 text-xs text-mist-400">Leave the site as you found it. Departure time and location are recorded when you confirm.</p>
      </Card>
      <ErrorNote message={error} />
      <PrimaryAction label="Confirm departure" busy={busy} onClick={() => void record("departed")} />
    </Screen>
  );
}

export function CompleteStep({ d, onNext, nextLabel }: { d: JobDetail; onNext: () => void; nextLabel: string }) {
  const t = d.timeOnSite;
  const onSite = t?.arrived_at && t.departed_at ? new Date(t.departed_at).getTime() - new Date(t.arrived_at).getTime() : 0;
  return (
    <Screen>
      <div className="rounded-card border border-teal-400/30 bg-teal-400/10 p-6 text-center">
        <span className="mx-auto mb-3 grid size-14 place-items-center rounded-full bg-teal-400 text-ink-950 shadow-[0_0_30px_-4px_var(--color-teal-400)]"><Tick className="size-7" /></span>
        <h2 className="text-xl font-semibold">Job complete</h2>
        <p className="mt-1 text-sm text-mist-300">{d.job.reference} · {d.site.name}</p>
      </div>
      <Card>
        <dl className="grid grid-cols-3 gap-3 text-center text-sm">
          <div><dt className="text-xs text-mist-400">Arrived</dt><dd className="text-lg font-semibold">{time(t?.arrived_at)}</dd></div>
          <div><dt className="text-xs text-mist-400">Left</dt><dd className="text-lg font-semibold">{time(t?.departed_at)}</dd></div>
          <div><dt className="text-xs text-mist-400">On site</dt><dd className="text-lg font-semibold text-teal-400">{duration(onSite)}</dd></div>
        </dl>
        <p className="mt-3 text-center text-xs text-mist-400">Derived from {d.events.length} recorded events. Nothing was typed in.</p>
      </Card>
      <PrimaryAction label={nextLabel} onClick={onNext} />
    </Screen>
  );
}
