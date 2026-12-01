// Data IO (Prompt 13): import files from outside providers. Upload a file of a chosen type; every row is mapped and
// checked; an approver excludes any failed rows with a reason, then approves or rejects; a loader loads an approved batch
// by its batch number or load reference. Batches and their log update live.
import { useCallback, useEffect, useState, type ChangeEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Lock, PageSkeleton, Pill } from "../ui/kit";
import { ago, dateTime } from "../manager/format";

interface Person { id: string; name: string; role: string; entityCode: string | null; canStage?: boolean; canApprove?: boolean; canLoad?: boolean }
interface ImportType { code: string; label: string; description: string; headers: string[]; entityCode: string | null }
interface Batch {
  id: string; reference: string; type: string; typeLabel: string; entityCode: string | null; fileName: string; fileSha256: string; status: "staged" | "approved" | "loaded" | "rejected" | "failed";
  rows: number; ok: number; warnings: number; errors: number; loaded: number | null; uploadedBy: string; uploadedById: string; uploadedAt: string;
  decidedBy: string | null; decidedAt: string | null; decisionNote: string | null;
  loadReference: string | null; excluded: number; failureReason: string | null; loadedBy: string | null; loadedAt: string | null; lookupTerm: string | null;
}
interface Found { import: Batch; toLoad: number; excluded: number; net: number | null; vat: number | null; gross: number | null; currency: "GBP" | "EUR" | null }
interface Row { rowNo: number; raw: Record<string, string>; outcome: "ok" | "warning" | "error"; messages: string[]; loaded: boolean; excludedReason: string | null; excludedBy: string | null }
interface Detail { import: Batch; headers: string[]; rows: Row[]; totalRows: number; log: { seq: number; type: string; at: string; who: string; device: string; lookupTerm: string | null; payload: Record<string, unknown>; hash: string }[] }

const KEY = "ngfm.importUser";
const ROLE: Record<string, string> = { scheduler: "Helpdesk", finance: "Finance director", fleet_manager: "Fleet manager", ap_clerk: "AP clerk", ar_clerk: "AR clerk", gl_clerk: "GL clerk", finance_supervisor: "Finance supervisor", dataio_operator: "Data IO operator", transaction_loader: "Transaction loader" };
const COMPANY: Record<string, string> = { "NGFM-UK": "UK", "NGFM-IE": "Ireland" };
const STATUS: Record<string, { label: string; tone: "teal" | "amber" | "rose" | "neutral" }> = {
  staged: { label: "Waiting for approval", tone: "amber" }, approved: { label: "Waiting to load", tone: "amber" }, loaded: { label: "Loaded", tone: "teal" }, rejected: { label: "Rejected", tone: "rose" }, failed: { label: "Failed to load", tone: "rose" },
};
const LOG: Record<string, string> = { uploaded: "Uploaded", row_excluded: "Excluded", approved: "Approved", loaded: "Loaded", rejected: "Rejected", failed: "Load failed" };
const OUTCOME: Record<string, { label: string; tone: "teal" | "amber" | "rose" }> = { ok: { label: "OK", tone: "teal" }, warning: { label: "Warning", tone: "amber" }, error: { label: "Error", tone: "rose" } };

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
      <span>{b.rows.toLocaleString("en-GB")} rows</span>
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
    setDone(r.already ? `${r.reference} was already loaded: nothing changed.` : `${r.reference} loaded: ${r.loaded.toLocaleString("en-GB")} rows.`);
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
            {found.gross !== null && found.currency && <div><dt className="text-xs text-mist-400">Total with VAT</dt><dd>{money(found.gross, found.currency)}</dd></div>}
            <div><dt className="text-xs text-mist-400">Approved by</dt><dd>{b.decidedBy}</dd></div>
          </dl>
          {b.warnings > 0 && <p className="mt-2 text-xs text-amber-400">{b.warnings} row{b.warnings > 1 ? "s have" : " has"} a warning, kept with it.</p>}
          {b.status === "loaded" ? <p className="mt-3 text-sm text-mist-300">Already loaded{b.loadedBy ? ` by ${b.loadedBy} ${dateTime(b.loadedAt)}` : ""}. Nothing to do.</p> : (
            <>
              {me && !me.canLoad && <p className="mt-3 text-sm text-amber-400" data-testid="cannot-load">{me.name} can't load: a Transaction loader does. Choose them under "Acting as".</p>}
              <button onClick={() => void load()} disabled={busy || !me?.canLoad} className="mt-3 min-h-11 rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:opacity-40" data-testid="load-confirm">{busy ? "Loading…" : `Load ${b.reference}`}</button>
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
              <Pill tone={st.tone}>{st.label}</Pill>
            </Link>
          </li>
        );
      })}
    </>
  );
}

