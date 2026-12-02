// Data IO (Prompt 13): import files from outside providers. Upload a file of a chosen type; every row is mapped and
// checked; an approver excludes any failed rows with a reason, then approves or rejects; a loader loads an approved batch
// by its batch number or load reference. Batches and their log update live.
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ApiError, getJson, postJson, saveText } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Lock, PageSkeleton, Pill } from "../ui/kit";
import { ago, dateTime } from "../manager/format";

type Subject = "transaction" | "master";
interface Person { id: string; name: string; role: string; entityCode: string | null; stages: Subject[]; approves: Subject[]; loads: Subject[]; stageTypes: string[]; approveSecond: boolean; approveJournals: boolean; reverses: string[]; archives: boolean }
interface ImportType { code: string; label: string; description: string; headers: string[]; entityCode: string | null; subject: Subject }
interface Batch {
  id: string; reference: string; type: string; typeLabel: string; subject: Subject; entityCode: string | null; fileName: string; fileSha256: string; status: "staged" | "approved" | "loaded" | "rejected" | "failed";
  rows: number; ok: number; warnings: number; errors: number; loaded: number | null; uploadedBy: string; uploadedById: string; uploadedAt: string;
  decidedBy: string | null; decidedAt: string | null; decisionNote: string | null;
  loadReference: string | null; excluded: number; failureReason: string | null; loadedBy: string | null; loadedAt: string | null; lookupTerm: string | null;
  archived: boolean; reverses: { id: string; reference: string; type: string } | null; reversedBy: string | null;
}
interface Change { effect: string; n: number }
interface Documents { noun: string; n: number; total: number; currency: "GBP" | "EUR"; overLimit: boolean }
interface Found { documents: Documents | null; import: Batch; changes: Change[]; toLoad: number; excluded: number; net: number | null; vat: number | null; gross: number | null; currency: "GBP" | "EUR" | null }
interface Row { rowNo: number; raw: Record<string, string>; outcome: "ok" | "warning" | "error"; messages: string[]; loaded: boolean; label: string | null; effect: string | null; recordType: string | null; recordKey: string | null; excludedReason: string | null; excludedBy: string | null }
interface Detail { reversible: { number: string; label: string; total: number; reversedBy: string | null; pending: string | null }[]; documents: Documents | null; import: Batch; changes: Change[]; headers: string[]; rows: Row[]; totalRows: number; log: { seq: number; type: string; at: string; who: string; device: string; lookupTerm: string | null; payload: Record<string, unknown>; hash: string }[] }

const KEY = "ngfm.importUser";
const ROLE: Record<string, string> = { scheduler: "Helpdesk", finance: "Finance director", fleet_manager: "Fleet manager", ap_clerk: "AP clerk", ar_clerk: "AR clerk", gl_clerk: "GL clerk", finance_supervisor: "Finance supervisor", dataio_operator: "Data IO operator", transaction_loader: "Transaction loader", data_steward: "Data steward", master_data_loader: "Master data loader" };
const APPROVER: Record<Subject, string> = { transaction: "a Finance supervisor or director", master: "a data steward" };
const LOADER: Record<Subject, string> = { transaction: "Transaction loader", master: "Master data loader" };
const EFFECT: Record<string, string> = { added: "added", role_added: "given a new role", renamed: "renamed", retired: "retired", held: "already held", posted: "posted", reversed: "reversed" };
const documentText = (d: Documents) => `${d.n} ${d.noun}${d.n === 1 ? "" : "s"}, ${d.total.toLocaleString("en-GB", { style: "currency", currency: d.currency })}${d.noun === "invoice" ? " with VAT" : ""}`;
const RECORD: Record<string, (key: string) => { to: string; text: string }> = {
  site: (k) => ({ to: `/sites/${k}`, text: "Open the site" }),
  segment: (k) => ({ to: `/data/segments?slot=${k.split(":")[0]}&q=${encodeURIComponent(k.split(":")[1] ?? "")}`, text: k.split(":")[1] ?? "" }),
  segment_rule: (k) => ({ to: `/data/segments?rules=${encodeURIComponent(k)}`, text: k }),
  purchase_invoice: (k) => ({ to: `/records/purchase-invoices/${k}`, text: k }),
  journal: (k) => ({ to: `/records/journals/${k}`, text: k }),
  fuel_statement: (k) => ({ to: `/data/imports?q=${k}`, text: k }),
};
const rowsText = (n: number) => `${n.toLocaleString("en-GB")} row${n === 1 ? "" : "s"}`;
const changeText = (c: Change[]) => c.map((x) => `${x.n} ${EFFECT[x.effect] ?? x.effect}`).join(", ");
const COMPANY: Record<string, string> = { "NGFM-UK": "UK", "NGFM-IE": "Ireland" };
const STATUS: Record<string, { label: string; tone: "teal" | "amber" | "rose" | "neutral" }> = {
  staged: { label: "Waiting for approval", tone: "amber" }, approved: { label: "Waiting to load", tone: "amber" }, loaded: { label: "Loaded", tone: "teal" }, rejected: { label: "Rejected", tone: "rose" }, failed: { label: "Failed to load", tone: "rose" },
};
const LOG: Record<string, string> = { uploaded: "Uploaded", row_excluded: "Excluded", approved: "Approved", loaded: "Loaded", rejected: "Rejected", failed: "Load failed", archived: "Archived", restored: "Restored" };
const OUTCOME: Record<string, { label: string; tone: "teal" | "amber" | "rose" }> = { ok: { label: "OK", tone: "teal" }, warning: { label: "Warning", tone: "amber" }, error: { label: "Error", tone: "rose" } };

