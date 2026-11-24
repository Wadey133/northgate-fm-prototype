import { useEffect, useState } from "react";
import { actingUser, getJson, setActingUser } from "../api";

interface Approver { id: string; name: string; role: string }

/** Demo identity picker: who is approving (stands in for sign-in). */
export function ActingAs({ onChange }: { onChange: () => void }) {
  const [list, setList] = useState<Approver[]>([]);
  const [current, setCurrent] = useState<string | null>(actingUser());
  useEffect(() => {
    getJson<{ approvers: Approver[] }>("/api/manager/approvers").then((r) => {
      setList(r.approvers);
      if (!actingUser()) {
        const hannah = r.approvers.find((a) => a.name === "Hannah Lowther") ?? r.approvers[0];
        if (hannah) {
          setActingUser(hannah.id);
          setCurrent(hannah.id);
        }
      }
    }).catch(() => undefined);
  }, []);
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-mist-400">Acting as</span>
      <select value={current ?? ""} data-testid="acting-as"
        onChange={(e) => { setActingUser(e.target.value); setCurrent(e.target.value); onChange(); }}
        className="min-h-11 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm">
        {list.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.role === "finance" ? "Finance" : "Client manager"})</option>)}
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
