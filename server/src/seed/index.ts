// Repeatable seed: drops the fm schema, re-runs every migration, then loads the synthetic dataset.
// Dropping the schema is the only way to "reset" append-only tables, so this refuses to run in production.
import { pathToFileURL } from "node:url";
import pg from "pg";
import { ownerPool } from "../db.js";
import { migrate } from "../migrate.js";
import { generate, TABLE_ORDER, type Row } from "./generate.js";
import { dayFromIso, todayInLondon } from "./util.js";
import { raiseSeededVanAlerts } from "./fleet-misuse-alerts.js";

const MAX_PARAMS = 30_000;

async function insertRows(client: pg.PoolClient, table: string, rows: Row[]): Promise<void> {
  const first = rows[0];
  if (!first) return;
  // Every column any row has, in first-seen order. A later step may add rows with a column the earlier rows leave
  // out (van_photos.check_id); a row without a column gets NULL, as rows missing one of the first row's columns
  // always have (some invoices, invoice lines and ledger lines).
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const perStatement = Math.max(1, Math.floor(MAX_PARAMS / cols.length));
  for (let i = 0; i < rows.length; i += perStatement) {
    const chunk = rows.slice(i, i + perStatement);
    const params: unknown[] = [];
    const tuples = chunk.map((row) => {
      const ph = cols.map((c) => {
        params.push(row[c] === undefined ? null : row[c]);
        return `$${params.length}`;
      });
      return `(${ph.join(",")})`;
    });
    await client.query(`INSERT INTO fm.${table} (${cols.map((c) => `"${c}"`).join(",")}) VALUES ${tuples.join(",")}`, params);
  }
}

/** Bulk path for the 300k+ sensor readings: four arrays, unnested by Postgres, far faster than VALUES lists. */
async function insertReadings(client: pg.PoolClient, rows: Row[]): Promise<void> {
  for (let i = 0; i < rows.length; i += 100_000) {
    const chunk = rows.slice(i, i + 100_000);
    await client.query(
      `INSERT INTO fm.sensor_readings (asset_id, metric, recorded_at, value)
       SELECT * FROM unnest($1::uuid[], $2::text[], $3::timestamptz[], $4::numeric[])`,
      [chunk.map((r) => r.asset_id), chunk.map((r) => r.metric), chunk.map((r) => r.recorded_at), chunk.map((r) => r.value)]);
  }
}

