// Fleet manager's home (laptop first): what needs doing now, what is due in the next 30 days, lease mileage against
// the shared allowance with suggested van swaps, and the latest from the vans. Updates live as vans are paired and
// defects reported.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { getJson } from "../api";
import { useLive } from "../live";
import { ErrorNote, PageSkeleton, Pill, Tick } from "../ui/kit";
import { LiveDot } from "../manager/ActingAs";
import { ago, money0 } from "../manager/format";
import { big, dayLabel, miles, plateClass, VAN_EVENT_LABEL, whenDue, type Batch, type DueItem, type FleetHomeData } from "./types";
import { WorkOrderCard } from "./WorkOrders";
import { FraudAlerts } from "../alerts/FraudAlerts";
import { DrivingStyle } from "./DrivingStyle";
import { NewDamage } from "./VanDamage";
import { DamageToRecover } from "./Recovery";
import { GatePanel } from "./Gate";

function Panel({ title, count, tone = "teal", aside, children, testId }: { title: string; count?: number; tone?: "teal" | "amber" | "rose"; aside?: ReactNode; children: ReactNode; testId: string }) {
  const tones = { teal: "text-teal-400", amber: "text-amber-400", rose: "text-rose-400" };
  return (
    <section className="flex min-w-0 flex-col rounded-card border border-ink-700/60 bg-ink-900" data-testid={testId}>
      <header className="flex items-baseline gap-3 border-b border-ink-800 px-5 py-4">
        <h2 className="flex-1 text-sm font-medium text-mist-300">{title}</h2>
        {aside}
        {count !== undefined && <span className={`text-2xl font-semibold tracking-tight ${tones[tone]}`}>{count}</span>}
      </header>
      {children}
    </section>
  );
}

function VanLine({ to, plate, title, detail, right, tone }: { to: string; plate: string; title: ReactNode; detail: ReactNode; right?: ReactNode; tone?: "rose" | "amber" }) {
  return (
    <li>
      <Link to={to} className="flex min-h-14 items-start gap-3 px-5 py-3 transition hover:bg-ink-850">
        <span className={`${plateClass()} mt-0.5 shrink-0`}>{plate}</span>
        <span className="min-w-0 flex-1">
          <span className={`block text-sm ${tone === "rose" ? "text-rose-400" : tone === "amber" ? "text-amber-400" : ""}`}>{title}</span>
          <span className="block truncate text-xs text-mist-400">{detail}</span>
        </span>
        {right && <span className="shrink-0 text-right text-xs text-mist-400">{right}</span>}
      </Link>
    </li>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub: ReactNode; tone?: "rose" | "amber" | "teal" }) {
  const t = tone === "rose" ? "text-rose-400" : tone === "amber" ? "text-amber-400" : tone === "teal" ? "text-teal-400" : "";
  return (
    <div className="rounded-card border border-ink-700/60 bg-ink-900 px-5 py-4">
      <p className="text-xs text-mist-400">{label}</p>
      <p className={`mt-1 text-3xl font-semibold tracking-tight ${t}`}>{value}</p>
      <p className="mt-1 text-xs text-mist-400">{sub}</p>
    </div>
  );
}

const KIND_ORDER = ["mot", "service", "tax", "insurance"];

function DueSoon({ items, days }: { items: DueItem[]; days: number }) {
  const [kind, setKind] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const counts = KIND_ORDER.map((k) => ({ k, label: items.find((i) => i.kind === k)?.label ?? k, n: items.filter((i) => i.kind === k).length })).filter((c) => c.n > 0);
  const shown = items.filter((i) => !kind || i.kind === kind);
  const list = all ? shown : shown.slice(0, 10);
  return (
    <Panel title={`Due in the next ${days} days`} count={items.length} testId="due-soon">
      <div className="flex flex-wrap gap-1.5 px-5 pt-4" role="group" aria-label="Filter by type">
        <button onClick={() => setKind(null)} aria-pressed={kind === null} className={`min-h-11 rounded-full border px-3.5 text-xs ${kind === null ? "border-teal-400/50 bg-teal-400/10 text-teal-400" : "border-ink-700 text-mist-300"}`}>All {items.length}</button>
        {counts.map((c) => (
          <button key={c.k} onClick={() => setKind(c.k)} aria-pressed={kind === c.k} data-kind={c.k}
            className={`min-h-11 rounded-full border px-3.5 text-xs ${kind === c.k ? "border-teal-400/50 bg-teal-400/10 text-teal-400" : "border-ink-700 text-mist-300"}`}>{c.label} {c.n}</button>
        ))}
      </div>
      <ul className="mt-2 flex-1 divide-y divide-ink-800">
        {list.map((d) => (
          <VanLine key={`${d.id}-${d.kind}`} to={`/fleet/vans/${d.id}`} plate={d.registration}
            title={<>{d.label} <span className="text-mist-400">{whenDue(d.daysLeft)}</span></>}
            detail={`${d.driver ?? "Spare"} · ${d.depot}${d.milesLeft !== null ? ` · ${miles(d.milesLeft)} to go` : ""}`}
            right={dayLabel(d.dueOn)} />
        ))}
      </ul>
      {shown.length > 10 && (
        <button onClick={() => setAll(!all)} className="min-h-12 border-t border-ink-800 text-sm text-teal-400">{all ? "Show fewer" : `Show all ${shown.length}`}</button>
      )}
    </Panel>
  );
}

