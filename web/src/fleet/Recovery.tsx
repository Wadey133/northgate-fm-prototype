// Fleet F3c part 2 (Prompt 21b) on the laptop: recovering the cost of new van damage. On Fleet home, the cases still
// to decide; on a case's page, the mark before and after, who had the van in between, what the AI or the gate
// suggested against what the person decided, the decision (an internal recharge to the depot, an insurance claim, a
// third party, or no recovery), the money recovered, the evidence pack and the case's log. Updates live.
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, getJson, postJson, saveText } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Pill, SecondaryButton } from "../ui/kit";
import { ago, currencySymbol, dateShort, dateTime, money } from "../manager/format";
import { plateClass } from "./types";
import { DECISION_LABEL, markText } from "./damage";

export type Route = "recharge" | "insurance" | "third_party" | "none";
export const ROUTE_LABEL: Record<Route, string> = { recharge: "Internal recharge", insurance: "Insurance claim", third_party: "Third party", none: "No recovery" };
const ROUTE_HINT: Record<Route, string> = {
  recharge: "Charged to the depot's budget, for the person who had the van. Never taken from pay.",
  insurance: "A claim on the fleet policy, with the evidence pack.",
  third_party: "Someone else caused it: recovered from them or their insurer.",
  none: "Wear and tear, or not worth recovering.",
};
const STATUS: Record<string, { label: string; tone: "amber" | "teal" | "neutral" }> = {
  to_decide: { label: "To decide", tone: "amber" }, decided: { label: "Decided", tone: "teal" }, recovered: { label: "Recovered", tone: "neutral" }, closed: { label: "Closed", tone: "neutral" },
};
const FOUND_AT: Record<string, string> = { photo_check: "Photo check", handover: "Handover", gate: "Camera gate" };
const EVENT: Record<string, string> = { decided: "Decided", pack_downloaded: "Evidence pack downloaded", recovered: "Recovered", closed: "Closed" };
const photo = (id: string) => `/api/fleet/van-photos/${id}`;
const field = "min-h-11 w-full rounded-xl border border-ink-700 bg-ink-900 px-3 text-sm";
const key = () => `rec-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export interface RecoveryCase {
  findingId: string; vanId: string; registration: string; depot: string; company: string; currency: string; panel: string; kind: string; sizeMm: number | null; location: string;
  foundAt: string; foundBy: string; decision: string; confirmedBy: string; at: string; photoId: string; beforePhotoId: string | null;
  status: "to_decide" | "decided" | "recovered" | "closed"; route: Route | null; estimate: number | null; recovered: number | null; lastAt: string | null;
}
interface RecoveryDetail extends RecoveryCase {
  drivers: { engineerId: string; name: string; from: string; to: string | null }[];
  events: { seq: number; type: string; route: Route | null; driver: string | null; estimate: number | null; recovered: number | null; claimReference: string | null; reason: string; at: string; who: string; hash: string }[];
  mayDecide: boolean; window: { from: string; to: string; hasBefore: boolean }; suggestion: Record<string, unknown> | null; confidence: number | null; guide: number | null;
}

/** Fleet home: new damage whose cost is still to be decided, and the latest decisions. */
export function DamageToRecover() {
  const [cases, setCases] = useState<RecoveryCase[] | null>(null);
  const load = useCallback(() => getJson<{ cases: RecoveryCase[] }>("/api/fleet/recovery").then((r) => setCases(r.cases)).catch(() => setCases([])), []);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => ["recovery_events", "van_photo_checks", "van_handovers", "gate_passes", "gate_pass_matches"].includes(c.table))) void load(); });
  if (!cases) return null;
  const open = cases.filter((c) => c.status === "to_decide");
  const shown = [...open, ...cases.filter((c) => c.status !== "to_decide")].slice(0, 8);
  return (
    <section className="mt-4 rounded-card border border-ink-700/60 bg-ink-900" data-testid="damage-to-recover">
      <header className="flex items-baseline gap-3 border-b border-ink-800 px-5 py-4">
        <h2 className="flex-1 text-sm font-medium text-mist-300">Damage to recover</h2>
        <span className="hidden text-xs text-mist-400 sm:inline">new marks confirmed by a person · recharge, insurance or third party</span>
        <span className={`text-2xl font-semibold tracking-tight ${open.length ? "text-amber-400" : "text-teal-400"}`}>{open.length}</span>
      </header>
      {shown.length === 0 ? <p className="px-5 py-6 text-sm text-mist-400">No new damage to recover.</p> : (
        <ul className="divide-y divide-ink-800">
          {shown.map((c) => (
            <li key={c.findingId}>
              <Link to={`/fleet/recovery/${c.findingId}`} className="flex min-h-14 items-center gap-3 px-5 py-2.5 hover:bg-ink-850" data-testid="recovery-case">
                <img src={photo(c.photoId)} alt="" className="h-10 w-16 shrink-0 rounded-md bg-ink-950 object-cover" />
                <span className={plateClass()}>{c.registration}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{markText(c)}</span>
                  <span className="block truncate text-xs text-mist-400">{FOUND_AT[c.foundAt]} · {c.depot} · {ago(c.at)}{c.route ? ` · ${ROUTE_LABEL[c.route]}` : ""}{c.estimate !== null ? ` · ${money(c.estimate, c.currency)}` : ""}</span>
                </span>
                <Pill tone={STATUS[c.status]!.tone}>{STATUS[c.status]!.label}</Pill>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Money({ value, onChange, currency, label }: { value: string; onChange: (v: string) => void; currency: string; label: string }) {
  return (
    <label className="block text-xs text-mist-400">{label}
      <span className="mt-1 flex items-center gap-2">
        <span className="text-sm text-mist-300">{currencySymbol(currency)}</span>
        <input inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} className={field} data-testid={`${label.toLowerCase().split(" ")[0]}-amount`} />
      </span>
    </label>
  );
}

export function RecoveryPage() {
  const { id = "" } = useParams();
  const [d, setD] = useState<RecoveryDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [route, setRoute] = useState<Route | null>(null);
  const [driver, setDriver] = useState("");
  const [estimate, setEstimate] = useState("");
  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState("");
  const [claim, setClaim] = useState("");
  const [purpose, setPurpose] = useState("");

  const load = useCallback(async () => {
    try {
      const r = await getJson<RecoveryDetail>(`/api/fleet/recovery/${id}`);
      setD(r);
      setError(null);
      setEstimate((e) => e || (r.estimate ?? r.guide ?? "").toString());
    } catch (err) {
      setError((err as Error).message);
    }
  }, [id]);
  useEffect(() => { void load(); window.scrollTo({ top: 0 }); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "recovery_events")) void load(); });

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      setError(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save that");
    } finally {
      setBusy(false);
    }
  };
  const decide = () => act(async () => {
    await postJson(`/api/fleet/recovery/${id}/decide`, { route, driverEngineerId: driver || null, estimate: estimate === "" ? null : Number(estimate), reason, idempotencyKey: key() });
    setRoute(null); setReason("");
  });
  const recovered = () => act(async () => {
    await postJson(`/api/fleet/recovery/${id}/recovered`, { amount: Number(amount), claimReference: claim || null, reason, idempotencyKey: key() });
    setAmount(""); setClaim(""); setReason("");
  });
  const close = () => act(async () => {
    await postJson(`/api/fleet/recovery/${id}/close`, { reason, idempotencyKey: key() });
    setReason("");
  });
  const pack = () => act(async () => {
    const r = await postJson<{ fileName: string; file: unknown }>(`/api/fleet/recovery/${id}/evidence-pack`, { purpose });
    saveText(r.fileName, JSON.stringify(r.file, null, 2));
    setPurpose("");
  });

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <div className="mx-auto max-w-5xl p-6 text-sm text-mist-400">Loading…</div>;
  const open = d.status === "to_decide" || d.status === "decided";
  const needsDriver = route === "recharge" && d.drivers.length > 1;
  const canDecide = route !== null && reason.trim().length >= 5 && (route === "none" || estimate !== "") && (!needsDriver || driver !== "");

  return (
    <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6" data-testid="recovery-page">
      <Link to="/fleet" className="inline-flex min-h-11 items-center text-sm text-mist-400 hover:text-mist-100">← Fleet</Link>
      <header className="mt-2 flex flex-wrap items-center gap-3">
        <Link to={`/fleet/vans/${d.vanId}`} className="inline-flex min-h-11 min-w-11 items-center"><span className={plateClass()}>{d.registration}</span></Link>
        <h1 className="min-w-0 flex-1 text-xl font-semibold tracking-tight">{markText(d)}</h1>
        <Pill tone={STATUS[d.status]!.tone}>{STATUS[d.status]!.label}{d.route ? ` · ${ROUTE_LABEL[d.route]}` : ""}</Pill>
      </header>
      <p className="mt-1 text-sm text-mist-400">{d.company === "NGFM-IE" ? "Northgate FM Ireland" : "Northgate FM"} · {d.depot} · {FOUND_AT[d.foundAt]} {dateTime(d.at)} · confirmed by {d.confirmedBy}</p>
      <ErrorNote message={error} />

      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Card title="Before and after">
          <div className="grid grid-cols-2 gap-2">
            <figure>
              {d.beforePhotoId ? <img src={photo(d.beforePhotoId)} alt="Before" className="aspect-[8/5] w-full rounded-lg bg-ink-950 object-cover" />
                : <div className="grid aspect-[8/5] w-full place-items-center rounded-lg bg-ink-950 text-xs text-mist-400">No earlier photo</div>}
              <figcaption className="mt-1 text-xs text-mist-400">Before{d.window.hasBefore ? ` · ${dateTime(d.window.from)}` : ""}</figcaption>
            </figure>
            <figure>
              <img src={photo(d.photoId)} alt="After" className="aspect-[8/5] w-full rounded-lg bg-ink-950 object-cover ring-1 ring-amber-400/40" />
              <figcaption className="mt-1 text-xs text-mist-400">After · {dateTime(d.window.to)}</figcaption>
            </figure>
          </div>
          <p className="mt-3 text-sm">{DECISION_LABEL[d.decision] ?? d.decision}{d.confidence !== null ? ` · ${d.foundBy === "provider" ? "gate" : "AI"} ${Math.round(d.confidence * 100)}% sure` : ""}</p>
          {d.suggestion && d.decision !== "agreed" && (
            <p className="mt-1 text-xs text-mist-400">Suggested: {markText({ kind: String(d.suggestion.kind), panel: String(d.suggestion.panel), location: String(d.suggestion.location ?? "") })}</p>
          )}
        </Card>

        <Card title="Who had the van" aside={<span className="text-xs text-mist-400">{d.window.hasBefore ? "since the earlier photo" : "last 30 days: no earlier photo"}</span>}>
          {d.drivers.length === 0 ? <p className="text-sm text-mist-400">Nobody was assigned to the van in that time.</p> : (
            <ul className="space-y-2" data-testid="recovery-drivers">
              {d.drivers.map((x) => (
                <li key={`${x.engineerId}-${x.from}`} className="flex items-baseline gap-2 text-sm">
                  <span className="flex-1">{x.name}</span>
                  <span className="text-xs text-mist-400">{dateShort(x.from)} to {x.to ? dateShort(x.to) : "now"}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-mist-400">From {dateTime(d.window.from)} to {dateTime(d.window.to)}.</p>
        </Card>
      </div>

      {d.mayDecide && open && (
        <Card title={d.status === "to_decide" ? "Decide the recovery" : "Change the decision"} className="mt-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4" role="radiogroup" aria-label="Recovery route">
            {(Object.keys(ROUTE_LABEL) as Route[]).map((r) => (
              <button key={r} role="radio" aria-checked={route === r} onClick={() => setRoute(r)} data-testid={`route-${r}`}
                className={`min-h-16 rounded-xl border px-3 py-2 text-left transition ${route === r ? "border-teal-400 bg-teal-400/10" : "border-ink-700 hover:bg-ink-850"}`}>
                <span className="block text-sm font-medium">{ROUTE_LABEL[r]}</span>
                <span className="block text-xs text-mist-400">{ROUTE_HINT[r]}</span>
              </button>
            ))}
          </div>
          {route && (
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {needsDriver && (
                <label className="block text-xs text-mist-400">Who it is for
                  <select value={driver} onChange={(e) => setDriver(e.target.value)} className={`mt-1 ${field}`} data-testid="recovery-driver">
                    <option value="">Choose…</option>
                    {d.drivers.map((x) => <option key={x.engineerId} value={x.engineerId}>{x.name}</option>)}
                  </select>
                </label>
              )}
              {route === "recharge" && d.drivers.length === 1 && <p className="self-end text-sm">For {d.drivers[0]!.name}, the only driver in that time.</p>}
              <Money value={estimate} onChange={setEstimate} currency={d.currency} label={route === "none" ? "Estimate (optional)" : "Estimate of the repair"} />
              <label className="block text-xs text-mist-400 sm:col-span-2">Reason
                <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} className={`mt-1 ${field} py-2`} data-testid="recovery-reason"
                  placeholder={d.guide !== null ? `Guide for a ${d.kind.replace("_", " ")}: ${money(d.guide, d.currency)}` : ""} />
              </label>
              <div className="sm:col-span-2">
                <button onClick={decide} disabled={!canDecide || busy} data-testid="recovery-decide"
                  className="min-h-12 w-full rounded-xl bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:bg-ink-700 disabled:text-mist-400 sm:w-auto">
                  Save the decision
                </button>
              </div>
            </div>
          )}
        </Card>
      )}

      {d.mayDecide && d.status === "decided" && (
        <Card title={d.route === "none" ? "Close the case" : "Money recovered"} className="mt-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {d.route !== "none" && <Money value={amount} onChange={setAmount} currency={d.currency} label="Amount recovered" />}
            {d.route === "insurance" && (
              <label className="block text-xs text-mist-400">Claim reference
                <input value={claim} onChange={(e) => setClaim(e.target.value)} className={`mt-1 ${field}`} data-testid="recovery-claim" />
              </label>
            )}
            <label className="block text-xs text-mist-400 sm:col-span-2">Note
              <input value={reason} onChange={(e) => setReason(e.target.value)} className={`mt-1 ${field}`} data-testid="recovery-note" />
            </label>
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              {d.route !== "none" && <SecondaryButton onClick={recovered} disabled={busy || amount === "" || reason.trim().length < 5}>Record as recovered</SecondaryButton>}
              <SecondaryButton onClick={close} disabled={busy || reason.trim().length < 5}>Close the case</SecondaryButton>
            </div>
          </div>
        </Card>
      )}

      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card title="Evidence pack" aside={<span className="text-xs text-mist-400">every download is logged</span>}>
          {d.status === "to_decide" ? <p className="text-sm text-mist-400">Decide the recovery first: the pack shows the decision.</p> : (
            <div className="space-y-2">
              <p className="text-sm text-mist-300">Both photos with their SHA-256, who took them and on which device, the suggestion against the decision, the drivers, the van's log in between and both hash chains checked.</p>
              <input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="Who it is for (for example: the Leeds depot manager)" className={field} data-testid="pack-purpose" />
              <SecondaryButton onClick={pack} disabled={busy || purpose.trim().length < 5} className="w-full">Download the evidence pack</SecondaryButton>
            </div>
          )}
        </Card>
        <Card title="Log" aside={<span className="text-xs text-mist-400">append-only, hash-chained</span>}>
          {d.events.length === 0 ? <p className="text-sm text-mist-400">Nothing decided yet.</p> : (
            <ol className="space-y-3" data-testid="recovery-log">
              {d.events.map((e) => (
                <li key={e.seq} className="text-sm">
                  <span className="font-medium">{EVENT[e.type] ?? e.type}</span>
                  {e.route && <span> · {ROUTE_LABEL[e.route]}</span>}
                  {e.driver && <span> · for {e.driver}</span>}
                  {e.estimate !== null && <span> · estimate {money(e.estimate, d.currency)}</span>}
                  {e.recovered !== null && <span> · {money(e.recovered, d.currency)}</span>}
                  {e.claimReference && <span> · claim {e.claimReference}</span>}
                  <span className="block text-xs text-mist-400">{e.reason} · {e.who} · {dateTime(e.at)} · <span className="font-mono">#{e.seq} {e.hash.slice(0, 10)}…</span></span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </div>
  );
}
