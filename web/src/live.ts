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
export type DemoState = "resetting" | "ready" | "failed";

/**
 * One Server-Sent Events connection per tab (fed by Postgres LISTEN/NOTIFY), shared by every component that wants
 * live updates. The browser reconnects by itself; components subscribe and unsubscribe as they mount.
 */
const changeListeners = new Set<(c: LiveChange[]) => void>();
const demoListeners = new Set<(s: DemoState) => void>();
const statusListeners = new Set<(connected: boolean) => void>();
let source: EventSource | null = null;
let connected = false;

function setConnected(v: boolean) {
  connected = v;
  for (const fn of statusListeners) fn(v);
}

function ensure() {
  if (source || typeof EventSource === "undefined") return;
  source = new EventSource("/api/stream");
  source.addEventListener("hello", () => setConnected(true));
  source.onopen = () => setConnected(true);
  source.onerror = () => setConnected(false);
  source.addEventListener("change", (e) => {
    let changes: LiveChange[] = [];
    try {
      changes = (JSON.parse((e as MessageEvent<string>).data) as { changes: LiveChange[] }).changes;
    } catch {
      /* treat as "something changed" */
    }
    for (const fn of changeListeners) fn(changes);
  });
  source.addEventListener("demo", (e) => {
    try {
      const s = (JSON.parse((e as MessageEvent<string>).data) as { state: DemoState }).state;
      for (const fn of demoListeners) fn(s);
    } catch {
      /* ignore */
    }
  });
}

/** Calls onChange with each batch of database changes. An empty batch means "a lot changed; reload everything". */
export function useLive(onChange: (changes: LiveChange[]) => void): boolean {
  const [isConnected, setIsConnected] = useState(connected);
  const handler = useRef(onChange);
  handler.current = onChange;
  useEffect(() => {
    ensure();
    const fn = (c: LiveChange[]) => handler.current(c);
    changeListeners.add(fn);
    statusListeners.add(setIsConnected);
    setIsConnected(connected);
    return () => {
      changeListeners.delete(fn);
      statusListeners.delete(setIsConnected);
    };
  }, []);
  return isConnected;
}

export function useDemoEvents(onState: (s: DemoState) => void) {
  const handler = useRef(onState);
  handler.current = onState;
  useEffect(() => {
    ensure();
    const fn = (s: DemoState) => handler.current(s);
    demoListeners.add(fn);
    return () => { demoListeners.delete(fn); };
  }, []);
}
