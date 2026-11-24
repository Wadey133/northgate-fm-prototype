// SIMULATION ONLY: stands in for a BMS / IoT gateway. Writes sensor_readings every few seconds for sites someone has
// open in the Building view (every 15 minutes for the rest). Active faults (fm.sensor_faults) hold a reading at its
// fault level until a job on the cause asset records "work_end"; then the fault clears, linked sensor alerts resolve,
// and readings return to normal. That is what makes the schematic, the job and the phone tell the same story.
import type pg from "pg";
import type { LiveHub } from "../live.js";
import { isCoolingSeason, isHeatingSeason, isOccupied, METRICS_BY_TYPE } from "./thresholds.js";

interface SimAsset { id: string; site_id: string; tag: string; asset_type: string }
interface Fault { asset_id: string; metric: string; fault_value: string; cause_asset_id: string }

const noise = (sd: number) => (Math.random() + Math.random() + Math.random() - 1.5) * sd;
const dayOfYear = (d: Date) => Math.floor((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86_400_000);

function outdoor(at: Date) {
  return 10.5 - 6.5 * Math.cos((2 * Math.PI * (dayOfYear(at) - 20)) / 365) + 3 * Math.sin((2 * Math.PI * (at.getUTCHours() - 9)) / 24);
}

export class SensorSimulator {
  private active = new Map<string, number>();
  private fastTimer: NodeJS.Timeout | null = null;
  private slowTimer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;
  private busy = false;

  constructor(private readonly pool: pg.Pool, private readonly opts: { fastMs?: number; slowMs?: number; activeForMs?: number } = {}) {}

  /** A Building view was opened or refreshed: tick this site fast for the next while. */
  markActive(siteId: string) {
    const fresh = !this.active.has(siteId) || (this.active.get(siteId) ?? 0) < Date.now();
    this.active.set(siteId, Date.now() + (this.opts.activeForMs ?? 60_000));
    if (fresh) void this.tick([siteId]);
  }

  async start(live?: LiveHub) {
    await this.clearFinishedFaults();
    await this.tick("all");
    this.fastTimer = setInterval(() => {
      const now = Date.now();
      const sites = [...this.active.entries()].filter(([, until]) => until > now).map(([id]) => id);
      if (sites.length) void this.tick(sites);
    }, this.opts.fastMs ?? 5000);
    this.slowTimer = setInterval(() => void this.tick("all"), this.opts.slowMs ?? 15 * 60_000);
    // Work finishing on the phone clears its fault straight away, not on the next tick.
    this.unsubscribe = live?.subscribe((changes) => {
      if (changes.some((c) => c.table === "job_events" && c.event_type === "work_end")) {
        void this.clearFinishedFaults().then((sites) => (sites.length ? this.tick(sites) : undefined));
      }
    }) ?? null;
  }

  stop() {
    if (this.fastTimer) clearInterval(this.fastTimer);
    if (this.slowTimer) clearInterval(this.slowTimer);
    this.unsubscribe?.();
  }

  /** Clears every active fault whose cause asset has had work finish since the fault began. Returns affected sites. */
  async clearFinishedFaults(): Promise<string[]> {
    const r = await this.pool.query(`
      WITH done AS (
        SELECT DISTINCT ON (f.id) f.id AS fault_id, j.id AS job_id, eng.user_id
          FROM fm.sensor_faults f
          JOIN fm.jobs j ON j.asset_id = f.cause_asset_id
          JOIN fm.job_events e ON e.job_id = j.id AND e.event_type = 'work_end' AND e.occurred_at > f.started_at
          LEFT JOIN fm.engineers eng ON eng.id = j.scheduled_engineer_id
         WHERE f.cleared_at IS NULL ORDER BY f.id, e.occurred_at
      ), cleared AS (
        UPDATE fm.sensor_faults f SET cleared_at = now(), cleared_by_job_id = d.job_id FROM done d WHERE f.id = d.fault_id
        RETURNING f.asset_id, d.user_id
      ), resolved AS (
        UPDATE fm.alerts a SET status = 'resolved', resolved_at = now(), resolved_by = c.user_id
          FROM cleared c WHERE a.asset_id = c.asset_id AND a.alert_type IN ('sensor_threshold','sensor_trend') AND a.status IN ('open','acknowledged')
        RETURNING a.id
      )
      SELECT DISTINCT a.site_id FROM cleared c JOIN fm.assets a ON a.id = c.asset_id`);
    return r.rows.map((x) => x.site_id as string);
  }

  /** Writes one reading per metric for every sensored asset on the given sites, then announces the tick. */
  async tick(sites: string[] | "all") {
    if (this.busy) return;
    this.busy = true;
    try {
      const at = new Date();
      const assets = (await this.pool.query<SimAsset>(
        `SELECT id, site_id, tag, asset_type FROM fm.assets WHERE asset_type = ANY($1::text[]) ${sites === "all" ? "" : "AND site_id = ANY($2::uuid[])"}`,
        sites === "all" ? [Object.keys(METRICS_BY_TYPE)] : [Object.keys(METRICS_BY_TYPE), sites])).rows;
      if (!assets.length) return;
      const faults = (await this.pool.query<Fault>("SELECT asset_id, metric, fault_value, cause_asset_id FROM fm.sensor_faults WHERE cleared_at IS NULL")).rows;
      const faultOf = (assetId: string, metric: string) => faults.find((f) => f.asset_id === assetId && f.metric === metric);

      const tout = outdoor(at);
      const demand = Math.min(1, Math.max(0, (15.5 - tout) / 15));
      const occupied = isOccupied(at);
      const heating = isHeatingSeason(at);
      const values = new Map<string, number>();
      const rows: [string, string, number][] = [];
      const put = (a: SimAsset, metric: string, v: number) => {
        const f = faultOf(a.id, metric);
        const value = f ? Number(f.fault_value) + noise(Math.max(0.02, Math.abs(Number(f.fault_value)) * 0.006)) : v;
        values.set(`${a.id}:${metric}`, value);
        rows.push([a.id, metric, Math.round(value * 1000) / 1000]);
      };

      // Plant first; zones and outlets follow from it.
      for (const a of assets) {
        switch (a.asset_type) {
          case "boiler": {
            const lag = a.tag === "B-02" ? 0.75 : 1;
            put(a, "flow_temp_c", heating && occupied && demand > 0.05 ? 52 + 24 * demand * lag + noise(0.8) : 26 + noise(0.8));
            put(a, "system_pressure_bar", 1.5 + noise(0.02));
            break;
          }
          case "pump": put(a, "vibration_mm_s", 1.8 + noise(0.12)); break;
          case "water_heater": put(a, "stored_temp_c", 62.2 + noise(0.3) - (occupied ? 0.6 : 0)); break;
          case "ahu": put(a, "supply_air_temp_c", 19.5 + noise(0.4) + (tout > 20 ? 1.5 : 0)); put(a, "filter_dp_pa", 138 + noise(4)); break;
          case "chiller": put(a, "chw_flow_temp_c", isCoolingSeason(at) && occupied ? 6.8 + noise(0.3) : 11.5 + noise(0.5)); break;
        }
      }
      for (const a of assets) {
        if (a.asset_type === "heating_zone") {
          const boilers = assets.filter((b) => b.site_id === a.site_id && b.asset_type === "boiler");
          const running = boilers.filter((b) => (values.get(`${b.id}:flow_temp_c`) ?? 0) >= 45).length;
          const needHeat = heating && occupied && demand > 0.05;
          const temp = !occupied ? 17 + noise(0.3)
            : !needHeat ? 21.5 + noise(0.3)
              : running === boilers.length ? 21 + noise(0.3)
                : running > 0 ? 17.6 + noise(0.25)
                  : 14.2 + noise(0.4);
          put(a, "zone_temp_c", temp);
        } else if (a.asset_type === "dhw_outlet") {
          const cyl = assets.find((c) => c.site_id === a.site_id && c.asset_type === "water_heater");
          const stored = cyl ? values.get(`${cyl.id}:stored_temp_c`) ?? 62 : 62;
          put(a, "outlet_temp_c", stored - 3 + noise(0.3) - (a.tag === "O-02" ? 1.2 : 0));
        }
      }

      await this.pool.query(
        `INSERT INTO fm.sensor_readings (asset_id, metric, recorded_at, value)
         SELECT unnest($1::uuid[]), unnest($2::text[]), $3::timestamptz, unnest($4::numeric[]) ON CONFLICT DO NOTHING`,
        [rows.map((r) => r[0]), rows.map((r) => r[1]), at, rows.map((r) => r[2])]);
      const siteIds = [...new Set(assets.map((a) => a.site_id))];
      await this.pool.query("SELECT pg_notify('fm_live', $1)", [JSON.stringify({ table: "sensor_readings", op: "TICK", id: null, job_id: null, event_type: null, status: null, customer_id: null, site_ids: siteIds })]);
    } finally {
      this.busy = false;
    }
  }
}
