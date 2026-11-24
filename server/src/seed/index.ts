// Repeatable seed: drops the fm schema, re-runs every migration, then loads the synthetic dataset.
// Dropping the schema is the only way to "reset" append-only tables, so this refuses to run in production.
import { pathToFileURL } from "node:url";
import pg from "pg";
import { ownerPool } from "../db.js";
import { migrate } from "../migrate.js";
import { generate, TABLE_ORDER, type Row } from "./generate.js";
import { dayFromIso, todayInLondon } from "./util.js";

const MAX_PARAMS = 30_000;

async function insertRows(client: pg.PoolClient, table: string, rows: Row[]): Promise<void> {
  const first = rows[0];
  if (!first) return;
  const cols = Object.keys(first);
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
  try {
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
      await insertRows(c, table, rows);
      log(`  ${table.padEnd(24)} ${String(rows.length).padStart(7)} rows  ${Date.now() - t0} ms`);
    }
    await c.query("COMMIT"); // deferred ledger-balance checks run here
  } catch (err) {
    await c.query("ROLLBACK");
    throw err;
  } finally {
    c.release();
  }
  await pool.query("ANALYZE");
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
