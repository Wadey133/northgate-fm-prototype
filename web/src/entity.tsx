// The company being viewed: Northgate FM Ltd (UK, GBP), Northgate FM Ireland Ltd (EUR), or the whole group in pounds.
// One choice for the whole app (kept on this device), set from the header switcher. Board, Auditor and the client
// manager screens follow it.
import { useEffect, useState } from "react";

export type EntityChoice = "NGFM-UK" | "NGFM-IE" | "group";

export const ENTITY_OPTIONS: { value: EntityChoice; label: string; short: string; currency: string }[] = [
  { value: "NGFM-UK", label: "Northgate FM (UK)", short: "UK", currency: "£ GBP" },
  { value: "NGFM-IE", label: "Northgate FM Ireland", short: "IE", currency: "€ EUR" },
  { value: "group", label: "Group view", short: "Group", currency: "£ + €" },
];

const KEY = "ngfm.entity";
const listeners = new Set<(e: EntityChoice) => void>();

export function getEntity(): EntityChoice {
  try {
    const v = localStorage.getItem(KEY);
    if (v === "NGFM-UK" || v === "NGFM-IE" || v === "group") return v;
  } catch {
    /* private mode */
  }
  return "group";
}

export function setEntity(e: EntityChoice) {
  try {
    localStorage.setItem(KEY, e);
  } catch {
    /* private mode */
  }
  for (const fn of listeners) fn(e);
}

export function useEntity(): EntityChoice {
  const [e, setE] = useState<EntityChoice>(getEntity);
  useEffect(() => {
    listeners.add(setE);
    return () => { listeners.delete(setE); };
  }, []);
  return e;
}

/** For API calls: the company code, or nothing for the whole group. */
export const entityParam = (e: EntityChoice) => (e === "group" ? "" : e);

/** The header switcher (the brand sheet's "company and currency" picker). */
export function EntitySwitcher({ className = "" }: { className?: string }) {
  const entity = useEntity();
  return (
    <label className={`flex items-center ${className}`}>
      <span className="sr-only">Company</span>
      <select value={entity} onChange={(e) => setEntity(e.target.value as EntityChoice)} data-testid="entity-switcher"
        className="min-h-11 rounded-full border border-ink-700 bg-ink-900 px-3 text-sm font-medium">
        {ENTITY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.short} · {o.currency}</option>)}
      </select>
    </label>
  );
}
