// People and access (part 1 of the finance, data, users and master data work): who holds which roles, the roles and
// capabilities matrix, and access changes. One Superuser asks; a second approves or rejects; every step is sealed in
// the access log. Always on (access control is not a switchable module).
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Lock, PageSkeleton, Pill } from "../ui/kit";
import { dateTime } from "../manager/format";

interface Role { code: string; name: string; who: string; limit: string }
interface Overview {
  roles: Role[];
  capabilities: { code: string; area: string; label: string }[];
  matrix: { role: string; capability: string; level: string; scope: string; secondPerson: boolean }[];
  people: { id: string; name: string; mainRole: string; entityCode: string | null; superuser: boolean; roles: { id: string; role: string; from: string; to: string | null; entity: string | null }[] }[];
  engineers: number;
  superusers: { id: string; name: string; since: string }[];
  maxSuperusers: number;
  requests: { id: string; reference: string; kind: string; subject: string; subjectId: string; role: string | null; roleName: string | null; entityCode: string | null; endsOn: string | null; reason: string; requestedBy: string; requestedById: string; requestedAt: string; status: string; decidedBy: string | null; decidedAt: string | null; note: string | null }[];
  log: { seq: number; type: string; at: string; role: string | null; subject: string; who: string; device: string; reference: string | null; hash: string }[];
}

const KEY = "ngfm.superuser";
const KIND: Record<string, string> = { grant: "Give a role", remove: "Remove a role", superuser_add: "Add a Superuser", superuser_remove: "Remove a Superuser" };
const EVENT: Record<string, string> = { requested: "Asked for", approved: "Approved", rejected: "Rejected", granted: "Granted", removed: "Removed", superuser_added: "Superuser added", superuser_removed: "Superuser removed" };
const COMPANY: Record<string, string> = { "NGFM-UK": "UK", "NGFM-IE": "Ireland" };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function useSuperuser(list: { id: string }[]) {
  const [id, setId] = useState<string | null>(() => { try { return localStorage.getItem(KEY); } catch { return null; } });
  useEffect(() => { if (list.length && !list.some((s) => s.id === id)) setId(list[0]!.id); }, [list, id]);
  const choose = (v: string) => { setId(v); try { localStorage.setItem(KEY, v); } catch { /* fine */ } };
  return [id, choose] as const;
}

