// Fleet F3c part 2 (Prompt 21b) on the laptop: the camera gate. On Fleet home, the latest passes and any plate
// that matched no van (held, never guessed). On a pass's page: every angle, the plate as read, the lane's tread and
// weight, and the review: the gate's own findings or our AI's, each agreed, corrected or rejected by the fleet
// manager, who can add marks both missed. Updates live.
import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Pill, SecondaryButton } from "../ui/kit";
import { ago, dateTime } from "../manager/format";
import { plateClass } from "./types";
import { DECISION_LABEL, markText, VIEW_LABEL, type Added, type Analysis, type Decision } from "./damage";
import { DamageReview } from "../engineer/DamageReview";

export interface GatePass {
  id: string; provider: string; eventId: string; plate: string; direction: "in" | "out"; capturedAt: string; receivedAt: string; angles: number; lane: string; depot: string;
  tread: { fl: number; fr: number; rl: number; rr: number } | null; weightKg: number | null;
  providerFindings: { angle: string; panel: string; kind: string; size_mm: number | null; location: string; confidence: number }[]; bodySha256: string;
  match: { vanId: string; registration: string; method: "plate" | "by_hand"; reason: string | null; by: string; at: string; inspectionId: string | null } | null;
}
interface GateDetail extends GatePass {
  photos: { angle: string; photoId: string | null; sha256: string }[];
  findings: { id: string; panel: string; kind: string; sizeMm: number | null; location: string; isNew: boolean; source: string; decision: string; confidence: number | null; view: string; who: string; at: string }[];
  reviewed: boolean; providerFindingsIn: "inspection" | "review"; mayConfirm: boolean; aiAvailable: boolean;
}
const field = "min-h-11 w-full rounded-xl border border-ink-700 bg-ink-900 px-3 text-sm";
const imgUrl = (pass: string, p: { angle: string; photoId: string | null }) => (p.photoId ? `/api/fleet/van-photos/${p.photoId}` : `/api/fleet/gate/${pass}/held/${p.angle}`);
const PROVIDER_DECISION: Record<string, string> = { agreed: "Gate found it, fleet manager agreed", changed: "Gate found it, fleet manager corrected it", rejected: "Gate suggested it, fleet manager said not damage" };

