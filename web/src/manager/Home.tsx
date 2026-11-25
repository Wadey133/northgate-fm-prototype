import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { getJson } from "../api";
import { useLive } from "../live";
import { PageSkeleton, ErrorNote, Pill, Tick } from "../ui/kit";
import { STEP_LABELS, type Step } from "../engineer/types";
import { ActingAs, LiveDot } from "./ActingAs";
import { EntitySwitcher } from "../entity";
import { FraudAlerts } from "../alerts/FraudAlerts";
import { useModuleOn } from "../modules";

/** A customer's sites, each opening its Building view. Hidden while the Building module is switched off. */
function BuildingLinks({ sites }: { sites: { id: string; name: string }[] }) {
  if (!useModuleOn("building")) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      {sites.map((s) => (
        <Link key={s.id} to={`/sites/${s.id}`} className="inline-flex min-h-11 items-center rounded-full border border-ink-700 px-3.5 text-xs text-mist-300 hover:border-teal-400/40 hover:text-teal-400" data-site={s.name}>{s.name}</Link>
      ))}
    </div>
  );
}
import { ago, clock, dateShort, EVENT_LABEL, money, money0 } from "./format";

interface InvoiceItem { id: string; number: string; status: string; net: number; gross: number; currency: string; customer: string; site: string; jobRefs: string[]; jobTitles: string[]; createdAt: string; approvedBy: string | null; canApprove: boolean; blockedReason: string | null; overLimit: boolean }
interface Dashboard {
  me: { id: string; name: string; role: string; entityCode: string | null; currency: string | null };
  limit: number;
  currency: string;
  customers: { id: string; name: string; sector: string; sites: number; openJobs: number; outstanding: number; overdue: number; currency: string }[];
  readyToBill: InvoiceItem[];
  awaitingMyApproval: InvoiceItem[];
  overdue: { id: string; number: string; customer: string; site: string; dueDate: string; daysOverdue: number; outstanding: number; currency: string }[];
  activity: { id: string; reference: string; title: string; priority: string; status: string; scheduledStart: string; site: string; siteId: string; customer: string; engineer: string; asset: string; lastEventAt: string | null; step: Step | "complete" }[];
  events: { id: string; seq: number; jobId: string; type: string; at: string; reference: string; site: string; engineer: string }[];
}

/** Remembers which ids are new since the last refresh, so they can glow briefly. */
function useFresh() {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const track = useCallback((ids: string[]) => {
    if (seen.current) {
      const added = ids.filter((id) => !seen.current!.has(id));
      if (added.length) {
        setFresh(new Set(added));
        setTimeout(() => setFresh(new Set()), 6000);
      }
    }
    seen.current = new Set(ids);
  }, []);
  return { fresh, track };
}

function Panel({ title, count, total, currency, tone, children, testId }: { title: string; count: number; total?: number; currency?: string; tone: "teal" | "amber" | "rose"; children: ReactNode; testId: string }) {
  const tones = { teal: "text-teal-400", amber: "text-amber-400", rose: "text-rose-400" };
  return (
    <section className="flex min-w-0 flex-col rounded-card border border-ink-700/60 bg-ink-900" data-testid={testId}>
      <header className="flex items-baseline gap-3 border-b border-ink-800 px-5 py-4">
        <h2 className="flex-1 text-sm font-medium text-mist-300">{title}</h2>
        <span className={`text-2xl font-semibold tracking-tight ${tones[tone]}`}>{count}</span>
        {total !== undefined && <span className="text-sm text-mist-400">{money0(total, currency)}</span>}
      </header>
      <ul className="flex-1 divide-y divide-ink-800">{children}</ul>
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <li className="flex flex-col items-center px-5 py-8 text-center">
      <span aria-hidden="true" className="mb-2 grid size-9 place-items-center rounded-full bg-ink-800 text-teal-400"><Tick className="size-4" /></span>
      <span className="max-w-[16rem] text-sm text-mist-400">{children}</span>
    </li>
  );
}

