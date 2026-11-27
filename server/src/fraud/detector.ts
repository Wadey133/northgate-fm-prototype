// Runs the fraud rules continuously: once at start-up, then shortly after any new job event, invoice change or
// stock movement, van stock count or loaded fuel import (from the same Postgres LISTEN/NOTIFY feed as the live screens). Runs never overlap.
import type pg from "pg";
import type { LiveHub } from "../live.js";
import { runRules } from "./rules.js";

const WATCHED = new Set(["job_events", "invoices", "stock_movements", "stock_counts", "fuel_card_transactions", "import_batches", "van_inspections"]);

export class FraudDetector {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  private unsubscribe: (() => void) | null = null;
  lastRun: { at: Date; raised: Record<string, number> } | null = null;
  /** Activity recorded before this is not re-checked by continuous runs (demo mode: seeded anomalies wait for a trigger). */
  private since: Date | null;

  constructor(private readonly pool: pg.Pool, private readonly log: (msg: string) => void = () => undefined, opts: { onlyNewActivity?: boolean } = {}) {
    this.since = opts.onlyNewActivity ? new Date() : null;
  }

  /** After a demo reset: everything that exists now counts as history. */
  resetWatermark() {
    this.since = new Date();
  }

  /** Check the whole history now (demo "Trigger fraud alert"). */
  async runFull(): Promise<Record<string, number> | null> {
    return this.run(null);
  }

  start(live?: LiveHub) {
    this.unsubscribe = live?.subscribe((changes, count) => {
      // A large burst (a reseed) arrives summarised with no rows: re-run then too.
      if (count > changes.length || changes.some((c) => WATCHED.has(c.table))) this.schedule();
    }) ?? null;
    return this.run();
  }

  schedule(delayMs = 400) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delayMs);
  }

  async run(since: Date | null = this.since): Promise<Record<string, number> | null> {
    if (this.running) {
      this.again = true;
      return null;
    }
    this.running = true;
    try {
      const raised = await runRules(this.pool, since);
      this.lastRun = { at: new Date(), raised };
      const total = Object.values(raised).reduce((a, b) => a + b, 0);
      if (total) this.log(`fraud detector raised ${total} alert(s): ${JSON.stringify(raised)}`);
      return raised;
    } catch (err) {
      this.log(`fraud detector failed: ${(err as Error).message}`);
      return null;
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        this.schedule(100);
      }
    }
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.unsubscribe?.();
  }
}
