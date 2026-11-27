// Data IO (Prompt 13): import files from outside providers. Upload a file of a chosen type; every row is mapped and
// checked; a second person approves (the good rows are loaded) or rejects. Imports and their log update live.
import { useCallback, useEffect, useState, type ChangeEvent, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ApiError, getJson, postJson } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Lock, PageSkeleton, Pill } from "../ui/kit";
import { ago, dateTime } from "../manager/format";

interface Person { id: string; name: string; role: string; entityCode: string | null; canStage?: boolean; canApprove?: boolean }
interface ImportType { code: string; label: string; description: string; headers: string[]; entityCode: string | null }
interface Batch {
  id: string; reference: string; type: string; typeLabel: string; entityCode: string | null; fileName: string; fileSha256: string; status: "staged" | "loaded" | "rejected";
  rows: number; ok: number; warnings: number; errors: number; loaded: number | null; uploadedBy: string; uploadedById: string; uploadedAt: string;
  decidedBy: string | null; decidedAt: string | null; decisionNote: string | null;
}
interface Row { rowNo: number; raw: Record<string, string>; outcome: "ok" | "warning" | "error"; messages: string[]; loaded: boolean }
interface Detail { import: Batch; headers: string[]; rows: Row[]; totalRows: number; log: { seq: number; type: string; at: string; who: string; device: string; payload: Record<string, unknown>; hash: string }[] }

const KEY = "ngfm.importUser";
const ROLE: Record<string, string> = { scheduler: "Helpdesk", finance: "Finance director", fleet_manager: "Fleet manager", ap_clerk: "AP clerk", ar_clerk: "AR clerk", gl_clerk: "GL clerk", finance_supervisor: "Finance supervisor", dataio_operator: "Data IO operator" };
const COMPANY: Record<string, string> = { "NGFM-UK": "UK", "NGFM-IE": "Ireland" };
const STATUS: Record<string, { label: string; tone: "teal" | "amber" | "rose" | "neutral" }> = {
  staged: { label: "Waiting for approval", tone: "amber" }, loaded: { label: "Loaded", tone: "teal" }, rejected: { label: "Rejected", tone: "rose" },
};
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