/** A finance row's amount, as it is in the file. */
function RowAmount({ raw, type, currency }: { raw: Record<string, string>; type: string; currency: string }) {
  const show = (v: string | undefined, after = "") => (v ? `${Number.isFinite(Number(v)) ? money(Number(v), currency) : v}${after}` : "");
  const text = type === "journals" ? show(raw.Debit, " debit") || show(raw.Credit, " credit") : type === "purchase_invoices" ? show(raw.Total) : "";
  return text ? <span className="font-mono text-sm">{text}</span> : null;
}

function RecordLink({ type, id }: { type: string; id: string }) {
  const l = RECORD[type]?.(id) ?? { to: "/data/registry", text: "Open the registry" };
  return <Link to={l.to} className={`ml-2 inline-flex min-h-11 items-center px-2 text-teal-400 ${RECORD[type] && type !== "site" ? "font-mono" : ""}`}>{l.text}</Link>;
}

function useImportUser(people: Person[]) {
  const [id, setId] = useState<string | null>(() => { try { return localStorage.getItem(KEY); } catch { return null; } });
  useEffect(() => {
    if (people.length && !people.some((p) => p.id === id)) {
      const joanne = people.find((p) => p.name === "Joanne Kettlewell") ?? people[0];
      if (joanne) setId(joanne.id);
    }
  }, [people, id]);
  const choose = (v: string) => { setId(v); try { localStorage.setItem(KEY, v); } catch { /* fine */ } };
  return [id, choose] as const;
}

function ActingPicker({ people, value, onChange }: { people: Person[]; value: string | null; onChange: (v: string) => void }) {
  return (
    <label className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-sm">
      <span className="text-mist-400">Acting as</span>
      <select value={value ?? ""} onChange={(e) => onChange(e.target.value)} data-testid="import-acting-as"
        className="min-h-11 w-full max-w-[22rem] min-w-0 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm sm:w-auto">
        {people.map((p) => <option key={p.id} value={p.id}>{p.name} ({ROLE[p.role] ?? p.role}{p.entityCode ? `, ${COMPANY[p.entityCode] ?? p.entityCode}` : ""})</option>)}
      </select>
    </label>
  );
}

function Counts({ b }: { b: Pick<Batch, "rows" | "ok" | "warnings" | "errors"> }) {
  return (
    <span className="flex flex-wrap gap-x-3 text-xs">
      <span>{rowsText(b.rows)}</span>
      <span className="text-teal-400">{b.ok.toLocaleString("en-GB")} OK</span>
      {b.warnings > 0 && <span className="text-amber-400">{b.warnings} warning{b.warnings > 1 ? "s" : ""}</span>}
      {b.errors > 0 && <span className="text-rose-400">{b.errors} error{b.errors > 1 ? "s" : ""}</span>}
    </span>
  );
}

function Shell({ children, people, actor, setActor, back }: { children: ReactNode; people: Person[]; actor: string | null; setActor: (v: string) => void; back?: boolean }) {
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6" data-testid="imports">
      <Link to={back ? "/data/imports" : "/data"} className="-ml-2 inline-flex min-h-11 items-center rounded-full px-2 text-sm text-mist-300">← {back ? "Imports" : "Data"}</Link>
      <div className="mt-2 mb-6 flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <p className="text-sm text-mist-400">Data IO</p>
          <h1 className="text-3xl font-semibold tracking-tight">Imports</h1>
        </div>
        {!back && <Link to="/data/exports" className="inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm text-teal-400" data-testid="exports-link">Exports</Link>}
        <ActingPicker people={people} value={actor} onChange={setActor} />
      </div>
      {children}
    </div>
  );
}

const money = (v: number, currency: string) => v.toLocaleString("en-GB", { style: "currency", currency });
const person = (b: Batch) => [
  `${b.uploadedBy}, ${ago(b.uploadedAt)}`,
  b.decidedBy ? `${b.status === "rejected" ? "rejected" : "approved"} by ${b.decidedBy}` : "",
  b.loadedBy ? `loaded by ${b.loadedBy}` : "",
].filter(Boolean).join(" · ");

