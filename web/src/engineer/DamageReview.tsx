// The engineer's review of what the AI found on their van photos (Prompt 21a), used by the photo check and the
// handover. Every mark the AI suggests is shown with the photo before and after, and the engineer agrees, corrects
// or rejects it; they can add marks it missed. Nothing is saved here: the screen saves the decisions with the photos.
import { useState } from "react";
import { dateTime } from "../manager/format";
import { DECISION_LABEL, KIND_LABEL, KINDS, LOW_CONFIDENCE, markText, PANEL_LABEL, PANELS, VIEW_LABEL, type Added, type AiFinding, type Decision } from "../fleet/damage";

const field = "min-h-11 w-full rounded-xl border border-ink-700 bg-ink-900 px-3 text-sm";

function BeforeAfter({ before, beforeAt, after, label }: { before: string | null; beforeAt: string | null; after: string; label: string }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <figure>
        {before ? <img src={before} alt={`${label} before`} className="aspect-[8/5] w-full rounded-lg bg-ink-950 object-cover" />
          : <div className="grid aspect-[8/5] w-full place-items-center rounded-lg bg-ink-950 px-2 text-center text-xs text-mist-400">No earlier photo</div>}
        <figcaption className="mt-1 text-xs text-mist-400">Before{beforeAt ? ` · ${dateTime(beforeAt)}` : ""}</figcaption>
      </figure>
      <figure>
        <img src={after} alt={`${label} now`} className="aspect-[8/5] w-full rounded-lg bg-ink-950 object-cover ring-1 ring-amber-400/40" />
        <figcaption className="mt-1 text-xs text-mist-400">Now</figcaption>
      </figure>
    </div>
  );
}

function MarkFields({ value, onChange, views }: { value: Partial<Added>; onChange: (v: Partial<Added>) => void; views?: string[] }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {views && (
        <label className="col-span-2 text-xs text-mist-400">Photo
          <select className={`${field} mt-1`} value={value.view ?? ""} onChange={(e) => onChange({ ...value, view: e.target.value, panel: value.panel ?? e.target.value })} data-testid="mark-view">
            {views.map((v) => <option key={v} value={v}>{VIEW_LABEL[v] ?? v}</option>)}
          </select>
        </label>
      )}
      <label className="text-xs text-mist-400">Panel
        <select className={`${field} mt-1`} value={value.panel ?? ""} onChange={(e) => onChange({ ...value, panel: e.target.value })} data-testid="mark-panel">
          {PANELS.map((p) => <option key={p} value={p}>{PANEL_LABEL[p]}</option>)}
        </select>
      </label>
      <label className="text-xs text-mist-400">What
        <select className={`${field} mt-1`} value={value.kind ?? ""} onChange={(e) => onChange({ ...value, kind: e.target.value })} data-testid="mark-kind">
          {KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
        </select>
      </label>
      <label className="col-span-2 text-xs text-mist-400">Where on the panel
        <input className={`${field} mt-1`} value={value.location ?? ""} maxLength={200} placeholder="e.g. sliding door, lower edge" onChange={(e) => onChange({ ...value, location: e.target.value })} data-testid="mark-location" />
      </label>
      <label className="col-span-2 flex min-h-11 items-center gap-3 text-sm text-mist-300">
        <input type="checkbox" className="size-5 accent-teal-400" checked={value.isNew !== false} onChange={(e) => onChange({ ...value, isNew: e.target.checked })} data-testid="mark-new" />
        New since the last check
      </label>
    </div>
  );
}

