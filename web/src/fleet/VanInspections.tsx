// Fleet F3b on the van page: the latest drive-through inspections (scanner image, tread, weight against the legal
// maximum, damage found) and the handover photos.
import { useCallback, useEffect, useState } from "react";
import { getJson } from "../api";
import { useLive } from "../live";
import { Card, Pill } from "../ui/kit";
import { dateTime } from "../manager/format";

interface Data {
  inspections: { id: string; at: string; lane: string; driver: string | null; weightKg: number; grossKg: number; tread: { fl: number; fr: number; rl: number; rr: number }; damage: { panel: string; kind: string; size_mm: number; where?: string }[]; photoId: string | null }[];
  handovers: { id: string; at: string; from: string | null; to: string; odometer: number; damage: { panel: string }[]; photos: { id: string; view: string }[] }[];
  limits: { treadLegal: number; treadAction: number };
}

const TYRE: [keyof Data["inspections"][number]["tread"], string][] = [["fl", "FL"], ["fr", "FR"], ["rl", "RL"], ["rr", "RR"]];

export function VanInspections({ vanId }: { vanId: string }) {
  const [d, setD] = useState<Data | null>(null);
  const load = useCallback(() => getJson<Data>(`/api/fleet/vans/${vanId}/inspections`).then(setD).catch(() => undefined), [vanId]);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "van_inspections" || c.table === "van_handovers")) void load(); });
  if (!d) return null;
  const latest = d.inspections[0];
  return (
    <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="van-inspections">
      <Card title="Monthly inspections" aside={latest ? <span className="text-xs text-mist-400">{latest.lane}</span> : undefined}>
        {!latest ? <p className="text-sm text-mist-400">No inspections yet.</p> : (
          <>
            {latest.photoId && <img src={`/api/fleet/van-photos/${latest.photoId}`} alt="Drive-through scanner image of the van, damage marked in amber" className="mb-3 aspect-[2/1] w-full rounded-xl bg-ink-950 object-cover" />}
            <ul className="-mx-5 divide-y divide-ink-800">
              {d.inspections.map((i) => {
                const over = i.weightKg > i.grossKg;
                const low = TYRE.filter(([k]) => i.tread[k] < d.limits.treadAction);
                return (
                  <li key={i.id} className="px-5 py-2.5 text-sm">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="w-24 shrink-0 text-xs text-mist-400">{dateTime(i.at)}</span>
                      <span className={over ? "text-rose-400" : ""}>{i.weightKg.toLocaleString("en-GB")} kg <span className="text-mist-400">of {i.grossKg.toLocaleString("en-GB")}</span></span>
                      <span className="text-xs text-mist-400">tread {TYRE.map(([k, l]) => `${l} ${i.tread[k].toFixed(1)}`).join(" · ")} mm</span>
                      {over && <Pill tone="rose">Overloaded</Pill>}
                      {low.length > 0 && <Pill tone="amber">Tread low</Pill>}
                    </div>
                    {i.damage.length > 0 && <p className="mt-0.5 text-xs text-amber-400">{i.damage.map((x) => `${x.kind} on the ${x.panel.replace("_", " ")}${x.where ? ` (${x.where})` : ""}`).join("; ")}</p>}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Card>
      <Card title="Handover photos">
        {d.handovers.length === 0 ? <p className="text-sm text-mist-400">None yet: photos are taken whenever the van changes hands.</p> : d.handovers.map((h) => (
          <div key={h.id} className="mb-4 last:mb-0">
            <p className="text-sm">{dateTime(h.at)} · to {h.to}{h.from ? `, from ${h.from}` : ""} · {h.odometer.toLocaleString("en-GB")} miles</p>
            {h.damage.length > 0 && <p className="text-xs text-amber-400">Damage noted: {h.damage.map((x) => x.panel.replace("_", " ")).join(", ")}</p>}
            <div className="mt-2 grid grid-cols-3 gap-2">
              {h.photos.map((p) => <img key={p.id} src={`/api/fleet/van-photos/${p.id}`} alt={`${p.view.replace("_", " ")} at handover`} title={p.view.replace("_", " ")} className="aspect-[8/5] w-full rounded-lg bg-ink-950 object-cover" />)}
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
}
