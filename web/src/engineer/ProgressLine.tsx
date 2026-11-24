import { Lock, Tick } from "../ui/kit";
import { STEP_LABELS, STEPS, type Progress } from "./types";

/** Prepare > Travel > Arrive > Checklist > Work > Sign off > Leave. Done steps are solid, the current one glows. */
export function ProgressLine({ progress }: { progress: Progress }) {
  const currentIdx = progress.current === "complete" ? STEPS.length : STEPS.indexOf(progress.current);
  return (
    <ol className="relative grid grid-cols-7" aria-label="Job progress">
      <div className="absolute top-[13px] right-[7%] left-[7%] h-0.5 bg-ink-700" aria-hidden="true" />
      <div className="absolute top-[13px] left-[7%] h-0.5 bg-teal-400 transition-all duration-700" aria-hidden="true"
        style={{ width: `${(Math.min(currentIdx, STEPS.length - 1) / (STEPS.length - 1)) * 86}%` }} />
      {STEPS.map((s, i) => {
        const done = progress.done[s];
        const current = i === currentIdx;
        const locked = i > currentIdx;
        return (
          <li key={s} className="relative flex flex-col items-center gap-1.5" aria-current={current ? "step" : undefined}>
            <span className={`relative grid size-7 place-items-center rounded-full border-2 text-[11px] transition-all duration-500 ${
              done ? "border-teal-400 bg-teal-400 text-ink-950"
                : current ? "border-teal-400 bg-ink-950 text-teal-400 shadow-[0_0_18px_2px_var(--color-teal-400)]"
                  : "border-ink-600 bg-ink-950 text-ink-600"}`}>
              {done ? <Tick className="size-3.5" /> : locked ? <Lock className="size-3" /> : i + 1}
              {current && <span className="absolute inset-0 animate-ping rounded-full border border-teal-400/60 [animation-duration:2.4s]" />}
            </span>
            <span className={`text-center text-[10.5px] leading-tight sm:text-xs ${current ? "font-semibold text-teal-400" : done ? "text-mist-300" : "text-mist-400"}`}>
              {STEP_LABELS[s]}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
