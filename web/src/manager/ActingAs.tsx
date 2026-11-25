import { useEffect, useState } from "react";
import { actingUser, getJson, setActingUser } from "../api";
import { setEntity, useEntity } from "../entity";

interface Approver { id: string; name: string; role: string; entityCode: string | null }

const COMPANY: Record<string, string> = { "NGFM-UK": "UK", "NGFM-IE": "Ireland" };

/**
 * Demo identity picker: who is approving (stands in for sign-in). It follows the company switcher: choosing a
 * company switches to one of its approvers, and choosing an approver from another company switches the company.
 */
export function ActingAs({ onChange }: { onChange: () => void }) {
  const [list, setList] = useState<Approver[]>([]);
  const [current, setCurrent] = useState<string | null>(actingUser());
  const entity = useEntity();
  const choose = (id: string) => { setActingUser(id); setCurrent(id); onChange(); };

  useEffect(() => {
    getJson<{ approvers: Approver[] }>("/api/manager/approvers").then((r) => {
      setList(r.approvers);
      if (!actingUser()) {
        const hannah = r.approvers.find((a) => a.name === "Hannah Lowther") ?? r.approvers[0];
        if (hannah) choose(hannah.id);
      }
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (entity === "group" || !list.length) return;
    const me = list.find((a) => a.id === current);
    if (me?.entityCode === entity) return;
    const first = list.find((a) => a.entityCode === entity && a.role === "client_manager") ?? list.find((a) => a.entityCode === entity);
    if (first) choose(first.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity, list]);

  const shown = entity === "group" ? list : list.filter((a) => a.entityCode === entity);
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-mist-400">Acting as</span>
      <select value={current ?? ""} data-testid="acting-as"
        onChange={(e) => {
          const a = list.find((x) => x.id === e.target.value);
          if (a?.entityCode && entity !== "group" && a.entityCode !== entity) setEntity(a.entityCode as "NGFM-UK" | "NGFM-IE");
          choose(e.target.value);
        }}
        className="min-h-11 max-w-[min(22rem,calc(100vw-2rem))] rounded-full border border-ink-700 bg-ink-900 px-3 text-sm">
        {shown.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.role === "finance" ? "Finance" : "Client manager"}{a.entityCode ? `, ${COMPANY[a.entityCode] ?? a.entityCode}` : ""})</option>)}
      </select>
    </label>
  );
}

export function LiveDot({ connected }: { connected: boolean }) {
  return (
    <span className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs ${connected ? "bg-teal-400/10 text-teal-400" : "bg-ink-800 text-mist-400"}`} data-testid="live-indicator">
      <span className="relative flex size-2">
        {connected && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-teal-400 opacity-60" />}
        <span className={`relative inline-flex size-2 rounded-full ${connected ? "bg-teal-400" : "bg-mist-400"}`} />
      </span>
      {connected ? "Live" : "Reconnecting…"}
    </span>
  );
}
