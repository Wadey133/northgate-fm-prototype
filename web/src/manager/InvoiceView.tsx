import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { PageSkeleton, Card, ErrorNote, Lock, Pill, Tick } from "../ui/kit";
import { ActingAs, LiveDot } from "./ActingAs";
import { clock, currencySymbol, dateShort, dateTime, money, STATUS_LABEL } from "./format";

interface Ev { id: string; seq: number; jobId: string; type: string; at: string; lat: number | null; lng: number | null; accuracy: number | null; deviceId: string; payload: Record<string, unknown>; hash: string; prevHash: string }
interface Line { id: string; lineNo: number; jobId: string; type: string; description: string; quantity: number; unitPrice: number; total: number; evidence: { eventIds: string[]; movementId: string | null; fee?: { contract: string; month: string; serviceLine: string; visits: { reference: string; title: string; at: string }[] } } }
interface Detail {
  me: { id: string; name: string; role: string };
  limit: number;
  invoice: { id: string; number: string; status: string; billingMode: string; customer: string; site: string; siteId: string; currency: string; entity: { code: string; name: string; vatNote: string }; contract: { reference: string; hourlyRate: number; callout: number; markupPct: number; termsDays: number; monthlyFee: number; serviceLine: string }; net: number; vat: number; gross: number; vatRate: number; issueDate: string | null; dueDate: string | null; createdAt: string; sentAt: string | null; approvedBy: string | null; approvedAt: string | null; secondApprovedBy: string | null; secondApprovedAt: string | null; schedulers: string[]; parentId: string | null };
  approval: { allowed: boolean; reason: string | null; outcome: string | null; overLimit: boolean; canEdit: boolean; canSend: boolean; canWithdraw: boolean };
  lines: Line[];
  jobs: { id: string; reference: string; title: string; job_type: string; engineer: string; tag: string; asset_name: string; arrived_at: string | null; work_start_at: string | null; work_end_at: string | null; departed_at: string | null; work_hours: string | null; scheduled_by: string | null }[];
  events: Ev[];
  movements: { id: string; seq: number; code: string; description: string; quantity: number; unitCost: number; from: string; at: string; hash: string }[];
  attachments: { id: string; job_id: string; kind: string; sha256: string; size_bytes: number }[];
  checklists: { job_id: string; name: string; phase: string; items: { key: string; label: string; required: boolean }[]; answers: Record<string, boolean>; completed_at: string }[];
  documents: { id: string; reference: string; title: string; sha256: string; size_bytes: number; created_at: string }[];
  adjustments: { id: string; action: string; lineId: string | null; field: string | null; oldValue: string | null; newValue: string | null; reason: string | null; user: string; at: string }[];
  ledger: { seq: number; group: string; account: string; accountName: string; code: string; debit: number; credit: number; reason: string; at: string; user: string; hash: string }[];
  related: { id: string; number: string; status: string; net: number; relation: string }[];
}

const EVENT_NAME: Record<string, string> = { arrived: "Arrived on site", work_start: "Work started", work_end: "Work finished", part_used: "Part used", signed_off: "Signed off", travel_start: "Travel started", departed: "Left site" };

function EventCard({ e }: { e: Ev }) {
  const p = e.payload;
  return (
    <div className="rounded-xl bg-ink-850 p-3 text-sm">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="font-medium">{EVENT_NAME[e.type] ?? e.type}</span>
        <span className="font-mono text-xs text-mist-300">{dateTime(e.at)}</span>
        <span className="ml-auto font-mono text-xs text-mist-400">#{e.seq}</span>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-mist-400">
        {e.lat !== null && <span>{e.lat.toFixed(5)}, {e.lng?.toFixed(5)} ±{e.accuracy ?? "?"} m</span>}
        <Pill tone={p.location_method === "gps" ? "teal" : "neutral"}>{String(p.location_method ?? "no location")}</Pill>
        {e.type === "arrived" && <span className={p.within_geofence === false ? "text-amber-400" : ""}>{String(p.distance_m)} m from access point{p.within_geofence === false ? " (outside geofence)" : ""}</span>}
        <span>device {e.deviceId}</span>
      </div>
      <p className="mt-1 truncate font-mono text-[11px] text-teal-400" title={e.hash}>{e.hash}</p>
    </div>
  );
}

