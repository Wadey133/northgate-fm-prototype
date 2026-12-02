// Nominal segments (part 3a of the finance, data, users and master data work): the eight segments' values as a tree, each
// account's rules, a checker for a dotted account code, and the sealed segment log. A data steward adds, renames and
// retires list values and projects; every other code is made by the database. Always on.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Lock, PageSkeleton, Pill } from "../ui/kit";
import { dateTime } from "../manager/format";
import { SegmentRules } from "./SegmentRules";

interface Definition { slot: number; name: string; holds: string; source: string; required: boolean; posting: number; retired: number }
interface Overview {
  definitions: Definition[];
  people: { id: string; name: string; role: string; manage: boolean }[];
  log: { seq: number; type: string; slot: number; code: string; at: string; hash: string; who: string; payload: Record<string, unknown> }[];
}
interface Value { code: string; name: string; parent: string | null; posting: boolean; retired: boolean; type: string | null }
interface Rule { account: string; slot: number; rule: string; limit: string | null }
interface Values { total: number; values: Value[]; rules: Rule[] }
interface Check { ok: boolean; problem: string | null; segments: { slot: number; segment: string; code: string; name: string | null }[] }

const KEY = "ngfm.segmentUser";
const EVENT: Record<string, string> = { value_added: "Added", value_renamed: "Renamed", value_retired: "Retired", rule_added: "Rule added", rule_retired: "Rule retired" };
const TYPES: Record<number, [string, string][]> = {
  6: [["", "All types"], ["C", "Customers"], ["S", "Suppliers"], ["E", "Employees"], ["V", "Vans"], ["P", "Projects"]],
  7: [["", "Contracts and jobs"], ["K", "Contracts"], ["J", "Jobs"]],
};
const LISTS = [2, 3, 4, 5];
const EXAMPLE = "NFMUK.5120.1110.LE01.MEC.C00000001.J-000000001.";
const field = "min-h-11 w-full min-w-0 rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm";
const primary = "min-h-11 rounded-full bg-teal-400 px-4 text-sm font-semibold text-ink-950 disabled:opacity-40";
const secondary = "min-h-11 rounded-full border border-ink-600 px-4 text-sm disabled:opacity-40";
const ruleText = (r: Rule) => (r.rule === "not_used" ? "not used" : `${r.rule}${r.limit === "C" ? ", customer" : r.limit === "S" ? ", supplier" : ""}`);

/** Values in tree order, each with its depth. A value whose parent is not in the list (filtered out) sits at the top. */
function tree(values: Value[]): (Value & { depth: number })[] {
  const codes = new Set(values.map((v) => v.code));
  const kids = new Map<string | null, Value[]>();
  for (const v of values) {
    const p = v.parent && codes.has(v.parent) ? v.parent : null;
    kids.set(p, [...(kids.get(p) ?? []), v]);
  }
  const out: (Value & { depth: number })[] = [];
  const walk = (p: string | null, depth: number) => {
    for (const v of (kids.get(p) ?? []).sort((a, b) => a.code.localeCompare(b.code))) { out.push({ ...v, depth }); walk(v.code, depth + 1); }
  };
  walk(null, 0);
  return out;
}