/** The roles and capabilities matrix, as in the document: R read, W write, A approve, X run or load, V approved views. */
function Matrix({ d }: { d: Overview }) {
  const cell = useMemo(() => new Map(d.matrix.map((m) => [`${m.role}|${m.capability}`, m])), [d.matrix]);
  const areas = [...new Set(d.capabilities.map((c) => c.area))];
  const mark = (m: Overview["matrix"][number]) => `${m.level}${m.scope === "own" ? "*" : m.scope === "sample" ? "‡" : ""}${m.secondPerson ? "†" : ""}`;
  return (
    <section className="mt-6 rounded-card border border-ink-700/60 bg-ink-900" data-testid="access-matrix">
      <header className="border-b border-ink-800 px-5 py-4">
        <h2 className="text-sm font-medium text-mist-300">Roles and capabilities</h2>
        <p className="mt-1 text-xs text-mist-400">R read · W create or edit · A approve · X run or load · V approved views only · * own records only · † a second person approves · ‡ sampled evidence, in a time window. Superuser is a capability held by at most {d.maxSuperusers} people.</p>
      </header>
      <div className="overflow-x-auto">
        <table className="w-max min-w-full border-collapse text-xs">
          <thead>
            <tr className="text-mist-400">
              <th className="sticky left-0 z-10 bg-ink-900 px-3 py-2 text-left font-medium">Capability</th>
              {d.roles.map((r) => <th key={r.code} title={`${r.who}: ${r.limit}`} className="h-32 w-8 px-1 align-bottom font-medium"><span className="inline-block whitespace-nowrap [writing-mode:vertical-rl] rotate-180">{r.name}</span></th>)}
              <th className="h-32 w-8 px-1 align-bottom font-medium text-amber-400"><span className="inline-block whitespace-nowrap [writing-mode:vertical-rl] rotate-180">Superuser</span></th>
            </tr>
          </thead>
          <tbody>
            {areas.map((area) => [
              <tr key={area}><td colSpan={d.roles.length + 2} className="sticky left-0 bg-ink-850 px-3 py-1.5 text-[11px] font-medium uppercase tracking-[0.1em] text-mist-400">{area}</td></tr>,
              ...d.capabilities.filter((c) => c.area === area).map((c) => (
                <tr key={c.code} className="border-t border-ink-800">
                  <td className="sticky left-0 z-10 max-w-64 bg-ink-900 px-3 py-1.5" title={c.code}>{c.label}</td>
                  {d.roles.map((r) => {
                    const m = cell.get(`${r.code}|${c.code}`);
                    return <td key={r.code} className={`px-1 py-1.5 text-center font-mono ${m ? (m.level === "A" ? "text-amber-400" : m.level === "W" || m.level === "X" ? "text-teal-400" : "text-mist-300") : "text-ink-600"}`}>{m ? mark(m) : "·"}</td>;
                  })}
                  <td className="px-1 py-1.5 text-center font-mono text-amber-400">{c.code === "role.grant" ? "W†" : <span className="text-ink-600">·</span>}</td>
                </tr>
              )),
            ])}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function Access() {
  const [d, setD] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState({ kind: "grant", userId: "", role: "", entityCode: "", endsOn: "", personRoleId: "", reason: "" });
  const load = useCallback(() => getJson<Overview>("/api/access").then(setD).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "role_requests")) void load(); });
  const [actor, setActor] = useSuperuser(d?.superusers ?? []);

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="list" label="Loading people and access" />;

  const roleName = (code: string | null) => d.roles.find((r) => r.code === code)?.name ?? code ?? "";
  const headers = { "x-acting-user": actor ?? "" };
  const call = async (label: string, url: string, body: Record<string, unknown>) => {
    setBusy(label);
    setError(null);
    try {
      await postJson(url, body, headers);
      await load();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save that");
      return false;
    } finally {
      setBusy(null);
    }
  };
  const pending = d.requests.filter((r) => r.status === "pending");
  const subject = d.people.find((p) => p.id === form.userId);
  const submit = async () => {
    if (await call("request", "/api/access/requests", { ...form, entityCode: form.entityCode || null, endsOn: form.endsOn || null, personRoleId: form.personRoleId || null })) {
      setForm({ kind: "grant", userId: "", role: "", entityCode: "", endsOn: "", personRoleId: "", reason: "" });
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6" data-testid="access">
      <Link to="/data" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← Data</Link>
      <div className="mt-2 mb-6 flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <h1 className="text-3xl font-semibold tracking-tight">People and access</h1>
          <p className="mt-1 text-sm text-mist-400">{d.roles.length} roles, {d.capabilities.length} capabilities · Superusers: {d.superusers.map((s) => s.name).join(", ")} ({d.superusers.length} of {d.maxSuperusers})</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-mist-400">Acting as Superuser</span>
          <select value={actor ?? ""} onChange={(e) => setActor(e.target.value)} data-testid="access-acting-as" className="min-h-11 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm">
            {d.superusers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      </div>
      {error && <div className="mb-4"><ErrorNote message={error} /></div>}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card title="Waiting for a second Superuser" aside={<span className="text-xs text-mist-400">{pending.length}</span>}>
          {pending.length === 0 && <p className="text-sm text-mist-400">Nothing is waiting.</p>}
          <ul className="space-y-3" data-testid="access-pending">
            {pending.map((r) => {
              const own = r.requestedById === actor || r.subjectId === actor;
              return (
                <li key={r.id} className="rounded-xl bg-ink-850 p-3 text-sm">
                  <p><span className="font-mono text-xs text-mist-400">{r.reference}</span> {KIND[r.kind]}: <strong>{r.roleName ?? "Superuser"}</strong> for <strong>{r.subject}</strong>{r.entityCode ? ` (${COMPANY[r.entityCode]})` : ""}{r.endsOn ? `, until ${day(r.endsOn)}` : ""}</p>
                  <p className="mt-1 text-xs text-mist-400">Asked by {r.requestedBy}, {dateTime(r.requestedAt)}: “{r.reason}”</p>
                  {own ? <p className="mt-2 text-xs text-amber-400">{r.requestedById === actor ? "You asked for this, so the other Superuser decides." : "This changes your own access, so the other Superuser decides."}</p> : (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button onClick={() => void call(r.id, `/api/access/requests/${r.id}/approve`, {})} disabled={busy !== null} className="min-h-11 rounded-full bg-teal-400 px-4 text-sm font-semibold text-ink-950 disabled:opacity-50" data-testid="access-approve">Approve</button>
                      <button onClick={() => { const note = window.prompt("Why is this rejected?", ""); if (note !== null) void call(r.id, `/api/access/requests/${r.id}/reject`, { note }); }} disabled={busy !== null} className="min-h-11 rounded-full border border-ink-600 px-4 text-sm disabled:opacity-50">Reject</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>

        <Card title="Ask for a change">
          <div className="grid gap-3 text-sm">
            <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value, personRoleId: "" })} aria-label="Change" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3">
              {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <select value={form.userId} onChange={(e) => setForm({ ...form, userId: e.target.value, personRoleId: "" })} aria-label="Person" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3">
              <option value="">Choose a person…</option>
              {d.people.filter((p) => p.id !== actor).map((p) => <option key={p.id} value={p.id}>{p.name} ({roleName(p.mainRole) || p.mainRole})</option>)}
            </select>
            {form.kind === "grant" && (
              <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-3">
                <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} aria-label="Role" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3">
                  <option value="">Role…</option>
                  {d.roles.filter((r) => r.code !== "system").map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
                </select>
                <select value={form.entityCode} onChange={(e) => setForm({ ...form, entityCode: e.target.value })} aria-label="Company" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3">
                  <option value="">Both companies</option><option value="NGFM-UK">UK only</option><option value="NGFM-IE">Ireland only</option>
                </select>
                <input type="date" value={form.endsOn} onChange={(e) => setForm({ ...form, endsOn: e.target.value })} aria-label="Ends on (optional)" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3" />
              </div>
            )}
            {form.kind === "remove" && subject && (
              <select value={form.personRoleId} onChange={(e) => setForm({ ...form, personRoleId: e.target.value })} aria-label="Role to remove" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3">
                <option value="">Role to remove…</option>
                {subject.roles.filter((r) => !r.to || r.to > new Date().toISOString()).map((r) => <option key={r.id} value={r.id}>{roleName(r.role)}</option>)}
              </select>
            )}
            <input value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Reason (kept in the access log)" aria-label="Reason" className="min-h-11 rounded-xl border border-ink-700 bg-ink-850 px-3" />
            <button onClick={() => void submit()} disabled={busy !== null || !form.userId || form.reason.trim().length < 5 || (form.kind === "grant" && !form.role)}
              className="min-h-11 rounded-full bg-teal-400 px-5 font-semibold text-ink-950 disabled:opacity-40" data-testid="access-request">Ask for approval</button>
            <p className="text-xs text-mist-400">A second Superuser must approve. Nobody can change their own access.</p>
          </div>
        </Card>
      </div>

      <section className="mt-6 rounded-card border border-ink-700/60 bg-ink-900" data-testid="access-people">
        <header className="flex flex-wrap items-baseline gap-x-3 border-b border-ink-800 px-5 py-4">
          <h2 className="text-sm font-medium text-mist-300">People and their roles</h2>
          <span className="text-xs text-mist-400">plus {d.engineers.toLocaleString("en-GB")} engineers, each with the Engineer role</span>
        </header>
        <ul className="divide-y divide-ink-800">
          {d.people.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-5 py-2.5 text-sm">
              <span className="w-44 shrink-0 font-medium">{p.name}</span>
              {p.entityCode && <span className="text-xs text-mist-400">{COMPANY[p.entityCode]}</span>}
              <span className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                {p.superuser && <Pill tone="amber">Superuser</Pill>}
                {p.roles.map((r) => {
                  const ended = r.to !== null && r.to <= new Date().toISOString();
                  return <span key={r.id} className={`rounded-full px-2.5 py-0.5 text-xs ${ended ? "bg-ink-850 text-mist-400 line-through" : "bg-teal-400/10 text-teal-400"}`} title={`From ${day(r.from)}${r.to ? ` to ${day(r.to)}` : ""}`}>{roleName(r.role)}{r.entity ? ` (${COMPANY[r.entity]})` : ""}{r.to && !ended ? ` · until ${day(r.to)}` : ""}</span>;
                })}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <Matrix d={d} />

      <section className="mt-6 rounded-card border border-ink-700/60 bg-ink-900" data-testid="access-log">
        <header className="flex items-center gap-2 border-b border-ink-800 px-5 py-4 text-sm font-medium text-mist-300"><span className="text-amber-400"><Lock /></span>Access log: can't be changed, each entry sealed to the one before</header>
        <ol className="divide-y divide-ink-800">
          {d.log.map((e) => (
            <li key={e.seq} className="flex flex-wrap items-baseline gap-x-3 px-5 py-2.5 text-sm">
              <span className="shrink-0 font-mono text-xs text-mist-400 sm:w-32">{dateTime(e.at)}</span>
              <span className="min-w-0 flex-1 basis-full sm:basis-0">{EVENT[e.type] ?? e.type}{e.role ? ` · ${roleName(e.role)}` : ""} · {e.subject} <span className="text-mist-400">by {e.who}{e.reference ? ` · ${e.reference}` : ""}</span></span>
              <span className="font-mono text-[11px] text-mist-400">#{e.seq} · {e.hash.slice(0, 10)}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
