// Left and right segment rules (Prompt 20c): when a segment holds a value (or any value under a heading), which values the
// next segment may take. The database refuses a posting that breaks a live rule. A data steward adds a rule (seeing first
// how many earlier lines it would have refused: they stay as posted) or retires one, with a reason. Never edited.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { ErrorNote, Pill } from "../ui/kit";
import { dateTime } from "../manager/format";

interface Named { code: string; name: string | null }
interface Rule { number: string; leftSlot: number; left: Named; rightSlot: number; mode: "allow" | "deny"; values: Named[]; reason: string; by: string; at: string; retired: { at: string; by: string; reason: string } | null; breaks: number | null }
interface Preview { ok: boolean; problem: string | null; breaks: number | null }
interface Props { definitions: { slot: number; name: string }[]; actorId: string | null; canManage: boolean; highlight: string | null }

const field = "min-h-11 w-full min-w-0 rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm";
const primary = "min-h-11 rounded-full bg-teal-400 px-4 text-sm font-semibold text-ink-950 disabled:opacity-40";
const secondary = "min-h-11 rounded-full border border-ink-600 px-4 text-sm disabled:opacity-40";
const named = (v: Named) => `${v.code}${v.name ? ` ${v.name}` : ""}`;
const lines = (n: number) => `${n.toLocaleString("en-GB")} earlier line${n === 1 ? "" : "s"}`;
const EMPTY = { leftSlot: 3, leftCode: "", mode: "allow", values: "", reason: "" };

