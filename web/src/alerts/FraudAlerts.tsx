import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { ErrorNote, Pill, Tick } from "../ui/kit";
import { ago, dateTime, money } from "../manager/format";
import { useModuleOn } from "../modules";

type Ev = Record<string, unknown>;
interface Alert {
  id: string; type: string; severity: "low" | "medium" | "high" | "critical"; status: string; title: string; summary: string; evidence: Ev;
  raisedAt: string; assignedTo: string | null; assignedAt: string | null; resolution: string | null; resolutionNote: string | null; resolvedAt: string | null;
  resolvedBy: string | null; jobReference: string | null; invoiceNumber: string | null; customer: string | null;
  history: { action: string; note: string | null; by: string; reviewer: string | null; at: string }[];
}
interface Reviewer { id: string; name: string; role: string }

const num = (v: unknown) => Number(v);
const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`);

/** Plots the site's access points, the 200 m zone and where the arrival was recorded, in metres (not a map tile). */
function MiniMap({ evidence }: { evidence: Ev }) {
  const aps = (evidence.access_points as { label: string; lat: number; lng: number }[] | null) ?? [];
  const arrivals = (evidence.arrivals as { lat: number; lng: number; distance_m: number; at: string }[] | null) ?? [];
  const origin = aps[0];
  if (!origin) return null;
  const lat0 = num(origin.lat), lng0 = num(origin.lng);
  const toXY = (lat: number, lng: number) => ({ x: (num(lng) - lng0) * Math.cos((lat0 * Math.PI) / 180) * 111_320, y: (num(lat) - lat0) * 110_540 });
  const pts = arrivals.map((a) => ({ ...a, ...toXY(a.lat, a.lng) }));
  const extent = Math.max(300, ...pts.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y)))) * 1.2;
  const W = 340, H = 220, s = (Math.min(W, H) / 2 - 16) / extent;
  const sx = (x: number) => W / 2 + x * s, sy = (y: number) => H / 2 - y * s;
  const r200 = Math.max(3, 200 * s);
  return (
    <figure className="rounded-xl bg-ink-850 p-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Arrival position against the site's 200 metre zone">
        {[-2, -1, 0, 1, 2].map((i) => (
          <g key={i} stroke="var(--color-ink-800)" strokeWidth={1}>
            <line x1={0} x2={W} y1={H / 2 + (i * H) / 5} y2={H / 2 + (i * H) / 5} />
            <line y1={0} y2={H} x1={W / 2 + (i * W) / 5} x2={W / 2 + (i * W) / 5} />
          </g>
        ))}
        <circle cx={sx(0)} cy={sy(0)} r={r200} fill="color-mix(in oklab, var(--color-teal-400) 14%, transparent)" stroke="var(--color-teal-400)" strokeWidth={1.5} />
        {pts.map((p, i) => (
          <g key={i}>
            <line x1={sx(0)} y1={sy(0)} x2={sx(p.x)} y2={sy(p.y)} stroke="var(--color-amber-400)" strokeWidth={1.5} strokeDasharray="5 4" />
            <circle cx={sx(p.x)} cy={sy(p.y)} r={6} fill="var(--color-amber-400)" stroke="var(--color-ink-850)" strokeWidth={2} />
            <text x={(sx(0) + sx(p.x)) / 2 + 6} y={(sy(0) + sy(p.y)) / 2 - 6} className="fill-amber-400 text-[12px] font-medium">{km(num(p.distance_m))}</text>
          </g>
        ))}
        <circle cx={sx(0)} cy={sy(0)} r={5} fill="var(--color-teal-400)" stroke="var(--color-ink-850)" strokeWidth={2} />
      </svg>
      <figcaption className="flex flex-wrap gap-x-4 gap-y-1 px-1 pt-1 text-[11px] text-mist-400">
        <span><span className="mr-1 inline-block size-2 rounded-full bg-teal-400" />{origin.label} (200 m zone)</span>
        <span><span className="mr-1 inline-block size-2 rounded-full bg-amber-400" />Arrival recorded</span>
        <span>Positions to scale, in metres; not a map tile</span>
      </figcaption>
    </figure>
  );
}

function TimeClaimEvidence({ e }: { e: Ev }) {
  const work = e.work as { start: string; end: string; hours: string };
  const arrivals = (e.arrivals as { seq: number; at: string; distance_m: number; method: string; accuracy_m: string; device: string; hash: string }[] | null) ?? [];
  const invoiced = (e.invoiced as { invoice_number: string; line: string; amount: string }[] | null) ?? [];
  return (
    <div className="grid gap-4 lg:grid-cols-[340px_minmax(0,1fr)]">
      <MiniMap evidence={e} />
      <div className="min-w-0 space-y-3 text-sm">
        <p className="text-mist-300">{String(e.rule)}</p>
        <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1">
          <dt className="text-mist-400">Work claimed</dt><dd>{dateTime(work.start)} to {dateTime(work.end)} ({work.hours} h)</dd>
          {arrivals.map((a) => [
            <dt key={`k${a.seq}`} className="text-mist-400">Arrival #{a.seq}</dt>,
            <dd key={`v${a.seq}`} className="min-w-0">{dateTime(a.at)} · <strong className="text-amber-400">{km(num(a.distance_m))} away</strong> · {a.method} ±{a.accuracy_m} m · {a.device}<span className="block truncate font-mono text-[11px] text-mist-400" title={a.hash}>{a.hash}</span></dd>,
          ])}
          {invoiced.map((i, n) => [
            <dt key={`ik${n}`} className="text-mist-400">Billed</dt>,
            <dd key={`iv${n}`}><Link to={`/records/invoices/${i.invoice_number}`} className="font-mono text-teal-400">{i.invoice_number}</Link> · {i.line} · {money(num(i.amount))}</dd>,
          ])}
        </dl>
      </div>
    </div>
  );
}

function ApprovalLimitEvidence({ e }: { e: Ev }) {
  const limit = num(e.limit), net = num(e.net_total), from = num(e.band_from);
  const ccy = typeof e.currency === "string" ? e.currency : "GBP";
  const pct = (v: number) => `${Math.max(0, Math.min(100, ((v - limit * 0.8) / (limit * 0.25)) * 100))}%`;
  const lines = (e.lines as { line: string; type: string; total: string; recorded_unit_cost: string | null; catalogue_unit_cost: string | null; over_catalogue_pct: string | null }[] | null) ?? [];
  return (
    <div className="space-y-4 text-sm">
      <p className="text-mist-300">{String(e.rule)}</p>
      <div>
        <div className="relative h-8 rounded-lg bg-ink-850" aria-label={`Net ${money(net, ccy)} against the ${money(limit, ccy)} limit`}>
          <div className="absolute inset-y-0 rounded-md bg-amber-400/15" style={{ left: pct(from), width: `calc(${pct(limit)} - ${pct(from)})` }} />
          <div className="absolute inset-y-0 w-0.5 bg-rose-400" style={{ left: pct(limit) }} />
          <div className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-400 ring-2 ring-ink-850" style={{ left: pct(net) }} />
        </div>
        <div className="mt-1 flex justify-between text-[11px] text-mist-400">
          <span>{money(limit * 0.8, ccy)}</span><span className="text-amber-400">Net {money(net, ccy)} · {money(num(e.gap), ccy)} under</span><span className="text-rose-400">Limit {money(limit, ccy)}</span>
        </div>
      </div>
      <ul className="divide-y divide-ink-800 rounded-xl bg-ink-850 px-3">
        {lines.map((l, i) => (
          <li key={i} className="flex flex-wrap items-baseline gap-x-3 py-2">
            <span className="min-w-0 flex-1">{l.line}</span>
            {l.over_catalogue_pct !== null && num(l.over_catalogue_pct) > 0 && (
              <span className="text-xs text-amber-400">cost {money(num(l.recorded_unit_cost), ccy)} vs catalogue {money(num(l.catalogue_unit_cost), ccy)} (+{l.over_catalogue_pct}%)</span>
            )}
            <span className="font-mono">{money(num(l.total), ccy)}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-mist-400">Approved by {String(e.approved_by)} on {dateTime(String(e.approved_at))}, with no second approver.</p>
    </div>
  );
}

function GenericEvidence({ e }: { e: Ev }) {
  const { rule, ...rest } = e;
  return (
    <div className="space-y-2 text-sm">
      <p className="text-mist-300">{String(rule ?? "")}</p>
      <dl className="grid grid-cols-[10rem_minmax(0,1fr)] gap-x-3 gap-y-1">
        {Object.entries(rest).map(([k, v]) => [
          <dt key={`k${k}`} className="text-mist-400">{k.replace(/_/g, " ")}</dt>,
          <dd key={`v${k}`} className="min-w-0 break-words">{typeof v === "object" ? JSON.stringify(v) : String(v)}</dd>,
        ])}
      </dl>
    </div>
  );
}

function AlertRow({ a, reviewers, scope, onChanged }: { a: Alert; reviewers: Reviewer[]; scope: string; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"assign" | "explain" | null>(null);
  const [reviewer, setReviewer] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const closed = a.status === "resolved" || a.status === "dismissed";

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (mode === "assign") await postJson(`/api/alerts/${a.id}/assign`, { scope, reviewerId: reviewer, note });
      else await postJson(`/api/alerts/${a.id}/explain`, { scope, note });
      setMode(null);
      setNote("");
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={`px-5 py-4 ${closed ? "opacity-70" : ""}`} data-alert={a.type}>
      <div className="flex flex-wrap items-start gap-3">
        <Pill tone={a.severity === "high" || a.severity === "critical" ? "rose" : "amber"}>{a.severity === "high" ? "High" : a.severity === "medium" ? "Medium" : a.severity}</Pill>
        <div className="min-w-0 flex-1">
          <p className="font-medium">{a.title}</p>
          <p className="mt-0.5 text-sm text-mist-300">{a.summary}</p>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-mist-400">
            <span>Raised {ago(a.raisedAt)}</span>
            {a.customer && <span>{a.customer}</span>}
            {a.jobReference && <Link to={`/records/jobs/${a.jobReference}`} className="inline-flex min-h-11 items-center font-mono text-teal-400 hover:underline">{a.jobReference}</Link>}
            {a.invoiceNumber && <Link to={`/records/invoices/${a.invoiceNumber}`} className="inline-flex min-h-11 items-center font-mono text-teal-400 hover:underline">{a.invoiceNumber}</Link>}
            {a.assignedTo && !closed && <span className="text-amber-400">Reviewer: {a.assignedTo}</span>}
            {closed && <span className="text-teal-400"><Tick className="mr-1 inline size-3" />Explained by {a.resolvedBy}: “{a.resolutionNote}”</span>}
          </p>
        </div>
        <button onClick={() => setOpen(!open)} aria-expanded={open} className="min-h-11 px-2 text-sm text-teal-400" data-testid="alert-evidence-toggle">
          {open ? "Hide evidence" : "Evidence"}
        </button>
      </div>

      {open && (
        <div className="mt-4 rounded-xl border border-ink-800 bg-ink-950/40 p-4" data-testid="alert-evidence">
          {a.type === "fraud_time_claim" ? <TimeClaimEvidence e={a.evidence} /> : a.type === "fraud_approval_limit" ? <ApprovalLimitEvidence e={a.evidence} /> : <GenericEvidence e={a.evidence} />}
          {a.history.length > 0 && (
            <ul className="mt-4 space-y-1 border-t border-ink-800 pt-3 text-xs text-mist-400">
              {a.history.map((h, i) => <li key={i}>{dateTime(h.at)} · {h.by} {h.action === "assigned" ? `assigned ${h.reviewer}` : "marked it explained"}{h.note ? `: “${h.note}”` : ""}</li>)}
            </ul>
          )}
        </div>
      )}

      {!closed && (
        <div className="mt-3">
          {mode === null ? (
            <div className="flex flex-wrap gap-2">
              <button onClick={() => setMode("assign")} className="min-h-11 rounded-xl border border-ink-600 bg-ink-850 px-4 text-sm">Assign reviewer</button>
              <button onClick={() => setMode("explain")} className="min-h-11 rounded-xl border border-ink-600 bg-ink-850 px-4 text-sm">Mark as explained</button>
            </div>
          ) : (
            <div className="space-y-2 rounded-xl bg-ink-850 p-3">
              {mode === "assign" && (
                <select value={reviewer} onChange={(e) => setReviewer(e.target.value)} aria-label="Reviewer" className="min-h-11 w-full rounded-lg border border-ink-600 bg-ink-900 px-3 text-sm">
                  <option value="">Choose a reviewer…</option>
                  {reviewers.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.role.replace("_", " ")})</option>)}
                </select>
              )}
              <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} aria-label={mode === "assign" ? "Note for the reviewer" : "Explanation"}
                placeholder={mode === "assign" ? "Note for the reviewer (optional)" : "What explains this? (required, kept permanently)"}
                className="w-full rounded-lg border border-ink-600 bg-ink-900 p-3 text-sm" />
              <ErrorNote message={error} />
              <div className="flex justify-end gap-2">
                <button onClick={() => { setMode(null); setError(null); }} className="min-h-11 px-4 text-sm text-mist-300">Cancel</button>
                <button onClick={() => void submit()} disabled={busy || (mode === "assign" ? !reviewer : note.trim().length < 10)}
                  className="min-h-11 rounded-xl bg-ink-700 px-4 text-sm font-medium text-teal-400 disabled:opacity-40">
                  {mode === "assign" ? "Assign" : "Mark as explained"}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** A calm but noticeable card of fraud alerts. Scope "manager" follows "Acting as"; "board" sees every customer. */
export function FraudAlerts({ scope, refreshKey }: { scope: "manager" | "board"; refreshKey?: unknown }) {
  return useModuleOn("assurance") ? <FraudAlertsCard scope={scope} refreshKey={refreshKey} /> : null;
}

function FraudAlertsCard({ scope, refreshKey }: { scope: "manager" | "board"; refreshKey?: unknown }) {
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [reviewers, setReviewers] = useState<Reviewer[]>([]);
  const load = useCallback(() => getJson<{ alerts: Alert[] }>(`/api/alerts?scope=${scope}`).then((r) => setAlerts(r.alerts)).catch(() => undefined), [scope]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => { getJson<{ reviewers: Reviewer[] }>("/api/alerts/reviewers").then((r) => setReviewers(r.reviewers)).catch(() => undefined); }, []);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "alerts")) void load(); });
  if (!alerts) return null;
  const openCount = alerts.filter((a) => a.status === "open" || a.status === "acknowledged").length;
  return (
    <section className={`mb-6 overflow-hidden rounded-card border bg-ink-900 ${openCount ? "border-amber-400/40" : "border-ink-700/60"}`} data-testid="fraud-alerts">
      <header className="flex flex-wrap items-center gap-3 border-b border-ink-800 px-5 py-3">
        <span className={`size-2 rounded-full ${openCount ? "bg-amber-400" : "bg-teal-400"}`} />
        <h2 className="text-sm font-medium">{openCount ? `${openCount} fraud check${openCount === 1 ? "" : "s"} need${openCount === 1 ? "s" : ""} review` : "Fraud checks: nothing needs review"}</h2>
        <span className="ml-auto text-xs text-mist-400">Checked continuously as events arrive</span>
      </header>
      {alerts.length > 0 && <ul className="divide-y divide-ink-800">{alerts.map((a) => <AlertRow key={a.id} a={a} reviewers={reviewers} scope={scope} onChanged={() => void load()} />)}</ul>}
    </section>
  );
}
