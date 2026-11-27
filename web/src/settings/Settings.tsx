import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ApiError, postJson } from "../api";
import { useDemoMode } from "../demoMode";
import { useDemoEvents } from "../live";
import { applyTheme, getTheme, type ThemeChoice } from "../theme";
import { setModuleEnabled, useModules, type ModuleKey } from "../modules";

/** Switch product modules on and off. A switched-off module's screens and role tab are hidden on every device. */
function ModuleSwitches() {
  const modules = useModules();
  const [busy, setBusy] = useState<ModuleKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!modules) return null;
  const flip = async (key: ModuleKey, enabled: boolean) => {
    setBusy(key);
    setError(null);
    try {
      await setModuleEnabled(key, enabled);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not change the module");
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <p className="mt-5 mb-2 text-xs font-medium uppercase tracking-wider text-mist-400">Modules</p>
      <ul className="space-y-1" data-testid="module-switches">
        {modules.map((m) => (
          <li key={m.key}>
            <button role="switch" aria-checked={m.enabled} disabled={busy !== null} onClick={() => void flip(m.key, !m.enabled)} data-module={m.key}
              className="flex min-h-11 w-full items-center gap-3 rounded-xl px-2 text-left transition hover:bg-ink-850 disabled:opacity-60">
              <span className="min-w-0 flex-1">
                <span className={`block text-sm ${m.enabled ? "" : "text-mist-400"}`}>{m.name}</span>
                <span className="block truncate text-xs text-mist-400">{m.description}</span>
              </span>
              <span aria-hidden="true" className={`relative h-6 w-10 shrink-0 rounded-full transition ${m.enabled ? "bg-teal-400/80" : "bg-ink-700"}`}>
                <span className={`absolute top-0.5 size-5 rounded-full bg-ink-950 shadow transition-all duration-200 ${m.enabled ? "left-[18px]" : "left-0.5"}`} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="status" className="mt-2 text-xs text-rose-400">{error}</p>}
    </>
  );
}

function Gear() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3.2" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
    </svg>
  );
}

/** Full-screen notice while the demo data is rebuilt; every open screen (phone included) reloads when it's ready.
 *  Only listens in demo mode, so ordinary screens don't hold a live connection they don't need. */
export function DemoOverlay() {
  return useDemoMode() ? <ResetOverlay /> : null;
}

function ResetOverlay() {
  const [state, setState] = useState<"resetting" | "failed" | null>(null);
  useDemoEvents((s) => {
    if (s === "resetting") setState("resetting");
    else if (s === "failed") setState("failed");
    else window.location.reload();
  });
  if (!state) return null;
  return (
    <div className="fixed inset-0 z-[100] grid animate-[fade-in_.25s_ease-out] place-items-center bg-ink-950/92 backdrop-blur-sm" role="alertdialog" aria-live="assertive" data-testid="demo-overlay">
      <div className="text-center">
        {state === "resetting" ? (
          <>
            <span className="mx-auto mb-4 block size-10 animate-spin rounded-full border-[3px] border-ink-700 border-t-teal-400" />
            <p className="text-lg font-semibold">Resetting the demo…</p>
            <p className="mt-1 text-sm text-mist-400">Rebuilding the data and Sam Patel's day. This screen reloads in about a minute and a half.</p>
          </>
        ) : (
          <>
            <p className="text-lg font-semibold text-rose-400">The reset did not finish</p>
            <button onClick={() => window.location.reload()} className="mt-4 min-h-11 rounded-xl bg-ink-800 px-5 text-sm">Reload</button>
          </>
        )}
      </div>
    </div>
  );
}

interface DemoAction { key: string; label: string; detail: string; path: string; confirm?: string }
const ACTIONS: DemoAction[] = [
  { key: "reset", label: "Reset demo", detail: "Restore the seeded data and Sam's day to the start", path: "reset", confirm: "Reset all demo data to the start of the day? Everything done in the demo so far is replaced." },
  { key: "ff", label: "Fast forward", detail: "Complete the next step of Sam's current job", path: "fast-forward" },
  { key: "fault", label: "Trigger fault", detail: "Riverside Boiler 1 low-pressure lockout", path: "trigger-fault" },
  { key: "fraud", label: "Trigger fraud alert", detail: "Run fraud checks over the seeded history", path: "trigger-fraud" },
  { key: "van", label: "Van fault", detail: "Low tyre pressure on Sam's van", path: "van-tyre" },
  { key: "lane", label: "Inspection lane", detail: "Sam's van through the monthly drive-through", path: "inspection-lane" },
  { key: "breakin", label: "Van break-in", detail: "Door and alarm on Sam's van at 02:14, with a camera clip", path: "van-break-in" },
];