export function ManagerHome() {
  const [d, setD] = useState<Dashboard | null>(null);
  const [sites, setSites] = useState<{ id: string; name: string; customer: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const invoicesFresh = useFresh();
  const completedFresh = useFresh();
  const eventsFresh = useFresh();
  const trackInvoices = invoicesFresh.track;
  const trackCompleted = completedFresh.track;
  const trackEvents = eventsFresh.track;

  const load = useCallback(async () => {
    try {
      const next = await getJson<Dashboard>("/api/manager/dashboard");
      setD(next);
      setNow(Date.now());
      setError(null);
      trackInvoices([...next.readyToBill, ...next.awaitingMyApproval].map((i) => i.id));
      trackCompleted(next.activity.filter((a) => a.step === "complete").map((a) => a.id));
      trackEvents(next.events.map((e) => e.id));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [trackInvoices, trackCompleted, trackEvents]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { getJson<{ sites: { id: string; name: string; customer: string }[] }>("/api/sites").then((r) => setSites(r.sites)).catch(() => undefined); }, [d?.me.id]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const connected = useLive(() => void load());

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="cards" label="Loading" />;

  const inProgress = d.activity.filter((a) => a.step !== "complete" && a.step !== "prepare");
  const upNext = d.activity.filter((a) => a.step === "prepare");
  const completed = d.activity.filter((a) => a.step === "complete");
  const sum = (xs: { net?: number; outstanding?: number }[]) => xs.reduce((s, x) => s + (x.net ?? x.outstanding ?? 0), 0);
  const greeting = new Date(now).getHours() < 12 ? "Good morning" : new Date(now).getHours() < 18 ? "Good afternoon" : "Good evening";

  return (
    <div className="mx-auto max-w-[1600px] px-4 py-6 sm:px-6">
      <div className="mb-6 flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <p className="text-sm text-mist-400">{d.me.role === "finance" ? "Finance · all customers" : "Client manager"}</p>
          <h1 className="text-3xl font-semibold tracking-tight">{greeting}, {d.me.name.split(" ")[0]}</h1>
        </div>
        <LiveDot connected={connected} />
        <EntitySwitcher className="lg:hidden" />
        <ActingAs onChange={() => void load()} />
      </div>

      <FraudAlerts scope="manager" refreshKey={d.me.id} />

      <div className="mb-6 grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(260px,1fr))]">
        {d.customers.map((c) => (
          <div key={c.id} className="rounded-card border border-ink-700/60 bg-ink-900 px-5 py-4">
            <p className="truncate font-medium">{c.name}</p>
            <p className="truncate text-xs text-mist-400">{c.sector}</p>
            <div className="mt-3 flex gap-5 text-sm">
              <span><span className="font-semibold">{c.sites}</span> <span className="text-mist-400">sites</span></span>
              <span><span className="font-semibold">{c.openJobs}</span> <span className="text-mist-400">open jobs</span></span>
              <span className={c.overdue ? "text-amber-400" : ""}><span className="font-semibold">{money0(c.outstanding, c.currency)}</span> <span className="text-mist-400">owed</span></span>
            </div>
            <BuildingLinks sites={sites.filter((s) => s.customer === c.name)} />
          </div>
        ))}
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <div className="grid content-start gap-4 lg:grid-cols-3">
          <Panel title="Ready to bill" count={d.readyToBill.length} total={sum(d.readyToBill)} currency={d.currency} tone="teal" testId="ready-to-bill">
            {d.readyToBill.length === 0 && <Empty>Nothing waiting. Drafts appear here the moment an engineer gets sign-off.</Empty>}
            {d.readyToBill.map((i) => (
              <li key={i.id}>
                <Link to={`/manager/invoices/${i.id}`} data-invoice={i.number}
                  className={`block px-5 py-4 transition hover:bg-ink-850 ${invoicesFresh.fresh.has(i.id) ? "animate-[flash_3s_ease-out]" : ""}`}>
                  <div className="flex items-baseline gap-2">
                    <span className="font-mono text-sm">{i.number}</span>
                    {invoicesFresh.fresh.has(i.id) && <Pill tone="teal">New</Pill>}
                    <span className="ml-auto font-semibold">{money(i.net, i.currency)}</span>
                  </div>
                  <p className="mt-1 truncate text-sm">{i.jobTitles[0]}</p>
                  <p className="mt-0.5 truncate text-xs text-mist-400">{i.site} · {i.jobRefs.join(", ")} · {ago(i.createdAt, now)}</p>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {i.overLimit && <Pill tone="amber">Over {money0(d.limit, d.currency)}: two approvers</Pill>}
                    {!i.canApprove && i.blockedReason && <Pill tone="rose">Needs another approver</Pill>}
                  </div>
                </Link>
              </li>
            ))}
          </Panel>

          <Panel title="Awaiting my approval" count={d.awaitingMyApproval.length} total={sum(d.awaitingMyApproval)} currency={d.currency} tone="amber" testId="awaiting-approval">
            {d.awaitingMyApproval.length === 0 && <Empty>No approvals waiting for you.</Empty>}
            {d.awaitingMyApproval.map((i) => (
              <li key={i.id}>
                <Link to={`/manager/invoices/${i.id}`} className={`block px-5 py-4 transition hover:bg-ink-850 ${invoicesFresh.fresh.has(i.id) ? "animate-[flash_3s_ease-out]" : ""}`}>
                  <div className="flex items-baseline gap-2">
                    <span className="font-mono text-sm">{i.number}</span>
                    <span className="ml-auto font-semibold">{money(i.net, i.currency)}</span>
                  </div>
                  <p className="mt-1 truncate text-sm">{i.jobTitles[0]}</p>
                  <p className="mt-0.5 truncate text-xs text-mist-400">{i.customer} · {i.site}</p>
                  <p className="mt-2 text-xs text-amber-400">{i.status === "pending_second_approval" ? `First approval: ${i.approvedBy}. Needs yours as second.` : "The client manager scheduled this work, so it comes to you."}</p>
                </Link>
              </li>
            ))}
          </Panel>

          <Panel title="Overdue payments" count={d.overdue.length} total={sum(d.overdue)} currency={d.currency} tone="rose" testId="overdue">
            {d.overdue.length === 0 && <Empty>Nothing overdue.</Empty>}
            {d.overdue.slice(0, 8).map((o) => (
              <li key={o.id}>
                <Link to={`/manager/invoices/${o.id}`} className="block px-5 py-4 transition hover:bg-ink-850">
                  <div className="flex items-baseline gap-2">
                    <span className="font-mono text-sm">{o.number}</span>
                    <span className="ml-auto font-semibold">{money(o.outstanding, o.currency)}</span>
                  </div>
                  <p className="mt-1 truncate text-sm">{o.customer}</p>
                  <p className="mt-0.5 text-xs text-rose-400">{o.daysOverdue} days overdue · due {dateShort(o.dueDate)}</p>
                </Link>
              </li>
            ))}
            {d.overdue.length > 8 && <li className="px-5 py-3 text-xs text-mist-400">and {d.overdue.length - 8} more</li>}
          </Panel>
        </div>

        <aside className="min-w-0 rounded-card border border-ink-700/60 bg-ink-900" data-testid="activity">
          <header className="flex items-center gap-2 border-b border-ink-800 px-5 py-4">
            <h2 className="flex-1 text-sm font-medium text-mist-300">Today's jobs, live</h2>
            <span className="text-xs text-mist-400">{d.activity.length} scheduled</span>
          </header>
          <div className="space-y-5 p-5">
            {[["In progress", inProgress], ["Up next", upNext], ["Completed today", completed]].map(([label, list]) => (
              <div key={label as string}>
                <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-mist-400">{label as string}</h3>
                {(list as Dashboard["activity"]).length === 0 && <p className="text-sm text-mist-400">{{ "In progress": "No engineer is on a job right now. Jobs move here when an engineer arrives on site.", "Up next": "Nothing else scheduled today.", "Completed today": "None signed off yet today." }[label as string]}</p>}
                <ul className="space-y-2">
                  {(list as Dashboard["activity"]).map((a) => (
                    <li key={a.id} data-job={a.reference}
                      className={`rounded-xl px-3 py-2.5 transition ${a.step === "complete" ? "bg-ink-850/60" : "bg-ink-850"} ${completedFresh.fresh.has(a.id) ? "animate-[flash_3s_ease-out] ring-1 ring-teal-400/50" : ""}`}>
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-xs text-mist-400">{clock(a.scheduledStart)}</span>
                        <span className="min-w-0 flex-1 truncate text-sm font-medium">{a.site}</span>
                        {a.step === "complete" ? <Pill tone="teal">Complete</Pill> : a.step === "prepare" ? <Pill>{a.priority}</Pill> : <Pill tone="teal">{STEP_LABELS[a.step]}</Pill>}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-mist-400">{a.engineer} · {a.asset} · {a.title}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            <div>
              <h3 className="mb-2 text-xs font-medium uppercase tracking-wider text-mist-400">Latest events</h3>
              <ol className="space-y-1.5">
                {d.events.length === 0 && <li className="text-sm text-mist-400">No events yet today.</li>}
                {d.events.slice(0, 10).map((e) => (
                  <li key={e.id} className={`flex gap-2 rounded-lg px-2 py-1 text-xs ${eventsFresh.fresh.has(e.id) ? "animate-[flash_3s_ease-out]" : ""}`}>
                    <span className="font-mono text-mist-400">{clock(e.at)}</span>
                    <span className="min-w-0 flex-1 truncate"><span className="text-mist-100">{e.engineer.split(" ")[0]}</span> <span className="text-mist-300">{EVENT_LABEL[e.type] ?? e.type}</span> <span className="text-mist-400">· {e.site}</span></span>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