export function DamageReview({ findings, decisions, onDecide, added, onAdd, onRemoveAdded, photos, beforeUrl, views }: {
  findings: AiFinding[];
  decisions: Record<string, Decision>;
  onDecide: (d: Decision) => void;
  added: Added[];
  onAdd: (a: Added) => void;
  onRemoveAdded: (i: number) => void;
  /** The photos just taken, by view (data URLs). */
  photos: Record<string, string>;
  beforeUrl: (photoId: string) => string;
  /** Views a mark can be added on (the photos taken). */
  views: string[];
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Partial<Added>>({});
  const [adding, setAdding] = useState<Partial<Added> | null>(null);

  return (
    <div data-testid="damage-review">
      {findings.length === 0 ? (
        <p className="rounded-xl bg-ink-850 px-4 py-3 text-sm text-mist-300" data-testid="ai-none">The AI found no damage in these photos. If you can see any, add it below.</p>
      ) : (
        <ul className="space-y-3">
          {findings.map((f) => {
            const d = decisions[f.id];
            const low = f.confidence < LOW_CONFIDENCE;
            return (
              <li key={f.id} className={`rounded-2xl border p-3 ${d ? "border-ink-700 bg-ink-900" : "border-amber-400/40 bg-ink-900"} ${low && !d ? "opacity-70" : ""}`} data-testid="ai-finding">
                <BeforeAfter before={f.beforePhotoId ? beforeUrl(f.beforePhotoId) : null} beforeAt={f.beforeAt} after={photos[f.view] ?? ""} label={VIEW_LABEL[f.view] ?? f.view} />
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{markText(f)}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs ${f.isNew ? "bg-amber-400/15 text-amber-400" : "bg-ink-800 text-mist-300"}`}>{f.isNew ? "New" : "Already there"}</span>
                </div>
                <div className="mt-2 flex items-center gap-2 text-xs text-mist-400">
                  <span className="h-1.5 w-20 overflow-hidden rounded-full bg-ink-800" aria-hidden="true"><span className={`block h-full ${low ? "bg-mist-400" : "bg-teal-400"}`} style={{ width: `${Math.round(f.confidence * 100)}%` }} /></span>
                  <span>{Math.round(f.confidence * 100)}% sure{low ? " · low confidence" : ""}</span>
                </div>
                {f.reason && <p className="mt-1 text-xs text-mist-400">{f.reason}</p>}
                {editing === f.id ? (
                  <div className="mt-3 space-y-2">
                    <MarkFields value={draft} onChange={setDraft} />
                    <div className="flex gap-2">
                      <button type="button" className="min-h-11 flex-1 rounded-xl bg-teal-400 px-3 text-sm font-semibold text-ink-950" data-testid="finding-save-change"
                        onClick={() => { onDecide({ id: f.id, decision: "changed", panel: draft.panel, kind: draft.kind, location: draft.location, isNew: draft.isNew !== false }); setEditing(null); }}>Use my correction</button>
                      <button type="button" className="min-h-11 rounded-xl bg-ink-800 px-3 text-sm text-mist-300" onClick={() => setEditing(null)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 grid grid-cols-3 gap-2" role="group" aria-label="Your decision">
                    {([["agreed", "Agree"], ["changed", "Change"], ["rejected", "Not damage"]] as const).map(([k, label]) => (
                      <button key={k} type="button" aria-pressed={d?.decision === k} data-testid={`finding-${k}`}
                        onClick={() => {
                          if (k === "changed") { setDraft({ panel: d?.panel ?? f.panel, kind: d?.kind ?? f.kind, location: d?.location ?? f.location, isNew: d?.isNew ?? f.isNew }); setEditing(f.id); }
                          else onDecide({ id: f.id, decision: k });
                        }}
                        className={`min-h-11 rounded-xl px-2 text-sm ${d?.decision === k ? (k === "rejected" ? "bg-ink-700 text-mist-100" : "bg-teal-400/15 text-teal-400") : "bg-ink-850 text-mist-300"}`}>{label}</button>
                    ))}
                  </div>
                )}
                {d && editing !== f.id && <p className="mt-2 text-xs text-mist-400">{DECISION_LABEL[d.decision]}{d.decision === "changed" ? `: ${markText({ kind: d.kind ?? f.kind, panel: d.panel ?? f.panel, location: d.location })}` : ""}</p>}
              </li>
            );
          })}
        </ul>
      )}

      {added.length > 0 && (
        <ul className="mt-3 space-y-2">
          {added.map((a, i) => (
            <li key={i} className="flex min-h-12 items-center gap-3 rounded-xl bg-ink-850 px-3 text-sm" data-testid="added-mark">
              <span className="flex-1">{markText(a)}{a.isNew === false ? " · already there" : " · new"}</span>
              <button type="button" className="min-h-11 rounded-lg px-3 text-xs text-mist-300" onClick={() => onRemoveAdded(i)}>Remove</button>
            </li>
          ))}
        </ul>
      )}

      {adding ? (
        <div className="mt-3 space-y-2 rounded-2xl border border-ink-700 bg-ink-900 p-3">
          <MarkFields value={adding} onChange={setAdding} views={views} />
          <div className="flex gap-2">
            <button type="button" className="min-h-11 flex-1 rounded-xl bg-teal-400 px-3 text-sm font-semibold text-ink-950" data-testid="mark-add-confirm"
              onClick={() => { if (adding.view && adding.panel && adding.kind) { onAdd({ view: adding.view, panel: adding.panel, kind: adding.kind, location: adding.location, isNew: adding.isNew !== false }); setAdding(null); } }}>Add this mark</button>
            <button type="button" className="min-h-11 rounded-xl bg-ink-800 px-3 text-sm text-mist-300" onClick={() => setAdding(null)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button type="button" className="mt-3 min-h-11 w-full rounded-xl border border-dashed border-ink-600 px-3 text-sm text-mist-300" data-testid="mark-add"
          onClick={() => setAdding({ view: views[0], panel: views[0] === "load_area" ? "load_area" : views[0], kind: "scrape", isNew: true })}>
          {findings.length ? "Add damage the AI missed" : "Add damage you can see"}
        </button>
      )}
    </div>
  );
}