export async function seed(pool: pg.Pool, opts: { today?: string; log?: (m: string) => void } = {}) {
  const log = opts.log ?? console.log;
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_DESTRUCTIVE_SEED !== "yes") {
    throw new Error("Refusing to reset the database in production. Set ALLOW_DESTRUCTIVE_SEED=yes to override.");
  }
  const today = opts.today ?? process.env.SEED_TODAY;
  const day = today ? dayFromIso(today) : todayInLondon();
  const started = Date.now();
  const data = generate(day);
  log(`generated dataset for ${data.facts.today} in ${Date.now() - started} ms`);

  const client = await pool.connect();
  let switches: Row[] = [];
  try {
    // Module switches are a presenter's setting, not demo data: carry them over the rebuild (see 010_module_switches).
    switches = await client.query("SELECT module_key, enabled, changed_at, changed_by::text AS changed_by, changed_device FROM fm.module_switches")
      .then((r) => r.rows as Row[]).catch(() => []);
    await client.query("DROP SCHEMA IF EXISTS board CASCADE");
    await client.query("DROP SCHEMA IF EXISTS fm CASCADE");
  } finally {
    client.release();
  }
  await migrate(pool, (m) => log(`  ${m}`));

  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL app.device_id = 'seed-script'");
    for (const table of TABLE_ORDER) {
      const rows = data.tables[table];
      const t0 = Date.now();
      if (table === "sensor_readings") continue; // written in parallel after commit, below
      if (table === "van_mileage_days") {
        // 100k+ daily mileage rows: unnested arrays.
        for (let i = 0; i < rows.length; i += 50_000) {
          const ch = rows.slice(i, i + 50_000);
          await c.query(`INSERT INTO fm.van_mileage_days (van_id, day, engineer_id, odometer_start, odometer_end, odometer_next, commute_miles, created_at)
                         SELECT * FROM unnest($1::uuid[], $2::date[], $3::uuid[], $4::int[], $5::int[], $6::int[], $7::int[], $8::timestamptz[])`,
            [ch.map((r) => r.van_id), ch.map((r) => r.day), ch.map((r) => r.engineer_id), ch.map((r) => r.odometer_start), ch.map((r) => r.odometer_end), ch.map((r) => r.odometer_next), ch.map((r) => r.commute_miles), ch.map((r) => r.created_at)]);
        }
        log(`  ${table.padEnd(24)} ${String(rows.length).padStart(7)} rows  ${Date.now() - t0} ms`);
        continue;
      }
      if (table === "van_readings") {
        // 40k+ tablet readings: unnested arrays, like the sensor readings, far faster than VALUES lists.
        for (let i = 0; i < rows.length; i += 50_000) {
          const chunk = rows.slice(i, i + 50_000);
          await c.query(`INSERT INTO fm.van_readings (van_id, metric, recorded_at, value) SELECT * FROM unnest($1::uuid[], $2::text[], $3::timestamptz[], $4::numeric[])`,
            [chunk.map((r) => r.van_id), chunk.map((r) => r.metric), chunk.map((r) => r.recorded_at), chunk.map((r) => r.value)]);
        }
        log(`  ${table.padEnd(24)} ${String(rows.length).padStart(7)} rows  ${Date.now() - t0} ms`);
        continue;
      }
      await insertRows(c, table, rows);
      log(`  ${table.padEnd(24)} ${String(rows.length).padStart(7)} rows  ${Date.now() - t0} ms`);
    }
    // When this data set was built, in the same transaction as the data (so the same now()): demo-mode fraud
    // checks treat everything seeded as history, with no window in which a check sees the data without it.
    await c.query("INSERT INTO fm.settings (key, value, description) VALUES ('seeded_at', to_jsonb(now()), 'When the demo data was last built (npm run seed or Reset demo).')");
    for (const s of switches) {
      await c.query(
        `INSERT INTO fm.module_switches (module_key, enabled, changed_at, changed_by, changed_device)
         VALUES ($1, $2, $3, (SELECT id FROM fm.users WHERE id::text = $4), $5)`,
        [s.module_key, s.enabled, s.changed_at, s.changed_by, s.changed_device]);
    }
    if (switches.length) log(`  module switches carried over: ${switches.map((s) => `${String(s.module_key)} ${s.enabled ? "on" : "off"}`).join(", ")}`);
    await c.query("COMMIT"); // deferred ledger-balance checks run here
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
  // Sensor history (300k+ rows) goes in on four connections at once; it references only committed assets.
  const readings = data.tables.sensor_readings;
  const t1 = Date.now();
  const parts = 4;
  const size = Math.ceil(readings.length / parts);
  await Promise.all(Array.from({ length: parts }, async (_, i) => {
    const pc = await pool.connect();
    try {
      await insertReadings(pc, readings.slice(i * size, (i + 1) * size));
    } finally {
      pc.release();
    }
  }));
  log(`  ${"sensor_readings".padEnd(24)} ${String(readings.length).padStart(7)} rows  ${Date.now() - t1} ms (4 connections)`);
  await pool.query("ANALYZE");
  // Fleet F3a: the misuse checks have already run over the seeded history (some alerts already explained).
  if (data.tables.van_mileage_days.length) log(`  van misuse alerts: ${await raiseSeededVanAlerts(pool)}`);
  log(`seed complete in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  return data.facts;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const pool = ownerPool();
  seed(pool)
    .then((facts) => console.log("\nkey facts:", JSON.stringify(facts, null, 2)))
    .catch((err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => void pool.end());
}