/** One field: a batch number or load reference. Look it up, see what will be loaded, then confirm. */
function LoadBox({ actor, me, term, setTerm, onDone }: { actor: string | null; me: Person | undefined; term: string; setTerm: (v: string) => void; onDone: () => void }) {
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null); setDone(null);
    try { await fn(); } catch (err) { setFound(null); setError(err instanceof ApiError ? err.message : "Could not do that"); } finally { setBusy(false); }
  };
  const look = () => run(async () => { setFound(null); setFound(await getJson<Found>(`/api/imports/lookup?term=${encodeURIComponent(term.trim())}`)); });
  const load = () => run(async () => {
    const r = await postJson<{ reference: string; loaded: number; already: boolean }>("/api/imports/load", { term: term.trim(), actingUserId: actor });
    setFound(null); setTerm("");
    setDone(r.already ? `${r.reference} was already loaded: nothing changed.` : `${r.reference} loaded: ${rowsText(r.loaded)}.`);
    onDone();
  });
  const b = found?.import;
  return (
    <Card title="Load a batch">
      <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void look(); }}>
        <label className="min-w-0 flex-1 basis-56 text-sm text-mist-300">Batch number or load reference
          <input value={term} onChange={(e) => { setTerm(e.target.value); setFound(null); setError(null); setDone(null); }} maxLength={50} placeholder="IMP-000123" data-testid="load-term"
            className="mt-1.5 block min-h-11 w-full rounded-xl border border-ink-700 bg-ink-850 px-3 font-mono text-sm text-mist-100" />
        </label>
        <button type="submit" disabled={busy || term.trim().length < 3} className="min-h-11 rounded-full border border-ink-600 px-5 text-sm disabled:opacity-40" data-testid="load-lookup">Look up</button>
      </form>
      {error && <div className="mt-3" data-testid="load-error"><ErrorNote message={error} /></div>}
      {done && <p className="mt-3 text-sm text-teal-400" data-testid="load-done">{done}</p>}
      {found && b && (
        <div className="mt-4 rounded-xl border border-ink-700 p-4" data-testid="load-summary">
          <p className="flex flex-wrap items-center gap-2"><span className="font-mono font-semibold">{b.reference}</span><Pill tone={STATUS[b.status]!.tone}>{STATUS[b.status]!.label}</Pill>{b.loadReference && <span className="font-mono text-xs text-mist-400">{b.loadReference}</span>}</p>
          <p className="mt-1 break-words text-sm text-mist-300">{b.typeLabel} · {b.fileName}{b.entityCode ? ` · ${COMPANY[b.entityCode] ?? b.entityCode}` : ""}</p>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div><dt className="text-xs text-mist-400">{b.status === "loaded" ? "Rows loaded" : "Rows to load"}</dt><dd>{(b.loaded ?? found.toLoad).toLocaleString("en-GB")}</dd></div>
            <div><dt className="text-xs text-mist-400">Excluded</dt><dd>{found.excluded}</dd></div>
            {found.changes.length > 0 && <div className="col-span-2"><dt className="text-xs text-mist-400">What changes</dt><dd data-testid="load-changes">{changeText(found.changes)}</dd></div>}
            {found.documents && <div className="col-span-2"><dt className="text-xs text-mist-400">What it posts</dt><dd data-testid="load-documents">{documentText(found.documents)}</dd></div>}
            {!found.documents && found.gross !== null && found.currency && <div><dt className="text-xs text-mist-400">Total with VAT</dt><dd>{money(found.gross, found.currency)}</dd></div>}
            <div><dt className="text-xs text-mist-400">Approved by</dt><dd>{b.decidedBy}</dd></div>
          </dl>
          {b.warnings > 0 && <p className="mt-2 text-xs text-amber-400">{b.warnings} row{b.warnings > 1 ? "s have" : " has"} a warning, kept with it.</p>}
          {b.status === "loaded" ? <p className="mt-3 text-sm text-mist-300">Already loaded{b.loadedBy ? ` by ${b.loadedBy} ${dateTime(b.loadedAt)}` : ""}. Nothing to do.</p> : (
            <>
              {me && !me.loads.includes(b.subject) && <p className="mt-3 text-sm text-amber-400" data-testid="cannot-load">{me.name} can't load this: a {LOADER[b.subject]} does. Choose them under "Acting as".</p>}
              <button onClick={() => void load()} disabled={busy || !me?.loads.includes(b.subject)} className="mt-3 min-h-11 rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:opacity-40" data-testid="load-confirm">{busy ? "Loading…" : `Load ${b.reference}`}</button>
            </>
          )}
          <Link to={`/data/imports/${b.id}`} className="ml-2 inline-flex min-h-11 items-center rounded-full px-3 text-sm text-teal-400">See the batch</Link>
        </div>
      )}
    </Card>
  );
}

