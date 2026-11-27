// Which product modules are switched on (server/src/modules.ts). Asked once per page load, kept current over the
// live stream when anyone switches a module, and shared by every component that asks.
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { getJson, postJson } from "./api";
import { onServerEvent } from "./live";

export type ModuleKey = "engineer" | "manager" | "board" | "assurance" | "building" | "fleet" | "dataio";

export interface ModuleState {
  key: ModuleKey;
  name: string;
  description: string;
  screens: string[];
  enabled: boolean;
  changedAt: string | null;
  changedBy: string | null;
}

let current: ModuleState[] | null = null;
let asked: Promise<void> | null = null;
const listeners = new Set<(m: ModuleState[]) => void>();

function publish(m: ModuleState[]) {
  current = m;
  for (const fn of listeners) fn(m);
}

function ask() {
  asked ??= getJson<{ modules: ModuleState[] }>("/api/modules").then((r) => publish(r.modules)).catch(() => { asked = null; });
  return asked;
}

let subscribed = false;
function subscribe() {
  if (subscribed) return;
  subscribed = true;
  // Live screens (manager, board, building…) hear a switch at once over their existing live connection.
  onServerEvent("modules", (data) => {
    const m = (data as { modules?: ModuleState[] } | null)?.modules;
    if (m) publish(m);
    else { asked = null; void ask(); }
  });
  // Screens without one (the engineer's phone) check again whenever they come back into view.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { asked = null; void ask(); }
  });
}

/** Every module and whether it is on. Null until the first answer arrives. */
export function useModules(): ModuleState[] | null {
  const [m, setM] = useState(current);
  useEffect(() => {
    listeners.add(setM);
    subscribe();
    void ask();
    if (current) setM(current);
    return () => { listeners.delete(setM); };
  }, []);
  return m;
}

/** Whether a module is on. Treated as on until the server has answered, so screens don't flicker on load. */
export function useModuleOn(key: ModuleKey): boolean {
  const m = useModules();
  return m?.find((x) => x.key === key)?.enabled ?? true;
}

export async function setModuleEnabled(key: ModuleKey, enabled: boolean): Promise<void> {
  const r = await postJson<{ modules: ModuleState[] }>(`/api/modules/${key}`, { enabled });
  publish(r.modules);
}

/** Shows the screen only while its module is on; otherwise a calm notice that says how to turn it back on. */
export function ModuleGate({ module, children }: { module: ModuleKey; children: ReactNode }) {
  const modules = useModules();
  const m = modules?.find((x) => x.key === module);
  if (!m || m.enabled) return <>{children}</>;
  return (
    <main className="mx-auto grid min-h-[60dvh] max-w-md place-items-center px-6 text-center" data-testid="module-off" data-module={module}>
      <div>
        <span className="mx-auto mb-4 block size-2.5 rounded-full bg-mist-400" />
        <h1 className="text-lg font-semibold">{m.name} is switched off</h1>
        <p className="mt-2 text-sm text-mist-400">Switch it back on from the settings icon (⚙) in the header, under Modules.</p>
        <Link to="/data" className="mt-5 inline-flex min-h-11 items-center rounded-full border border-ink-700 px-5 text-sm text-mist-300 hover:text-teal-400">Open the data browser</Link>
      </div>
    </main>
  );
}
