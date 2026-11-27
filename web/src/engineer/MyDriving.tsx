// Fleet F3b: the engineer's own driving-style scores ("What we record"): the last 30 working days from the in-van
// device. Daily counts inside the tracking hours only; never where anything happened. For coaching, not discipline.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { getJson } from "../api";
import { Card } from "../ui/kit";

interface Driving { days: { day: string; score: number; braking: number; acceleration: number; speeding: number; idling: number; miles: number }[]; average: number | null }

export function MyDriving() {
  const [d, setD] = useState<Driving | null>(null);
  useEffect(() => { getJson<Driving>("/api/fleet/my-van/driving").then(setD).catch(() => undefined); }, []);
  if (!d) return null;
  const last = d.days.at(-1);
  return (
    <Card title="My driving" aside={<Link to="/engineer/van/handover" className="inline-flex min-h-11 items-center text-xs text-teal-400">Handover photos →</Link>}>
      {d.average === null ? <p className="text-sm text-mist-400">No scores yet.</p> : (
        <div data-testid="my-driving">
          <p className="text-sm text-mist-300">Average <strong className="text-mist-100">{d.average}</strong> out of 100 over {d.days.length} working days{last ? `; last ${last.score}` : ""}.</p>
          <div className="mt-3 flex h-16 items-end gap-0.5" aria-label="Daily driving scores">
            {d.days.map((x) => <div key={x.day} title={`${x.day}: ${x.score}`} className={`min-w-0 flex-1 rounded-t ${x.score < 60 ? "bg-amber-400/70" : "bg-teal-400/60"}`} style={{ height: `${Math.max(6, x.score - 30)}%` }} />)}
          </div>
          {last && <p className="mt-2 text-xs text-mist-400">Last day: {last.braking} harsh braking, {last.acceleration} harsh acceleration, {last.speeding} min over the limit, {last.idling} min idling.</p>}
          <p className="mt-2 text-xs text-mist-400">From the van's driving coach: daily counts in working hours only, never where anything happened. Used for support and coaching, not discipline.</p>
        </div>
      )}
    </Card>
  );
}
