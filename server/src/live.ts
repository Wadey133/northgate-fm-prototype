// Live updates: one LISTEN connection to Postgres, fanned out to browsers over Server-Sent Events.
// Notifications are coalesced for 150 ms so a burst (for example a sign-off writing several rows) becomes one push.
import type { ServerResponse } from "node:http";
import pg from "pg";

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

export class LiveHub {
  private clients = new Set<ServerResponse>();
  private pending: LiveChange[] = [];
  private timer: NodeJS.Timeout | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private client: pg.Client | null = null;
  private stopped = false;
  private listeners = new Set<(changes: LiveChange[], count: number) => void>();

  /** Server-side subscribers (the fraud detector) get every coalesced batch too. */
  subscribe(fn: (changes: LiveChange[], count: number) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  constructor(private readonly connectionString: string) {}

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
    this.heartbeat = setInterval(() => this.write(": keep-alive\n\n"), 25_000);
  }

  private async connect(): Promise<void> {
    const client = new pg.Client({ connectionString: this.connectionString });
    client.on("notification", (msg) => {
      if (!msg.payload) return;
      try {
        this.queue(JSON.parse(msg.payload) as LiveChange);
      } catch {
        /* ignore malformed payloads */
      }
    });
    client.on("error", () => this.reconnect());
    client.on("end", () => this.reconnect());
    await client.connect();
    await client.query("LISTEN fm_live");
    this.client = client;
  }

  private reconnect() {
    if (this.stopped || !this.client) return;
    this.client = null;
    setTimeout(() => void this.connect().catch(() => this.reconnectLater()), 2000);
  }

  private reconnectLater() {
    if (!this.stopped) setTimeout(() => void this.connect().catch(() => this.reconnectLater()), 5000);
  }

  private queue(change: LiveChange) {
    this.pending.push(change);
    if (!this.timer) {
      this.timer = setTimeout(() => {
        const batch = this.pending.splice(0);
        this.timer = null;
        // Large bursts (a reseed) are summarised rather than sent row by row.
        const changes = batch.length > 200 ? [] : batch;
        for (const fn of this.listeners) {
          try {
            fn(changes, batch.length);
          } catch {
            /* a subscriber must never break the stream */
          }
        }
        this.write(`event: change\ndata: ${JSON.stringify({ at: new Date().toISOString(), count: batch.length, changes })}\n\n`);
      }, 150);
    }
  }

  private write(chunk: string) {
    for (const res of this.clients) {
      try {
        res.write(chunk);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  /** Send a named event to every browser (demo reset progress). */
  broadcast(event: string, data: unknown) {
    this.write(`event: ${event}
data: ${JSON.stringify(data)}

`);
  }

  /** Attach an HTTP response as an SSE stream. */
  attach(res: ServerResponse, onClose: (cb: () => void) => void) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(`retry: 3000\nevent: hello\ndata: {"ok":true}\n\n`);
    this.clients.add(res);
    onClose(() => this.clients.delete(res));
  }

  get size() {
    return this.clients.size;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.timer) clearTimeout(this.timer);
    for (const res of this.clients) res.end();
    this.clients.clear();
    const c = this.client;
    this.client = null;
    await c?.end().catch(() => undefined);
  }
}