export function Imports() {
  const [data, setData] = useState<{ imports: Batch[]; types: ImportType[]; people: Person[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState("fuel_card_uk");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const load = useCallback(() => getJson<{ imports: Batch[]; types: ImportType[]; people: Person[] }>("/api/imports").then(setData).catch((e: Error) => setError(e.message)), []);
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
      const r = await postJson<{ id: string }>("/api/imports", { type, fileName: file.name, content: await file.text(), actingUserId: actor });
      navigate(`/data/imports/${r.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not upload the file");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell people={data.people} actor={actor} setActor={setActor}>
      <Card title="Upload a file" className="mb-6">
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div>
            <label className="text-sm text-mist-300" htmlFor="import-type">What kind of file is it?</label>
            <select id="import-type" value={type} onChange={(e) => setType(e.target.value)} data-testid="import-type"
              className="mt-1.5 block min-h-11 w-full rounded-xl border border-ink-700 bg-ink-850 px-3 text-sm">
              {data.types.map((x) => <option key={x.code} value={x.code}>{x.label}</option>)}
            </select>
            {t && <p className="mt-2 text-xs text-mist-400">{t.description} Columns: {t.headers.join(", ")}.</p>}
            <p className="mt-2 text-xs text-mist-400">Nothing is loaded until a second person approves. The person who uploads a file can't approve it.</p>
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
        <header className="border-b border-ink-800 px-5 py-4"><h2 className="text-sm font-medium text-mist-300">Imports, newest first</h2></header>
        <ul className="divide-y divide-ink-800" data-testid="import-list">
          {data.imports.map((b) => {
            const st = STATUS[b.status] ?? STATUS.staged!;
            return (
              <li key={b.id}>
                <Link to={`/data/imports/${b.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-ink-850" data-import={b.reference}>
                  <span className="font-mono text-sm">{b.reference}</span>
                  <span className="min-w-0 flex-1 basis-48">
                    <span className="block truncate text-sm">{b.typeLabel} · {b.fileName}</span>
                    <span className="block text-xs text-mist-400">{b.uploadedBy}, {ago(b.uploadedAt)}{b.decidedBy ? ` · ${b.status === "rejected" ? "rejected" : "approved"} by ${b.decidedBy}` : ""}</span>
                  </span>
                  <Counts b={b} />
                  <Pill tone={st.tone}>{st.label}</Pill>
                </Link>
              </li>
            );
          })}
        </ul>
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
  const load = useCallback(() => getJson<Detail>(`/api/imports/${id}?filter=${filter}&offset=${offset}`).then(setD).catch((e: Error) => setError(e.message)), [id, filter, offset]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { getJson<{ people: Person[] }>("/api/imports").then((r) => setPeople(r.people)).catch(() => undefined); }, []);
  useLive((changes) => { if (changes.length === 0 || changes.some((c) => c.table === "import_batches" && c.id === id)) void load(); });
  const [actor, setActor] = useImportUser(people);

  if (error && !d) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <PageSkeleton variant="list" label="Loading import" />;
  const b = d.import;
  const st = STATUS[b.status] ?? STATUS.staged!;
  const mine = actor === b.uploadedById;
  const me = people.find((p) => p.id === actor);
  const cannot = !mine && me !== undefined && me.canApprove === false;
  const decide = async (kind: "approve" | "reject") => {
    let note = "";
    if (kind === "reject") {
      const r = window.prompt("Why is this import rejected?", "");
      if (r === null) return;
      note = r;
    }
    setBusy(kind);
    setError(null);
    try {
      await postJson(`/api/imports/${id}/${kind}`, { actingUserId: actor, note });
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save that");
    } finally {
      setBusy(null);
    }
  };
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
          <p className="mt-2 text-xs text-mist-400">Uploaded by {b.uploadedBy} {dateTime(b.uploadedAt)}{b.decidedBy ? ` · ${b.status === "rejected" ? "rejected" : "approved"} by ${b.decidedBy} ${dateTime(b.decidedAt)}` : ""}{b.loaded !== null ? ` · ${b.loaded.toLocaleString("en-GB")} rows loaded` : ""}</p>
          {b.decisionNote && <p className="mt-2 text-sm text-rose-400">Reason: {b.decisionNote}</p>}
          <a href={`/api/imports/${id}/file`} className="mt-3 inline-flex min-h-11 items-center rounded-full border border-ink-600 px-4 text-sm text-teal-400">Download the file as received</a>
        </Card>
        <Card title={b.status === "staged" ? "Decision" : "Decided"}>
          {b.status === "staged" ? (
            <>
              <p className="text-sm text-mist-300">Approving loads the {(b.ok + b.warnings).toLocaleString("en-GB")} rows without errors{b.warnings ? " (warnings are kept with them)" : ""}. Rows with errors are not loaded and stay on record with their reasons.</p>
              {cannot && <p className="mt-2 text-sm text-amber-400" data-testid="cannot-approve">{me?.name} stages files but can't approve them: a Finance supervisor or director decides. Choose them under "Acting as".</p>}
              {mine && <p className="mt-2 text-sm text-amber-400" data-testid="own-import">You uploaded this file, so someone else must approve or reject it. Choose another person under "Acting as".</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={() => void decide("approve")} disabled={mine || cannot || busy !== null} className="min-h-11 rounded-full bg-teal-400 px-5 text-sm font-semibold text-ink-950 disabled:opacity-40" data-testid="approve-import">
                  {busy === "approve" ? "Loading…" : "Approve and load"}
                </button>
                <button onClick={() => void decide("reject")} disabled={mine || cannot || busy !== null} className="min-h-11 rounded-full border border-ink-600 px-5 text-sm disabled:opacity-40" data-testid="reject-import">Reject</button>
              </div>
            </>
          ) : (
            <p className="text-sm text-mist-300">{b.status === "loaded" ? `${(b.loaded ?? 0).toLocaleString("en-GB")} rows loaded, ${b.errors} not loaded.` : "Nothing was loaded."}</p>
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
              <span className="min-w-0 flex-1">{e.type === "uploaded" ? "Uploaded" : e.type === "approved" ? "Approved" : e.type === "loaded" ? "Loaded" : "Rejected"} <span className="text-mist-400">by {e.who} · {e.device}</span></span>
              <span className="font-mono text-[11px] text-mist-400">#{e.seq} · {e.hash.slice(0, 10)}</span>
            </li>
          ))}
        </ol>
      </section>
    </Shell>
  );
}
