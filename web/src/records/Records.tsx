// Read-only record pages behind board answers (and, later, the auditor). No actions are offered here.
import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { getJson } from "../api";
import { PageSkeleton, Card, ErrorNote, Lock, Pill } from "../ui/kit";
import { dateShort, dateTime, money, STATUS_LABEL } from "../manager/format";

interface Ev { id: string; seq: number; type: string; at: string; lat: number | null; lng: number | null; accuracy: number | null; deviceId: string; payload: Record<string, unknown>; hash: string }

export function Shell({ title, subtitle, children, back }: { title: string; subtitle: string; children: ReactNode; back?: string }) {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <div className="mb-5 flex items-start gap-3">
        <Link to={back ?? "/board"} className="grid min-h-11 min-w-11 place-items-center rounded-full text-mist-300" aria-label="Back">←</Link>
        <div className="min-w-0 flex-1">
          <h1 className="font-mono text-2xl font-semibold">{title}</h1>
          <p className="text-sm text-mist-400">{subtitle}</p>
        </div>
        <Pill><Lock className="size-3" /> Read-only record</Pill>
      </div>
      {children}
    </div>
  );
}

function EventList({ events }: { events: Ev[] }) {
  return (
    <ol className="space-y-2">
      {events.map((e) => (
        <li key={e.id} className="rounded-xl bg-ink-850 p-3 text-sm">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-mono text-xs text-mist-400">#{e.seq}</span>
            <span className="font-medium">{e.type.replace(/_/g, " ")}</span>
            <span className="font-mono text-xs text-mist-300">{dateTime(e.at)}</span>
            {e.lat !== null && <span className="text-xs text-mist-400">{e.lat.toFixed(5)}, {e.lng?.toFixed(5)}</span>}
            {e.type === "arrived" && <span className={`text-xs ${e.payload.within_geofence === false ? "text-amber-400" : "text-mist-400"}`}>{String(e.payload.distance_m ?? "?")} m from access point</span>}
          </div>
          <p className="mt-1 truncate font-mono text-[11px] text-teal-400" title={e.hash}>{e.hash}</p>
        </li>
      ))}
    </ol>
  );
}

interface JobRec {
  job: { currency: string; reference: string; title: string; jobType: string; priority: string; status: string; site: string; customer: string; address: string; asset: string; assetDetail: string; engineer: string; reportedAt: string; arrivedAt: string | null; completedAt: string | null; workHours: number | null; partsCost: number; invoicedNet: number };
  events: Ev[];
  attachments: { id: string; kind: string; sha256: string }[];
  documents: { id: string; reference: string; title: string; sha256: string }[];
  invoices: { number: string; status: string; net: number }[];
  movements: { seq: number; code: string; description: string; quantity: number; unitCost: number; from: string; to: string; at: string; hash: string }[];
}

