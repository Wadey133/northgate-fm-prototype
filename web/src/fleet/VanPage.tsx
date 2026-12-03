// One van's record: details, mileage, due dates, open defects (the fleet manager can mark them fixed), driver and
// private-use policy, and its tamper-evident history.
import { VanView } from "./van3d/VanView";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { ApiError, getJson, postEvent } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Lock, PageSkeleton, Pill } from "../ui/kit";
import { ago, dateTime } from "../manager/format";
import { dayLabel, miles, plateClass, policyText, VAN_EVENT_LABEL, whenDue, type VanDetailData } from "./types";
import { WorkOrderCard } from "./WorkOrders";
import { VanMisuse } from "./VanMisuse";
import { VanInspections } from "./VanInspections";
import { VanDamage } from "./VanDamage";

function Row({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex gap-3 py-1.5 text-sm">
      <dt className="w-36 shrink-0 text-mist-400">{k}</dt>
      <dd className="min-w-0 flex-1 break-words">{v}</dd>
    </div>
  );
}

const STATUS: Record<string, { label: string; tone: "teal" | "amber" | "rose" | "neutral" }> = {
  in_use: { label: "In use", tone: "teal" }, spare: { label: "Spare", tone: "neutral" }, off_road: { label: "Off the road", tone: "rose" }, disposed: { label: "Disposed of", tone: "neutral" },
};

function eventDetail(e: VanDetailData["events"][number]): string {
  const p = e.payload as Record<string, string | number | null>;
  switch (e.type) {
    case "defect_reported": return `${p.description ?? ""}${e.engineer ? ` · ${e.engineer}` : ""}`;
    case "defect_cleared": return String(p.work ?? "");
    case "service_completed": return `${p.work ?? "Service"} · ${p.garage ?? ""}`;
    case "status_changed": return String(p.reason ?? `${p.from} to ${p.to}`);
    case "assigned": return `${e.engineer ?? ""} · ${policyText(p.use_policy as string | null, p.private_miles_per_year as number | null)}`;
    case "handover": return `${e.engineer ?? ""} · 6 photos${(p.damage_ticked as unknown as string[] | undefined)?.length ? ` · noted damage: ${(p.damage_ticked as unknown as string[]).join(", ")}` : ""}`;
    case "inspection": return `${p.lane ?? ""} · ${Number(p.weight_kg).toLocaleString("en-GB")} kg · lowest tread ${p.lowest_tread_mm} mm${Number(p.damage_found) ? ` · ${p.damage_found} damage found` : ""}`;
    case "door_opened": return "No location (outside tracking hours) · camera clip saved";
    case "alarm": return String(p.alarm ?? "");
    case "stock_count": return `${e.engineer ?? ""} · ${Number(p.parts_short) || Number(p.tools_missing) ? [Number(p.parts_short) ? `${p.parts_short} part${Number(p.parts_short) === 1 ? "" : "s"} short` : "", Number(p.tools_missing) ? `${p.tools_missing} tool${Number(p.tools_missing) === 1 ? "" : "s"} missing` : ""].filter(Boolean).join(", ") : "everything present"}`;
    case "paired": return `${e.engineer ?? ""} · ${e.hasLocation ? "location recorded" : "no location (outside tracking hours)"}`;
    default: return "";
  }
}

