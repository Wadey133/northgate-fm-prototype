import type { ReactNode } from "react";

export function Card({ title, children, className = "", aside }: { title?: ReactNode; children: ReactNode; className?: string; aside?: ReactNode }) {
  return (
    <section className={`rounded-card border border-ink-700/60 bg-ink-900 p-5 ${className}`}>
      {(title || aside) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          {title && <h3 className="text-sm font-medium text-mist-400">{title}</h3>}
          {aside}
        </div>
      )}
      {children}
    </section>
  );
}

/** The one primary action on a screen. Sticks to the bottom of the phone screen, inside the safe area. */
export function PrimaryAction({ label, onClick, disabled, busy, hint }: { label: string; onClick: () => void; disabled?: boolean; busy?: boolean; hint?: ReactNode }) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 bg-[linear-gradient(to_top,var(--color-ink-950)_calc(100%-1.75rem),transparent)] px-4 pt-7 pb-[max(1rem,env(safe-area-inset-bottom))] sm:static sm:mt-6 sm:bg-none sm:p-0">
      <div className="mx-auto max-w-2xl">
        {hint && <p className="mb-2 text-center text-xs text-mist-400">{hint}</p>}
        <button
          onClick={onClick}
          disabled={disabled || busy}
          className="pointer-events-auto flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl bg-teal-400 px-6 text-base font-semibold text-ink-950 shadow-[0_0_28px_-6px_var(--color-teal-400)] transition active:scale-[0.98] disabled:bg-ink-700 disabled:text-mist-400 disabled:shadow-none"
        >
          {busy && <span className="size-4 animate-spin rounded-full border-2 border-ink-950/30 border-t-ink-950" />}
          {label}
        </button>
      </div>
    </div>
  );
}

export function SecondaryButton({ children, onClick, disabled, className = "" }: { children: ReactNode; onClick: () => void; disabled?: boolean; className?: string }) {
  return (
    <button onClick={onClick} disabled={disabled}
      className={`min-h-12 rounded-xl border border-ink-600 bg-ink-850 px-4 text-sm font-medium text-mist-100 transition hover:bg-ink-800 active:scale-[0.98] disabled:opacity-40 ${className}`}>
      {children}
    </button>
  );
}

export function CheckRow({ label, checked, required, onChange, disabled }: { label: string; checked: boolean; required?: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`flex min-h-14 cursor-pointer items-center gap-4 rounded-xl px-3 py-2 transition ${checked ? "bg-teal-400/10" : "bg-ink-850"} ${disabled ? "cursor-default opacity-70" : ""}`}>
      <input type="checkbox" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className={`grid size-7 shrink-0 place-items-center rounded-lg border-2 transition peer-focus-visible:ring-2 peer-focus-visible:ring-teal-400 ${checked ? "border-teal-400 bg-teal-400 text-ink-950" : "border-ink-600"}`}>
        {checked && <Tick />}
      </span>
      <span className="flex-1 text-[15px] leading-snug">{label}</span>
      {required && !checked && <span className="text-[11px] uppercase tracking-wide text-mist-400">Required</span>}
    </label>
  );
}

export function Tick({ className = "size-4" }: { className?: string }) {
  return <svg viewBox="0 0 16 16" className={className} aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" d="m3.5 8.5 3 3 6-7" /></svg>;
}

export function Lock({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} aria-hidden="true">
      <path fill="currentColor" d="M5 7V5a3 3 0 1 1 6 0v2h.5A1.5 1.5 0 0 1 13 8.5v5a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 13.5v-5A1.5 1.5 0 0 1 4.5 7H5Zm1.5 0h3V5a1.5 1.5 0 1 0-3 0v2Z" />
    </svg>
  );
}

export function Pill({ tone = "neutral", children }: { tone?: "neutral" | "teal" | "amber" | "rose"; children: ReactNode }) {
  const tones = { neutral: "bg-ink-800 text-mist-300", teal: "bg-teal-400/12 text-teal-400", amber: "bg-amber-400/12 text-amber-400", rose: "bg-rose-400/12 text-rose-400" };
  return <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

export function ErrorNote({ message }: { message: string | null }) {
  if (!message) return null;
  return <div role="alert" className="rounded-xl border border-rose-400/40 bg-rose-400/10 p-4 text-sm text-rose-400">{message}</div>;
}

/** Placeholder block with a calm shimmer, shaped like the content that is loading. */
export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden="true" className={`skeleton ${className}`} />;
}

/** A page-shaped loading state: header, then cards or rows, instead of a spinner. */
export function PageSkeleton({ variant = "cards", label = "Loading" }: { variant?: "cards" | "list" | "split"; label?: string }) {
  return (
    <div className="mx-auto max-w-[1600px] animate-[fade-in_.3s_ease-out] px-4 py-6 sm:px-6" role="status" aria-label={label}>
      <Skeleton className="mb-2 h-4 w-40" />
      <Skeleton className="mb-6 h-8 w-72 max-w-full" />
      {variant === "list" && (
        <div className="mx-auto max-w-2xl space-y-3">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full rounded-card" />)}</div>
      )}
      {variant === "cards" && (
        <div className="grid gap-4 md:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-40 rounded-card" />)}</div>
      )}
      {variant === "split" && (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]"><Skeleton className="h-96 rounded-card" /><div className="space-y-4"><Skeleton className="h-44 rounded-card" /><Skeleton className="h-44 rounded-card" /></div></div>
      )}
      <span className="sr-only">{label}…</span>
    </div>
  );
}

/** Empty state: what this space is for, and what will fill it. */
export function EmptyState({ title, body, icon = "○" }: { title: string; body: ReactNode; icon?: string }) {
  return (
    <div className="flex flex-col items-center px-6 py-8 text-center">
      <span aria-hidden="true" className="mb-2 grid size-10 place-items-center rounded-full bg-ink-800 text-mist-400">{icon}</span>
      <p className="text-sm font-medium text-mist-200">{title}</p>
      <p className="mt-1 max-w-sm text-xs leading-relaxed text-mist-400">{body}</p>
    </div>
  );
}
