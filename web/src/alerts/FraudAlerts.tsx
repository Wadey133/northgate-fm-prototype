import { useCallback, useEffect, useState, type ReactNode } from "react";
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
  resolvedBy: string | null; jobReference: string | null; invoiceNumber: string | null; customer: string | null; vanId: string | null; vanRegistration: string | null;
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

const sym = (c: unknown) => (c === "EUR" ? "€" : "£");
const VAN_TITLE: Record<string, string> = { door_opened: "Load doors opened", alarm: "Alarm" };

/** Fleet F3a evidence: the rule, then what was found, in plain words. Camera stills open from the clip record. */
function VanEvidence({ type, e }: { type: string; e: Ev }) {
  const rows: [string, ReactNode][] = [];
  if (type === "fraud_van_private_miles") {
    const months = (e.by_month as { month: string; miles: number }[] | null) ?? [];
    const max = Math.max(1, ...months.map((m) => m.miles));
    rows.push(["Engineer", `${String(e.engineer)} · ${String(e.registration)}`]);
    rows.push(["Policy", e.policy === "business_commute" ? "Business and commuting only" : `Private use up to ${String(e.allowance_miles)} miles a year`]);
    rows.push(["So far", `${String(e.private_miles_so_far)} private miles since ${String(e.tax_year_from)} (on ${String(e.days_with_private_miles)} days)`]);
    rows.push(["On course for", `about ${String(e.projected_for_the_year)} miles this tax year`]);
    return (
      <div className="space-y-3 text-sm">
        <p className="text-mist-300">{String(e.rule)}</p>
        <Dl rows={rows} />
        <div className="flex h-24 items-end gap-1.5" aria-label="Private miles by month">
          {months.map((m) => (
            <div key={m.month} className="flex min-w-0 flex-1 flex-col items-center gap-1">
              <span className="text-[10px] text-mist-400">{m.miles}</span>
              <div className="w-full rounded-t bg-amber-400/70" style={{ height: `${(m.miles / max) * 60}px` }} />
              <span className="text-[10px] text-mist-400">{new Date(`${m.month}-01`).toLocaleDateString("en-GB", { month: "short" })}</span>
            </div>
          ))}
        </div>
        <p className="text-xs text-mist-400">{String(e.tax_note)}</p>
      </div>
    );
  }
  if (type === "fraud_van_fuel") {
    const fc = e.forecourt as { name: string; postcode: string; words: string } | null;
    rows.push(["Purchase", `${String(e.transaction)} · ${dateTime(String(e.at))}${e.in_tracking_hours ? "" : " (outside tracking hours)"}`]);
    rows.push(["Bought", `${String(e.quantity)} ${String(e.unit)} ${String(e.product)} · ${sym(e.currency)}${num(e.gross).toFixed(2)}`]);
    rows.push(["Forecourt", fc ? `${fc.name}, ${fc.postcode} · ${fc.words ?? ""}` : "Not in the provider's list"]);
    rows.push(["Van", `${String(e.registration)} · ${String(e.model ?? "")} (${String(e.powertrain ?? "")})`]);
    if (e.engineer) rows.push(["Driver", String(e.engineer)]);
    return (
      <div className="space-y-3 text-sm">
        <p className="text-mist-300">{String(e.rule)}</p>
        <ul className="space-y-1">{((e.reasons as string[]) ?? []).map((r) => <li key={r} className="text-amber-400">• {r}</li>)}</ul>
        <Dl rows={rows} />
      </div>
    );
  }
  if (type === "fraud_van_damage") {
    const items = (e.damage as { panel: string; kind: string; size_mm: number; where?: string }[]) ?? [];
    const h = e.last_handover as { at: string; to: string; damage: { panel: string }[] } | null;
    const defects = (e.defects_reported as { at: string; category: string; description: string }[] | null) ?? [];
    rows.push(["Inspected", `${dateTime(String(e.inspected_at))}${e.previous_inspection_at ? ` (previous ${dateTime(String(e.previous_inspection_at))})` : ""}`]);
    rows.push(["Driver", String(e.engineer ?? "No driver")]);
    rows.push(["Last handover", h ? `${dateTime(h.at)} to ${h.to}: ${h.damage.length ? `noted ${h.damage.map((d) => d.panel.replace("_", " ")).join(", ")}` : "no damage noted"}` : "None recorded"]);
    rows.push(["Defects reported", defects.length ? defects.map((d) => `${dateTime(d.at)}: ${d.description}`).join("; ") : "None since the previous inspection"]);
    return (
      <div className="space-y-3 text-sm">
        <p className="text-mist-300">{String(e.rule)}</p>
        <div className={e.scanner_photo ? "grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]" : ""}>
          {typeof e.scanner_photo === "string" && (
            <figure className="rounded-xl bg-ink-850 p-2">
              <img src={`/api/fleet/van-photos/${e.scanner_photo}`} alt="Drive-through scanner image, damage marked in amber" className="aspect-[2/1] w-full rounded-lg bg-ink-950 object-cover" />
              <figcaption className="px-1 pt-1 text-[11px] text-mist-400">Drive-through scanner · damage marked in amber</figcaption>
            </figure>
          )}
          <div className="min-w-0 space-y-2">
            <ul className="space-y-1">{items.map((d, i) => <li key={i} className="text-amber-400">• {d.kind} on the {d.panel.replace("_", " ")}, about {d.size_mm} mm{d.where ? ` (${d.where})` : ""}</li>)}</ul>
            <Dl rows={rows} />
          </div>
        </div>
      </div>
    );
  }
  if (type === "fraud_van_overload") {
    const pct = Math.min(130, (num(e.weight_kg) / num(e.gross_weight_kg)) * 100);
    return (
      <div className="space-y-3 text-sm">
        <p className="text-mist-300">{String(e.rule)}</p>
        <div className="relative h-8 rounded-lg bg-ink-850" aria-label={`${num(e.weight_kg)} kg against a ${num(e.gross_weight_kg)} kg maximum`}>
          <div className="absolute inset-y-0 left-0 rounded-lg bg-rose-400/25" style={{ width: `${(pct / 130) * 100}%` }} />
          <div className="absolute inset-y-0 w-0.5 bg-teal-400" style={{ left: `${(100 / 130) * 100}%` }} />
        </div>
        <Dl rows={[["Weighbridge", `${num(e.weight_kg).toLocaleString("en-GB")} kg at ${String(e.lane)}, ${dateTime(String(e.inspected_at))}`], ["Legal maximum", `${num(e.gross_weight_kg).toLocaleString("en-GB")} kg`], ["Over by", `${num(e.over_kg)} kg (${String(e.over_pct)}%)`], ["Driver", String(e.engineer ?? "No driver")]]} />
      </div>
    );
  }
  // stock gap / theft
  const parts = (e.parts as { code: string; description: string; short: number; value: number }[]) ?? [];
  const tools = (e.tools as { qr: string; description: string; value: number; currency: string }[]) ?? [];
  const doors = (e.doors_and_alarms as { seq: number; type: string; at: string; hash: string }[] | null) ?? [];
  const clip = e.clip as { id: string; started_at: string; duration_s: number; sha256: string; keep_until: string } | null;
  return (
    <div className="space-y-3 text-sm">
      <p className="text-mist-300">{String(e.rule)}</p>
      <div className={clip ? "grid gap-4 lg:grid-cols-[320px_minmax(0,1fr)]" : ""}>
        {clip && (
          <figure className="rounded-xl bg-ink-850 p-2">
            <img src={`/api/fleet/clips/${clip.id}`} alt="Still from the load-area camera clip" className="aspect-[8/5] w-full rounded-lg bg-ink-950 object-cover" />
            <figcaption className="px-1 pt-1 text-[11px] text-mist-400">Load-area camera · {dateTime(clip.started_at)} · {clip.duration_s} s · kept while this alert is open<span className="block truncate font-mono" title={clip.sha256}>{clip.sha256}</span></figcaption>
          </figure>
        )}
        <div className="min-w-0 space-y-2">
          {doors.map((d) => <p key={d.seq} className="text-rose-400">{VAN_TITLE[d.type] ?? d.type} at {dateTime(d.at)} <span className="font-mono text-[11px] text-mist-400">#{d.seq}</span></p>)}
          <p>Counted {dateTime(String(e.counted_at))} by {String(e.engineer)}{e.previous_count_at ? ` (previous count ${dateTime(String(e.previous_count_at))})` : ""}</p>
          <ul className="divide-y divide-ink-800 rounded-xl bg-ink-850 px-3">
            {parts.map((p) => <li key={p.code} className="flex gap-3 py-2"><span className="min-w-0 flex-1">{p.description}</span><span className="text-amber-400">{p.short} short</span></li>)}
            {tools.map((t) => <li key={t.qr} className="flex gap-3 py-2"><span className="min-w-0 flex-1">{t.description} <span className="font-mono text-xs text-mist-400">{t.qr}</span></span><span className="text-rose-400">missing · {sym(t.currency)}{num(t.value).toFixed(0)}</span></li>)}
          </ul>
          <p className="text-xs text-mist-400">Parts written off at cost: {sym(tools[0]?.currency)}{num(e.parts_value).toFixed(2)}</p>
        </div>
      </div>
    </div>
  );
}

function Dl({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-3 gap-y-1">
      {rows.map(([k, v]) => [<dt key={`k${k}`} className="text-mist-400">{k}</dt>, <dd key={`v${k}`} className="min-w-0 break-words">{v}</dd>])}
    </dl>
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
            {a.vanRegistration && a.vanId && <Link to={`/fleet/vans/${a.vanId}`} className="inline-flex min-h-11 items-center font-mono text-teal-400 hover:underline">{a.vanRegistration}</Link>}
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
          {a.type === "fraud_time_claim" ? <TimeClaimEvidence e={a.evidence} /> : a.type === "fraud_approval_limit" ? <ApprovalLimitEvidence e={a.evidence} />
            : a.type.startsWith("fraud_van_") ? <VanEvidence type={a.type} e={a.evidence} /> : <GenericEvidence e={a.evidence} />}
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

type Scope = "manager" | "board" | "fleet";

/**
 * A calm but noticeable card of fraud alerts. Scope "manager" follows "Acting as"; "board" sees every customer;
 * "fleet" shows the van misuse checks (F3a) to the fleet manager, and to no one else.
 */
export function FraudAlerts({ scope, refreshKey }: { scope: Scope; refreshKey?: unknown }) {
  const on = useModuleOn("assurance");
  return on || scope === "fleet" ? <FraudAlertsCard scope={scope} refreshKey={refreshKey} /> : null;
}

function FraudAlertsCard({ scope, refreshKey }: { scope: Scope; refreshKey?: unknown }) {
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [reviewers, setReviewers] = useState<Reviewer[]>([]);
  const load = useCallback(() => getJson<{ alerts: Alert[] }>(`/api/alerts?scope=${scope}`).then((r) => setAlerts(r.alerts)).catch(() => undefined), [scope]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  useEffect(() => { getJson<{ reviewers: Reviewer[] }>("/api/alerts/reviewers").then((r) => setReviewers(r.reviewers)).catch(() => undefined); }, []);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "alerts")) void load(); });
  if (!alerts) return null;
  const openCount = alerts.filter((a) => a.status === "open" || a.status === "acknowledged").length;
  return (
    <section className={`mb-6 overflow-hidden rounded-card border bg-ink-900 ${openCount ? "border-amber-400/40" : "border-ink-700/60"}`} data-testid={scope === "fleet" ? "misuse-alerts" : "fraud-alerts"}>
      <header className="flex flex-wrap items-center gap-3 border-b border-ink-800 px-5 py-3">
        <span className={`size-2 rounded-full ${openCount ? "bg-amber-400" : "bg-teal-400"}`} />
        <h2 className="text-sm font-medium">{openCount ? `${openCount} ${scope === "fleet" ? "misuse" : "fraud"} check${openCount === 1 ? "" : "s"} need${openCount === 1 ? "s" : ""} review` : `${scope === "fleet" ? "Misuse" : "Fraud"} checks: nothing needs review`}</h2>
        <span className="ml-auto text-xs text-mist-400">{scope === "fleet" ? "Private miles, fuel cards, van checks and break-ins" : "Checked continuously as events arrive"}</span>
      </header>
      {alerts.length > 0 && <ul className="divide-y divide-ink-800">{alerts.map((a) => <AlertRow key={a.id} a={a} reviewers={reviewers} scope={scope} onChanged={() => void load()} />)}</ul>}
    </section>
  );
}