function BatchRows({ list }: { list: Batch[] }) {
  return (
    <>
      {list.map((b) => {
        const st = STATUS[b.status] ?? STATUS.staged!;
        return (
          <li key={b.id}>
            <Link to={`/data/imports/${b.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-ink-850" data-import={b.reference}>
              <span className="font-mono text-sm">{b.reference}</span>
              <span className="min-w-0 flex-1 basis-48">
                <span className="block truncate text-sm">{b.typeLabel} · {b.fileName}</span>
                <span className="block text-xs text-mist-400">{b.loadReference && <span className="font-mono">{b.loadReference} · </span>}{person(b)}</span>
              </span>
              <Counts b={b} />
              {b.reversedBy && <Pill tone="amber">Reversed</Pill>}
              <Pill tone={st.tone}>{st.label}</Pill>
            </Link>
          </li>
        );
      })}
    </>
  );
}

export function Imports() {
  const [params] = useSearchParams();
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [archived, setArchived] = useState(false);
  const [term, setTerm] = useState("");
  const [loadRef, setLoadRef] = useState("");
  const [data, setData] = useState<{ imports: Batch[]; waiting: Batch[]; types: ImportType[]; people: Person[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState("fuel_card_uk");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const asked = useRef(0);
  const load = useCallback(() => {
    const n = ++asked.current; // only the newest question's answer is shown: replies can arrive out of order
    return getJson<{ imports: Batch[]; waiting: Batch[]; types: ImportType[]; people: Person[] }>(`/api/imports?q=${encodeURIComponent(search)}${archived ? "&archived=1" : ""}`).then((r) => { if (n === asked.current) setData(r); }).catch((e: Error) => setError(e.message));
  }, [search, archived]);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (changes.length === 0 || changes.some((c) => c.table === "import_batches" || c.table === "import_events")) void load(); });
  const [actor, setActor] = useImportUser(data?.people ?? []);

  if (error && !data) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!data) return <PageSkeleton variant="list" label="Loading imports" />;
  const mine = data.people.find((p) => p.id === actor);
  const types = data.types.filter((x) => !mine?.stageTypes.length || mine.stageTypes.includes(x.code));
  const t = types.find((x) => x.code === type) ?? types[0];

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const r = await postJson<{ id: string }>("/api/imports", { type: t?.code, fileName: file.name, content: await file.text(), loadReference: loadRef, actingUserId: actor });
      navigate(`/data/imports/${r.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not upload the file");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell people={data.people} actor={actor} setActor={setActor}>
      <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <LoadBox actor={actor} me={data.people.find((p) => p.id === actor)} term={term} setTerm={setTerm} onDone={() => void load()} />
        <section className="rounded-card border border-ink-700/60 bg-ink-900" data-testid="waiting-to-load">
          <header className="border-b border-ink-800 px-5 py-4"><h2 className="text-sm font-medium text-mist-300">Waiting to load, oldest first</h2></header>
          {data.waiting.length === 0 ? <p className="px-5 py-6 text-sm text-mist-400">Nothing is waiting to load.</p> : <ul className="divide-y divide-ink-800"><BatchRows list={data.waiting} /></ul>}
        </section>
      </div>

      <Card title="Upload a file" className="mb-6">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div>
            <label className="text-sm text-mist-300" htmlFor="import-type">What kind of file is it?</label>
            <select id="import-type" value={t?.code} onChange={(e) => setType(e.target.value)} data-testid="import-type"
              className="mt-1.5 block min-h-11 w-full rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm">
              {((["transaction", "master"]) as Subject[]).map((s) => {
                const list = types.filter((x) => x.subject === s);
                return list.length > 0 && <optgroup key={s} label={s === "master" ? "Master data" : "Transactions"}>{list.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}</optgroup>;
              })}
            </select>
            {t && <p className="mt-2 text-xs text-mist-400">{t.description} Columns: {t.headers.join(", ")}.</p>}
            <p className="mt-2 text-xs text-mist-400">Nothing is loaded until a second person approves it and a loader loads it. The person who uploads a file can't approve it.</p>
            <label className="mt-3 block text-sm text-mist-300">Load reference (optional)
              <input value={loadRef} onChange={(e) => setLoadRef(e.target.value)} maxLength={50} placeholder="A name the loader can use instead of the batch number" data-testid="load-reference"
                className="mt-1.5 block min-h-11 w-full rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm text-mist-100" />
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <a href={`/api/imports/samples/${t?.code}`} className="inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm text-teal-400" data-testid="sample-link">Download a sample</a>
            {mine && !mine.stageTypes.length ? <p className="max-w-60 text-sm text-amber-400" data-testid="cannot-stage">{mine.name} doesn't stage files.</p> : <label className={`inline-flex min-h-11 cursor-pointer items-center rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 ${busy ? "opacity-60" : ""}`}>
              <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => void upload(e)} disabled={busy} data-testid="import-file" />
              {busy ? "Checking…" : "Upload CSV"}
            </label>}
          </div>
        </div>
        {error && <div className="mt-3"><ErrorNote message={error} /></div>}
      </Card>

      <section className="rounded-card border border-ink-700/60 bg-ink-900">
        <header className="flex flex-wrap items-center gap-3 border-b border-ink-800 px-5 py-4">
          <h2 className="mr-auto text-sm font-medium text-mist-300">{archived ? "Archived imports" : search.trim() ? "Matching imports" : "Imports, newest first"}</h2>
          <button onClick={() => setArchived(!archived)} aria-pressed={archived} className={`min-h-11 rounded-full border px-4 text-xs ${archived ? "border-teal-400/50 bg-teal-400/10 text-teal-400" : "border-ink-700 text-mist-300"}`} data-testid="show-archived">Archived</button>
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Batch number, load reference or file" aria-label="Search imports" data-testid="import-search"
            className="min-h-11 w-full min-w-0 rounded-full border border-ink-700 bg-ink-850 px-4 text-sm sm:w-80" />
        </header>
        {data.imports.length === 0 && <p className="px-5 py-6 text-sm text-mist-400">{archived ? "Nothing archived matches." : "No imports match. Archived batches are under Archived."}</p>}
        <ul className="divide-y divide-ink-800" data-testid="import-list"><BatchRows list={data.imports} /></ul>
      </section>
    </Shell>
  );
}

export function ImportDetail() {
  const { id = "" } = useParams();
  const [d, setD] = useState<Detail | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [filter, setFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [params] = useSearchParams();
  const [ask, setAsk] = useState<{ kind: "reject" | "exclude" | "reverse" | "archive" | "restore"; rows: number[] | "all" } | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const navigate = useNavigate();
  // A document's record page links here to reverse it.
  const wanted = params.get("reverse");
  useEffect(() => { if (wanted) { setChosen([wanted]); setAsk({ kind: "reverse", rows: "all" }); } }, [wanted]);
  const [reason, setReason] = useState("");
  const asked = useRef(0);
  const load = useCallback(() => {
    const n = ++asked.current;
    return getJson<Detail>(`/api/imports/${id}?filter=${filter}&offset=${offset}`).then((r) => { if (n === asked.current) setD(r); }).catch((e: Error) => setError(e.message));
  }, [id, filter, offset]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { getJson<{ people: Person[] }>("/api/imports").then((r) => setPeople(r.people)).catch(() => undefined); }, []);
  useLive((changes) => { if (changes.length === 0 || changes.some((c) => (c.table === "import_batches" && c.id === id) || c.table === "import_events")) void load(); });
  const [actor, setActor] = useImportUser(people);

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="list" label="Loading import" />;
  const b = d.import;
  const st = STATUS[b.status] ?? STATUS.staged!;
  const mine = actor === b.uploadedById;
  const me = people.find((p) => p.id === actor);
  const cannot = !mine && me !== undefined && !me.approves.includes(b.subject);
  const open = b.errors - b.excluded;
  const decide = async (kind: "approve" | "reject" | "exclude" | "reverse" | "archive" | "restore", body: Record<string, unknown> = {}) => {
    setBusy(kind);
    setError(null);
    try {
      const r = await postJson<{ id?: string }>(`/api/imports/${id}/${kind}`, { actingUserId: actor, ...body });
      setAsk(null);
      setReason("");
      if (kind === "reverse" && r.id) { setChosen([]); navigate(`/data/imports/${r.id}`); return; }
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save that");
    } finally {
      setBusy(null);
    }
  };
  const saveFile = async () => {
    setError(null);
    try {
      const f = await postJson<{ fileName: string; content: string }>(`/api/imports/${id}/file`, { actingUserId: actor });
      saveText(f.fileName, f.content);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not download the file");
    }
  };
  const left = d.reversible.filter((x) => !x.reversedBy && !x.pending);
  const mayReverse = left.length > 0 && me?.reverses.includes(b.type) === true;
  const settled = b.status === "loaded" || b.status === "rejected" || b.status === "failed";
  const blocked = mine || cannot || busy !== null;
  const heading = b.status === "staged" ? "Decision" : b.status === "approved" ? "Waiting to load" : b.status === "loaded" ? "Loaded" : "Decided";
  const show = d.headers.slice(0, 6);

  return (
    <Shell people={people} actor={actor} setActor={setActor} back>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="font-mono text-xl font-semibold" data-testid="import-reference">{b.reference}</h2>
        <Pill tone={st.tone}>{st.label}</Pill>
        {b.archived && <Pill tone="neutral">Archived</Pill>}
        <span className="text-sm text-mist-400">{b.typeLabel}</span>
      </div>
      {error && <div className="mb-4"><ErrorNote message={error} /></div>}

      <div className="mb-4 grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card title="File">
          <p className="text-sm">{b.fileName}</p>
          <p className="mt-1 break-all font-mono text-[11px] text-mist-400">SHA-256 {b.fileSha256}</p>
          <div className="mt-3"><Counts b={b} /></div>
          <p className="mt-2 text-xs text-mist-400">Uploaded by {b.uploadedBy} {dateTime(b.uploadedAt)}{b.decidedBy ? ` · ${b.status === "rejected" ? "rejected" : "approved"} by ${b.decidedBy} ${dateTime(b.decidedAt)}` : ""}{b.loadedBy ? ` · loaded by ${b.loadedBy} ${dateTime(b.loadedAt)}` : ""}{b.loaded !== null ? ` · ${rowsText(b.loaded)} loaded` : ""}</p>
          {b.loadReference && <p className="mt-1 text-xs text-mist-400">Load reference <span className="font-mono text-mist-300">{b.loadReference}</span></p>}
          {b.decisionNote && <p className="mt-2 text-sm text-rose-400">Reason: {b.decisionNote}</p>}
          {b.reverses && <p className="mt-2 text-sm">Reverses <Link to={`/data/imports/${b.reverses.id}`} className="inline-flex min-h-11 items-center font-mono text-teal-400">{b.reverses.reference}</Link></p>}
          {b.reversedBy && <p className="mt-2 text-sm text-amber-400" data-testid="reversed-by">Reversed, all or part, by {b.reversedBy}</p>}
          <button onClick={() => void saveFile()} className="mt-3 inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm text-teal-400" data-testid="download-file">Download the file as received</button>
        </Card>
        <Card title={heading}>
          {(b.status === "staged" || b.status === "approved") && mine && <p className="mb-2 text-sm text-amber-400" data-testid="own-import">You uploaded this file, so someone else must approve or reject it. Choose another person under "Acting as".</p>}
          {b.status === "staged" && cannot && <p className="mb-2 text-sm text-amber-400" data-testid="cannot-approve">{me?.name} can't approve this: {APPROVER[b.subject]} decides. Choose them under "Acting as".</p>}
          {b.status === "staged" && (
            <>
              <p className="text-sm text-mist-300" data-testid="decision-text">{open > 0
                ? `${open} failed row${open > 1 ? "s" : ""} to settle first: a batch loads whole, so each failed row is excluded with a reason, or the batch is rejected and fixed in a new one.`
                : b.ok + b.warnings === 0 ? "There are no good rows to load: reject the batch."
                : `Approving passes ${rowsText(b.ok + b.warnings)} to a loader${b.warnings ? " (warnings are kept with them)" : ""}${b.excluded ? `, with ${b.excluded} excluded` : ""}. Nothing is loaded yet.`}</p>
              {d.documents && d.documents.n > 0 && <p className="mt-2 text-sm" data-testid="documents">Loading would post {documentText(d.documents)}, dated the day it is loaded.</p>}
              {d.documents?.overLimit && <p className="mt-2 text-sm text-amber-400" data-testid="over-limit">An invoice here is above the approval limit: a Finance director must approve it{me && !me.approveSecond && !mine && !cannot ? `, so ${me.name} can't` : ""}.</p>}
              {d.changes.length > 0 && <p className="mt-2 text-sm" data-testid="changes">Loading would make these changes: {changeText(d.changes)}.</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {open > 0
                  ? <button onClick={() => setAsk({ kind: "exclude", rows: "all" })} disabled={blocked} className="min-h-11 rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:opacity-40" data-testid="exclude-all">{open === 1 ? "Exclude the failed row" : `Exclude all ${open} failed rows`}</button>
                  : <button onClick={() => void decide("approve")} disabled={blocked || b.ok + b.warnings === 0 || (d.documents?.overLimit === true && me?.approveSecond === false)} className="min-h-11 rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:opacity-40" data-testid="approve-import">{busy === "approve" ? "Approving…" : "Approve for loading"}</button>}
                <button onClick={() => setAsk({ kind: "reject", rows: "all" })} disabled={blocked} className="min-h-11 rounded-full border border-ink-600 px-5 text-sm disabled:opacity-40" data-testid="reject-import">Reject</button>
              </div>
            </>
          )}
          {b.status === "approved" && (
            <>
              <p className="text-sm text-mist-300">Approved by {b.decidedBy}. {rowsText(b.ok + b.warnings)} {b.ok + b.warnings === 1 ? "waits" : "wait"} for a {LOADER[b.subject]}, who enters <span className="font-mono">{b.reference}</span>{b.loadReference ? <> or <span className="font-mono">{b.loadReference}</span></> : null} on the Imports page.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link to="/data/imports" className="inline-flex min-h-11 items-center rounded-full border border-ink-600 px-5 text-sm text-teal-400">Go to Load a batch</Link>
                {me?.approves.includes(b.subject) && !mine && <button onClick={() => setAsk({ kind: "reject", rows: "all" })} disabled={busy !== null} className="min-h-11 rounded-full border border-ink-600 px-5 text-sm disabled:opacity-40" data-testid="reject-import">Reject</button>}
              </div>
            </>
          )}
          {b.status === "loaded" && <p className="text-sm text-mist-300">{rowsText(b.loaded ?? 0)} loaded by {b.loadedBy} {dateTime(b.loadedAt)}{b.errors ? `, ${b.errors} not loaded` : ""}.{b.lookupTerm && <> They entered <span className="font-mono">{b.lookupTerm}</span>.</>}</p>}
          {b.status === "failed" && <p className="text-sm text-rose-400" data-testid="failure-reason">Nothing was loaded. {b.failureReason}. Fix it in a new batch.</p>}
          {b.status === "rejected" && <p className="text-sm text-mist-300">Nothing was loaded.</p>}
          {d.reversible.length > 0 && (
            <ul className="mt-3 space-y-1 text-sm" data-testid="reversible">
              {d.reversible.map((x) => (
                <li key={x.number} className="flex flex-wrap items-center gap-x-3">
                  {ask?.kind === "reverse" && !x.reversedBy && !x.pending
                    ? <label className="flex min-h-11 min-w-0 flex-1 items-center gap-3"><input type="checkbox" className="size-5 shrink-0 accent-teal-400" checked={chosen.includes(x.number)} onChange={(e) => setChosen(e.target.checked ? [...chosen, x.number] : chosen.filter((n) => n !== x.number))} data-testid="reverse-pick" /><span className="min-w-0"><span className="font-mono">{x.number}</span> {x.label}</span></label>
                    : <span className="min-w-0 flex-1"><span className="font-mono">{x.number}</span> {x.label}</span>}
                  {b.entityCode && <span className="font-mono">{money(x.total, b.entityCode === "NGFM-IE" ? "EUR" : "GBP")}</span>}
                  {x.reversedBy ? <span className="text-xs text-amber-400">reversed by {x.reversedBy}</span> : x.pending ? <span className="text-xs text-amber-400">reversal waiting ({x.pending})</span> : null}
                </li>
              ))}
            </ul>
          )}
          {settled && !ask && (mayReverse || me?.archives) && (
            <div className="mt-3 flex flex-wrap gap-2">
              {mayReverse && <button onClick={() => { setChosen(left.map((x) => x.number)); setAsk({ kind: "reverse", rows: "all" }); }} className="min-h-11 rounded-full border border-ink-600 px-5 text-sm" data-testid="reverse">Reverse…</button>}
              {me?.archives && <button onClick={() => setAsk({ kind: b.archived ? "restore" : "archive", rows: "all" })} className="min-h-11 rounded-full border border-ink-600 px-5 text-sm" data-testid="archive">{b.archived ? "Restore to the list" : "Archive"}</button>}
            </div>
          )}
          {ask?.kind === "reverse" && me && !me.reverses.includes(b.type) && <p className="mt-3 text-sm text-amber-400" data-testid="cannot-reverse">{me.name} can't reverse this: {b.type === "journals" ? "a GL clerk" : "an AP clerk"} or a Data IO operator does. Choose them under "Acting as".</p>}
          {ask && (b.status === "staged" || b.status === "approved" ? ask.kind === "reject" || ask.kind === "exclude" : ask.kind === "reverse" || ask.kind === "archive" || ask.kind === "restore") && (
            <form className="mt-4 rounded-xl border border-ink-700 p-4" onSubmit={(e) => { e.preventDefault(); void decide(ask.kind, ask.kind === "reject" ? { note: reason } : ask.kind === "exclude" ? { rows: ask.rows, reason } : ask.kind === "reverse" ? { documents: chosen, reason } : { reason }); }}>
              <label className="block text-sm text-mist-300">{ask.kind === "reverse" ? `Why ${chosen.length === 1 ? "is it" : "are they"} reversed?` : ask.kind === "archive" ? "Why is it archived?" : ask.kind === "restore" ? "Why is it restored?" : ask.kind === "reject" ? "Why is this batch rejected?" : ask.rows === "all" ? "Why are the failed rows left out?" : `Why is row ${ask.rows.join(", ")} left out?`}
                <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus data-testid="reason" className="mt-1.5 block min-h-11 w-full rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm text-mist-100" />
              </label>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="submit" disabled={ask.kind === "reverse" ? busy !== null || !chosen.length || reason.trim().length < 10 || !me?.reverses.includes(b.type) : ask.kind === "archive" || ask.kind === "restore" ? busy !== null || reason.trim().length < 5 : blocked || reason.trim().length < 5} className="min-h-11 rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:opacity-40" data-testid="reason-save">{ask.kind === "reverse" ? `Stage reversal of ${chosen.length}` : ask.kind === "archive" ? "Archive" : ask.kind === "restore" ? "Restore" : ask.kind === "reject" ? "Reject batch" : "Exclude"}</button>
                <button type="button" onClick={() => { setAsk(null); setReason(""); }} className="min-h-11 rounded-full border border-ink-600 px-5 text-sm">Cancel</button>
              </div>
            </form>
          )}
        </Card>
      </div>

      <section className="mb-4 rounded-card border border-ink-700/60 bg-ink-900">
        <header className="flex flex-wrap items-center gap-2 border-b border-ink-800 px-5 py-4">
          <h2 className="mr-auto text-sm font-medium text-mist-300">Rows and checks</h2>
          {[["", "All"], ["error", "Errors"], ["warning", "Warnings"], ["ok", "OK"]].map(([v, l]) => (
            <button key={v} onClick={() => { setFilter(v!); setOffset(0); }} aria-pressed={filter === v} className={`min-h-11 rounded-full border px-3.5 text-xs ${filter === v ? "border-teal-400/50 bg-teal-400/10 text-teal-400" : "border-ink-700 text-mist-300"}`}>{l}</button>
          ))}
        </header>
        {d.totalRows === 0 && <p className="px-5 py-6 text-sm text-mist-400">{filter ? "No rows of this kind." : "This import was loaded when the demo data was set up: its rows are in the file (download it above). Imports made here keep every row and its checks."}</p>}
        <ul className="divide-y divide-ink-800" data-testid="import-rows">
          {d.rows.map((r) => (
            <li key={r.rowNo} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-5 py-3 text-sm" data-outcome={r.outcome}>
              <span className="w-12 shrink-0 font-mono text-xs text-mist-400">#{r.rowNo}</span>
              <Pill tone={OUTCOME[r.outcome]!.tone}>{OUTCOME[r.outcome]!.label}</Pill>
              <span className="min-w-0 flex-1 basis-64">
                <span className="block truncate text-xs text-mist-400">{show.map((h) => r.raw[h]).filter(Boolean).join(" · ")}</span>
                {r.label && r.outcome === "ok" && b.type !== "segment_values" && b.type !== "journals" && <span className="block">{r.label}</span>}
                {r.messages.map((m) => <span key={m} className={`block ${r.outcome === "error" ? "text-rose-400" : "text-amber-400"}`}>{m}</span>)}
              </span>
              {r.excludedBy && <span className="text-xs text-mist-300">Excluded by {r.excludedBy}: {r.excludedReason}</span>}
              {r.outcome === "error" && !r.excludedBy && b.status === "staged" && !mine && !cannot && <button onClick={() => setAsk({ kind: "exclude", rows: [r.rowNo] })} disabled={busy !== null} className="min-h-11 rounded-full border border-ink-600 px-4 text-xs disabled:opacity-40" data-testid="exclude-row">Exclude</button>}
              {b.entityCode && <RowAmount raw={r.raw} type={b.type} currency={b.entityCode === "NGFM-IE" ? "EUR" : "GBP"} />}
              {r.effect && (
                <span className="text-xs text-mist-300">{r.loaded || r.effect === "held" ? EFFECT[r.effect] ?? r.effect : b.status === "rejected" || b.status === "failed" ? "not loaded" : `will be ${EFFECT[r.effect] ?? r.effect}`}
                  {r.loaded && r.recordKey && <RecordLink type={r.recordType ?? ""} id={r.recordKey} />}
                </span>
              )}
              {r.loaded && !r.effect && <span className="text-xs text-teal-400">loaded</span>}
            </li>
          ))}
        </ul>
        {d.totalRows > 50 && (
          <div className="flex items-center justify-end gap-2 border-t border-ink-800 px-5 py-3 text-sm">
            <button onClick={() => setOffset(Math.max(0, offset - 50))} disabled={offset === 0} className="min-h-11 rounded-full border border-ink-700 px-4 disabled:opacity-40">Previous</button>
            <span className="text-mist-400">{offset + 1}–{Math.min(offset + 50, d.totalRows)} of {d.totalRows.toLocaleString("en-GB")}</span>
            <button onClick={() => setOffset(offset + 50)} disabled={offset + 50 >= d.totalRows} className="min-h-11 rounded-full border border-ink-700 px-4 disabled:opacity-40">Next</button>
          </div>
        )}
      </section>

      <section className="rounded-card border border-ink-700/60 bg-ink-900" data-testid="import-log">
        <header className="flex items-center gap-2 border-b border-ink-800 px-5 py-4 text-sm font-medium text-mist-300"><span className="text-amber-400"><Lock /></span>Import log: can't be changed, each entry sealed to the one before</header>
        <ol className="divide-y divide-ink-800">
          {d.log.map((e) => (
            <li key={e.seq} className="flex flex-wrap items-baseline gap-x-3 px-5 py-3 text-sm">
              <span className="w-40 shrink-0 font-mono text-xs text-mist-400">{dateTime(e.at)}</span>
              <span className="min-w-0 flex-1 basis-60">{LOG[e.type] ?? e.type}{e.type === "row_excluded" && Array.isArray(e.payload.rows) ? ` ${e.payload.rows.length === 1 ? "row" : "rows"} ${(e.payload.rows as number[]).join(", ")}: ${String(e.payload.reason ?? "")}` : ""}{e.lookupTerm && <> as <span className="font-mono">{e.lookupTerm}</span></>}{["failed", "rejected", "archived", "restored"].includes(e.type) ? `: ${String(e.payload.reason ?? "")}` : ""} <span className="text-mist-400">by {e.who} · {e.device}</span></span>
              <span className="font-mono text-[11px] text-mist-400">#{e.seq} · {e.hash.slice(0, 10)}</span>
            </li>
          ))}
        </ol>
      </section>
    </Shell>
  );
}