const monthOf = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
/** A contract fee's evidence (027): the contract and month, and the planned visits done for the customer that month. */
export function FeeEvidence({ fee }: { fee: NonNullable<Line["evidence"]["fee"]> }) {
  return (
    <div className="text-sm" data-testid="fee-evidence">
      <p>Monthly fee for {fee.serviceLine.toLowerCase()} under contract {fee.contract}, for {monthOf(fee.month)}.</p>
      <p className="mt-1 text-xs text-mist-400">{fee.visits.length ? `${fee.visits.length} planned visit${fee.visits.length === 1 ? "" : "s"} completed for the customer that month:` : "No planned visits recorded on the platform that month. The fee is due under the contract."}</p>
      {fee.visits.length > 0 && (
        <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
          {fee.visits.slice(0, 12).map((v) => <li key={v.reference}><Link to={`/records/jobs/${v.reference}`} className="inline-flex min-h-11 items-center font-mono text-xs text-teal-400 hover:underline print:text-black" title={v.title}>{v.reference}</Link></li>)}
          {fee.visits.length > 12 && <li className="inline-flex min-h-11 items-center text-xs text-mist-400">and {fee.visits.length - 12} more</li>}
        </ul>
      )}
    </div>
  );
}

function Evidence({ d, line }: { d: Detail; line: Line }) {
  const events = line.evidence.eventIds.map((id) => d.events.find((e) => e.id === id)).filter((e): e is Ev => !!e);
  const mv = d.movements.find((m) => m.id === line.evidence.movementId);
  const start = events.find((e) => e.type === "work_start");
  const end = events.find((e) => e.type === "work_end");
  return (
    <div className="space-y-2 border-t border-ink-800 bg-ink-950/40 px-4 py-4" data-testid="evidence">
      <p className="text-xs uppercase tracking-wider text-mist-400">Evidence</p>
      {line.type === "labour" && start && end && (
        <p className="text-sm">Worked {((new Date(end.at).getTime() - new Date(start.at).getTime()) / 60_000).toFixed(0)} min between these two events (billed in quarter hours, contract minimum 30 min) at {money(d.invoice.contract.hourlyRate, d.invoice.currency)} an hour from contract {d.invoice.contract.reference}.</p>
      )}
      {line.evidence.fee && <FeeEvidence fee={line.evidence.fee} />}
      {line.type === "callout" && <p className="text-sm">Contract call-out fee {money(d.invoice.contract.callout, d.invoice.currency)}, evidenced by the arrival event.</p>}
      {mv && (
        <div className="rounded-xl bg-ink-850 p-3 text-sm">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-medium">Stock movement · {mv.code}</span>
            <span className="font-mono text-xs text-mist-300">{dateTime(mv.at)}</span>
            <span className="ml-auto font-mono text-xs text-mist-400">#{mv.seq}</span>
          </div>
          <p className="mt-1 text-xs text-mist-400">{mv.quantity} × {mv.description} from {mv.from} to site, at cost {money(mv.unitCost, d.invoice.currency)}, plus {d.invoice.contract.markupPct}% contract markup</p>
          <p className="mt-1 truncate font-mono text-[11px] text-teal-400" title={mv.hash}>{mv.hash}</p>
        </div>
      )}
      {events.map((e) => <EventCard key={e.id} e={e} />)}
    </div>
  );
}

function AdjustForm({ invoiceId, line, currency, onDone }: { invoiceId: string; line: Line; currency: string; onDone: () => void }) {
  const [qty, setQty] = useState(String(line.quantity));
  const [price, setPrice] = useState(line.unitPrice.toFixed(2));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await postJson(`/api/manager/invoices/${invoiceId}/lines/${line.id}/adjust`, { quantity: Number(qty), unitPrice: Number(price), reason });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 border-t border-ink-800 bg-ink-950/40 px-4 py-4">
      <div className="grid gap-3 sm:grid-cols-[120px_140px_1fr]">
        <label className="text-xs text-mist-400">Quantity<input value={qty} onChange={(e) => setQty(e.target.value)} inputMode="decimal" className="mt-1 min-h-11 w-full rounded-lg border border-ink-600 bg-ink-850 px-3 font-mono text-sm text-mist-100" /></label>
        <label className="text-xs text-mist-400">Unit price ({currencySymbol(currency)})<input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" className="mt-1 min-h-11 w-full rounded-lg border border-ink-600 bg-ink-850 px-3 font-mono text-sm text-mist-100" /></label>
        <label className="text-xs text-mist-400">Reason (required, kept permanently)<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why does this line need to change?" className="mt-1 min-h-11 w-full rounded-lg border border-ink-600 bg-ink-850 px-3 text-sm text-mist-100" /></label>
      </div>
      <ErrorNote message={error} />
      <div className="flex justify-end gap-2">
        <button onClick={onDone} className="min-h-11 rounded-xl px-4 text-sm text-mist-300">Cancel</button>
        <button onClick={() => void save()} disabled={busy || reason.trim().length < 10} className="min-h-11 rounded-xl bg-ink-700 px-4 text-sm font-medium text-teal-400 disabled:opacity-40">Save adjustment</button>
      </div>
    </div>
  );
}

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return <Card title={title} aside={aside}>{children}</Card>;
}

