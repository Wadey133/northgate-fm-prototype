import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { FeeEvidence } from "../manager/InvoiceView";
import { getJson } from "../api";
import { PageSkeleton, ErrorNote, Lock, Pill, Tick } from "../ui/kit";
import { dateShort, dateTime, money, STATUS_LABEL } from "../manager/format";

interface PackData {
  invoice: { number: string; status: string; currency: string; customer: string; site: string; net: number; vat: number; gross: number; issueDate: string | null; dueDate: string | null; approvedBy: string | null; approvedAt: string | null; secondApprovedBy: string | null; schedulers: string[]; contract: { reference: string; hourlyRate: number; callout: number; markupPct: number } };
  lines: { id: string; lineNo: number; type: string; description: string; quantity: number; unitPrice: number; total: number; evidence: { eventIds: string[]; movementId: string | null; fee?: { contract: string; month: string; serviceLine: string; visits: { reference: string; title: string; at: string }[] } } }[];
  jobs: { id: string; reference: string; title: string; engineer: string; tag: string; asset_name: string; arrived_at: string | null; departed_at: string | null; work_hours: string | null }[];
  events: { id: string; seq: number; type: string; at: string; lat: number | null; lng: number | null; accuracy: number | null; deviceId: string; payload: Record<string, unknown>; hash: string }[];
  movements: { id: string; seq: number; code: string; description: string; quantity: number; unitCost: number; from: string; at: string; hash: string }[];
  attachments: { id: string; kind: string; sha256: string }[];
  documents: { id: string; reference: string; title: string; sha256: string }[];
  adjustments: { id: string; action: string; field: string | null; oldValue: string | null; newValue: string | null; reason: string | null; user: string; at: string }[];
  ledger: { seq: number; account: string; accountName: string; code: string; debit: number; credit: number; reason: string; at: string; user: string; hash: string }[];
  checks: { name: string; status: "pass" | "fail" | "info"; detail: string }[];
  result: "clean" | "exceptions";
}

const h2 = "mb-2 mt-6 text-xs font-semibold uppercase tracking-wider text-mist-400 print:text-neutral-500";