/** Fleet home: the latest gate passes and the plates that matched no van. */
export function GatePanel() {
  const [d, setD] = useState<{ recent: GatePass[]; exceptions: GatePass[] } | null>(null);
  const load = useCallback(() => getJson<{ recent: GatePass[]; exceptions: GatePass[] }>("/api/fleet/gate").then(setD).catch(() => undefined), []);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "gate_passes" || c.table === "gate_pass_matches")) void load(); });
  if (!d) return null;
  return (
    <section className="mt-4 rounded-card border border-ink-700/60 bg-ink-900" data-testid="gate-panel">
      <header className="flex items-baseline gap-3 border-b border-ink-800 px-5 py-4">
        <h2 className="flex-1 text-sm font-medium text-mist-300">Camera gate</h2>
        <span className="hidden text-xs text-mist-400 sm:inline">plate read, every angle photographed, on the way in and out</span>
        {d.exceptions.length > 0 && <Pill tone="amber">{d.exceptions.length} plate{d.exceptions.length === 1 ? "" : "s"} not matched</Pill>}
      </header>
      {d.exceptions.length > 0 && (
        <ul className="divide-y divide-ink-800 border-b border-ink-800" data-testid="gate-exceptions">
          {d.exceptions.map((g) => (
            <li key={g.id}>
              <Link to={`/fleet/gate/${g.id}`} className="flex min-h-14 items-center gap-3 px-5 py-2.5 hover:bg-ink-850">
                <span className="rounded-md border border-amber-400/60 px-2 py-1 font-mono text-sm text-amber-400">{g.plate}</span>
                <span className="min-w-0 flex-1 truncate text-sm">No van with this plate <span className="text-mist-400">· {g.lane} · {ago(g.capturedAt)}</span></span>
                <span className="text-xs text-teal-400">Say which van</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {d.recent.filter((g) => g.match).length === 0 ? <p className="px-5 py-6 text-sm text-mist-400">No passes yet.</p> : (
        <ul className="divide-y divide-ink-800">
          {d.recent.filter((g) => g.match).slice(0, 5).map((g) => (
            <li key={g.id}>
              <Link to={`/fleet/gate/${g.id}`} className="flex min-h-12 items-center gap-3 px-5 py-2 hover:bg-ink-850" data-testid="gate-pass">
                <span className={plateClass()}>{g.match!.registration}</span>
                <span className="min-w-0 flex-1 truncate text-sm">{g.direction === "in" ? "In" : "Out"} · {g.lane} <span className="text-mist-400">· {g.angles} angles{g.providerFindings.length ? ` · ${g.providerFindings.length} mark${g.providerFindings.length === 1 ? "" : "s"} suggested` : ""}</span></span>
                <span className="shrink-0 text-xs text-mist-400">{ago(g.capturedAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function GatePassPage() {
  const { id = "" } = useParams();
  const [d, setD] = useState<GateDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reg, setReg] = useState("");
  const [why, setWhy] = useState("");
  const [use, setUse] = useState<"provider" | "ai" | "by_hand" | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [added, setAdded] = useState<Added[]>([]);

  const load = useCallback(async () => {
    try {
      setD(await getJson<GateDetail>(`/api/fleet/gate/${id}`));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [id]);
  useEffect(() => { void load(); window.scrollTo({ top: 0 }); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "gate_pass_matches")) void load(); });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); setError(null); } catch (err) { setError(err instanceof ApiError ? err.message : "Could not do that"); } finally { setBusy(false); }
  };
  const match = () => run(async () => { await postJson(`/api/fleet/gate/${id}/match`, { registration: reg, reason: why }); await load(); });
  const start = (how: "provider" | "ai" | "by_hand") => run(async () => {
    setDecisions({}); setAdded([]);
    if (how === "by_hand") { setAnalysis({ available: true, analysisId: null, analyser: null, model: null, note: null, findings: [] }); setUse(how); return; }
    setAnalysis(await postJson<Analysis>(`/api/fleet/gate/${id}/check`, { use: how }));
    setUse(how);
  });
  const save = () => run(async () => {
    await postJson(`/api/fleet/gate/${id}/findings`, { use, analysisId: analysis?.analysisId ?? null, decisions: Object.values(decisions), added });
    setUse(null); setAnalysis(null); await load();
  });

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <div className="mx-auto max-w-5xl p-6 text-sm text-mist-400">Loading…</div>;
  const photos = Object.fromEntries(d.photos.map((p) => [p.angle, imgUrl(d.id, p)]));
  const undecided = (analysis?.findings ?? []).filter((f) => !decisions[f.id]).length;

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6" data-testid="gate-pass-page">
      <Link to="/fleet" className="inline-flex min-h-11 items-center text-sm text-mist-400 hover:text-mist-100">← Fleet</Link>
      <header className="mt-2 flex flex-wrap items-center gap-3">
        {d.match ? <Link to={`/fleet/vans/${d.match.vanId}`} className="inline-flex min-h-11 min-w-11 items-center"><span className={plateClass()}>{d.match.registration}</span></Link>
          : <span className="rounded-md border border-amber-400/60 px-2 py-1 font-mono text-sm text-amber-400">{d.plate}</span>}
        <h1 className="min-w-0 flex-1 text-xl font-semibold tracking-tight">{d.direction === "in" ? "In" : "Out"} through {d.lane}</h1>
        <span className="text-sm text-mist-400">{dateTime(d.capturedAt)}</span>
      </header>
      <p className="mt-1 text-sm text-mist-400">
        Sent by {d.provider} (event {d.eventId}), signature checked · plate read as <span className="font-mono">{d.plate}</span>
        {d.match ? ` · ${d.match.method === "plate" ? "matched by the plate" : `matched by ${d.match.by}: ${d.match.reason}`}` : " · no van has this plate"}
      </p>
      <ErrorNote message={error} />

      {!d.match && (
        <Card title="Which van was it?" className="mt-4">
          <p className="text-sm text-mist-300">The plate matched no van, so the photos are held here and nothing was guessed. Say which van it was and how you know.</p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
            <input value={reg} onChange={(e) => setReg(e.target.value.toUpperCase())} placeholder="Registration" className={`${field} font-mono`} data-testid="gate-match-reg" />
            <input value={why} onChange={(e) => setWhy(e.target.value)} placeholder="How you know (for example: mud over the last letter, the depot's gate log)" className={field} data-testid="gate-match-why" />
            <button onClick={match} disabled={busy || reg.trim().length < 2 || why.trim().length < 5} data-testid="gate-match"
              className="min-h-11 rounded-xl bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:bg-ink-700 disabled:text-mist-400">Match</button>
          </div>
        </Card>
      )}

      <Card title="Every angle" className="mt-4" aside={<span className="text-xs text-mist-400">{d.photos.length} images, write-once with their SHA-256</span>}>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" data-testid="gate-angles">
          {d.photos.map((p) => (
            <li key={p.angle}>
              <img src={imgUrl(d.id, p)} alt={VIEW_LABEL[p.angle] ?? p.angle} className="aspect-[8/5] w-full rounded-lg bg-ink-950 object-cover" />
              <p className="mt-1 truncate text-xs text-mist-400">{VIEW_LABEL[p.angle] ?? p.angle} · <span className="font-mono">{p.sha256.slice(0, 10)}…</span></p>
            </li>
          ))}
        </ul>
        {d.tread && (
          <p className="mt-3 text-sm text-mist-300">Lane readings: tread {d.tread.fl} / {d.tread.fr} / {d.tread.rl} / {d.tread.rr} mm (front left, front right, rear left, rear right) · {d.weightKg?.toLocaleString("en-GB")} kg
            {d.match?.inspectionId ? " · recorded as the monthly inspection" : ""}</p>
        )}
      </Card>

      {d.match && (
        <Card title="Damage at this pass" className="mt-4" aside={d.reviewed ? <Pill tone="teal">Reviewed</Pill> : undefined}>
          {d.providerFindings.length > 0 && (
            <div className="mb-3">
              <p className="text-sm text-mist-300">The gate's own software suggested:</p>
              <ul className="mt-1 space-y-1 text-sm">
                {d.providerFindings.map((f, i) => <li key={i}>{markText({ kind: f.kind, panel: f.panel, location: f.location, sizeMm: f.size_mm })} <span className="text-xs text-mist-400">· {Math.round(f.confidence * 100)}% sure</span></li>)}
              </ul>
              {d.providerFindingsIn === "inspection" && <p className="mt-1 text-xs text-mist-400">Recorded with the monthly inspection, as the lane's scanner findings always were: the misuse check compares them with what was reported.</p>}
            </div>
          )}
          {d.findings.length > 0 && (
            <ul className="space-y-2" data-testid="gate-findings">
              {d.findings.map((f) => (
                <li key={f.id} className={`text-sm ${f.decision === "rejected" ? "opacity-60" : ""}`}>
                  <span className={f.isNew && f.decision !== "rejected" ? "text-amber-400" : ""}>{markText(f)}{f.decision === "rejected" ? "" : f.isNew ? " · new" : " · already there"}</span>
                  <span className="block text-xs text-mist-400">{f.source === "provider" ? PROVIDER_DECISION[f.decision] : (DECISION_LABEL[f.decision] ?? f.decision).replace("engineer", "fleet manager")} · {f.who} · {dateTime(f.at)}</span>
                </li>
              ))}
            </ul>
          )}
          {!d.reviewed && d.mayConfirm && !use && (
            <div className="flex flex-wrap gap-2">
              {d.providerFindings.length > 0 && d.providerFindingsIn === "review" && <SecondaryButton onClick={() => start("provider")} disabled={busy}>Review the gate's findings</SecondaryButton>}
              <SecondaryButton onClick={() => start("ai")} disabled={busy}>{busy ? "Checking…" : "Check with the AI"}</SecondaryButton>
              <SecondaryButton onClick={() => start("by_hand")} disabled={busy}>Mark damage by hand</SecondaryButton>
            </div>
          )}
          {use && analysis && (
            <div className="mt-3">
              {analysis.note && <p className="mb-2 text-sm text-amber-400">{analysis.note}</p>}
              {use !== "by_hand" && analysis.findings.length === 0 && !analysis.note && <p className="mb-2 text-sm text-mist-300" data-testid="gate-none">No damage found.</p>}
              <DamageReview findings={analysis.findings} decisions={decisions} onDecide={(x) => setDecisions((m) => ({ ...m, [x.id]: x }))}
                added={added} onAdd={(a) => setAdded((l) => [...l, a])} onRemoveAdded={(i) => setAdded((l) => l.filter((_, j) => j !== i))}
                photos={photos} beforeUrl={(pid) => `/api/fleet/van-photos/${pid}`} views={d.photos.map((p) => p.angle)} />
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={save} disabled={busy || undecided > 0} data-testid="gate-save"
                  className="min-h-12 rounded-xl bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:bg-ink-700 disabled:text-mist-400">
                  {undecided ? `Decide on ${undecided} more` : "Save the review"}
                </button>
                <SecondaryButton onClick={() => { setUse(null); setAnalysis(null); }} disabled={busy}>Cancel</SecondaryButton>
              </div>
            </div>
          )}
          {!d.reviewed && !use && !d.mayConfirm && <p className="text-sm text-mist-400">Confirming damage needs van_damage.confirm.</p>}
          {d.reviewed && d.findings.every((f) => f.decision === "rejected") && <p className="text-sm text-mist-400">No damage confirmed at this pass.</p>}
          {!d.reviewed && !d.findings.length && !use && <p className="mt-2 text-xs text-mist-400">{d.aiAvailable ? "The AI compares the four sides with the van's earlier photos." : "AI damage detection needs an Anthropic API key (ANTHROPIC_API_KEY in .env)."}</p>}
        </Card>
      )}
    </div>
  );
}
