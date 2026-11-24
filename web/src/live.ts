import { useEffect, useRef, useState } from "react";

export interface LiveChange {
  table: string;
  op: string;
  id: string | null;
  job_id: string | null;
  event_type: string | null;
  status: string | null;
  customer_id: string | null;
  site_ids?: string[];
}

/** Subscribes to /api/stream (Server-Sent Events fed by Postgres LISTEN/NOTIFY). The browser reconnects on its own. */
export function useLive(onChange: (changes: LiveChange[]) => void): boolean {
  const [connected, setConnected] = useState(false);
  const handler = useRef(onChange);
  handler.current = onChange;
  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.addEventListener("hello", () => setConnected(true));
    es.addEventListener("change", (e) => {
      try {
        const data = JSON.parse((e as MessageEvent<string>).data) as { changes: LiveChange[] };
        handler.current(data.changes);
      } catch {
        handler.current([]);
      }
    });
    es.onerror = () => setConnected(false);
    es.onopen = () => setConnected(true);
    return () => es.close();
  }, []);
  return connected;
}
