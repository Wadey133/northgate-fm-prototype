import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { getJson } from "../api";
import { PageSkeleton, ErrorNote, Pill, PrimaryAction, Tick } from "../ui/kit";
import { ASSET_LABEL, STEP_LABELS, time, type Today as TodayData } from "./types";
import { VanCard } from "./VanCard";

export function Today() {
  const [t, setT] = useState<TodayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    getJson<TodayData>("/api/engineer/today").then(setT).catch((e: Error) => setError(e.message));
  }, []);

  if (error) return <div className="mx-auto max-w-2xl p-4"><ErrorNote message={error} /></div>;
  if (!t) return <PageSkeleton variant="list" label="Loading today" />;

  const done = t.jobs.filter((j) => j.currentStep === "complete").length;
  const next = t.jobs.find((j) => j.id === t.nextJobId);
  const inProgress = next && next.currentStep !== "prepare";
  const dateLabel = new Date(t.date).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });

  return (
    <div className="mx-auto max-w-2xl px-4 pt-5 pb-36 sm:pb-10">
      <header className="mb-5">
        <p className="text-sm text-mist-400">{dateLabel}</p>
        <h1 className="mt-0.5 text-3xl font-semibold tracking-tight">Today</h1>
        <p className="mt-1 text-sm text-mist-300">{t.engineer.name} · Van {t.engineer.van} · {done} of {t.jobs.length} done</p>
      </header>

      <VanCard />

      <ol className="space-y-3">
        {t.jobs.map((j, i) => {
          const isNext = j.id === t.nextJobId;
          const complete = j.currentStep === "complete";
          return (
            <li key={j.id}>
              <Link to={`/engineer/jobs/${j.id}`}
                className={`block rounded-card border p-5 transition active:scale-[0.99] ${isNext ? "border-teal-400/50 bg-ink-900 shadow-[0_0_32px_-12px_var(--color-teal-400)]" : complete ? "border-ink-800 bg-ink-900/50" : "border-ink-700/60 bg-ink-900"}`}>
                <div className="flex items-start gap-4">
                  <div className="w-14 shrink-0 text-center">
                    <div className={`font-mono text-lg font-semibold ${complete ? "text-mist-400" : ""}`}>{time(j.windowStart)}</div>
                    <div className="font-mono text-xs text-mist-400">{time(j.windowEnd)}</div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                      <Pill tone={j.priority === "P1" ? "rose" : j.priority === "P2" ? "amber" : "neutral"}>{j.priority}</Pill>
                      {complete ? <Pill tone="teal"><Tick className="size-3" /> Done</Pill>
                        : j.currentStep !== "prepare" && j.currentStep !== "complete" ? <Pill tone="teal">{STEP_LABELS[j.currentStep]}</Pill>
                          : isNext ? <Pill tone="teal">Next</Pill> : null}
                    </div>
                    <p className={`text-[17px] font-semibold leading-snug ${complete ? "text-mist-400" : ""}`}>{j.site}</p>
                    <p className="mt-0.5 text-sm text-mist-300">{j.asset.tag} · {ASSET_LABEL[j.asset.type] ?? j.asset.type}</p>
                    <p className="mt-2 text-[15px] leading-snug">{j.title}</p>
                    <p className="mt-2 text-xs text-mist-400">{j.town} · {j.legDistanceKm.toFixed(1)} km{i === 0 ? " from home" : " from previous job"} · about {j.etaMinutes} min</p>
                  </div>
                </div>
              </Link>
            </li>
          );
        })}
      </ol>

      {next ? (
        <PrimaryAction label={inProgress ? "Continue job" : "Start next job"} onClick={() => navigate(`/engineer/jobs/${next.id}`)}
          hint={`${time(next.windowStart)} · ${next.site}`} />
      ) : (
        <p className="mt-6 text-center text-sm text-teal-400">All of today's jobs are done.</p>
      )}
    </div>
  );
}
