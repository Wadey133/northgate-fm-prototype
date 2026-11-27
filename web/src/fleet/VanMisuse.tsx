// Fleet F3a sections on the van page: private miles this tax year (from mileage only), recent fuel card purchases
// (flagged ones marked), the tagged tools, the van checks, and load-area camera clips (footage kept for a set time
// unless an alert holds it; the record and SHA-256 stay).
import { useCallback, useEffect, useState } from "react";
import { getJson } from "../api";
import { useLive } from "../live";
import { Card, Pill } from "../ui/kit";
import { dateTime } from "../manager/format";

interface Misuse {
  privateMiles: { taxYearFrom: string; miles: number; businessMiles: number; commuteMiles: number; projected: number; allowance: number | null; policy: string | null } | null;
  fuel: { id: string; ref: string; at: string; site: string; product: string; quantity: number; unit: string; gross: number; currency: string; flagged: boolean }[];
  tools: { id: string; qr: string; description: string; category: string; value: number; currency: string; status: string; taggedOn: string }[];
  counts: { id: string; at: string; reason: string; partsShort: number; partsValue: number; toolsMissing: number; who: string; device: string }[];
  clips: { id: string; at: string; durationS: number; sha256: string; keepUntil: string; trigger: string; hasMedia: boolean; held: boolean }[];
}

const sym = (c: string) => (c === "EUR" ? "€" : "£");
const n0 = (n: number) => n.toLocaleString("en-GB");

export function VanMisuse({ vanId }: { vanId: string }) {
  const [m, setM] = useState<Misuse | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => getJson<Misuse>(`/api/fleet/vans/${vanId}/misuse`).then(setM).catch(() => undefined), [vanId]);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => ["stock_counts", "van_camera_clips", "tools", "alerts"].includes(c.table))) void load(); });
  if (!m) return null;
  const pm = m.privateMiles;
  const over = pm && pm.allowance !== null && pm.projected > pm.allowance;

  return (
    <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="van-misuse">
      <Card title="Private miles this tax year" aside={pm ? <span className="text-xs text-mist-400">since {new Date(pm.taxYearFrom).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span> : undefined}>
        {pm && pm.policy ? (
          <>
            <p className={`text-3xl font-semibold tracking-tight ${over ? "text-amber-400" : ""}`}>{n0(pm.miles)} <span className="text-base font-normal text-mist-400">miles</span></p>
            <p className="mt-1 text-sm text-mist-300">
              {pm.policy === "business_commute" ? "Business and commuting only: no private use allowed." : `On course for about ${n0(pm.projected)} against the ${n0(pm.allowance ?? 0)}-mile allowance.`}
            </p>
            <p className="mt-2 text-xs text-mist-400">Business {n0(pm.businessMiles)} · commuting {n0(pm.commuteMiles)}. Worked out from the tablet's mileage at the start and end of the tracking hours, never from where the van went.</p>
          </>
        ) : <p className="text-sm text-mist-400">No driver assigned.</p>}
      </Card>

      <Card title="Fuel card" aside={<span className="text-xs text-mist-400">latest {m.fuel.length}</span>}>
        <ul className="-mx-5 divide-y divide-ink-800" data-testid="van-fuel">
          {m.fuel.length === 0 && <li className="px-5 py-3 text-sm text-mist-400">No purchases loaded yet.</li>}
          {m.fuel.map((f) => (
            <li key={f.id} className="flex items-center gap-3 px-5 py-2 text-sm">
              <span className="w-24 shrink-0 text-xs text-mist-400">{dateTime(f.at)}</span>
              <span className="min-w-0 flex-1 truncate">{f.product === "shop" ? "Shop items" : f.unit === "kWh" ? `${f.quantity} kWh` : `${f.quantity} L ${f.product}`} · {f.site}</span>
              {f.flagged && <Pill tone="amber">Flagged</Pill>}
              <span className="shrink-0 font-mono text-xs">{sym(f.currency)}{f.gross.toFixed(2)}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Tagged tools" aside={<span className="text-xs text-mist-400">{m.tools.filter((t) => t.status === "on_van").length} on the van</span>}>
        <ul className="-mx-5 divide-y divide-ink-800" data-testid="van-tools">
          {m.tools.length === 0 && <li className="px-5 py-3 text-sm text-mist-400">No tagged tools on this van.</li>}
          {m.tools.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-5 py-2 text-sm">
              <span className="w-24 shrink-0 font-mono text-xs text-mist-400">{t.qr}</span>
              <span className="min-w-0 flex-1">{t.description}</span>
              {t.status !== "on_van" && <Pill tone="rose">{t.status === "missing" ? "Missing" : t.status}</Pill>}
              <span className="shrink-0 text-xs text-mist-400">{sym(t.currency)}{n0(t.value)}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Van checks and camera">
        <ul className="-mx-5 divide-y divide-ink-800" data-testid="van-checks">
          {m.counts.length === 0 && <li className="px-5 py-3 text-sm text-mist-400">No van checks yet: weekly checks are for vans carrying tracked stock.</li>}
          {m.counts.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-3 px-5 py-2 text-sm">
              <span className="w-24 shrink-0 text-xs text-mist-400">{dateTime(c.at)}</span>
              <span className="min-w-0 flex-1">{c.reason === "after_alarm" ? "After the alarm" : "Weekly"} · {c.who}</span>
              {c.partsShort + c.toolsMissing === 0 ? <span className="text-xs text-teal-400">All present</span>
                : <span className="text-xs text-amber-400">{c.partsShort ? `${c.partsShort} part${c.partsShort === 1 ? "" : "s"} short` : ""}{c.partsShort && c.toolsMissing ? ", " : ""}{c.toolsMissing ? `${c.toolsMissing} tool${c.toolsMissing === 1 ? "" : "s"} missing` : ""}</span>}
            </li>
          ))}
        </ul>
        {m.clips.length > 0 && (
          <>
            <h3 className="mt-4 text-xs font-medium uppercase tracking-[0.12em] text-mist-400">Load-area camera</h3>
            <ul className="-mx-5 mt-1 divide-y divide-ink-800" data-testid="van-clips">
              {m.clips.map((c) => (
                <li key={c.id} className="px-5 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-x-3">
                    <span className="w-24 shrink-0 text-xs text-mist-400">{dateTime(c.at)}</span>
                    <span className="min-w-0 flex-1">{c.trigger === "alarm" ? "Alarm" : "Load doors opened"} · {c.durationS} s{c.held ? " · held for an alert" : c.hasMedia ? ` · kept until ${new Date(c.keepUntil).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : " · footage removed"}</span>
                    {c.hasMedia && <button onClick={() => setOpen(open === c.id ? null : c.id)} className="min-h-11 px-2 text-sm text-teal-400" aria-expanded={open === c.id}>{open === c.id ? "Hide" : "View still"}</button>}
                  </div>
                  {open === c.id && <img src={`/api/fleet/clips/${c.id}`} alt="Still from the load-area camera" className="mt-2 w-full max-w-sm rounded-lg" />}
                  <p className="truncate font-mono text-[11px] text-mist-400" title={c.sha256}>{c.sha256}</p>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-mist-400">The camera faces the load area, never the driver, and records only when a load door opens outside working hours or the alarm goes off.</p>
          </>
        )}
      </Card>
    </div>
  );
}