function BatchRow({ b }: { b: Batch }) {
  const lease = b.funding === "lease" && b.allowanceMiles;
  const pctToDate = lease && b.allowanceToDate ? Math.min(130, Math.round((100 * b.milesToDate) / b.allowanceToDate)) : null;
  const tone = b.status === "over" ? "rose" : b.status === "close" ? "amber" : "teal";
  return (
    <li className="px-5 py-3.5" data-batch={b.code}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-mono text-sm font-semibold">{b.code}</span>
        <span className="text-xs text-mist-400">{b.vans} vans · {lease ? b.lessor : "owned"}</span>
        <span className="ml-auto">
          {b.status === "over" ? <Pill tone="rose">Over by {money0(b.forecastExcessCost)}</Pill>
            : b.status === "close" ? <Pill tone="amber">Close to allowance</Pill>
              : b.status === "under" ? <Pill tone="teal">Within allowance</Pill> : <Pill>No allowance</Pill>}
        </span>
      </div>
      {lease && pctToDate !== null ? (
        <>
          <div className="relative mt-2 h-2 rounded-full bg-ink-800" role="img" aria-label={`${b.code}: ${pctToDate}% of the allowance to date used`}>
            <span className={`absolute inset-y-0 left-0 rounded-full ${tone === "rose" ? "bg-rose-400" : tone === "amber" ? "bg-amber-400" : "bg-teal-400"}`} style={{ width: `${Math.min(100, (pctToDate / 130) * 100)}%` }} />
            <span className="absolute inset-y-[-3px] w-px bg-mist-300" style={{ left: `${(100 / 130) * 100}%` }} aria-hidden="true" />
          </div>
          <p className="mt-1.5 text-xs text-mist-400">
            {big(b.milesToDate)} miles so far, {pctToDate}% of the allowance to date · forecast {big(b.forecastMiles ?? 0)} of {big(b.allowanceMiles ?? 0)} by {dayLabel(b.endsOn ?? "")}
          </p>
        </>
      ) : (
        <p className="mt-1 text-xs text-mist-400">{big(b.milesToDate)} miles so far · bought outright, no mileage limit</p>
      )}
    </li>
  );
}