export function Imports() {
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [loadRef, setLoadRef] = useState("");
  const [data, setData] = useState<{ imports: Batch[]; waiting: Batch[]; types: ImportType[]; people: Person[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState("fuel_card_uk");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const load = useCallback(() => getJson<{ imports: Batch[]; waiting: Batch[]; types: ImportType[]; people: Person[] }>(`/api/imports?q=${encodeURIComponent(search)}`).then(setData).catch((e: Error) => setError(e.message)), [search]);
  useEffect(() => { void load(); }, [load]);
  useLive((changes) => { if (changes.length === 0 || changes.some((c) => c.table === "import_batches")) void load(); });
  const [actor, setActor] = useImportUser(data?.people ?? []);

  if (error && !data) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!data) return <PageSkeleton variant="list" label="Loading imports" />;
  const t = data.types.find((x) => x.code === type);

  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const r = await postJson<{ id: string }>("/api/imports", { type, fileName: file.name, content: await file.text(), loadReference: loadRef, actingUserId: actor });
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
            <select id="import-type" value={type} onChange={(e) => setType(e.target.value)} data-testid="import-type"
              className="mt-1.5 block min-h-11 w-full rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm">
              {data.types.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}
            </select>
            {t && <p className="mt-2 text-xs text-mist-400">{t.description} Columns: {t.headers.join(", ")}.</p>}
            <p className="mt-2 text-xs text-mist-400">Nothing is loaded until a second person approves it and a loader loads it. The person who uploads a file can't approve it.</p>
            <label className="mt-3 block text-sm text-mist-300">Load reference (optional)
              <input value={loadRef} onChange={(e) => setLoadRef(e.target.value)} maxLength={50} placeholder="A name the loader can use instead of the batch number" data-testid="load-reference"
                className="mt-1.5 block min-h-11 w-full rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm text-mist-100" />
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <a href={`/api/imports/samples/${type}`} className="inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm text-teal-400" data-testid="sample-link">Download a sample</a>
            <label className={`inline-flex min-h-11 cursor-pointer items-center rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 ${busy ? "opacity-60" : ""}`}>
              <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => void upload(e)} disabled={busy} data-testid="import-file" />
              {busy ? "Checking…" : "Upload CSV"}
            </label>
          </div>
        </div>
        {error && <div className="mt-3"><ErrorNote message={error} /></div>}
      </Card>

      <section className="rounded-card border border-ink-700/60 bg-ink-900">
        <header className="flex flex-wrap items-center gap-3 border-b border-ink-800 px-5 py-4">
          <h2 className="mr-auto text-sm font-medium text-mist-300">{search.trim() ? "Matching imports" : "Imports, newest first"}</h2>
          <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Batch number, load reference or file" aria-label="Search imports" data-testid="import-search"
            className="min-h-11 w-full min-w-0 rounded-full border border-ink-700 bg-ink-850 px-4 text-sm sm:w-80" />
        </header>
        {data.imports.length === 0 && <p className="px-5 py-6 text-sm text-mist-400">No imports match.</p>}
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
  const [ask, setAsk] = useState<{ kind: "reject" | "exclude"; rows: number[] | "all" } | null>(null);
  const [reason, setReason] = useState("");
  const load = useCallback(() => getJson<Detail>(`/api/imports/${id}?filter=${filter}&offset=${offset}`).then(setD).catch((e: Error) => setError(e.message)), [id, filter, offset]);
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
  const cannot = !mine && me !== undefined && me.canApprove === false;
  const open = b.errors - b.excluded;
  const decide = async (kind: "approve" | "reject" | "exclude", body: Record<string, unknown> = {}) => {
    setBusy(kind);
    setError(null);
    try {
      await postJson(`/api/imports/${id}/${kind}`, { actingUserId: actor, ...body });
      setAsk(null);
      setReason("");
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save that");
    } finally {
      setBusy(null);
    }
  };
  const blocked = mine || cannot || busy !== null;
  const heading = b.status === "staged" ? "Decision" : b.status === "approved" ? "Waiting to load" : b.status === "loaded" ? "Loaded" : "Decided";
  const show = d.headers.slice(0, 6);

  return (
    <Shell people={people} actor={actor} setActor={setActor} back>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="font-mono text-xl font-semibold" data-testid="import-reference">{b.reference}</h2>
        <Pill tone={st.tone}>{st.label}</Pill>
        <span className="text-sm text-mist-400">{b.typeLabel}</span>
      </div>
      {error && <div className="mb-4"><ErrorNote message={error} /></div>}

      <div className="mb-4 grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card title="File">
          <p className="text-sm">{b.fileName}</p>
          <p className="mt-1 break-all font-mono text-[11px] text-mist-400">SHA-256 {b.fileSha256}</p>
          <div className="mt-3"><Counts b={b} /></div>
          <p className="mt-2 text-xs text-mist-400">Uploaded by {b.uploadedBy} {dateTime(b.uploadedAt)}{b.decidedBy ? ` · ${b.status === "rejected" ? "rejected" : "approved"} by ${b.decidedBy} ${dateTime(b.decidedAt)}` : ""}{b.loadedBy ? ` · loaded by ${b.loadedBy} ${dateTime(b.loadedAt)}` : ""}{b.loaded !== null ? ` · ${b.loaded.toLocaleString("en-GB")} rows loaded` : ""}</p>
          {b.loadReference && <p className="mt-1 text-xs text-mist-400">Load reference <span className="font-mono text-mist-300">{b.loadReference}</span></p>}
          {b.decisionNote && <p className="mt-2 text-sm text-rose-400">Reason: {b.decisionNote}</p>}
          <a href={`/api/imports/${id}/file`} className="mt-3 inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm text-teal-400">Download the file as received</a>
        </Card>
        <Card title={heading}>
          {(b.status === "staged" || b.status === "approved") && mine && <p className="mb-2 text-sm text-amber-400" data-testid="own-import">You uploaded this file, so someone else must approve or reject it. Choose another person under "Acting as".</p>}
          {b.status === "staged" && cannot && <p className="mb-2 text-sm text-amber-400" data-testid="cannot-approve">{me?.name} can't approve: a Finance supervisor or director decides. Choose them under "Acting as".</p>}
          {b.status === "staged" && (
            <>
              <p className="text-sm text-mist-300" data-testid="decision-text">{open > 0
                ? `${open} failed row${open > 1 ? "s" : ""} to settle first: a batch loads whole, so each failed row is excluded with a reason, or the batch is rejected and fixed in a new one.`
                : b.ok + b.warnings === 0 ? "There are no good rows to load: reject the batch."
                : `Approving passes ${(b.ok + b.warnings).toLocaleString("en-GB")} rows to a loader${b.warnings ? " (warnings are kept with them)" : ""}${b.excluded ? `, with ${b.excluded} excluded` : ""}. Nothing is loaded yet.`}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {open > 0
                  ? <button onClick={() => setAsk({ kind: "exclude", rows: "all" })} disabled={blocked} className="min-h-11 rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:opacity-40" data-testid="exclude-all">{open === 1 ? "Exclude the failed row" : `Exclude all ${open} failed rows`}</button>
                  : <button onClick={() => void decide("approve")} disabled={blocked || b.ok + b.warnings === 0} className="min-h-11 rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:opacity-40" data-testid="approve-import">{busy === "approve" ? "Approving…" : "Approve for loading"}</button>}
                <button onClick={() => setAsk({ kind: "reject", rows: "all" })} disabled={blocked} className="min-h-11 rounded-full border border-ink-600 px-5 text-sm disabled:opacity-40" data-testid="reject-import">Reject</button>
              </div>
            </>
          )}
          {b.status === "approved" && (
            <>
              <p className="text-sm text-mist-300">Approved by {b.decidedBy}. {(b.ok + b.warnings).toLocaleString("en-GB")} rows wait for a Transaction loader, who enters <span className="font-mono">{b.reference}</span>{b.loadReference ? <> or <span className="font-mono">{b.loadReference}</span></> : null} on the Imports page.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link to="/data/imports" className="inline-flex min-h-11 items-center rounded-full border border-ink-600 px-5 text-sm text-teal-400">Go to Load a batch</Link>
                {me?.canApprove && !mine && <button onClick={() => setAsk({ kind: "reject", rows: "all" })} disabled={busy !== null} className="min-h-11 rounded-full border border-ink-600 px-5 text-sm disabled:opacity-40" data-testid="reject-import">Reject</button>}
              </div>
            </>
          )}
          {b.status === "loaded" && <p className="text-sm text-mist-300">{(b.loaded ?? 0).toLocaleString("en-GB")} rows loaded by {b.loadedBy} {dateTime(b.loadedAt)}{b.errors ? `, ${b.errors} not loaded` : ""}.{b.lookupTerm && <> They entered <span className="font-mono">{b.lookupTerm}</span>.</>}</p>}
          {b.status === "failed" && <p className="text-sm text-rose-400" data-testid="failure-reason">Nothing was loaded. {b.failureReason}. Fix it in a new batch.</p>}
          {b.status === "rejected" && <p className="text-sm text-mist-300">Nothing was loaded.</p>}
          {ask && (b.status === "staged" || b.status === "approved") && (
            <form className="mt-4 rounded-xl border border-ink-700 p-4" onSubmit={(e) => { e.preventDefault(); void decide(ask.kind, ask.kind === "reject" ? { note: reason } : { rows: ask.rows, reason }); }}>
              <label className="block text-sm text-mist-300">{ask.kind === "reject" ? "Why is this batch rejected?" : ask.rows === "all" ? "Why are the failed rows left out?" : `Why is row ${ask.rows.join(", ")} left out?`}
                <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoFocus data-testid="reason" className="mt-1.5 block min-h-11 w-full rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm text-mist-100" />
              </label>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="submit" disabled={blocked || reason.trim().length < 5} className="min-h-11 rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:opacity-40" data-testid="reason-save">{ask.kind === "reject" ? "Reject batch" : "Exclude"}</button>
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
                {r.messages.map((m) => <span key={m} className={`block ${r.outcome === "error" ? "text-rose-400" : "text-amber-400"}`}>{m}</span>)}
              </span>
              {r.excludedBy && <span className="text-xs text-mist-300">Excluded by {r.excludedBy}: {r.excludedReason}</span>}
              {r.outcome === "error" && !r.excludedBy && b.status === "staged" && !mine && !cannot && <button onClick={() => setAsk({ kind: "exclude", rows: [r.rowNo] })} disabled={busy !== null} className="min-h-11 rounded-full border border-ink-600 px-4 text-xs disabled:opacity-40" data-testid="exclude-row">Exclude</button>}
              {r.loaded && <span className="text-xs text-teal-400">loaded</span>}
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
              <span className="min-w-0 flex-1">{LOG[e.type] ?? e.type}{e.type === "row_excluded" && Array.isArray(e.payload.rows) ? ` ${e.payload.rows.length === 1 ? "row" : "rows"} ${(e.payload.rows as number[]).join(", ")}: ${String(e.payload.reason ?? "")}` : ""}{e.lookupTerm && <> as <span className="font-mono">{e.lookupTerm}</span></>}{e.type === "failed" || e.type === "rejected" ? `: ${String(e.payload.reason ?? "")}` : ""} <span className="text-mist-400">by {e.who} · {e.device}</span></span>
              <span className="font-mono text-[11px] text-mist-400">#{e.seq} · {e.hash.slice(0, 10)}</span>
            </li>
          ))}
        </ol>
      </section>
    </Shell>
  );
}
