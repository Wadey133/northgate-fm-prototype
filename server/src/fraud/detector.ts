// Runs the fraud rules continuously: once at start-up, then shortly after any new job event, invoice change or
// stock movement (from the same Postgres LISTEN/NOTIFY feed as the live screens). Runs never overlap.
import type pg from "pg";
import type { LiveHub } from "../live.js";
import { runRules } from "./rules.js";

const WATCHED = new Set(["job_events", "invoices", "stock_movements"]);

export class FraudDetector {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  private unsubscribe: (() => void) | null = null;
  lastRun: { at: Date; raised: Record<string, number> } | null = null;

  constructor(private readonly pool: pg.Pool, private readonly log: (msg: string) => void = () => undefined) {}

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

  async run(): Promise<Record<string, number> | null> {
    if (this.running) {
      this.again = true;
      return null;
    }
    this.running = true;
    try {
      const raised = await runRules(this.pool);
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
