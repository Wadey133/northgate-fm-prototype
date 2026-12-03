// Fleet F3c (Prompt 21a) on the laptop. On the van page: the damage register (each mark once, when it was first seen
// and how) and the latest photo checks, each finding with the photos before and after and what the AI suggested
// against what the engineer decided. On Fleet home: new damage confirmed in the last 14 days. Both update live.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { getJson } from "../api";
import { useLive } from "../live";
import { Card, Pill } from "../ui/kit";
import { ago, dateTime } from "../manager/format";
import { plateClass } from "./types";
import { DECISION_LABEL, KIND_LABEL, markText, PANEL_LABEL, type RecentDamage, type SavedFinding, type VanDamage as Data } from "./damage";

const photo = (id: string) => `/api/fleet/van-photos/${id}`;
const SOURCE: Record<string, string> = { photo_check: "Photo check", handover: "Handover", inspection: "Inspection lane", gate: "Camera gate" };
const ANALYSER: Record<string, string> = { claude: "AI checked", stand_in: "Stand-in checked (test)", by_hand: "Marked by hand" };

function BeforeAfter({ f }: { f: SavedFinding }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <figure>
        {f.beforePhotoId ? <img src={photo(f.beforePhotoId)} alt={`${PANEL_LABEL[f.panel] ?? f.panel} before`} className="aspect-[8/5] w-full rounded-lg bg-ink-950 object-cover" />
          : <div className="grid aspect-[8/5] w-full place-items-center rounded-lg bg-ink-950 text-xs text-mist-400">No earlier photo</div>}
        <figcaption className="mt-1 text-xs text-mist-400">Before{f.beforeAt ? ` · ${dateTime(f.beforeAt)}` : ""}</figcaption>
      </figure>
      <figure>
        <img src={photo(f.photoId)} alt={`${PANEL_LABEL[f.panel] ?? f.panel} after`} className="aspect-[8/5] w-full rounded-lg bg-ink-950 object-cover ring-1 ring-amber-400/40" />
        <figcaption className="mt-1 text-xs text-mist-400">After</figcaption>
      </figure>
    </div>
  );
}

/** What the AI said, when the engineer changed or rejected it. */
function AiSaid({ f }: { f: SavedFinding }) {
  const ai = f.aiSuggestion;
  if (!ai || f.decision === "agreed") return null;
  return <p className="mt-1 text-xs text-mist-400">AI suggested: {markText({ kind: String(ai.kind), panel: String(ai.panel), location: String(ai.location ?? "") })}, {Math.round(Number(ai.confidence) * 100)}% sure{ai.is_new ? ", new" : ", already there"}</p>;
}

