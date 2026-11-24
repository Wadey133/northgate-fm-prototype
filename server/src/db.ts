import "dotenv/config";
import pg from "pg";

// numeric -> string by default in node-postgres; keep it (money must not become a float).
// bigint (int8) -> number is safe for our row counts and sequence numbers.
pg.types.setTypeParser(20, (v) => Number(v));

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. Copy .env.example to .env.`);
  return value;
}

function makePool(connectionString: string, max: number, readOnly = false): pg.Pool {
  return new pg.Pool({
    connectionString,
    max,
    options: `-c search_path=fm -c timezone=Europe/London${readOnly ? " -c default_transaction_read_only=on" : ""}`,
    ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined,
  });
}

/** Restricted role used by the running app: no UPDATE/DELETE on history tables. */
export function appPool(): pg.Pool {
  return makePool(requireEnv("DATABASE_URL"), 10);
}

/** App role with every transaction forced read-only (data browser, reporting). */
export function readOnlyPool(): pg.Pool {
  return makePool(requireEnv("DATABASE_URL"), 5, true);
}

/**
 * The model's SQL runs here: the northgate_board role (SELECT on board.* only), search_path limited to the board
 * schema, read-only transactions and a statement timeout as a backstop.
 */
export function boardPool(): pg.Pool {
  return new pg.Pool({
    connectionString: requireEnv("BOARD_DATABASE_URL"),
    max: 3,
    options: "-c search_path=board -c timezone=Europe/London -c default_transaction_read_only=on -c statement_timeout=3000",
    ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: false } : undefined,
  });
}

/** Owner role used only by migrations and the seed. */
export function ownerPool(): pg.Pool {
  return makePool(requireEnv("DATABASE_OWNER_URL"), 4);
}