export function Segments() {
  const [d, setD] = useState<Overview | null>(null);
  const [params] = useSearchParams(); // a Data IO row links here: ?slot=3&q=2600
  const [slot, setSlot] = useState(() => { const n = Number(params.get("slot")); return n >= 1 && n <= 8 ? n : 2; });
  const [data, setData] = useState<Values | null>(null);
  const [text, setText] = useState(params.get("q") ?? "");
  const [type, setType] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [actorId, setActorId] = useState<string | null>(() => { try { return localStorage.getItem(KEY); } catch { return null; } });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ code: "", name: "", parent: "", like: "" });
  const [code, setCode] = useState(EXAMPLE);
  const [check, setCheck] = useState<Check | null>(null);

  const load = useCallback(() => getJson<Overview>("/api/segments").then(setD).catch((e: Error) => setError(e.message)), []);
  const loadValues = useCallback(() => getJson<Values>(`/api/segments/${slot}/values?${new URLSearchParams({ q: text, type })}`), [slot, text, type]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => { loadValues().then((v) => { if (!stale) setData(v); }).catch((e: Error) => { if (!stale) setError(e.message); }); }, text ? 250 : 0);
    return () => { stale = true; clearTimeout(timer); };
  }, [loadValues, text]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "segment_events")) { void load(); loadValues().then(setData).catch(() => undefined); } });
  useEffect(() => { if (d?.people.length && !d.people.some((p) => p.id === actorId)) setActorId(d.people[0]!.id); }, [d, actorId]);
  const rows = useMemo(() => tree(data?.values ?? []), [data]);

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="list" label="Loading the segments" />;

  const def = d.definitions.find((x) => x.slot === slot)!;
  const actor = d.people.find((p) => p.id === actorId) ?? null;
  const value = data?.values.find((v) => v.code === picked) ?? null;
  const editable = LISTS.includes(slot) || (slot === 6 && value?.type === "P" && value.posting);
  const headings = (data?.values ?? []).filter((v) => !v.posting && !v.retired);
  const accounts = (data?.values ?? []).filter((v) => v.posting && !v.retired);
  const open = (n: number) => { setSlot(n); setData(null); setText(""); setType(""); setPicked(null); setForm({ code: "", name: "", parent: "", like: "" }); setNotice(null); setError(null); };
  const act = async (url: string, body: Record<string, unknown>, say: (r: { code: string }) => string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(say(await postJson<{ code: string }>(url, body, { "x-acting-user": actorId ?? "" })));
      await Promise.all([load(), loadValues().then(setData)]);
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save that");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => { if (await act(`/api/segments/${slot}/values`, form, (r) => `${r.code} added`)) setForm({ code: "", name: "", parent: "", like: "" }); };
  const runCheck = () => { getJson<Check>(`/api/segments/check?${new URLSearchParams({ code })}`).then(setCheck).catch((e: Error) => setError(e.message)); };

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6" data-testid="segments">
      <Link to="/data" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← Data</Link>
      <div className="mt-2 mb-6 flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <h1 className="text-3xl font-semibold tracking-tight">Segments</h1>
          <p className="mt-1 text-sm text-mist-400">An account code is eight segments joined by dots. A blank is an empty slot.</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-mist-400">Acting as</span>
          <select value={actorId ?? ""} onChange={(e) => { setActorId(e.target.value); try { localStorage.setItem(KEY, e.target.value); } catch { /* fine */ } }} data-testid="segments-acting-as" className="min-h-11 max-w-56 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm">
            {d.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.role})</option>)}
          </select>
        </label>
      </div>
      {error && <div className="mb-4"><ErrorNote message={error} /></div>}
      {notice && <p role="status" className="mb-4 rounded-xl bg-teal-400/10 px-4 py-3 text-sm text-teal-400" data-testid="segments-notice">{notice}</p>}

      <Card title="Check an account code">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <input value={code} onChange={(e) => { setCode(e.target.value); setCheck(null); }} onKeyDown={(e) => { if (e.key === "Enter") runCheck(); }} aria-label="Account code" className={`${field} font-mono`} data-testid="segment-code" />
          <button className={primary} onClick={runCheck} data-testid="segment-check">Check</button>
        </div>
        {check && (
          <div className="mt-3" data-testid="segment-check-result">
            <p className="flex flex-wrap items-center gap-2 text-sm"><Pill tone={check.ok ? "teal" : "rose"}>{check.ok ? "Can be posted" : "Cannot be posted"}</Pill>{check.problem}</p>
            <dl className="mt-3 grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              {check.segments.map((s) => <div key={s.slot} className="flex gap-2"><dt className="w-32 shrink-0 text-mist-400">{s.segment}</dt><dd className="min-w-0">{s.code ? <><span className="font-mono text-xs">{s.code}</span> {s.name ?? "unknown"}</> : <span className="text-mist-400">blank</span>}</dd></div>)}
            </dl>
          </div>
        )}
      </Card>

      <div className="mt-6 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8" data-testid="segment-tabs">
        {d.definitions.map((x) => (
          <button key={x.slot} onClick={() => open(x.slot)} aria-pressed={x.slot === slot} className={`min-h-16 rounded-xl border px-3 py-2 text-left text-sm ${x.slot === slot ? "border-teal-400 bg-teal-400/10" : "border-ink-700 bg-ink-900"}`}>
            <span className="block text-xs text-mist-400">seg{x.slot}</span>
            <span className="block">{x.name}</span>
          </button>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="rounded-card border border-ink-700/60 bg-ink-900">
          <header className="border-b border-ink-800 px-5 py-4">
            <h2 className="text-sm font-medium text-mist-300">{def.name}</h2>
            <p className="mt-1 text-xs text-mist-400">{def.holds} {def.posting.toLocaleString("en-GB")} in use{def.retired ? `, ${def.retired} retired` : ""}. {def.source === "records" ? "Codes are made automatically." : "A list, kept by the data steward."}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Find a code or name" aria-label="Find a value" className={`${field} max-w-72`} data-testid="segment-search" />
              {TYPES[slot] && <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Type" className={`${field} max-w-48`}>{TYPES[slot]!.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
            </div>
          </header>
          <ul className="max-h-[36rem] overflow-y-auto py-1" data-testid="segment-values">
            {rows.map((v) => (
              <li key={v.code}>
                <button onClick={() => setPicked(v.code)} aria-pressed={picked === v.code} className={`flex min-h-11 w-full items-center gap-3 px-5 py-1.5 text-left text-sm ${picked === v.code ? "bg-teal-400/10" : "hover:bg-ink-850"}`} style={{ paddingLeft: `${1.25 + v.depth}rem` }}>
                  <span className="shrink-0 font-mono text-xs text-mist-400">{v.code}</span>
                  <span className={`min-w-0 flex-1 ${v.posting ? "" : "font-medium"} ${v.retired ? "text-mist-400 line-through" : ""}`}>{v.name}</span>
                  {v.retired ? <Pill tone="rose">Retired</Pill> : !v.posting && <Pill>Summary</Pill>}
                </button>
              </li>
            ))}
          </ul>
          {data && data.total > data.values.filter((v) => v.posting).length && <p className="border-t border-ink-800 px-5 py-3 text-xs text-mist-400">Showing the first {data.values.filter((v) => v.posting).length} of {data.total.toLocaleString("en-GB")}. Type to narrow it.</p>}
        </section>

        <div className="space-y-4">
          <Card title={value ? `${value.code} · ${value.name}` : "Pick a value"}>
            {!value && <p className="text-sm text-mist-400">Choose a value to see its details{slot === 2 ? " and its account rules" : ""}.</p>}
            {value && slot === 2 && value.posting && (
              <>
                <p className="mb-2 text-sm capitalize">{value.type}</p>
                <dl className="space-y-1 text-sm" data-testid="account-rules">
                  {(data?.rules ?? []).filter((r) => r.account === value.code).map((r) => (
                    <div key={r.slot} className="flex gap-2"><dt className="w-36 text-mist-400">{d.definitions.find((x) => x.slot === r.slot)?.name}</dt><dd className={r.rule === "required" ? "text-teal-400" : r.rule === "optional" ? "" : "text-mist-400"}>{ruleText(r)}</dd></div>
                  ))}
                </dl>
              </>
            )}
            {value && !value.posting && <p className="text-sm text-mist-400">A summary value: it groups the values under it and cannot be posted to.</p>}
            {value && editable && actor?.manage && !value.retired && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button className={secondary} disabled={busy} onClick={() => { const name = window.prompt("New name", value.name); if (name) void act(`/api/segments/${slot}/values/${value.code}/rename`, { name }, (r) => `${r.code} renamed`); }}>Rename</button>
                <button className={secondary} disabled={busy} onClick={() => { const reason = window.prompt("Why is it retired? It can't be used again.", ""); if (reason !== null) void act(`/api/segments/${slot}/values/${value.code}/retire`, { reason }, (r) => `${r.code} retired`); }}>Retire</button>
              </div>
            )}
          </Card>

          {actor?.manage && (LISTS.includes(slot) || slot === 6) && (
            <Card title={slot === 6 ? "Add a project" : "Add a value"}>
              <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
                {slot !== 6 && <input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} placeholder="Code" aria-label="Code" className={`${field} font-mono`} />}
                <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Name" aria-label="Name" className={field} />
                {slot !== 6 && (
                  <select value={form.parent} onChange={(e) => setForm({ ...form, parent: e.target.value })} aria-label="Sits under" className={field}>
                    <option value="">Sits under…</option>
                    {headings.map((v) => <option key={v.code} value={v.code}>{v.code} {v.name}</option>)}
                  </select>
                )}
                {slot === 2 && (
                  <select value={form.like} onChange={(e) => setForm({ ...form, like: e.target.value })} aria-label="Copy type and rules from" className={field}>
                    <option value="">Copy type and rules from…</option>
                    {accounts.map((v) => <option key={v.code} value={v.code}>{v.code} {v.name}</option>)}
                  </select>
                )}
                <button className={`${primary} justify-self-start`} disabled={busy || form.name.trim().length < 2 || (slot !== 6 && (!form.code || !form.parent)) || (slot === 2 && !form.like)} onClick={() => void add()} data-testid="segment-add">Add</button>
                <p className="text-xs text-mist-400">{slot === 6 ? "The code is given automatically." : "A code is never changed, deleted or reused."}</p>
              </div>
            </Card>
          )}
        </div>
      </div>

      <SegmentRules definitions={d.definitions} actorId={actorId} canManage={!!actor?.manage} highlight={params.get("rules")} />

      <section className="mt-6 rounded-card border border-ink-700/60 bg-ink-900" data-testid="segment-log">
        <header className="flex items-center gap-2 border-b border-ink-800 px-5 py-4 text-sm font-medium text-mist-300"><span className="text-amber-400"><Lock /></span>Segment log: can't be changed, each entry sealed to the one before</header>
        <ol className="divide-y divide-ink-800">
          {d.log.map((e) => (
            <li key={e.seq} className="flex flex-wrap items-baseline gap-x-3 px-5 py-2.5 text-sm">
              <span className="shrink-0 font-mono text-xs text-mist-400 sm:w-32">{dateTime(e.at)}</span>
              <span className="min-w-0 flex-1 basis-full sm:basis-0">{EVENT[e.type] ?? e.type} · seg{e.slot} <span className="font-mono text-xs">{e.code}</span> {String(e.payload.to ?? e.payload.name ?? (e.payload.mode ? `${String(e.payload.left)} → ${e.payload.mode === "allow" ? "only" : "never"} ${(e.payload.values as string[] | undefined)?.join(" ") ?? ""}` : ""))} <span className="text-mist-400">by {e.who}{e.payload.reason ? `: “${String(e.payload.reason)}”` : ""}</span></span>
              <span className="font-mono text-[11px] text-mist-400">#{e.seq} · {e.hash.slice(0, 10)}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