/** F2: repairs to approve (with the options compared) and repairs booked, live. */
function FaultsAndBookings({ d, reload }: { d: FleetHomeData; reload: () => void }) {
  const proposed = d.workOrders.filter((w) => w.status === "proposed");
  const booked = d.workOrders.filter((w) => w.status === "booked");
  const [all, setAll] = useState(false);
  return (
    <div className="mt-4 grid gap-4 xl:grid-cols-2">
      <Panel title="Repairs to approve" count={proposed.length} tone={proposed.some((w) => w.urgency === "safety") ? "rose" : proposed.length ? "amber" : "teal"} testId="to-approve"
        aside={<span className="text-xs text-mist-400">cheapest way that meets the deadline, engineer's time included</span>}>
        <ul className="divide-y divide-ink-800">
          {proposed.length === 0 && <li className="px-5 py-6 text-sm text-mist-400">Nothing to approve. Faults from the vans' tablets and walk-round checks appear here with booking options.</li>}
          {proposed.map((w) => <WorkOrderCard key={w.id} w={w} onChange={reload} />)}
        </ul>
      </Panel>
      <Panel title="Booked" count={booked.length} testId="booked">
        <ul className="divide-y divide-ink-800">
          {(all ? booked : booked.slice(0, 6)).map((w) => <WorkOrderCard key={w.id} w={w} onChange={reload} />)}
        </ul>
        {booked.length > 6 && <button onClick={() => setAll(!all)} className="min-h-12 border-t border-ink-800 text-sm text-teal-400">{all ? "Show fewer" : `Show all ${booked.length}`}</button>}
      </Panel>
    </div>
  );
}

export function FleetHome() {
  const [d, setD] = useState<FleetHomeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ id: string; registration: string; model: string; driver: string | null; depot: string; status: string }[] | null>(null);
  const navigate = useNavigate();

  const load = useCallback(async () => {
    try {
      setD(await getJson<FleetHomeData>("/api/fleet/home"));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const connected = useLive((changes) => {
    if (changes.length === 0 || changes.some((c) => c.table === "van_events" || c.table === "vans" || c.table === "fleet_work_orders")) void load();
  });

  useEffect(() => {
    if (!q.trim()) { setResults(null); return; }
    const t = setTimeout(() => {
      getJson<{ vans: NonNullable<typeof results> }>(`/api/fleet/vans?q=${encodeURIComponent(q.trim())}`).then((r) => setResults(r.vans)).catch(() => setResults([]));
    }, 180);
    return () => clearTimeout(t);
  }, [q]);

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="cards" label="Loading the fleet" />;

  const safety = d.defects.filter((x) => x.severity === "safety");
  const minor = d.defects.filter((x) => x.severity === "minor");
  const actionCount = d.offRoad.length + d.overdue.length + safety.length;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const excess = d.batches.reduce((s, b) => s + b.forecastExcessCost, 0);

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <p className="text-sm text-mist-400">Fleet · {d.me.name}</p>
          <h1 className="text-3xl font-semibold tracking-tight">{greeting}, {d.me.name.split(" ")[0]}</h1>
        </div>
        <LiveDot connected={connected} />
        <div className="relative w-full sm:w-80">
          <label className="sr-only" htmlFor="van-search">Find a van</label>
          <input id="van-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a van: plate, driver, depot or model"
            onKeyDown={(e) => { if (e.key === "Enter" && results?.[0]) navigate(`/fleet/vans/${results[0].id}`); }}
            className="min-h-11 w-full rounded-full border border-ink-700 bg-ink-900 px-4 text-sm placeholder:text-mist-400" data-testid="van-search" />
          {results && (
            <ul className="absolute right-0 left-0 z-30 mt-2 max-h-80 overflow-y-auto rounded-2xl border border-ink-700 bg-ink-900 py-1 shadow-2xl">
              {results.length === 0 && <li className="px-4 py-3 text-sm text-mist-400">No vans match.</li>}
              {results.map((r) => (
                <li key={r.id}>
                  <Link to={`/fleet/vans/${r.id}`} className="flex min-h-12 items-center gap-3 px-4 py-2 hover:bg-ink-850">
                    <span className={plateClass()}>{r.registration}</span>
                    <span className="min-w-0 flex-1 truncate text-sm">{r.driver ?? "Spare"} <span className="text-mist-400">· {r.depot} · {r.model}</span></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="mb-6 grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(210px,1fr))]" data-testid="fleet-totals">
        <Stat label="Vans" value={d.totals.vans} sub={`${d.totals.inUse} in use · ${d.totals.spare} spare · ${d.totals.batches} batches`} />
        <Stat label="Off the road" value={d.totals.offRoad} sub="At a garage or awaiting parts" tone={d.totals.offRoad ? "rose" : undefined} />
        <Stat label="Electric" value={d.totals.electric} sub={`${Math.round((100 * d.totals.electric) / Math.max(1, d.totals.vans))}% of the fleet · ${d.totals.models} models in all`} tone="teal" />
        <Stat label="Open defects" value={d.defects.length} sub={`${safety.length} affect safety`} tone={safety.length ? "amber" : undefined} />
        <Stat label="Lease excess forecast" value={money0(excess)} sub="If mileage carries on as now" tone={excess ? "rose" : undefined} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Panel title="Needs action now" count={actionCount} tone={actionCount ? "rose" : "teal"} testId="needs-action">
          <ul className="flex-1 divide-y divide-ink-800">
            {actionCount === 0 && (
              <li className="flex flex-col items-center px-5 py-8 text-center">
                <span aria-hidden="true" className="mb-2 grid size-9 place-items-center rounded-full bg-ink-800 text-teal-400"><Tick className="size-4" /></span>
                <span className="text-sm text-mist-400">Nothing overdue and no van off the road.</span>
              </li>
            )}
            {d.offRoad.map((v) => (
              <VanLine key={`off-${v.id}`} to={`/fleet/vans/${v.id}`} plate={v.registration} tone="rose" title="Off the road" detail={`${v.reason} · ${v.driver ?? "Spare"}, ${v.depot}`} right={v.since ? ago(v.since) : undefined} />
            ))}
            {d.overdue.filter((o) => !d.offRoad.some((v) => v.id === o.id)).map((o) => (
              <VanLine key={`od-${o.id}-${o.kind}`} to={`/fleet/vans/${o.id}`} plate={o.registration} tone="rose"
                title={`${o.label} ${o.daysLeft < 0 ? whenDue(o.daysLeft) : "overdue on mileage"}`} detail={`${o.driver ?? "Spare"} · ${o.depot} · ${o.model}`} right={dayLabel(o.dueOn)} />
            ))}
            {safety.map((x) => (
              <VanLine key={x.eventId} to={`/fleet/vans/${x.id}`} plate={x.registration} tone="amber" title={`${x.categoryLabel}: ${x.description}`} detail={`Reported by ${x.reportedBy} · ${x.depot}`} right={ago(x.at)} />
            ))}
          </ul>
          {minor.length > 0 && (
            <details className="border-t border-ink-800">
              <summary className="flex min-h-12 cursor-pointer items-center px-5 text-sm text-mist-300">{minor.length} minor defects to book in</summary>
              <ul className="divide-y divide-ink-800">
                {minor.map((x) => <VanLine key={x.eventId} to={`/fleet/vans/${x.id}`} plate={x.registration} title={`${x.categoryLabel}: ${x.description}`} detail={`${x.reportedBy} · ${x.depot}`} right={ago(x.at)} />)}
              </ul>
            </details>
          )}
        </Panel>

        <DueSoon items={d.dueSoon} days={d.settings.dueSoonDays} />

        <div className="flex min-w-0 flex-col gap-4">
          <Panel title="Lease mileage against the shared allowance" testId="batches">
            <ul className="divide-y divide-ink-800">{d.batches.filter((b) => b.funding === "lease").map((b) => <BatchRow key={b.id} b={b} />)}</ul>
            <details className="border-t border-ink-800">
              <summary className="flex min-h-12 cursor-pointer items-center px-5 text-sm text-mist-300">{d.batches.filter((b) => b.funding !== "lease").length} owned batches</summary>
              <ul className="divide-y divide-ink-800">{d.batches.filter((b) => b.funding !== "lease").map((b) => <BatchRow key={b.id} b={b} />)}</ul>
            </details>
          </Panel>
          <Panel title="Suggested van swaps" testId="swaps" aside={<span className="text-xs text-mist-400">same depot</span>}>
            <ul className="divide-y divide-ink-800">
              {d.swaps.length === 0 && <li className="px-5 py-6 text-sm text-mist-400">No lease is heading over its allowance.</li>}
              {d.swaps.map((s) => (
                <li key={s.high.id} className="px-5 py-3.5" data-testid="swap">
                  <div className="flex flex-wrap items-center gap-x-1.5 text-sm">
                    Swap
                    <Link to={`/fleet/vans/${s.high.id}`} className="inline-flex min-h-11 min-w-11 items-center" aria-label={`Van ${s.high.registration}`}><span className={plateClass()}>{s.high.registration}</span></Link>
                    and
                    <Link to={`/fleet/vans/${s.low.id}`} className="inline-flex min-h-11 min-w-11 items-center" aria-label={`Van ${s.low.registration}`}><span className={plateClass()}>{s.low.registration}</span></Link>
                    <span className="ml-auto font-semibold text-teal-400">save about {money0(s.saving)}</span>
                  </div>
                  <p className="mt-1.5 text-xs text-mist-400">
                    {s.high.driver} drives {big(s.high.annualMiles)} miles a year in {s.high.batch}, which is over its allowance; {s.low.driver} drives {big(s.low.annualMiles)} in {s.low.batch}. {s.high.depot}.
                  </p>
                </li>
              ))}
            </ul>
          </Panel>
        </div>
      </div>

      <FaultsAndBookings d={d} reload={() => void load()} />

      <DamageToRecover />
      <GatePanel />
      <NewDamage />

      <div className="mt-4"><FraudAlerts scope="fleet" /></div>

      <DrivingStyle />

      <section className="mt-4 rounded-card border border-ink-700/60 bg-ink-900" data-testid="van-feed">
        <header className="flex items-baseline justify-between border-b border-ink-800 px-5 py-4">
          <h2 className="text-sm font-medium text-mist-300">Latest from the vans</h2>
          <span className="text-xs text-mist-400">Location kept only {d.settings.trackingHours.start} to {d.settings.trackingHours.end}</span>
        </header>
        <ul className="grid grid-cols-1 divide-y divide-ink-800 md:grid-cols-2 md:divide-y-0">
          {d.recent.map((e) => (
            <li key={e.id} className="min-w-0">
              <Link to={`/fleet/vans/${e.vanId}`} className="flex min-h-12 items-center gap-3 px-5 py-2.5 hover:bg-ink-850">
                <span className="w-12 shrink-0 font-mono text-xs text-mist-400">{new Date(e.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" })}</span>
                <span className={plateClass()}>{e.registration}</span>
                <span className="min-w-0 flex-1 truncate text-sm">{VAN_EVENT_LABEL[e.type] ?? e.type} <span className="text-mist-400">· {e.who}</span></span>
                <span className="shrink-0 text-xs text-mist-400">{ago(e.at)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