export function VanDamage({ vanId }: { vanId: string }) {
  const [d, setD] = useState<Data | null>(null);
  const load = useCallback(() => getJson<Data>(`/api/fleet/vans/${vanId}/damage`).then(setD).catch(() => undefined), [vanId]);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "van_photo_checks" || c.table === "van_handovers" || c.table === "van_inspections")) void load(); });
  if (!d) return null;
  return (
    <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="van-damage">
      <Card title="Damage on record" aside={<span className="text-xs text-mist-400">{d.register.length} mark{d.register.length === 1 ? "" : "s"}</span>}>
        {d.register.length === 0 ? <p className="text-sm text-mist-400">No damage on record.</p> : (
          <ul className="-mx-5 divide-y divide-ink-800" data-testid="damage-register">
            {d.register.map((m) => (
              <li key={`${m.panel}-${m.kind}`} className="flex items-center gap-3 px-5 py-2.5">
                {m.photoId ? <img src={photo(m.photoId)} alt="" className="h-10 w-16 shrink-0 rounded-md bg-ink-950 object-cover" /> : <span className="h-10 w-16 shrink-0 rounded-md bg-ink-950" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{KIND_LABEL[m.kind] ?? m.kind} on the {(PANEL_LABEL[m.panel] ?? m.panel).toLowerCase()}{m.note ? <span className="text-mist-400"> · {m.note}</span> : null}</span>
                  <span className="block truncate text-xs text-mist-400">First seen {dateTime(m.firstSeen)} · {SOURCE[m.source]} · {m.who}{m.foundBy === "ai" ? " · found by the AI" : ""}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Photo checks" aside={<span className="text-xs text-mist-400">by the driver, any time</span>}>
        {d.checks.length === 0 ? <p className="text-sm text-mist-400">No photo checks yet.</p> : (
          <ul className="space-y-4" data-testid="photo-checks">
            {d.checks.map((c) => (
              <li key={c.id}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="text-xs text-mist-400">{dateTime(c.at)}</span>
                  <span>{c.who}</span>
                  <span className="text-xs text-mist-400">{c.photos.length} photo{c.photos.length === 1 ? "" : "s"} · {c.odometer.toLocaleString("en-GB")} miles</span>
                  <Pill tone={c.analyser === "by_hand" ? "neutral" : "teal"}>{ANALYSER[c.analyser]}</Pill>
                </div>
                {c.analyserNote && <p className="mt-0.5 text-xs text-mist-400">{c.analyserNote}</p>}
                {c.findings.length === 0 ? <p className="mt-1 text-xs text-mist-400">No damage found.</p> : (
                  <ul className="mt-2 space-y-3">
                    {c.findings.map((f) => (
                      <li key={f.id} className={f.decision === "rejected" ? "opacity-60" : ""} data-testid="check-finding">
                        {f.isNew && f.decision !== "rejected" && <BeforeAfter f={f} />}
                        <p className={`mt-1.5 text-sm ${f.isNew && f.decision !== "rejected" ? "text-amber-400" : ""}`}>{markText(f)}{f.decision === "rejected" ? "" : f.isNew ? " · new" : " · already there"}</p>
                        <p className="text-xs text-mist-400">{DECISION_LABEL[f.decision]}{f.confidence !== null ? ` · AI ${Math.round(f.confidence * 100)}% sure` : ""}</p>
                        <AiSaid f={f} />
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** Fleet home: new damage found on photo checks and handovers in the last 14 days. */
export function NewDamage() {
  const [items, setItems] = useState<RecentDamage[] | null>(null);
  const load = useCallback(() => getJson<{ findings: RecentDamage[] }>("/api/fleet/damage/recent").then((r) => setItems(r.findings)).catch(() => undefined), []);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "van_photo_checks" || c.table === "van_handovers")) void load(); });
  if (!items) return null;
  return (
    <section className="mt-4 rounded-card border border-ink-700/60 bg-ink-900" data-testid="new-damage">
      <header className="flex items-baseline gap-3 border-b border-ink-800 px-5 py-4">
        <h2 className="flex-1 text-sm font-medium text-mist-300">New damage on photo checks</h2>
        <span className="text-xs text-mist-400">last 14 days · each one confirmed by the driver</span>
        <span className={`text-2xl font-semibold tracking-tight ${items.length ? "text-amber-400" : "text-teal-400"}`}>{items.length}</span>
      </header>
      {items.length === 0 ? <p className="px-5 py-6 text-sm text-mist-400">No new damage reported.</p> : (
        <ul className="grid gap-px bg-ink-800 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]">
          {items.map((f) => (
            <li key={f.id} className="bg-ink-900 p-4" data-testid="new-damage-item">
              <Link to={`/fleet/vans/${f.vanId}`} className="mb-2 flex min-h-11 items-center gap-3">
                <span className={plateClass()}>{f.registration}</span>
                <span className="min-w-0 flex-1 truncate text-sm">{f.who} <span className="text-mist-400">· {f.depot}</span></span>
                <span className="shrink-0 text-xs text-mist-400">{ago(f.at)}</span>
              </Link>
              <BeforeAfter f={f} />
              <p className="mt-2 text-sm text-amber-400">{markText(f)}</p>
              <p className="text-xs text-mist-400">{DECISION_LABEL[f.decision]}{f.confidence !== null ? ` · AI ${Math.round(f.confidence * 100)}% sure` : ""}</p>
              <AiSaid f={f} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
