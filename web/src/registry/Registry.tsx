// Master data registry (part 2 of the finance, data, users and master data work): one record of each address, company,
// part and certification. Find it, create it from a lookup, or hold it as an exception that a second person decides.
// Always on (reference data is part of the shared base).
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Lock, PageSkeleton, Pill } from "../ui/kit";
import { dateTime } from "../manager/format";

type Kind = "address" | "company" | "part" | "certification";
interface Person { id: string; name: string; role: string; manage: string | null; raise: boolean; decide: boolean }
interface Exception {
  id: string; reference: string; kind: Kind; name: string; expectedKey: string | null; reason: string; customer: string | null; latitude: number | null; longitude: number | null; words: string | null;
  raisedBy: string; raisedById: string; raisedAt: string; status: string; decidedBy: string | null; decidedAt: string | null; note: string | null; matchedKey: string | null; matchedAt: string | null;
}
interface Overview {
  sources: { code: Kind; name: string; version: number; refreshedAt: string | null; refreshedBy: string | null; waiting: number; entries: number }[];
  exceptions: Exception[];
  organisations: { id: string; name: string; companyNumber: string | null; exception: string | null; roles: string[]; branches: number }[];
  people: Person[];
  customers: { id: string; name: string; managerId: string }[];
  log: { seq: number; type: string; kind: Kind; subject: string; at: string; device: string; who: string; reference: string | null; hash: string }[];
  sites: { total: number; unverified: number };
}
interface Result { key: string; label: string; record: string | null; certType: string | null; engineerId: string | null }
interface Resolved { outcome: string; label: string; exception: string | null }
interface Refreshed { entries: number; matched: string[]; conflicts: { reference: string; why: string }[] }

const KEY = "ngfm.registryUser";
const KIND: Record<Kind, string> = { address: "Address", company: "Company", part: "Part", certification: "Certification" };
const HINT: Record<Kind, string> = { address: "UPRN, street, town or postcode", company: "Company number or name", part: "Catalogue code or description", certification: "Certificate number or engineer" };
const EVENT: Record<string, string> = {
  source_refreshed: "Source refreshed", entry_changed: "Entry changed", record_created: "Created from the lookup", organisation_created: "Organisation created", role_added: "Role added",
  exception_raised: "Exception raised", exception_approved: "Exception approved", exception_rejected: "Exception rejected", matched: "Matched to its key",
};
const TONE: Record<string, "neutral" | "teal" | "amber" | "rose"> = { pending: "amber", approved: "teal", rejected: "rose", matched: "neutral" };
const field = "min-h-11 w-full min-w-0 rounded-xl border border-ink-700 bg-ink-850 px-3";
const primary = "min-h-11 rounded-full bg-teal-400 px-4 text-sm font-semibold text-ink-950 disabled:opacity-40";
const secondary = "min-h-11 rounded-full border border-ink-600 px-4 text-sm disabled:opacity-40";
const EMPTY_HOLD = { name: "", reason: "", expectedKey: "", latitude: "", longitude: "", siteType: "" };

