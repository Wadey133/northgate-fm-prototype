import { useEffect, useState } from "react";
import { getJson } from "./api";

/** Whether the server runs in demo mode (presenter controls on). Asked once per page load and shared. */
let asked: Promise<boolean> | null = null;
export function demoModeEnabled(): Promise<boolean> {
  asked ??= getJson<{ enabled: boolean }>("/api/demo/status").then((s) => s.enabled === true).catch(() => false);
  return asked;
}

export function useDemoMode(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => { void demoModeEnabled().then(setOn); }, []);
  return on;
}
