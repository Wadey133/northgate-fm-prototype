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
const namedListeners = new Map<string, Set<(data: unknown) => void>>();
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
  for (const name of namedListeners.keys()) listenFor(name);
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
/**
 * A browser allows only six connections to one site, and a live stream holds one for as long as it is open. Browsers keep
 * a page you have left (for the Back button) with its stream still open, so a few pages or tabs could use all six and the
 * next page would wait for ever. So the stream is let go when the page is left, and when its tab has been hidden for a
 * while; coming back reopens it and refreshes the screen, so nothing missed is left showing.
 */
const HIDDEN_MS = 20_000;
let paused = false;
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;

function pause() {
  if (!source) return;
  paused = true;
  source.close();
  source = null;
  listening.clear();
  setConnected(false);
}
function resume() {
  if (hiddenTimer) { clearTimeout(hiddenTimer); hiddenTimer = null; }
  if (!paused) return;
  paused = false;
  ensure();
  for (const fn of changeListeners) fn([]); // "something changed": every screen reloads its data
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", pause);
  window.addEventListener("pageshow", (e) => { if (e.persisted && !document.hidden) resume(); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) resume();
    else hiddenTimer ??= setTimeout(() => { hiddenTimer = null; if (document.hidden) pause(); }, HIDDEN_MS);
  });
}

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

const listening = new Set<string>();
function listenFor(name: string) {
  if (!source || listening.has(name)) return;
  listening.add(name);
  source.addEventListener(name, (e) => {
    let data: unknown = null;
    try {
      data = JSON.parse((e as MessageEvent<string>).data);
    } catch {
      /* deliver null: "something changed" */
    }
    for (const fn of namedListeners.get(name) ?? []) fn(data);
  });
}

/**
 * Subscribe to a named server event outside React (for example "modules" when a module is switched).
 * It rides on the tab's live connection when a screen has opened one, and never opens one itself: screens that
 * don't need live updates (the engineer's phone) keep no connection open.
 */
export function onServerEvent(name: string, fn: (data: unknown) => void): () => void {
  const set = namedListeners.get(name) ?? new Set();
  namedListeners.set(name, set);
  set.add(fn);
  listenFor(name);
  return () => { set.delete(fn); };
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
