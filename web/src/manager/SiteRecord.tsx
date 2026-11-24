import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { getJson } from "../api";
import { useLive } from "../live";
import { Card, ErrorNote, Pill } from "../ui/kit";
import { dateShort, dateTime } from "./format";

interface SiteData {
  site: { id: string; name: string; type: string; customer: string; uprn: string; address: string };
  accessPoints: { label: string; three_word_label: string; instructions: string }[];
  documents: { id: string; reference: string; title: string; doc_type: string; version: number; sha256: string; size_bytes: number; created_at: string; job_reference: string | null; asset_tag: string | null }[];
  assets: { id: string; tag: string; name: string; asset_type: string; make: string; model: string; condition_grade: string }[];
  jobs: { id: string; reference: string; title: string; job_type: string; status: string; scheduled_start: string; tag: string }[];
}

export function SiteRecord() {
  const { id = "" } = useParams();
  const [d, setD] = useState<SiteData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => getJson<SiteData>(`/api/manager/sites/${id}`).then(setD).catch((e: Error) => setError(e.message));
  useEffect(() => { void load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useLive((changes) => { if (changes.some((c) => c.table === "documents")) void load(); });

  if (error) return <div className="mx-auto max-w-5xl p-6"><ErrorNote message={error} /></div>;
  if (!d) return <div className="grid min-h-[60dvh] place-items-center text-mist-400">Loading site…</div>;
  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <div className="mb-5 flex items-center gap-3">
        <Link to="/manager" className="grid min-h-11 min-w-11 place-items-center rounded-full text-mist-300" aria-label="Back">←</Link>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{d.site.name}</h1>
          <p className="text-sm text-mist-400">{d.site.customer} · {d.site.type} · UPRN {d.site.uprn}</p>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-4">
          <Card title="Certificates and records" aside={<span className="text-xs text-mist-400">Filed automatically at sign-off</span>}>
            {d.documents.length === 0 && <p className="text-sm text-mist-400">No documents yet. Certificates appear here when engineers sign jobs off.</p>}
            <ul className="space-y-2">
              {d.documents.map((doc) => (
                <li key={doc.id}>
                  <a href={`/api/documents/${doc.id}`} target="_blank" rel="noreferrer" className="flex items-center gap-3 rounded-xl bg-ink-850 p-3 transition hover:bg-ink-800">
                    <span className="grid size-10 place-items-center rounded-lg bg-teal-400/15 text-xs font-semibold text-teal-400">PDF</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{doc.title}</span>
                      <span className="block truncate text-xs text-mist-400">{doc.reference} · v{doc.version} · {dateTime(doc.created_at)} · {(doc.size_bytes / 1024).toFixed(0)} KB</span>
                      <span className="block truncate font-mono text-[11px] text-mist-400" title={doc.sha256}>sha256 {doc.sha256}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </Card>
          <Card title="Recent jobs">
            <ul className="divide-y divide-ink-800">
              {d.jobs.map((j) => (
                <li key={j.id} className="flex flex-wrap items-baseline gap-x-3 py-2 text-sm">
                  <span className="w-16 font-mono text-xs text-mist-400">{dateShort(j.scheduled_start)}</span>
                  <span className="font-mono text-xs">{j.reference}</span>
                  <span className="min-w-0 flex-1">{j.title} · {j.tag}</span>
                  <Pill tone={j.status === "completed" ? "teal" : "neutral"}>{j.status}</Pill>
                </li>
              ))}
            </ul>
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Address (from lookup)"><p className="text-sm">{d.site.address}</p></Card>
          <Card title="Access points">
            {d.accessPoints.map((a) => (
              <div key={a.label} className="mb-3 text-sm last:mb-0">
                <p className="font-medium">{a.label}</p>
                <p className="font-mono text-teal-400">{a.three_word_label}</p>
                <p className="text-mist-300">{a.instructions}</p>
              </div>
            ))}
          </Card>
          <Card title="Assets">
            <ul className="space-y-1.5 text-sm">
              {d.assets.map((a) => (
                <li key={a.id} className="flex gap-2"><span className="w-14 font-mono text-xs text-mist-400">{a.tag}</span><span className="min-w-0 flex-1 truncate">{a.name}</span><span className="text-xs text-mist-400">Grade {a.condition_grade}</span></li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
