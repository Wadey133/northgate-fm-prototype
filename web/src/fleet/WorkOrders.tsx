// A work order (fleet F2): proposed ones show the options the booking finder compared, cheapest feasible first,
// with the suggested one ready to book; booked ones show where and when, and can be marked done.
import { useState } from "react";
import { Link } from "react-router";
import { ApiError, postEvent } from "../api";
import { Pill } from "../ui/kit";
import { money } from "../manager/format";
import { plateClass, slotText, URGENCY, type WorkOrder } from "./types";

export function WorkOrderCard({ w, onChange, showVan = true }: { w: WorkOrder; onChange: () => void; showVan?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const u = URGENCY[w.urgency] ?? URGENCY.routine!;
  const act = async (path: string, body: Record<string, unknown>, key: string) => {
    setBusy(key);
    setError(null);
    try {
      await postEvent(`/api/fleet/work-orders/${w.id}/${path}`, body);
      onChange();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save that");
    } finally {
      setBusy(null);
    }
  };
  const options = [...w.options].sort((a, b) => Number(b.suggested) - Number(a.suggested) || Number(b.feasible) - Number(a.feasible) || a.total - b.total);

  return (
    <li className="px-5 py-4" data-testid="work-order" data-status={w.status} data-reference={w.reference}>
      <div className="flex flex-wrap items-center gap-2">
        {showVan && <Link to={`/fleet/vans/${w.vanId}`} className="inline-flex min-h-11 min-w-11 items-center" aria-label={`Van ${w.registration}`}><span className={plateClass()}>{w.registration}</span></Link>}
        <span className="font-mono text-xs text-mist-400">{w.reference}</span>
        <Pill tone={u.tone}>{u.label}</Pill>
        {w.vanStatus === "off_road" && w.urgency === "safety" && <Pill tone="rose">Van off the road</Pill>}
      </div>
      <p className="mt-1 text-sm">{w.title}</p>
      <p className="text-xs text-mist-400">{w.driver ?? "Spare van"}{w.depot ? ` · ${w.depot}` : ""}{w.items.length > 1 ? ` · with ${w.items.slice(1).map((i) => i.label).join(", ")}` : ""}</p>

      {w.status === "proposed" && (
        <ul className="mt-3 space-y-2">
          {options.map((o) => (
            <li key={o.option} className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-3 py-2.5 ${o.suggested ? "border-teal-400/50 bg-teal-400/5" : "border-ink-700"} ${o.feasible ? "" : "opacity-60"}`} data-option={o.option}>
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-sm">{o.label}{o.suggested && <span className="ml-2 text-xs text-teal-400">suggested</span>}</p>
                <p className="text-xs text-mist-400">{slotText(o.slotStart)} · {o.supplierName} · {o.why}{o.feasible ? "" : " · misses the deadline"}</p>
              </div>
              <div className="text-right text-xs text-mist-400">
                <p className="text-sm font-semibold text-mist-100">{money(o.total, w.currency)}</p>
                <p>{money(o.estCost, w.currency)} work{o.lostHours ? ` + ${o.lostHours} h lost` : ""}</p>
              </div>
              <button onClick={() => void act("book", { option: o.option }, o.option)} disabled={busy !== null}
                className={`min-h-11 rounded-full px-4 text-sm font-medium disabled:opacity-50 ${o.suggested ? "bg-teal-400 text-ink-950" : "border border-ink-600"}`} data-book={o.option}>
                {busy === o.option ? "Booking…" : "Book"}
              </button>
            </li>
          ))}
        </ul>
      )}

      {w.status === "booked" && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-ink-850 px-3 py-2.5">
          <div className="min-w-0 flex-1 basis-56 text-sm">
            <p>{slotText(w.slotStart)} · {w.placeLabel}{w.jobReference ? ` (during ${w.jobReference})` : ""}</p>
            <p className="text-xs text-mist-400">{w.supplier} · estimate {w.estCost === null ? "–" : money(w.estCost, w.currency)}{w.lostHours ? ` · ${w.lostHours} h of the engineer's time` : ""}</p>
          </div>
          <button onClick={() => void act("complete", {}, "complete")} disabled={busy !== null} className="min-h-11 rounded-full border border-ink-600 px-4 text-sm disabled:opacity-50" data-complete>
            {busy === "complete" ? "Saving…" : "Mark done"}
          </button>
        </div>
      )}

      {w.status === "done" && <p className="mt-1 text-xs text-mist-400">Done {slotText(w.completedAt)} · {w.actualCost === null ? "" : money(w.actualCost, w.currency)}</p>}
      {error && <p role="status" className="mt-2 text-xs text-rose-400">{error}</p>}
    </li>
  );
}