export function JobRecord() {
  const { ref = "" } = useParams();
  const [d, setD] = useState<JobRec | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { getJson<JobRec>(`/api/records/jobs/${ref}`).then(setD).catch((e: Error) => setError(e.message)); }, [ref]);
  if (error) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="split" label="Loading record" />;
  const j = d.job;
  return (
    <Shell title={j.reference} subtitle={`${j.title} · ${j.site}`}>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-4">
          <Card title="Event trail (hash-chained)"><EventList events={d.events} /></Card>
          {d.movements.length > 0 && (
            <Card title="Stock movements">
              <ul className="space-y-1.5 text-sm">
                {d.movements.map((m) => (
                  <li key={m.seq} className="flex flex-wrap gap-x-3"><span className="font-mono text-xs text-mist-400">#{m.seq}</span><span className="flex-1">{m.quantity} × {m.description} ({m.from} → {m.to})</span><span className="font-mono">{money(m.unitCost, d.job.currency)}</span></li>
                ))}
              </ul>
            </Card>
          )}
        </div>
        <div className="space-y-4">
          <Card title="Job">
            <dl className="space-y-1.5 text-sm">
              {[["Customer", j.customer], ["Address", j.address], ["Asset", `${j.asset} (${j.assetDetail})`], ["Engineer", j.engineer], ["Type", `${j.jobType} · ${j.priority} · ${j.status}`],
                ["Reported", dateTime(j.reportedAt)], ["Arrived", dateTime(j.arrivedAt)], ["Completed", dateTime(j.completedAt)],
                ["Work", j.workHours === null ? "–" : `${j.workHours.toFixed(2)} h`], ["Parts at cost", money(j.partsCost, d.job.currency)], ["Invoiced (net)", money(j.invoicedNet, d.job.currency)]].map(([k, v]) => (
                <div key={k} className="flex gap-3"><dt className="w-28 shrink-0 text-mist-400">{k}</dt><dd className="min-w-0">{v}</dd></div>
              ))}
            </dl>
          </Card>
          {d.invoices.length > 0 && (
            <Card title="Invoices">
              {d.invoices.map((i) => <Link key={i.number} to={`/records/invoices/${i.number}`} className="flex min-h-11 items-center gap-2 text-sm"><span className="font-mono text-teal-400">{i.number}</span><span className="text-mist-400">{STATUS_LABEL[i.status]}</span><span className="ml-auto font-mono">{money(i.net, d.job.currency)}</span></Link>)}
            </Card>
          )}
          {(d.documents.length > 0 || d.attachments.length > 0) && (
            <Card title="Evidence">
              <ul className="space-y-2 text-sm">
                {d.documents.map((doc) => <li key={doc.id}><a href={`/api/documents/${doc.id}`} target="_blank" rel="noreferrer" className="text-teal-400">{doc.title}</a></li>)}
                {d.attachments.map((a) => <li key={a.id}><a href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer" className="text-teal-400">{a.kind.replace("_", " ")}</a> <span className="font-mono text-[11px] text-mist-400">{a.sha256.slice(0, 12)}…</span></li>)}
              </ul>
            </Card>
          )}
        </div>
      </div>
    </Shell>
  );
}

interface InvRec {
  invoice: { number: string; status: string; currency: string; customer: string; site: string; net: number; vat: number; gross: number; issueDate: string | null; dueDate: string | null; approvedBy: string | null; secondApprovedBy: string | null; schedulers: string[] };
  lines: { id: string; lineNo: number; type: string; description: string; quantity: number; unitPrice: number; total: number }[];
  jobs: { id: string; reference: string; title: string }[];
  ledger: { seq: number; account: string; accountName: string; code: string; debit: number; credit: number; reason: string; at: string; user: string; hash: string }[];
  adjustments: { id: string; action: string; field: string | null; oldValue: string | null; newValue: string | null; reason: string | null; user: string; at: string }[];
}

export function InvoiceRecord() {
  const { number = "" } = useParams();
  const [d, setD] = useState<InvRec | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { getJson<InvRec>(`/api/records/invoices/${number}`).then(setD).catch((e: Error) => setError(e.message)); }, [number]);
  if (error) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="split" label="Loading record" />;
  const i = d.invoice;
  return (
    <Shell title={i.number} subtitle={`${i.customer} · ${i.site} · ${STATUS_LABEL[i.status] ?? i.status}`}>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-4">
          <Card title="Lines">
            <ul className="divide-y divide-ink-800">
              {d.lines.map((l) => (
                <li key={l.id} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm"><span className="min-w-0 flex-1">{l.description}<span className="block text-xs text-mist-400">{l.type.replace("_", " ")} · {l.quantity} × {money(l.unitPrice, i.currency)}</span></span><span className="font-mono">{money(l.total, i.currency)}</span></li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap gap-2 text-sm">
              {d.jobs.map((j) => <Link key={j.id} to={`/records/jobs/${j.reference}`} className="inline-flex min-h-11 items-center font-mono text-teal-400 hover:underline">{j.reference}</Link>)}
            </div>
          </Card>
          <Card title="Ledger entries (hash-chained)">
            {d.ledger.length === 0 ? <p className="text-sm text-mist-400">Nothing posted (not yet approved).</p> : (
              <ul className="space-y-2">
                {d.ledger.map((l) => (
                  <li key={l.seq} className="rounded-xl bg-ink-850 p-3 text-sm">
                    <div className="flex flex-wrap items-baseline gap-2"><span className="font-mono text-xs text-mist-400">{l.account}</span><span className="flex-1">{l.accountName}</span><span className="font-mono">{l.debit ? `Dr ${money(l.debit, i.currency)}` : `Cr ${money(l.credit, i.currency)}`}</span></div>
                    <p className="mt-1 font-mono text-[11px] break-all text-mist-400">{l.code}</p>
                    <p className="mt-1 text-xs text-mist-400">{l.reason} · {l.user} · {dateTime(l.at)} · #{l.seq}</p>
                    <p className="truncate font-mono text-[11px] text-teal-400" title={l.hash}>{l.hash}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <div className="space-y-4">
          <Card>
            <dl className="space-y-1.5 text-sm">
              <div className="flex justify-between"><dt className="text-mist-400">Net</dt><dd className="font-mono">{money(i.net, i.currency)}</dd></div>
              <div className="flex justify-between"><dt className="text-mist-400">VAT</dt><dd className="font-mono">{money(i.vat, i.currency)}</dd></div>
              <div className="flex justify-between border-t border-ink-800 pt-2 font-semibold"><dt>Total</dt><dd className="font-mono">{money(i.gross, i.currency)}</dd></div>
            </dl>
            <p className="mt-3 text-xs text-mist-400">Issued {dateShort(i.issueDate)} · due {dateShort(i.dueDate)}</p>
            <p className="mt-1 text-xs text-mist-400">Approved by {i.approvedBy ?? "–"}{i.secondApprovedBy ? ` and ${i.secondApprovedBy}` : ""} · scheduled by {i.schedulers.join(", ")}</p>
          </Card>
          <Card title="History">
            {d.adjustments.length === 0 && <p className="text-sm text-mist-400">No changes recorded.</p>}
            <ul className="space-y-1.5 text-sm">
              {d.adjustments.map((a) => (
                <li key={a.id}><span className="font-mono text-xs text-mist-400">{dateTime(a.at)}</span> {a.user} {a.action.replace(/_/g, " ")}{a.reason ? <span className="block text-xs text-amber-400">Reason: {a.reason}</span> : null}</li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </Shell>
  );
}