export function SegmentRules({ definitions, actorId, canManage, highlight }: Props) {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [options, setOptions] = useState<{ left: Named[]; right: Named[] }>({ left: [], right: [] });
  const marked = useRef<HTMLLIElement | null>(null);
  const seg = (slot: number) => definitions.find((d) => d.slot === slot)?.name ?? `seg${slot}`;

  const load = useCallback(() => getJson<{ rules: Rule[] }>("/api/segments/rules").then((r) => setRules(r.rules)).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "segment_events")) void load(); });
  useEffect(() => { if (highlight && rules) marked.current?.scrollIntoView({ block: "center" }); }, [highlight, rules]);
  // Suggestions for both sides: headings and values of the two segments (the long ones give their first few hundred).
  useEffect(() => {
    let stale = false;
    const get = (slot: number) => getJson<{ values: { code: string; name: string; retired: boolean }[] }>(`/api/segments/${slot}/values`).then((r) => r.values.filter((v) => !v.retired).map((v) => ({ code: v.code, name: v.name })));
    Promise.all([get(form.leftSlot), get(form.leftSlot + 1)]).then(([left, right]) => { if (!stale) setOptions({ left, right }); }).catch(() => undefined);
    return () => { stale = true; };
  }, [form.leftSlot]);

  const body = () => ({ leftSlot: form.leftSlot, leftCode: form.leftCode, mode: form.mode, values: form.values.split(/[;,\s]+/).filter(Boolean), reason: form.reason });
  const change = (next: Partial<typeof EMPTY>) => { setForm({ ...form, ...next }); setPreview(null); setNotice(null); };
  const check = async () => {
    setError(null);
    try { setPreview(await postJson<Preview>("/api/segments/rules/preview", body())); } catch (e) { setError(e instanceof ApiError ? e.message : "Could not check that"); }
  };
  const act = async (url: string, payload: Record<string, unknown>, say: (r: { number: string; breaks?: number }) => string) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      setNotice(say(await postJson<{ number: string; breaks?: number }>(url, payload, { "x-acting-user": actorId ?? "" })));
      await load();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not save that");
      return false;
    } finally { setBusy(false); }
  };
  const add = async () => {
    if (await act("/api/segments/rules", body(), (r) => `${r.number} added${r.breaks ? `: ${lines(r.breaks)} would break it, and stay as posted` : ""}`)) { setForm(EMPTY); setPreview(null); }
  };

  const live = (rules ?? []).filter((r) => !r.retired), retired = (rules ?? []).filter((r) => r.retired);
  const row = (r: Rule) => (
    <li key={r.number} ref={r.number === highlight ? marked : undefined} className={`px-5 py-3 text-sm ${r.number === highlight ? "bg-teal-400/10" : ""}`} data-rule={r.number}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-xs text-mist-400">{r.number}</span>
        <span className="min-w-0 flex-1 basis-64">
          When {seg(r.leftSlot).toLowerCase()} is <b className="font-medium">{named(r.left)}</b>, {seg(r.rightSlot).toLowerCase()} {r.mode === "allow" ? "must be under" : "can't be"}{" "}
          <b className="font-medium">{r.values.map(named).join(r.mode === "allow" ? " or " : " nor ")}</b>
        </span>
        {r.retired ? <Pill tone="rose">Retired</Pill> : <Pill tone={r.mode === "allow" ? "teal" : "amber"}>{r.mode === "allow" ? "Only these" : "Never these"}</Pill>}
      </div>
      <p className="mt-1 text-xs text-mist-400">“{r.reason}” · {r.by}, {dateTime(r.at)}
        {r.retired ? ` · retired by ${r.retired.by}, ${dateTime(r.retired.at)}: “${r.retired.reason}”` : r.breaks ? ` · ${lines(r.breaks)} from before it would break it (they stay as posted)` : " · every earlier line keeps it"}
      </p>
      {!r.retired && canManage && (
        <button className={`${secondary} mt-2`} disabled={busy} data-testid="rule-retire"
          onClick={() => { const reason = window.prompt(`Why is ${r.number} retired? It stops applying at once and can't be brought back.`, ""); if (reason !== null) void act(`/api/segments/rules/${r.number}/retire`, { reason }, (x) => `${x.number} retired`); }}>Retire</button>
      )}
    </li>
  );

  return (
    <section className="mt-6 rounded-card border border-ink-700/60 bg-ink-900" data-testid="segment-rules">
      <header className="border-b border-ink-800 px-5 py-4">
        <h2 className="text-sm font-medium text-mist-300">Rules between neighbouring segments</h2>
        <p className="mt-1 text-xs text-mist-400">When a segment holds a value (or any value under a heading), the next segment may take only some values. A posting that breaks a rule is refused. A rule is never edited: retire it and add a new one.</p>
      </header>
      {error && <div className="px-5 pt-4"><ErrorNote message={error} /></div>}
      {notice && <p role="status" className="mx-5 mt-4 rounded-xl bg-teal-400/10 px-4 py-3 text-sm text-teal-400" data-testid="rules-notice">{notice}</p>}
      {!rules ? <p className="px-5 py-4 text-sm text-mist-400">Loading the rules…</p> : (
        <ol className="divide-y divide-ink-800" data-testid="rules-live">
          {live.length ? live.map(row) : <li className="px-5 py-4 text-sm text-mist-400">No rules: every combination the account rules allow can be posted.</li>}
        </ol>
      )}
      {retired.length > 0 && (
        <details className="border-t border-ink-800" open={retired.some((r) => r.number === highlight)}>
          <summary className="flex min-h-11 cursor-pointer items-center px-5 text-sm text-mist-300">Retired rules ({retired.length})</summary>
          <ol className="divide-y divide-ink-800">{retired.map(row)}</ol>
        </details>
      )}

      {canManage && (
        <div className="border-t border-ink-800 px-5 py-4" data-testid="rule-form">
          <h3 className="mb-3 text-sm font-medium text-mist-300">Add a rule</h3>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="text-xs text-mist-400">When
              <select value={form.leftSlot} onChange={(e) => change({ leftSlot: Number(e.target.value), leftCode: "", values: "" })} className={`${field} mt-1 text-mist-100`} data-testid="rule-left-slot">
                {definitions.filter((d) => d.slot < 8).map((d) => <option key={d.slot} value={d.slot}>{d.name} (then {seg(d.slot + 1).toLowerCase()})</option>)}
              </select>
            </label>
            <label className="text-xs text-mist-400">is
              <input value={form.leftCode} onChange={(e) => change({ leftCode: e.target.value.toUpperCase() })} list="rule-left-options" placeholder="Code or heading" className={`${field} mt-1 font-mono text-mist-100`} data-testid="rule-left-code" />
            </label>
            <label className="text-xs text-mist-400">{seg(form.leftSlot + 1)}
              <select value={form.mode} onChange={(e) => change({ mode: e.target.value })} className={`${field} mt-1 text-mist-100`} data-testid="rule-mode">
                <option value="allow">must be under one of</option>
                <option value="deny">can never be</option>
              </select>
            </label>
            <label className="text-xs text-mist-400">these codes or headings
              <input value={form.values} onChange={(e) => change({ values: e.target.value.toUpperCase() })} list="rule-right-options" placeholder="Separated by spaces" className={`${field} mt-1 font-mono text-mist-100`} data-testid="rule-values" />
            </label>
            <label className="text-xs text-mist-400 sm:col-span-2 lg:col-span-4">Why
              <input value={form.reason} onChange={(e) => change({ reason: e.target.value })} placeholder="What the rule protects" className={`${field} mt-1 text-mist-100`} data-testid="rule-reason" />
            </label>
          </div>
          <datalist id="rule-left-options">{options.left.map((v) => <option key={v.code} value={v.code}>{v.name}</option>)}</datalist>
          <datalist id="rule-right-options">{options.right.map((v) => <option key={v.code} value={v.code}>{v.name}</option>)}</datalist>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button className={secondary} disabled={busy || !form.leftCode || !form.values} onClick={() => void check()} data-testid="rule-check">Check against the ledger</button>
            <button className={primary} disabled={busy || !preview?.ok} onClick={() => void add()} data-testid="rule-add">Add the rule</button>
            {preview && (
              <span className={`text-sm ${preview.ok ? (preview.breaks ? "text-amber-400" : "text-teal-400") : "text-rose-400"}`} data-testid="rule-preview">
                {!preview.ok ? preview.problem : preview.breaks ? `${lines(preview.breaks)} would break it. They stay as posted; new postings must keep it.` : "Every earlier line keeps it."}
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
