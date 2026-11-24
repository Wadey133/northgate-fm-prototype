import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { ownerPool } from "./db.js";

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../db/migrations");

/** Applies numbered SQL files in db/migrations that have not been applied yet, each in its own transaction. */
export async function migrate(pool: pg.Pool, log: (msg: string) => void = console.log): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("CREATE SCHEMA IF NOT EXISTS fm");
    await client.query(`CREATE TABLE IF NOT EXISTS fm.schema_migrations (
      version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const applied = new Map<string, string>(
      (await client.query<{ version: string; checksum: string }>("SELECT version, checksum FROM fm.schema_migrations")).rows
        .map((r) => [r.version, r.checksum]),
    );
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{3}_.+\.sql$/.test(f)).sort();
    for (const file of files) {
      // Normalise line endings so the checksum is the same on Windows (CRLF) and Linux (LF) checkouts.
      const sql = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8").replace(/\r\n/g, "\n");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const done = applied.get(file);
      if (done) {
        if (done !== checksum) throw new Error(`Migration ${file} was changed after being applied. Add a new migration instead.`);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO fm.schema_migrations (version, checksum) VALUES ($1, $2)", [file, checksum]);
        await client.query("COMMIT");
        log(`applied ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
    // Give the restricted app role its login (password from .env, never from a migration file).
    const logins: [string, string | undefined][] = [["northgate_app", process.env.APP_DB_PASSWORD], ["northgate_board", process.env.BOARD_DB_PASSWORD]];
    for (const [role, password] of logins) {
      if (password) await client.query(`ALTER ROLE ${role} WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`);
    }
  } finally {
    client.release();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const pool = ownerPool();
  migrate(pool)
    .then(() => console.log("migrations up to date"))
    .catch((err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => void pool.end());
}
