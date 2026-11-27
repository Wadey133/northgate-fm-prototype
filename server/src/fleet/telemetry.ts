// SIMULATION ONLY: stands in for the tablets in the vans' dashboards, which read each van's telemetry. Every couple
// of minutes it writes readings (mileage, fuel or battery, the four tyre pressures) for the demo engineers' vans: the
// ones with tracked stock. A tyre with an open fault (a fault_detected event not yet cleared by a completed work
// order) stays at its faulty pressure; once the repair is done it reads normally again. Readings that cross a limit
// raise a work order through the same rules as everything else (servicing.ts).
import type pg from "pg";
import { checkVan } from "./servicing.js";
import { TYRE_SPEC } from "./rules.js";

const noise = (sd: number) => (Math.random() + Math.random() + Math.random() - 1.5) * sd;

export class TelemetrySimulator {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private readonly pool: pg.Pool, private readonly opts: { everyMs?: number } = {}) {}

  start() {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.opts.everyMs ?? 120_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const vans = (await this.pool.query(
        `SELECT v.id, m.powertrain FROM fm.vans v LEFT JOIN fm.vehicle_models m ON m.id = v.model_id
          WHERE v.status <> 'disposed' AND EXISTS (SELECT 1 FROM fm.van_stock s WHERE s.van_id = v.id)`)).rows;
      if (!vans.length) return;
      const ids = vans.map((v) => v.id as string);
      const [latest, faults] = await Promise.all([
        this.pool.query(`SELECT DISTINCT ON (van_id, metric) van_id, metric, value FROM fm.van_readings WHERE van_id = ANY($1::uuid[]) ORDER BY van_id, metric, recorded_at DESC`, [ids]),
        this.pool.query(
          `SELECT f.van_id, f.payload ->> 'metric' AS metric, (f.payload ->> 'value')::numeric AS value FROM fm.van_events f
            WHERE f.van_id = ANY($1::uuid[]) AND f.event_type = 'fault_detected' AND f.payload ? 'metric'
              AND NOT EXISTS (SELECT 1 FROM fm.van_events c WHERE c.event_type = 'fault_cleared' AND c.payload ->> 'fault_event_id' = f.id::text)`, [ids]),
      ]);
      const last = new Map(latest.rows.map((r) => [`${r.van_id}|${r.metric}`, Number(r.value)]));
      const fault = new Map(faults.rows.map((r) => [`${r.van_id}|${r.metric}`, Number(r.value)]));
      const hour = Number(new Date().toLocaleTimeString("en-GB", { hour: "2-digit", hour12: false, timeZone: "Europe/London" }));
      const working = hour >= 7 && hour < 19;
      const rows: [string, string, number][] = [];
      for (const v of vans) {
        const key = (m: string) => `${v.id}|${m}`;
        const odo = last.get(key("odometer_miles"));
        if (odo !== undefined) rows.push([v.id, "odometer_miles", Math.round(odo + (working ? Math.random() * 3 : 0))]);
        const energy = v.powertrain === "electric" ? "battery_pct" : "fuel_pct";
        const e = last.get(key(energy)) ?? 70;
        rows.push([v.id, energy, Math.max(8, Math.round((e - (working ? Math.random() * 0.6 : 0)) * 10) / 10)]);
        for (const [m, spec] of Object.entries(TYRE_SPEC)) rows.push([v.id, m, Math.round((fault.get(key(m)) ?? spec + noise(0.6)) * 10) / 10]);
      }
      await this.pool.query(
        `INSERT INTO fm.van_readings (van_id, metric, value, recorded_at)
         SELECT van_id, metric, value, now() FROM unnest($1::uuid[], $2::text[], $3::numeric[]) AS x(van_id, metric, value) ON CONFLICT DO NOTHING`,
        [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2])]);
      for (const id of ids) await checkVan(this.pool, id).catch(() => null);
    } catch {
      /* a simulator must never take the app down */
    } finally {
      this.busy = false;
    }
  }
}