export function InvoiceView() {
  const { id = "" } = useParams();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [adjusting, setAdjusting] = useState<string | null>(null);
  const [mode, setMode] = useState<"full" | "partial">("full");
  const [billNow, setBillNow] = useState<Set<string>>(new Set());
  const [deferReason, setDeferReason] = useState("");
  const [withdrawReason, setWithdrawReason] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await getJson<Detail>(`/api/manager/invoices/${id}`);
      setD(next);
      setBillNow((prev) => (prev.size ? prev : new Set(next.lines.map((l) => l.id))));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  const connected = useLive((changes) => {
    if (changes.length === 0 || changes.some((c) => c.id === id || (c.table === "invoices" && c.id === id))) void load();
  });

  const act = async (path: string, body: Record<string, unknown> = {}) => {
    setBusy(true);
    setActionError(null);
    try {
      await postJson(`/api/manager/invoices/${id}/${path}`, body);
      setMode("full");
      setBillNow(new Set());
      setWithdrawReason("");
      setDeferReason("");
      await load();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /><Link to="/manager" className="mt-4 inline-block min-h-11 text-teal-400">Back</Link></div>;
  if (!d) return <PageSkeleton variant="split" label="Loading invoice" />;

  const inv = d.invoice;
  const deferred = d.lines.filter((l) => !billNow.has(l.id)).map((l) => l.id);
  const partialNet = d.lines.filter((l) => billNow.has(l.id)).reduce((s, l) => s + l.total, 0);
  const partialValid = mode === "full" || (deferred.length > 0 && deferred.length < d.lines.length && deferReason.trim().length >= 10);
  const photos = d.attachments.filter((a) => a.kind !== "signature");
  const signature = d.attachments.find((a) => a.kind === "signature");
  const signedOff = d.events.find((e) => e.type === "signed_off");
  const statusTone = inv.status === "draft" ? "neutral" : inv.status === "pending_second_approval" ? "amber" : "teal";

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6">
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Link to="/manager" className="grid min-h-11 min-w-11 place-items-center rounded-full text-mist-300" aria-label="Back">←</Link>
        <h1 className="font-mono text-2xl font-semibold" data-testid="invoice-number">{inv.number}</h1>
        <Pill tone={statusTone}>{STATUS_LABEL[inv.status] ?? inv.status}</Pill>
        {inv.billingMode === "partial" && <Pill tone="amber">Partial billing</Pill>}
        <span className="ml-auto" />
        <LiveDot connected={connected} />
        <ActingAs onChange={() => void load()} />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0 space-y-4">
          <Card>
            <div className="grid gap-4 sm:grid-cols-3">
              <div><p className="text-xs text-mist-400">Customer</p><p className="font-medium">{inv.customer}</p></div>
              <div><p className="text-xs text-mist-400">Site</p><Link to={`/manager/sites/${inv.siteId}`} className="font-medium text-teal-400">{inv.site}</Link></div>
              <div><p className="text-xs text-mist-400">Contract</p><p className="font-medium">{inv.contract.reference} · {inv.contract.termsDays} days</p></div>
            </div>
            {d.jobs.map((j) => (
              <p key={j.id} className="mt-4 text-sm text-mist-300">
                <span className="font-mono text-mist-100">{j.reference}</span> · {j.title} · {j.tag} {j.asset_name} · {j.engineer} · scheduled by {j.scheduled_by}
              </p>
            ))}
          </Card>

          <Section title="Lines" aside={<span className="text-xs text-mist-400">Click a line to see its evidence</span>}>
            <ul className="-mx-5 divide-y divide-ink-800 border-y border-ink-800">
              {d.lines.map((l) => (
                <li key={l.id} data-line={l.type}>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
                    {mode === "partial" && (
                      <input type="checkbox" aria-label={`Bill ${l.description} now`} checked={billNow.has(l.id)} className="size-5 accent-teal-400"
                        onChange={(e) => { const s = new Set(billNow); if (e.target.checked) s.add(l.id); else s.delete(l.id); setBillNow(s); }} />
                    )}
                    <button onClick={() => { setOpen(open === l.id ? null : l.id); setAdjusting(null); }} className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left">
                      <span className={`text-mist-400 transition ${open === l.id ? "rotate-90" : ""}`}>›</span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm md:truncate">{l.description}</span>
                        <span className="text-xs text-mist-400">{l.type.replace("_", " ")} · {l.quantity} × {money(l.unitPrice, d.invoice.currency)}</span>
                      </span>
                    </button>
                    <span className="w-24 text-right font-mono text-sm">{money(l.total, d.invoice.currency)}</span>
                    {d.approval.canEdit && (
                      <button onClick={() => { setAdjusting(adjusting === l.id ? null : l.id); setOpen(null); }} className="min-h-11 rounded-lg px-3 text-sm text-teal-400">Adjust</button>
                    )}
                  </div>
                  {open === l.id && <Evidence d={d} line={l} />}
                  {adjusting === l.id && <AdjustForm invoiceId={inv.id} line={l} currency={inv.currency} onDone={() => { setAdjusting(null); void load(); }} />}
                </li>
              ))}
            </ul>
          </Section>

          {d.jobs.length > 0 && <Section title="Job evidence">
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <div>
                <p className="mb-2 text-xs text-mist-400">Photos</p>
                <div className="grid grid-cols-2 gap-2">
                  {photos.length === 0 && <p className="text-sm text-mist-400">No photos on this job.</p>}
                  {photos.map((p) => (
                    <a key={p.id} href={`/api/attachments/${p.id}`} target="_blank" rel="noreferrer" className="relative block aspect-[4/3] overflow-hidden rounded-xl bg-ink-850">
                      <img src={`/api/attachments/${p.id}`} alt={p.kind.replace("_", " ")} className="h-full w-full object-cover" />
                      <span className="absolute bottom-1.5 left-1.5 rounded bg-ink-950/80 px-1.5 py-0.5 text-[11px]">{p.kind === "photo_before" ? "Before" : "After"}</span>
                    </a>
                  ))}
                </div>
              </div>
              <div>
                <p className="mb-2 text-xs text-mist-400">Customer signature</p>
                {signature ? (
                  <div className="rounded-xl bg-ink-850 p-3">
                    <img src={`/api/attachments/${signature.id}`} alt="Customer signature" className="h-24 w-full rounded-lg bg-white object-contain p-1" />
                    <p className="mt-1 text-sm">{String(signedOff?.payload.customer_name ?? "")} · {dateTime(signedOff?.at)}</p>
                    <p className="truncate font-mono text-[11px] text-mist-400" title={signature.sha256}>sha256 {signature.sha256}</p>
                  </div>
                ) : <p className="text-sm text-mist-400">No signature.</p>}
              </div>
              <div>
                <p className="mb-2 text-xs text-mist-400">Checklists</p>
                <ul className="space-y-1.5">
                  {d.checklists.map((c, i) => {
                    const passed = c.items.filter((it) => c.answers[it.key]).length;
                    return (
                      <li key={i} className="flex items-center gap-2 text-sm">
                        <span className="text-teal-400"><Tick className="size-3.5" /></span>
                        <span className="flex-1">{c.name}</span>
                        <span className="text-xs text-mist-400">{passed}/{c.items.length} · {clock(c.completed_at)}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
              <div>
                <p className="mb-2 text-xs text-mist-400">Certificate (filed to the site record)</p>
                {d.documents.length === 0 && <p className="text-sm text-mist-400">No certificate for this job.</p>}
                {d.documents.map((doc) => (
                  <a key={doc.id} href={`/api/documents/${doc.id}`} target="_blank" rel="noreferrer" data-testid="certificate"
                    className="flex items-center gap-3 rounded-xl bg-ink-850 p-3 transition hover:bg-ink-800">
                    <span className="grid size-10 place-items-center rounded-lg bg-teal-400/15 text-xs font-semibold text-teal-400">PDF</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm md:truncate">{doc.title}</span>
                      <span className="block truncate font-mono text-[11px] text-mist-400" title={doc.sha256}>{doc.reference} · sha256 {doc.sha256.slice(0, 16)}…</span>
                    </span>
                  </a>
                ))}
              </div>
            </div>
            {d.jobs[0] && (
              <p className="mt-4 text-sm text-mist-300">
                On site {clock(d.jobs[0].arrived_at)}–{clock(d.jobs[0].departed_at)} · work {clock(d.jobs[0].work_start_at)}–{clock(d.jobs[0].work_end_at)}. Times come from events, not typed.
              </p>
            )}
          </Section>}

          <Section title="History">
            <ol className="space-y-2">
              <li className="text-sm text-mist-300"><span className="font-mono text-xs text-mist-400">{dateTime(inv.createdAt)}</span> {d.jobs.length ? "Draft built automatically at sign-off" : "Draft built for the monthly contract fee"}</li>
              {d.adjustments.map((a) => (
                <li key={a.id} className="text-sm">
                  <span className="font-mono text-xs text-mist-400">{dateTime(a.at)}</span>{" "}
                  <span className="text-mist-100">{a.user}</span>{" "}
                  <span className="text-mist-300">
                    {a.action === "line_adjusted" ? `changed ${a.field} from ${a.oldValue} to ${a.newValue}`
                      : a.action === "line_deferred" ? `moved a line to ${a.newValue}`
                        : a.action === "approval_withdrawn" ? "withdrew the approval"
                          : a.action === "created_from_partial" ? `created this invoice from deferred lines of ${a.newValue}`
                            : a.action.replace("_", " ")}
                  </span>
                  {a.reason && <span className="block pl-[4.5rem] text-xs text-amber-400">Reason: {a.reason}</span>}
                </li>
              ))}
            </ol>
          </Section>
        </div>

        <aside className="space-y-4 xl:sticky xl:top-20 xl:self-start">
          <Card>
            <dl className="space-y-1.5 text-sm">
              <div className="flex justify-between"><dt className="text-mist-400">Net</dt><dd className="font-mono" data-testid="net">{money(inv.net, d.invoice.currency)}</dd></div>
              <div className="flex justify-between"><dt className="text-mist-400">VAT {+(inv.vatRate * 100).toFixed(1)}%</dt><dd className="font-mono">{money(inv.vat, d.invoice.currency)}</dd></div>
              <div className="flex justify-between border-t border-ink-800 pt-2 text-lg font-semibold"><dt>Total</dt><dd className="font-mono">{money(inv.gross, d.invoice.currency)}</dd></div>
            </dl>
            <p className="mt-3 text-xs text-mist-400" data-testid="issuing-company">{inv.entity.name} · {inv.currency} · {inv.entity.vatNote}</p>
            {inv.issueDate && <p className="mt-1 text-xs text-mist-400">Issued {dateShort(inv.issueDate)} · due {dateShort(inv.dueDate)}{inv.sentAt ? ` · sent ${dateShort(inv.sentAt)}` : ""}</p>}
          </Card>

          <Card title="Approval">
            <ul className="mb-4 space-y-1.5 text-sm">
              <li className="flex gap-2"><span className={d.approval.overLimit ? "text-amber-400" : "text-teal-400"}>{d.approval.overLimit ? "!" : <Tick className="mt-0.5 size-3.5" />}</span>
                {d.approval.overLimit ? `Over ${money(d.limit, d.invoice.currency)}: needs two different approvers` : `Within the ${money(d.limit, d.invoice.currency)} single-approver limit`}</li>
              {inv.schedulers.length > 0 && <li className="flex gap-2"><span className="text-mist-400"><Lock className="mt-0.5 size-3.5" /></span>Scheduled by {inv.schedulers.join(", ")}, who cannot approve it</li>}
              {inv.approvedBy && <li className="flex gap-2"><span className="text-teal-400"><Tick className="mt-0.5 size-3.5" /></span>Approved by {inv.approvedBy}, {dateTime(inv.approvedAt)}</li>}
              {inv.secondApprovedBy && <li className="flex gap-2"><span className="text-teal-400"><Tick className="mt-0.5 size-3.5" /></span>Second approval by {inv.secondApprovedBy}, {dateTime(inv.secondApprovedAt)}</li>}
            </ul>

            {inv.status === "draft" && d.approval.canEdit && (
              <div className="mb-4">
                <div className="grid grid-cols-2 rounded-xl bg-ink-850 p-1 text-sm" role="radiogroup" aria-label="Billing">
                  {(["full", "partial"] as const).map((m) => (
                    <button key={m} role="radio" aria-checked={mode === m} onClick={() => { setMode(m); setBillNow(new Set(d.lines.map((l) => l.id))); }}
                      className={`min-h-11 rounded-lg ${mode === m ? "bg-ink-700 text-teal-400" : "text-mist-300"}`}>{m === "full" ? "Full billing" : "Partial billing"}</button>
                  ))}
                </div>
                {mode === "partial" && (
                  <div className="mt-3 space-y-2">
                    <p className="text-xs text-mist-400">Untick the lines to hold back. They move to a new draft invoice. Billing {money(partialNet, d.invoice.currency)} net now.</p>
                    <input value={deferReason} onChange={(e) => setDeferReason(e.target.value)} placeholder="Reason for holding lines back (required)"
                      className="min-h-11 w-full rounded-lg border border-ink-600 bg-ink-850 px-3 text-sm" />
                  </div>
                )}
              </div>
            )}

            <ErrorNote message={actionError} />
            {(inv.status === "draft" || inv.status === "pending_second_approval") && (
              <>
                <button data-testid="approve" disabled={busy || !d.approval.allowed || !partialValid}
                  onClick={() => void act("approve", mode === "partial" ? { deferLineIds: deferred, deferReason } : {})}
                  className="mt-2 min-h-14 w-full rounded-2xl bg-teal-400 text-base font-semibold text-ink-950 shadow-[0_0_28px_-8px_var(--color-teal-400)] transition active:scale-[0.98] disabled:bg-ink-700 disabled:text-mist-400 disabled:shadow-none">
                  {inv.status === "pending_second_approval" ? "Give second approval" : mode === "partial" ? "Approve selected lines" : "Approve"}
                </button>
                <p className={`mt-2 text-xs ${d.approval.allowed ? "text-mist-400" : "text-amber-400"}`}>{d.approval.allowed ? d.approval.outcome : d.approval.reason}</p>
              </>
            )}
            {d.approval.canSend && (
              <button onClick={() => void act("send")} disabled={busy} className="mt-2 min-h-14 w-full rounded-2xl bg-teal-400 text-base font-semibold text-ink-950 disabled:opacity-50">Send to customer</button>
            )}
            {d.approval.canWithdraw && (
              <details className="mt-3 text-sm">
                <summary className="min-h-11 cursor-pointer py-2 text-mist-300">Withdraw approval…</summary>
                <p className="mb-2 text-xs text-mist-400">Ledger postings are reversed by new entries. Nothing is edited or deleted.</p>
                <input value={withdrawReason} onChange={(e) => setWithdrawReason(e.target.value)} placeholder="Reason (required)" className="min-h-11 w-full rounded-lg border border-ink-600 bg-ink-850 px-3" />
                <button onClick={() => void act("withdraw", { reason: withdrawReason })} disabled={busy || withdrawReason.trim().length < 10} className="mt-2 min-h-11 w-full rounded-xl border border-rose-400/40 text-rose-400 disabled:opacity-40">Withdraw approval</button>
              </details>
            )}
            {inv.status === "sent" && <p className="mt-2 text-sm text-mist-400">Sent invoices are corrected with a credit note (later prompt), never edited.</p>}
          </Card>

          <Card title="Ledger" aside={<span className="text-amber-400"><Lock /></span>}>
            {d.ledger.length === 0 ? <p className="text-sm text-mist-400">Nothing posted yet. Approval posts the entries.</p> : (
              <ul className="space-y-2" data-testid="ledger">
                {d.ledger.map((l) => (
                  <li key={l.seq} className="rounded-xl bg-ink-850 p-3 text-sm">
                    <div className="flex items-baseline gap-2">
                      <span className="font-mono text-xs text-mist-400">{l.account}</span>
                      <span className="min-w-0 flex-1 truncate">{l.accountName}</span>
                      <span className="font-mono">{l.debit ? `Dr ${money(l.debit, d.invoice.currency)}` : `Cr ${money(l.credit, d.invoice.currency)}`}</span>
                    </div>
                    <p className="mt-1 font-mono text-[11px] break-all text-mist-400">{l.code}</p>
                    <p className="mt-1 truncate text-xs text-mist-400">{l.reason} · {l.user} · #{l.seq}</p>
                    <p className="truncate font-mono text-[11px] text-teal-400" title={l.hash}>{l.hash}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {d.related.length > 0 && (
            <Card title="Related invoices">
              {d.related.map((r) => (
                <Link key={r.id} to={`/manager/invoices/${r.id}`} className="flex min-h-11 items-center gap-2 text-sm">
                  <span className="font-mono">{r.number}</span><span className="text-mist-400">{r.relation} · {STATUS_LABEL[r.status]}</span><span className="ml-auto font-mono">{money(r.net, d.invoice.currency)}</span>
                </Link>
              ))}
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}