export function Registry() {
  const [d, setD] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actorId, setActorId] = useState<string | null>(() => { try { return localStorage.getItem(KEY); } catch { return null; } });
  const [kind, setKind] = useState<Kind>("address");
  const [text, setText] = useState("");
  const [results, setResults] = useState<Result[] | null>(null);
  const [customerId, setCustomerId] = useState("");
  const [role, setRole] = useState<"customer" | "supplier">("supplier");
  const [holding, setHolding] = useState(false);
  const [hold, setHold] = useState(EMPTY_HOLD);
  const [orgFilter, setOrgFilter] = useState("");

  const load = useCallback(() => getJson<Overview>("/api/registry").then(setD).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table.startsWith("registry_"))) void load(); });
  useEffect(() => { if (d?.people.length && !d.people.some((p) => p.id === actorId)) setActorId(d.people[0]!.id); }, [d, actorId]);
  useEffect(() => {
    if (text.trim().length < 2) { setResults(null); return; }
    let stale = false;
    const timer = setTimeout(() => {
      getJson<{ results: Result[] }>(`/api/registry/search?${new URLSearchParams({ kind, q: text })}`)
        .then((r) => { if (!stale) setResults(r.results); }).catch((e: Error) => { if (!stale) setError(e.message); });
    }, 250);
    return () => { stale = true; clearTimeout(timer); };
  }, [kind, text]);

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="list" label="Loading the registry" />;

  const actor = d.people.find((p) => p.id === actorId) ?? null;
  const choose = (id: string) => { setActorId(id); setCustomerId(""); setError(null); setNotice(null); try { localStorage.setItem(KEY, id); } catch { /* fine */ } };
  const call = async <T,>(url: string, body: Record<string, unknown>, say: (r: T) => string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await postJson<T>(url, body, { "x-acting-user": actorId ?? "" });
      setNotice(say(r));
      await load();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save that");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const customers = d.customers.filter((c) => actor?.manage === "all" || c.managerId === actorId);
  const create = async (r: Result) => {
    const body = { kind, key: r.key, customerId, role, certType: r.certType, engineerId: r.engineerId };
    if (await call<Resolved>("/api/registry/resolve", body, (x) => (x.outcome === "found" ? `Already in the registry: ${x.label}` : `Created from the lookup: ${x.label}`))) setText("");
  };
  const submitHold = async () => {
    const pin = kind === "address" ? { latitude: Number(hold.latitude), longitude: Number(hold.longitude) } : {};
    const body = { kind, customerId, role, hold: { name: hold.name, reason: hold.reason, expectedKey: hold.expectedKey || null, siteType: hold.siteType || null, ...pin } };
    if (await call<Resolved>("/api/registry/resolve", body, (x) => `Held as ${x.exception}: waiting for a data steward`)) { setHold(EMPTY_HOLD); setHolding(false); }
  };
  const locate = () => navigator.geolocation?.getCurrentPosition(
    (p) => setHold((h) => ({ ...h, latitude: p.coords.latitude.toFixed(6), longitude: p.coords.longitude.toFixed(6) })),
    () => setError("This device's location is not available. Type the pin instead."));
  const refresh = (code: Kind, name: string) => void call<Refreshed>(`/api/registry/sources/${code}/refresh`, {}, (r) => {
    const matched = r.matched.length ? `, ${r.matched.join(", ")} matched` : "";
    const conflicts = r.conflicts.length ? `. Needs a person: ${r.conflicts.map((c) => `${c.reference} (${c.why.toLowerCase()})`).join(", ")}` : "";
    return `${name}: ${r.entries} ${r.entries === 1 ? "entry" : "entries"} taken${matched}${conflicts}`;
  });
  const open = d.exceptions.filter((x) => x.status === "pending");
  const past = d.exceptions.filter((x) => x.status !== "pending");
  const orgs = d.organisations.filter((o) => `${o.name} ${o.companyNumber ?? ""}`.toLowerCase().includes(orgFilter.toLowerCase()));
  const both = d.organisations.filter((o) => o.roles.length > 1).length;

  const actions = (x: Exception) => {
    if (x.status === "matched" || x.status === "approved") return null;
    if (x.raisedById === actorId) return x.status === "pending" ? <p className="mt-2 text-xs text-amber-400">You raised this, so a data steward decides.</p> : null;
    if (!actor?.decide) return x.status === "pending" ? <p className="mt-2 text-xs text-mist-400">A data steward decides this.</p> : null;
    return (
      <div className="mt-2 flex flex-wrap gap-2">
        {x.status === "pending" && <button className={primary} disabled={busy} data-testid="exception-approve" onClick={() => void call<{ reference: string }>(`/api/registry/exceptions/${x.id}/approve`, {}, (r) => `${r.reference} approved`)}>Approve</button>}
        {x.status === "pending" && <button className={secondary} disabled={busy} onClick={() => { const note = window.prompt("Why is this rejected?", ""); if (note !== null) void call<{ reference: string }>(`/api/registry/exceptions/${x.id}/reject`, { note }, (r) => `${r.reference} rejected`); }}>Reject</button>}
        <button className={secondary} disabled={busy} onClick={() => { const key = window.prompt("Link to which key in the source?", x.expectedKey ?? ""); if (key) void call<{ reference: string }>(`/api/registry/exceptions/${x.id}/link`, { key }, (r) => `${r.reference} linked`); }}>Link to a key</button>
      </div>
    );
  };
  const exceptionRow = (x: Exception) => (
    <li key={x.id} className="rounded-xl bg-ink-850 p-3 text-sm" data-testid={`exception-${x.reference}`}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1"><span className="font-mono text-xs text-mist-400">{x.reference}</span><strong>{x.name}</strong><Pill tone={TONE[x.status]}>{x.status === "pending" ? "Unverified" : x.status}</Pill></p>
      <p className="mt-1 text-xs text-mist-400">{KIND[x.kind]}{x.customer ? ` for ${x.customer}` : ""} · raised by {x.raisedBy}, {dateTime(x.raisedAt)}: “{x.reason}”</p>
      {x.latitude !== null && <p className="mt-1 text-xs text-mist-400">Map pin <span className="font-mono">{x.latitude.toFixed(5)}, {x.longitude?.toFixed(5)}</span> · {x.words}</p>}
      {x.expectedKey && x.status !== "matched" && <p className="mt-1 text-xs text-mist-400">Expecting <span className="font-mono">{x.expectedKey}</span>: matched automatically when the source publishes it</p>}
      {x.decidedBy && x.decidedAt && <p className="mt-1 text-xs text-mist-400">{x.status === "rejected" ? "Rejected" : "Approved"} by {x.decidedBy}, {dateTime(x.decidedAt)}{x.note ? `: “${x.note}”` : ""}</p>}
      {x.matchedKey && x.matchedAt && <p className="mt-1 text-xs text-mist-400">Matched to <span className="font-mono">{x.matchedKey}</span>, {dateTime(x.matchedAt)}</p>}
      {x.status === "pending" && x.kind === "address" && <p className="mt-2 text-xs text-amber-400">Work can go ahead here, but nothing can be invoiced until this is approved or matched.</p>}
      {actions(x)}
    </li>
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6" data-testid="registry">
      <Link to="/data" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← Data</Link>
      <div className="mt-2 mb-6 flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <h1 className="text-3xl font-semibold tracking-tight">Master data registry</h1>
          <p className="mt-1 text-sm text-mist-400">One record of each thing · {d.organisations.length} organisations, {both} both customer and supplier · {d.sites.total} sites, {d.sites.unverified} unverified</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-mist-400">Acting as</span>
          <select value={actorId ?? ""} onChange={(e) => choose(e.target.value)} data-testid="registry-acting-as" className="min-h-11 max-w-56 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm">
            {d.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.role})</option>)}
          </select>
        </label>
      </div>
      {error && <div className="mb-4"><ErrorNote message={error} /></div>}
      {notice && <p role="status" className="mb-4 rounded-xl bg-teal-400/10 px-4 py-3 text-sm text-teal-400" data-testid="registry-notice">{notice}</p>}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card title="Waiting for a second person" aside={<span className="text-xs text-mist-400">{open.length}</span>}>
          {open.length === 0 && <p className="text-sm text-mist-400">Nothing is waiting.</p>}
          <ul className="space-y-3" data-testid="registry-pending">{open.map(exceptionRow)}</ul>
        </Card>

        <Card title="Find, or create from a lookup">
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 text-sm">
            <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <select value={kind} onChange={(e) => { setKind(e.target.value as Kind); setResults(null); setHolding(false); }} aria-label="What to look up" className={field}>
                {(Object.keys(KIND) as Kind[]).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
              </select>
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder={HINT[kind]} aria-label="Search the registry" data-testid="registry-search" className={field} />
            </div>
            {kind === "address" && (
              <select value={customerId} onChange={(e) => setCustomerId(e.target.value)} aria-label="Customer" className={field}>
                <option value="">Customer for a new site…</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
            {kind === "company" && (
              <select value={role} onChange={(e) => setRole(e.target.value as "customer" | "supplier")} aria-label="Role" className={field}>
                <option value="supplier">As a supplier</option>
                <option value="customer">As a customer</option>
              </select>
            )}
            {results && (
              <ul className="divide-y divide-ink-800 rounded-xl bg-ink-850" data-testid="registry-results">
                {results.length === 0 && <li className="px-3 py-3 text-mist-400">Not in the source.</li>}
                {results.map((r) => (
                  <li key={`${r.key}-${r.label}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
                    <span className="min-w-0 flex-1 basis-48"><span className="block">{r.label}</span><span className="font-mono text-xs text-mist-400">{r.key}</span></span>
                    {r.record ? <Pill tone="teal">On record</Pill> : <button className={secondary} disabled={busy || (kind === "address" && !customerId)} onClick={() => void create(r)}>Create</button>}
                  </li>
                ))}
              </ul>
            )}
            {!holding && actor?.raise && (kind === "address" || kind === "company") && (
              <button className={`${secondary} justify-self-start`} onClick={() => { setHold({ ...EMPTY_HOLD, name: text }); setHolding(true); }} data-testid="registry-hold">No key yet? Hold it as an exception</button>
            )}
            {holding && (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-xl border border-amber-400/30 p-3">
                <input value={hold.name} onChange={(e) => setHold({ ...hold, name: e.target.value })} placeholder={kind === "address" ? "Site name" : "Name"} aria-label="Name" className={field} />
                <input value={hold.reason} onChange={(e) => setHold({ ...hold, reason: e.target.value })} placeholder="Why it has no key yet (kept in the log)" aria-label="Reason" className={field} />
                <input value={hold.expectedKey} onChange={(e) => setHold({ ...hold, expectedKey: e.target.value })} placeholder="Key you expect, if known" aria-label="Expected key" className={field} />
                {kind === "address" && (
                  <>
                    <input value={hold.siteType} onChange={(e) => setHold({ ...hold, siteType: e.target.value })} placeholder="Type of site" aria-label="Type of site" className={field} />
                    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
                      <input inputMode="decimal" value={hold.latitude} onChange={(e) => setHold({ ...hold, latitude: e.target.value })} placeholder="Pin latitude" aria-label="Pin latitude" className={field} />
                      <input inputMode="decimal" value={hold.longitude} onChange={(e) => setHold({ ...hold, longitude: e.target.value })} placeholder="Pin longitude" aria-label="Pin longitude" className={field} />
                    </div>
                    <button className={`${secondary} justify-self-start`} onClick={locate}>Use this device's location</button>
                  </>
                )}
                <div className="flex flex-wrap gap-2">
                  <button className={primary} disabled={busy || hold.name.trim().length < 3 || hold.reason.trim().length < 10 || (kind === "address" && (!customerId || !hold.latitude || !hold.longitude))} onClick={() => void submitHold()} data-testid="registry-hold-submit">Hold for a second person</button>
                  <button className={secondary} onClick={() => setHolding(false)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        </Card>
      </div>

      <section className="mt-6 rounded-card border border-ink-700/60 bg-ink-900" data-testid="registry-sources">
        <header className="border-b border-ink-800 px-5 py-4">
          <h2 className="text-sm font-medium text-mist-300">Sources</h2>
          <p className="mt-1 text-xs text-mist-400">Our copy of each authoritative source. A refresh takes what it has published and re-matches anything held for its key. Simulated in the demo.</p>
        </header>
        <ul className="divide-y divide-ink-800">
          {d.sources.map((s) => (
            <li key={s.code} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-sm">
              <span className="min-w-0 flex-1 basis-56">
                <span className="block font-medium">{s.name}</span>
                <span className="text-xs text-mist-400">{s.entries.toLocaleString("en-GB")} entries · version {s.version}{s.refreshedBy && s.refreshedAt ? ` · refreshed by ${s.refreshedBy}, ${dateTime(s.refreshedAt)}` : ""}</span>
              </span>
              {s.waiting > 0 && <Pill tone="amber">{s.waiting} published</Pill>}
              <button className={secondary} disabled={busy || actor?.manage !== "all"} data-testid={`refresh-${s.code}`} onClick={() => refresh(s.code, s.name)}>Refresh source</button>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-6 rounded-card border border-ink-700/60 bg-ink-900" data-testid="registry-organisations">
        <header className="flex flex-wrap items-center gap-3 border-b border-ink-800 px-5 py-4">
          <h2 className="mr-auto text-sm font-medium text-mist-300">Organisations: one record each</h2>
          <input value={orgFilter} onChange={(e) => setOrgFilter(e.target.value)} placeholder="Filter" aria-label="Filter organisations" className="min-h-11 w-48 rounded-full border border-ink-700 bg-ink-850 px-4 text-sm" />
        </header>
        <ul className="max-h-96 divide-y divide-ink-800 overflow-y-auto">
          {orgs.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-5 py-2.5 text-sm">
              <span className="min-w-0 flex-1 basis-56">{o.name}{o.branches > 1 && <span className="text-xs text-mist-400"> · {o.branches} branches</span>}</span>
              <span className="font-mono text-xs text-mist-400">{o.companyNumber ?? `held: ${o.exception}`}</span>
              {o.roles.map((r) => <Pill key={r} tone={r === "customer" ? "teal" : "neutral"}>{r === "customer" ? "Customer" : "Supplier"}</Pill>)}
              {!o.companyNumber && <Pill tone="amber">Unverified</Pill>}
            </li>
          ))}
        </ul>
      </section>

      {past.length > 0 && <div className="mt-6"><Card title="Decided and matched exceptions"><ul className="space-y-3" data-testid="registry-past">{past.map(exceptionRow)}</ul></Card></div>}

      <section className="mt-6 rounded-card border border-ink-700/60 bg-ink-900" data-testid="registry-log">
        <header className="flex items-center gap-2 border-b border-ink-800 px-5 py-4 text-sm font-medium text-mist-300"><span className="text-amber-400"><Lock /></span>Registry log: can't be changed, each entry sealed to the one before</header>
        <ol className="divide-y divide-ink-800">
          {d.log.map((e) => (
            <li key={e.seq} className="flex flex-wrap items-baseline gap-x-3 px-5 py-2.5 text-sm">
              <span className="shrink-0 font-mono text-xs text-mist-400 sm:w-32">{dateTime(e.at)}</span>
              <span className="min-w-0 flex-1 basis-full sm:basis-0">{EVENT[e.type] ?? e.type} · {e.subject} <span className="text-mist-400">by {e.who}{e.reference ? ` · ${e.reference}` : ""}</span></span>
              <span className="font-mono text-[11px] text-mist-400">#{e.seq} · {e.hash.slice(0, 10)}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
