// Data IO exports (Prompt 19d): choose what, say why, and download a CSV that is kept with its SHA-256. Every export and
// download is in the sealed log, including the Auditor's CSVs and batches' files as received.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ApiError, getJson, postJson, saveText } from "../api";
import { useLive } from "../live";
import { dateTime } from "../manager/format";
import { Card, ErrorNote, Lock, PageSkeleton } from "../ui/kit";

interface Person { id: string; name: string; role: string; company: string | null; may: boolean }
interface Data {
  types: { code: string; label: string; description: string; perCompany: boolean; dated: boolean }[];
  companies: { code: string; name: string; currency: string }[];
  people: Person[];
  exports: { id: string; reference: string; label: string; company: string | null; parameters: Record<string, string>; purpose: string; rows: number; sha256: string; at: string; who: string; downloads: number }[];
  log: { seq: number; type: string; subject: string; at: string; who: string; device: string; hash: string }[];
}
const KEY = "ngfm.exportUser";
const EVENT: Record<string, string> = { run: "Exported", downloaded: "Downloaded", import_file_downloaded: "File as received downloaded:", audit_exported: "Auditor exported" };
const FIELD = "mt-1.5 block min-h-11 w-full rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm text-mist-100";

export function Exports() {
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actor, setActor] = useState<string | null>(() => { try { return localStorage.getItem(KEY); } catch { return null; } });
  const [form, setForm] = useState({ type: "ledger", company: "", purpose: "", from: "", to: "" });
  const load = useCallback(() => getJson<Data>("/api/exports").then(setD).catch((e: Error) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (!changes.length || changes.some((c) => c.table === "export_events")) void load(); });
  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="list" label="Loading exports" />;

  const me = d.people.find((p) => p.id === actor) ?? d.people.find((p) => p.name === "Imran Sadiq") ?? d.people[0];
  const t = d.types.find((x) => x.code === form.type) ?? d.types[0]!;
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true); setError(null); setDone(null);
    try { setDone(await fn()); await load(); } catch (err) { setError(err instanceof ApiError ? err.message : "Could not do that"); } finally { setBusy(false); }
  };
  const create = () => run(async () => {
    const r = await postJson<{ reference: string; rows: number }>("/api/exports", { ...form, company: me?.company ?? form.company, actingUserId: me?.id });
    setForm({ ...form, purpose: "" });
    return `${r.reference} is ready: ${r.rows.toLocaleString("en-GB")} rows.`;
  });
  const download = (id: string) => run(async () => {
    const f = await postJson<{ fileName: string; content: string }>(`/api/exports/${id}/download`, { actingUserId: me?.id });
    saveText(f.fileName, f.content);
    return `${f.fileName} downloaded.`;
  });

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6" data-testid="exports">
      <Link to="/data/imports" className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← Imports</Link>
      <div className="mt-2 mb-6 flex flex-wrap items-end gap-4">
        <div className="mr-auto"><p className="text-sm text-mist-400">Data IO</p><h1 className="text-3xl font-semibold tracking-tight">Exports</h1></div>
        <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-sm"><span className="text-mist-400">Acting as</span>
          <select value={me?.id} data-testid="export-acting-as" className="min-h-11 w-full max-w-[22rem] min-w-0 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm sm:w-auto"
            onChange={(e) => { setActor(e.target.value); setError(null); try { localStorage.setItem(KEY, e.target.value); } catch { /* fine */ } }}>
            {d.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.role})</option>)}
          </select>
        </label>
      </div>

      <Card title="New export" className="mb-6">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="text-sm text-mist-300">What<select value={t.code} onChange={set("type")} className={FIELD} data-testid="export-type">{d.types.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}</select></label>
          {t.perCompany && (
            <label className="text-sm text-mist-300">Company
              {me?.company ? <span className={`${FIELD} flex items-center`}>{d.companies.find((c) => c.code === me.company)?.name}</span> : (
                <select value={form.company} onChange={set("company")} className={FIELD} data-testid="export-company"><option value="">Both, each in its own currency</option>{d.companies.map((c) => <option key={c.code} value={c.code}>{c.name} ({c.currency})</option>)}</select>)}
            </label>
          )}
          {t.dated && t.code !== "trial_balance" && <label className="text-sm text-mist-300">From (optional)<input type="date" value={form.from} onChange={set("from")} className={FIELD} /></label>}
          {t.dated && <label className="text-sm text-mist-300">{t.code === "trial_balance" ? "At the end of (optional)" : "To (optional)"}<input type="date" value={form.to} onChange={set("to")} className={FIELD} /></label>}
          <label className="text-sm text-mist-300 sm:col-span-2">What is it for?<input value={form.purpose} onChange={set("purpose")} maxLength={300} className={FIELD} data-testid="export-purpose" /></label>
        </div>
        <p className="mt-2 text-xs text-mist-400">{t.description}</p>
        {me && !me.may && <p className="mt-3 text-sm text-amber-400" data-testid="cannot-export">{me.name}'s exports are limited to a sample, which is not built yet, so they can't export.</p>}
        <button onClick={() => void create()} disabled={busy || !me?.may || form.purpose.trim().length < 10} className="mt-4 min-h-11 rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:opacity-40" data-testid="export-run">{busy ? "Working…" : "Export"}</button>
        {error && <div className="mt-3" data-testid="export-error"><ErrorNote message={error} /></div>}
        {done && <p className="mt-3 text-sm text-teal-400" data-testid="export-done">{done}</p>}
      </Card>

      <section className="mb-6 rounded-card border border-ink-700/60 bg-ink-900">
        <header className="border-b border-ink-800 px-5 py-4"><h2 className="text-sm font-medium text-mist-300">Exports, newest first</h2></header>
        {d.exports.length === 0 && <p className="px-5 py-6 text-sm text-mist-400">No exports yet.</p>}
        <ul className="divide-y divide-ink-800" data-testid="export-list">
          {d.exports.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3">
              <span className="font-mono text-sm">{x.reference}</span>
              <span className="min-w-0 flex-1 basis-56">
                <span className="block text-sm">{x.label}{x.company ? ` · ${d.companies.find((c) => c.code === x.company)?.name ?? x.company}` : " · both companies"}{x.parameters.from || x.parameters.to ? ` · ${x.parameters.from ?? "start"} to ${x.parameters.to ?? "today"}` : ""}</span>
                <span className="block text-xs text-mist-400">{x.purpose} · {x.who}, {dateTime(x.at)} · {x.rows.toLocaleString("en-GB")} rows · downloaded {x.downloads === 1 ? "once" : `${x.downloads} times`}</span>
                <span className="block truncate font-mono text-[11px] text-mist-400" title={x.sha256}>SHA-256 {x.sha256}</span>
              </span>
              <button onClick={() => void download(x.id)} disabled={busy || !me?.may} className="min-h-11 rounded-full border border-ink-600 px-4 text-sm text-teal-400 disabled:opacity-40" data-testid="export-download">Download</button>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-card border border-ink-700/60 bg-ink-900" data-testid="export-log">
        <header className="flex items-center gap-2 border-b border-ink-800 px-5 py-4 text-sm font-medium text-mist-300"><span className="text-amber-400"><Lock /></span>Export log: can't be changed, each entry sealed to the one before</header>
        <ol className="divide-y divide-ink-800">
          {d.log.map((e) => (
            <li key={e.seq} className="flex flex-wrap items-baseline gap-x-3 px-5 py-3 text-sm">
              <span className="w-40 shrink-0 font-mono text-xs text-mist-400">{dateTime(e.at)}</span>
              <span className="min-w-0 flex-1 basis-60">{EVENT[e.type] ?? e.type} {e.subject} <span className="text-mist-400">by {e.who} · {e.device}</span></span>
              <span className="font-mono text-[11px] text-mist-400">#{e.seq} · {e.hash.slice(0, 10)}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