export function VanPage() {
  const { id = "" } = useParams();
  const [d, setD] = useState<VanDetailData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  const load = useCallback(async () => {
    try {
      setD(await getJson<VanDetailData>(`/api/fleet/vans/${id}`));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [id]);
  useEffect(() => { void load(); window.scrollTo({ top: 0 }); }, [load]);
  useLive((changes) => { if (changes.length === 0 || changes.some((c) => c.table === "van_events" || c.table === "vans" || c.table === "fleet_work_orders")) void load(); });

  const clear = async (eventId: string) => {
    const note = window.prompt("What was done to fix it?", "Repaired");
    if (note === null) return;
    setBusy(eventId);
    try {
      await postEvent(`/api/fleet/vans/${id}/defects/${eventId}/clear`, { note });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not record that");
    } finally {
      setBusy(null);
    }
  };

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /><Link to="/fleet" className="mt-4 inline-flex min-h-11 items-center text-teal-400">Back to the fleet</Link></div>;
  if (!d) return <PageSkeleton variant="split" label="Loading van" />;
  const v = d.van;
  const st = STATUS[v.status] ?? { label: v.status, tone: "neutral" as const };
  const events = all ? d.events : d.events.filter((e) => e.type !== "odometer").slice(0, 25);

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6" data-testid="van-page">
      <Link to="/fleet" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← Fleet</Link>
      <header className="mt-2 mb-6 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className={plateClass("lg")} data-testid="van-plate">{v.registration}</h1>
        <div className="min-w-0">
          <p className="text-lg font-semibold">{v.make} {v.model}</p>
          <p className="text-sm text-mist-400">{v.powertrain === "electric" ? `Electric · ${v.rangeMiles} miles range` : "Diesel"} · {v.depot} · {v.driver ?? "No driver (spare)"}</p>
        </div>
        <span className="ml-auto"><Pill tone={st.tone}>{st.label}</Pill></span>
      </header>
      {error && <div className="mb-4"><ErrorNote message={error} /></div>}
      {v.status === "off_road" && v.statusReason && <p className="mb-4 rounded-xl bg-rose-400/10 px-4 py-3 text-sm text-rose-400">{v.statusReason}</p>}

      <div className="mb-4"><VanView url={`/api/fleet/vans/${v.id}/parts`} /></div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card title="Due dates">
            <ul className="space-y-2">
              {d.due.map((x) => (
                <li key={x.kind} className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2.5 ${x.daysLeft < 0 || (x.milesLeft ?? 1) <= 0 ? "bg-rose-400/10" : x.daysLeft <= 30 ? "bg-amber-400/10" : "bg-ink-850"}`}>
                  <span className="w-24 text-sm font-medium">{x.label}</span>
                  <span className="flex-1 text-sm">{dayLabel(x.dueOn)} <span className="text-mist-400">· {whenDue(x.daysLeft)}</span></span>
                  {x.milesLeft !== null && <span className={`text-xs ${x.milesLeft <= 0 ? "text-rose-400" : "text-mist-400"}`}>{x.milesLeft <= 0 ? `${miles(-x.milesLeft)} over` : `or in ${miles(x.milesLeft)}`}</span>}
                </li>
              ))}
            </ul>
          </Card>

          <Card title="Open defects" aside={<span className="text-xs text-mist-400">{d.openDefects.length}</span>}>
            {d.openDefects.length === 0 && <p className="text-sm text-mist-400">None. Defects found on walk-round checks appear here.</p>}
            <ul className="space-y-2">
              {d.openDefects.map((x) => {
                const photo = d.events.find((e) => e.id === x.eventId)?.photoId;
                return (
                  <li key={x.eventId} className={`rounded-xl px-3 py-3 ${x.severity === "safety" ? "bg-amber-400/10" : "bg-ink-850"}`} data-testid="open-defect">
                    <div className="flex flex-wrap items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm"><span className={x.severity === "safety" ? "text-amber-400" : ""}>{x.categoryLabel}</span>: {x.description}</p>
                        <p className="mt-0.5 text-xs text-mist-400">{x.severity === "safety" ? "Affects safety · " : ""}reported {ago(x.at)}</p>
                      </div>
                      <button onClick={() => void clear(x.eventId)} disabled={busy !== null} className="min-h-11 rounded-full border border-ink-600 px-4 text-sm hover:border-teal-400/50 disabled:opacity-50">
                        {busy === x.eventId ? "Saving…" : "Mark fixed"}
                      </button>
                    </div>
                    {photo && <img src={`/api/fleet/photos/${photo}`} alt={`Photo of the defect: ${x.description}`} className="mt-3 max-h-48 rounded-lg" />}
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card title="Driver and private use">
            <dl>
              <Row k="Driver" v={v.driver ?? "None: spare van"} />
              <Row k="Since" v={v.assignedSince ? dayLabel(v.assignedSince) : "–"} />
              <Row k="Policy" v={v.usePolicy ? policyText(v.usePolicy, v.privateMilesPerYear) : "–"} />
            </dl>
            {d.assignments.length > 1 && <p className="mt-2 text-xs text-mist-400">{d.assignments.length - 1} earlier driver{d.assignments.length > 2 ? "s" : ""}.</p>}
          </Card>
        </div>

        <div className="space-y-4">
          <Card title="From the van's tablet" aside={d.readings[0] ? <span className="text-xs text-mist-400">{ago(d.readings.reduce((a, r) => (r.at > a ? r.at : a), d.readings[0].at))}</span> : undefined}>
            <ul className="grid grid-cols-2 gap-2 text-sm" data-testid="van-readings">
              {d.readings.filter((r) => r.metric !== "odometer_miles").map((r) => {
                const low = r.spec !== null && r.value < r.spec * 0.85;
                return (
                  <li key={r.metric} className={`rounded-xl px-3 py-2 ${low ? "bg-amber-400/10" : "bg-ink-850"}`}>
                    <p className="text-xs text-mist-400">{r.label ? `Tyre, ${r.label}` : r.metric === "battery_pct" ? "Battery" : "Fuel"}</p>
                    <p className={`font-mono ${low ? "text-amber-400" : ""}`}>{r.spec !== null ? `${Math.round(r.value)} psi` : `${Math.round(r.value)}%`}<span className="text-xs text-mist-400">{r.spec !== null ? ` of ${r.spec}` : ""}</span></p>
                  </li>
                );
              })}
            </ul>
            {d.readings.length === 0 && <p className="text-sm text-mist-400">No readings yet.</p>}
          </Card>
          <Card title="Repairs and servicing">
            {d.workOrders.length === 0 && <p className="text-sm text-mist-400">No work orders yet.</p>}
            <ul className="-mx-5 divide-y divide-ink-800" data-testid="van-work-orders">
              {d.workOrders.slice(0, 8).map((w) => <WorkOrderCard key={w.id} w={w} onChange={() => void load()} showVan={false} />)}
            </ul>
          </Card>
          <Card title="Mileage">
            <p className="text-3xl font-semibold tracking-tight">{miles(v.odometer)}</p>
            <p className="mt-1 text-sm text-mist-400">{v.odometerAt ? `From the van's dashboard tablet, ${ago(v.odometerAt)}` : "No reading yet"}{v.annualMiles ? ` · about ${miles(v.annualMiles)} a year` : ""}</p>
          </Card>
          <Card title="Van">
            <dl>
              <Row k="First registered" v={dayLabel(v.firstRegistered)} />
              <Row k="VIN" v={<span className="font-mono text-xs">{v.vin}</span>} />
              <Row k="Batch" v={`${v.batch.code} · ${v.batch.funding === "lease" ? `leased from ${v.batch.lessor}` : "owned"}`} />
              <Row k="Payload" v={`${v.payloadKg.toLocaleString("en-GB")} kg (gross weight ${v.grossWeightKg.toLocaleString("en-GB")} kg)`} />
              {v.batteryKwh && <Row k="Battery" v={`${v.batteryKwh} kWh, about ${v.rangeMiles} miles`} />}
              <Row k="Service interval" v={`${miles(v.serviceIntervalMiles)} or ${v.serviceIntervalMonths} months`} />
            </dl>
          </Card>
        </div>
      </div>

      <VanMisuse vanId={v.id} />
      <VanInspections vanId={v.id} />
      <VanDamage vanId={v.id} />

      <section className="mt-4 rounded-card border border-ink-700/60 bg-ink-900" data-testid="van-history">
        <header className="flex flex-wrap items-center gap-3 border-b border-ink-800 px-5 py-4">
          <h2 className="flex flex-1 items-center gap-2 text-sm font-medium text-mist-300"><span className="text-amber-400"><Lock /></span>History: can't be changed, each entry sealed to the one before</h2>
          <button onClick={() => setAll(!all)} className="min-h-11 rounded-full border border-ink-700 px-3.5 text-xs text-mist-300">{all ? "Hide mileage readings" : "Show mileage readings"}</button>
        </header>
        <ol className="divide-y divide-ink-800">
          {events.map((e) => (
            <li key={e.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-5 py-3">
              <span className="w-40 shrink-0 font-mono text-xs text-mist-400">{dateTime(e.at)}</span>
              <span className="min-w-0 flex-1 text-sm">{VAN_EVENT_LABEL[e.type] ?? e.type} <span className="text-mist-400">{eventDetail(e)}</span></span>
              <span className="text-xs text-mist-400">{e.odometer !== null ? miles(e.odometer) : ""}</span>
              <span className="w-full font-mono text-[11px] text-mist-400 sm:w-auto" title={`hash ${e.hash}`}>#{e.seq} · {e.hash.slice(0, 10)}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
