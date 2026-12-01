// A purchase invoice or a journal that came in through Data IO: read-only, with its lines, its posting in the sealed
// ledger, and who staged, approved and loaded it.
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { getJson } from "../api";
import { dateTime, money } from "../manager/format";
import { Card, ErrorNote, Lock, PageSkeleton } from "../ui/kit";
import { Shell } from "./Records";

interface Rec {
  number: string; company: string; currency: string; date: string; dueDate: string | null;
  supplier: { name: string; companyNumber: string; code: string; reference: string } | null;
  reversal: { batch: string; batchId: string; reason: string; at: string; by: string } | null;
  reason: string | null; reference: string | null; net: number | null; vat: number | null; total: number;
  batch: { id: string; reference: string; stagedBy: string; stagedAt: string; approvedBy: string; approvedAt: string; loadedBy: string; loadedAt: string };
  lines: { lineNo: number; description: string; account: string; accountName: string; net: number; vatRate: number; vat: number }[];
  posting: { seq: number; account: string; accountName: string; code: string; debit: number; credit: number; at: string; hash: string }[];
}

const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

function Facts({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="space-y-1.5 text-sm">
      {rows.map(([k, v]) => <div key={k} className="flex gap-3"><dt className="w-28 shrink-0 text-mist-400">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
    </dl>
  );
}

export function FinanceRecord({ kind }: { kind: "purchase-invoices" | "journals" }) {
  const { number = "" } = useParams();
  const [d, setD] = useState<Rec | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setD(null); getJson<Rec>(`/api/records/${kind}/${number}`).then(setD).catch((e: Error) => setError(e.message)); }, [kind, number]);
  if (error) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="split" label="Loading record" />;
  const m = (v: number) => money(v, d.currency);
  return (
    <Shell title={d.number} subtitle={d.supplier ? `Purchase invoice · ${d.supplier.name}` : `Journal · ${d.reason ?? ""}`} back={`/data/imports/${d.batch.id}`}>
      {d.reversal && <p className="mb-4 rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-400" data-testid="record-reversed">Reversed {dateTime(d.reversal.at)} by {d.reversal.by}: {d.reversal.reason} <Link to={`/data/imports/${d.reversal.batchId}`} className="ml-1 inline-flex min-h-11 items-center font-mono underline">{d.reversal.batch}</Link></p>}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_360px]" data-testid="finance-record">
        <div className="min-w-0 space-y-4">
          {d.lines.length > 0 && (
            <Card title="Lines">
              <ul className="space-y-2 text-sm">
                {d.lines.map((l) => (
                  <li key={l.lineNo} className="flex flex-wrap items-baseline gap-x-3">
                    <span className="min-w-0 flex-1 basis-52">{l.description} <span className="block text-xs text-mist-400">{l.account} {l.accountName} · VAT {(l.vatRate * 100).toLocaleString("en-GB")}% {m(l.vat)}</span></span>
                    <span className="font-mono">{m(l.net)}</span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 border-t border-ink-800 pt-3 text-right text-sm">Net {m(d.net ?? 0)} · VAT {m(d.vat ?? 0)} · <span className="font-semibold">Total {m(d.total)}</span></p>
            </Card>
          )}
          <Card title="Posting in the ledger">
            <ul className="space-y-2" data-testid="finance-posting">
              {d.posting.map((l) => (
                <li key={l.seq} className="rounded-xl bg-ink-850 p-3 text-sm">
                  <div className="flex flex-wrap items-baseline gap-x-3"><span className="min-w-0 flex-1 basis-40">{l.accountName}</span><span className="font-mono">{l.debit ? `${m(l.debit)} debit` : `${m(l.credit)} credit`}</span></div>
                  <p className="mt-1 break-all font-mono text-xs text-mist-300">{l.code}</p>
                  <p className="mt-1 truncate font-mono text-[11px] text-teal-400" title={l.hash}><span className="text-mist-400">#{l.seq}</span> {l.hash}</p>
                </li>
              ))}
            </ul>
            <p className="mt-3 flex items-center gap-2 text-xs text-mist-400"><Lock className="size-3" />Posted {dateTime(d.posting[0]?.at ?? d.batch.loadedAt)}. It can't be changed: a correction is a reversal.</p>
          </Card>
        </div>
        <div className="min-w-0 space-y-4">
          <Card title={d.supplier ? "Invoice" : "Journal"}>
            <Facts rows={d.supplier
              ? [["Supplier", `${d.supplier.name} (${d.supplier.companyNumber})`], ["Their number", d.supplier.reference], ["Supplier code", d.supplier.code], ["Company", d.company], ["Invoice date", day(d.date)], ["Due", day(d.dueDate ?? d.date)], ["Total", m(d.total)]]
              : [["Reference", d.reference ?? ""], ["Reason", d.reason ?? ""], ["Company", d.company], ["Journal date", day(d.date)], ["Total", m(d.total)]]} />
          </Card>
          <Card title="How it came in">
            <Facts rows={[["Staged", `${d.batch.stagedBy}, ${dateTime(d.batch.stagedAt)}`], ["Approved", `${d.batch.approvedBy}, ${dateTime(d.batch.approvedAt)}`], ["Loaded", `${d.batch.loadedBy}, ${dateTime(d.batch.loadedAt)}`]]} />
            <Link to={`/data/imports/${d.batch.id}`} className="mt-2 inline-flex min-h-11 items-center font-mono text-sm text-teal-400">{d.batch.reference}</Link>
            {!d.reversal && <Link to={`/data/imports/${d.batch.id}?reverse=${d.number}`} className="ml-4 mt-2 inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm" data-testid="record-reverse">Reverse…</Link>}
          </Card>
        </div>
      </div>
    </Shell>
  );
}
