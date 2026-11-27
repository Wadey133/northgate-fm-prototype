import { useEffect, useState } from "react";
import { getJson } from "../api";
import { EmptyState, Lock, Pill } from "../ui/kit";
import { time, type JobEvent } from "./types";

interface Chain { table_name: string; rows_checked: number; valid: boolean; first_bad_seq: number | null; problem: string | null }

const LABEL: Record<string, string> = {
  checklist_done: "Checklist done", part_collected: "Part collected", reassigned: "Moved to another engineer", travel_start: "Travel started", arrived: "Arrived",
  work_start: "Work started", reading_recorded: "Reading recorded", part_used: "Part used", photo_added: "Photo added",
  note_added: "Note added", work_end: "Work finished", signed_off: "Signed off", departed: "Departed", correction: "Correction",
};

function detail(e: JobEvent): string {
  const p = e.payload;
  switch (e.type) {
    case "checklist_done": return String(p.phase ?? "").replace("_", "-");
    case "part_used":
    case "part_collected": return `${String(p.catalogue_code)} x${String(p.quantity)}`;
    case "reading_recorded": return `${String(p.metric)} = ${String(p.value)}`;
    case "photo_added": return String(p.caption ?? "");
    case "arrived": return `${String(p.distance_m)} m from access point`;
    case "signed_off": return String(p.customer_name ?? "");
    default: return "";
  }
}

/** A drawer listing every event on this job with its hash and the hash it links to. */
export function EventTrail({ events, open, onClose }: { events: JobEvent[]; open: boolean; onClose: () => void }) {
  const [chain, setChain] = useState<Chain | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!open) setChain(null);
  }, [open]);

  const verify = async () => {
    setChecking(true);
    try {
      const r = await getJson<{ chains: Chain[] }>("/api/integrity");
      setChain(r.chains.find((c) => c.table_name === "job_events") ?? null);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className={`fixed inset-0 z-40 transition ${open ? "visible" : "invisible"}`} aria-hidden={!open}>
      <div onClick={onClose} className={`absolute inset-0 bg-black/60 transition-opacity duration-300 ${open ? "opacity-100" : "opacity-0"}`} />
      <aside role="dialog" aria-label="Event trail"
        className={`absolute inset-x-0 bottom-0 flex max-h-[85dvh] flex-col rounded-t-3xl border-t border-ink-700 bg-ink-900 transition-transform duration-300 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-[440px] sm:rounded-3xl sm:border ${open ? "translate-y-0" : "translate-y-full sm:translate-y-[110%]"}`}>
        <div className="mx-auto mt-3 h-1 w-10 rounded-full bg-ink-600 sm:hidden" />
        <header className="flex items-center gap-3 px-5 pt-4 pb-3">
          <span className="text-amber-400"><Lock /></span>
          <h2 className="flex-1 text-base font-semibold">Event trail</h2>
          <button onClick={onClose} className="min-h-11 min-w-11 rounded-full text-mist-400" aria-label="Close">✕</button>
        </header>
        <p className="px-5 text-xs leading-relaxed text-mist-400">
          Each event is append-only. The database stamps it with a SHA-256 hash of its contents and the previous event's hash, so any later change breaks the chain.
        </p>
        <ol className="mt-3 flex-1 space-y-2 overflow-y-auto px-5 pb-3">
          {events.length === 0 && <li><EmptyState title="No events yet" body="Each step you complete is recorded here with the time, your location and a tamper-evident hash." /></li>}
          {events.map((e) => (
            <li key={e.id} className="rounded-xl bg-ink-850 p-3">
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-xs text-mist-400">#{e.seq}</span>
                <span className="flex-1 text-sm font-medium">{LABEL[e.type] ?? e.type}</span>
                <span className="font-mono text-xs text-mist-300">{time(e.occurredAt)}</span>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-mist-400">
                {detail(e) && <span>{detail(e)}</span>}
                {e.lat !== null && <span>{e.lat.toFixed(5)}, {e.lng?.toFixed(5)}</span>}
                <Pill tone={e.payload.location_method === "gps" ? "teal" : "neutral"}>{String(e.payload.location_method ?? "no location")}</Pill>
              </div>
              <div className="mt-2 grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-2 font-mono text-[11px]">
                <span className="text-mist-400">hash</span><span className="truncate text-teal-400" title={e.hash}>{e.hash}</span>
                <span className="text-mist-400">prev</span><span className="truncate text-mist-300" title={e.prevHash}>{e.prevHash}</span>
              </div>
            </li>
          ))}
        </ol>
        <footer className="border-t border-ink-700 px-5 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {chain && (
            <p className={`mb-2 text-sm ${chain.valid ? "text-teal-400" : "text-rose-400"}`}>
              {chain.valid ? `✓ Chain intact: ${chain.rows_checked.toLocaleString("en-GB")} events recomputed from the first one` : `✗ ${chain.problem ?? "Chain broken"} (row ${chain.first_bad_seq})`}
            </p>
          )}
          <button onClick={() => void verify()} disabled={checking} className="min-h-12 w-full rounded-xl border border-teal-400/40 text-sm font-medium text-teal-400 disabled:opacity-50">
            {checking ? "Verifying…" : "Verify chain"}
          </button>
        </footer>
      </aside>
    </div>
  );
}