export function SettingsButton() {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeChoice>(getTheme);
  const demo = useDemoMode();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !panel.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", close);
    window.addEventListener("mousedown", close);
    return () => { window.removeEventListener("keydown", close); window.removeEventListener("mousedown", close); };
  }, [open]);

  const choose = (t: ThemeChoice) => { setTheme(t); applyTheme(t); };
  const run = async (a: DemoAction) => {
    if (a.confirm && !window.confirm(a.confirm)) return;
    setBusy(a.key);
    setMessage(null);
    try {
      const r = await postJson<Record<string, unknown>>(`/api/demo/${a.path}`);
      const text = a.key === "ff" ? `${String(r.job)}: ${String(r.completed)} done, next ${String(r.next)}` : a.key === "reset" ? "Demo reset" : String(r.message ?? "Done");
      setMessage({ text, tone: "ok" });
    } catch (err) {
      setMessage({ text: err instanceof ApiError ? err.message : "Something went wrong", tone: "error" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="relative" ref={panel}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Settings" data-testid="settings"
        className={`grid size-11 place-items-center rounded-full border border-ink-700 transition ${open ? "bg-ink-800 text-teal-400" : "text-mist-300 hover:text-mist-100"}`}>
        <Gear />
      </button>
      {open && (
        <div className="absolute right-0 top-13 z-50 max-h-[calc(100dvh-5rem)] w-[min(340px,calc(100vw-2rem))] origin-top-right overflow-y-auto overscroll-contain animate-[rise_.2s_var(--ease-calm)] rounded-2xl border border-ink-700 bg-ink-900 p-4 shadow-2xl" role="dialog" aria-label="Settings">
          <p className="mb-2 text-xs font-medium uppercase tracking-wider text-mist-400">Appearance</p>
          <div className="grid grid-cols-3 rounded-xl bg-ink-850 p-1 text-sm" role="radiogroup" aria-label="Theme">
            {(["system", "light", "dark"] as const).map((t) => (
              <button key={t} role="radio" aria-checked={theme === t} onClick={() => choose(t)} data-theme-choice={t}
                className={`min-h-11 rounded-lg capitalize transition ${theme === t ? "bg-ink-700 text-teal-400" : "text-mist-300"}`}>{t === "system" ? "Device" : t}</button>
            ))}
          </div>
          <ModuleSwitches />
          <Link to="/brand" onClick={() => setOpen(false)} data-testid="brand-link"
            className="mt-4 flex min-h-11 items-center justify-between rounded-xl px-2 text-sm text-mist-300 transition hover:bg-ink-850">
            Brand: logo and colours <span aria-hidden="true" className="text-mist-400">→</span>
          </Link>
          {demo && (
            <>
              <p className="mt-5 mb-2 flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-amber-400">Demo mode <span className="normal-case tracking-normal text-mist-400">(for presenting)</span></p>
              <ul className="space-y-1.5" data-testid="demo-actions">
                {ACTIONS.map((a) => (
                  <li key={a.key}>
                    <button onClick={() => void run(a)} disabled={!!busy} data-demo={a.key}
                      className="flex min-h-12 w-full items-center gap-3 rounded-xl border border-ink-700 bg-ink-850 px-3 text-left transition hover:border-teal-400/40 disabled:opacity-50">
                      <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{a.label}</span><span className="block truncate text-xs text-mist-400">{a.detail}</span></span>
                      {busy === a.key && <span className="size-4 animate-spin rounded-full border-2 border-ink-600 border-t-teal-400" />}
                    </button>
                  </li>
                ))}
              </ul>
              {message && <p role="status" data-testid="demo-message" className={`mt-3 text-xs ${message.tone === "ok" ? "text-teal-400" : "text-rose-400"}`}>{message.text}</p>}
              <p className="mt-3 text-[11px] leading-relaxed text-mist-400">Shift+D on the Auditor screen shows the database tamper demo.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