/** Printable evidence pack for one sampled invoice (print or save as PDF from the browser). */
export function EvidencePack() {
  const { number = "" } = useParams();
  const [d, setD] = useState<PackData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { getJson<PackData>(`/api/audit/packs/${number}`).then(setD).catch((e: Error) => setError(e.message)); }, [number]);
  if (error) return <div className="mx-auto max-w-4xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="list" label="Assembling evidence pack" />;
  const i = d.invoice;
  const evById = new Map(d.events.map((e) => [e.id, e]));
  const mvById = new Map(d.movements.map((m) => [m.id, m]));

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 [overflow-wrap:anywhere] sm:px-6 print:max-w-none print:bg-white print:px-0 print:py-0 print:text-black" data-testid="evidence-pack">
      <div className="mb-4 flex flex-wrap items-center gap-3 print:hidden">
        <Link to="/auditor" className="grid min-h-11 min-w-11 place-items-center rounded-full text-mist-300" aria-label="Back">←</Link>
        <span className="mr-auto" />
        <button onClick={() => window.print()} className="min-h-11 rounded-xl border border-ink-600 px-4 text-sm text-teal-400">Print or save as PDF</button>
      </div>

      <header className="rounded-card border border-ink-700/60 bg-ink-900 p-6 print:border-neutral-300 print:bg-white">
        <p className="text-xs uppercase tracking-wider text-mist-400 print:text-neutral-500">Audit evidence pack · Northgate FM · prepared {dateTime(new Date().toISOString())}</p>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <h1 className="font-mono text-2xl font-semibold">{i.number}</h1>
          {d.result === "clean" ? <Pill tone="teal"><Tick className="size-3" /> No exceptions</Pill> : <Pill tone="rose">Exceptions found</Pill>}
          <Pill><Lock className="size-3" /> Read-only</Pill>
        </div>
        <p className="mt-1 text-sm text-mist-300 print:text-neutral-700">{i.customer} · {i.site} · {STATUS_LABEL[i.status] ?? i.status} · issued {dateShort(i.issueDate)} · {money(i.gross, i.currency)} including VAT</p>
      </header>

      <h2 className={h2}>Checks</h2>
      <ul className="space-y-1.5" data-testid="pack-checks">
        {d.checks.map((c) => (
          <li key={c.name} className="flex gap-3 rounded-xl bg-ink-900 px-4 py-2.5 text-sm print:bg-white print:px-0">
            <span className={`w-14 shrink-0 text-xs font-semibold uppercase ${c.status === "pass" ? "text-teal-400 print:text-green-700" : c.status === "fail" ? "text-rose-400 print:text-red-700" : "text-mist-400"}`}>{c.status === "pass" ? "Pass" : c.status === "fail" ? "Fail" : "Note"}</span>
            <span className="w-52 shrink-0 font-medium">{c.name}</span>
            <span className="min-w-0 text-mist-300 print:text-neutral-700">{c.detail}</span>
          </li>
        ))}
      </ul>

      <h2 className={h2}>Lines and their evidence</h2>
      <ol className="space-y-3">
        {d.lines.map((l) => (
          <li key={l.id} className="rounded-xl border border-ink-800 p-4 text-sm print:border-neutral-300">
            <div className="flex flex-wrap gap-3"><span className="flex-1 font-medium">{l.lineNo}. {l.description}</span><span className="font-mono">{l.quantity} × {money(l.unitPrice, i.currency)} = {money(l.total, i.currency)}</span></div>
            <ul className="mt-2 space-y-1 text-xs text-mist-300 print:text-neutral-700">
              {l.evidence.eventIds.map((id) => evById.get(id)).filter(Boolean).map((e) => (
                <li key={e!.id}>Event #{e!.seq} {e!.type.replace("_", " ")} at {dateTime(e!.at)}{e!.lat !== null ? `, ${e!.lat.toFixed(5)}, ${e!.lng?.toFixed(5)} ±${e!.accuracy} m (${String(e!.payload.location_method ?? "")})` : ""}, device {e!.deviceId}<span className="block break-all font-mono text-[10px] text-mist-400">{e!.hash}</span></li>
              ))}
              {l.evidence.fee && <li><FeeEvidence fee={l.evidence.fee} /></li>}
              {l.evidence.movementId && mvById.get(l.evidence.movementId) && (() => {
                const m = mvById.get(l.evidence.movementId)!;
                return <li>Stock movement #{m.seq}: {m.quantity} × {m.code} from {m.from} to site at {dateTime(m.at)}, cost {money(m.unitCost, i.currency)} + {i.contract.markupPct}% markup<span className="block break-all font-mono text-[10px] text-mist-400">{m.hash}</span></li>;
              })()}
            </ul>
          </li>
        ))}
      </ol>

      {d.jobs.length > 0 && <h2 className={h2}>Jobs</h2>}
      {d.jobs.map((j) => (
        <p key={j.id} className="text-sm"><Link to={`/records/jobs/${j.reference}`} className="font-mono text-teal-400 print:text-black">{j.reference}</Link> · {j.title} · {j.tag} {j.asset_name} · {j.engineer} · on site {dateTime(j.arrived_at)} to {dateTime(j.departed_at)} · {j.work_hours ?? "–"} h work</p>
      ))}

      {(d.attachments.length > 0 || d.documents.length > 0) && (
        <>
          <h2 className={h2}>Photos, signature and certificate</h2>
          <div className="grid grid-cols-3 gap-3">
            {d.attachments.map((a) => (
              <figure key={a.id} className="rounded-xl bg-ink-850 p-2 print:bg-neutral-100">
                <img src={`/api/attachments/${a.id}`} alt={a.kind.replace("_", " ")} className={`aspect-[4/3] w-full rounded-lg object-contain ${a.kind === "signature" ? "bg-white p-1" : ""}`} />
                <figcaption className="mt-1 text-[10px]">{a.kind.replace("_", " ")} <span className="block break-all font-mono text-mist-400">{a.sha256}</span></figcaption>
              </figure>
            ))}
          </div>
          {d.documents.map((doc) => <p key={doc.id} className="mt-2 text-sm"><a href={`/api/documents/${doc.id}`} target="_blank" rel="noreferrer" className="text-teal-400">{doc.title}</a> <span className="font-mono text-[10px] text-mist-400">sha256 {doc.sha256}</span></p>)}
        </>
      )}

      <h2 className={h2}>Approvals and changes</h2>
      <ul className="space-y-1 text-sm">
        <li>{i.schedulers.length ? `Scheduled by ${i.schedulers.join(", ")}.` : "A contract fee: no scheduled work."} Approved by {i.approvedBy ?? "–"} on {dateTime(i.approvedAt)}{i.secondApprovedBy ? `; second approval by ${i.secondApprovedBy}` : ""}.</li>
        {d.adjustments.map((a) => <li key={a.id} className="text-mist-300 print:text-neutral-700">{dateTime(a.at)} · {a.user} · {a.action.replace(/_/g, " ")}{a.field && a.oldValue ? ` ${a.field} ${a.oldValue} → ${a.newValue}` : ""}{a.reason ? `. Reason: ${a.reason}` : ""}</li>)}
      </ul>

      <h2 className={h2}>Ledger postings</h2>
      <table className="w-full text-sm">
        <tbody>
          {d.ledger.map((l) => (
            <tr key={l.seq} className="border-b border-ink-800 print:border-neutral-300">
              <td className="py-1.5 font-mono text-xs">#{l.seq}</td><td className="py-1.5">{l.account} {l.accountName}<span className="block font-mono text-[11px] break-all text-mist-400 print:text-neutral-600">{l.code}</span><span className="block text-xs text-mist-400 sm:hidden print:hidden">{l.reason} · {l.user} · {dateTime(l.at)}</span></td>
              <td className="py-1.5 text-right font-mono">{l.debit ? `Dr ${money(l.debit, i.currency)}` : `Cr ${money(l.credit, i.currency)}`}</td>
              <td className="hidden py-1.5 pl-3 text-xs text-mist-400 sm:table-cell print:table-cell">{l.reason} · {l.user} · {dateTime(l.at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
