import "dotenv/config";
import pg from "pg";
import { seed } from "../server/src/seed/index.js";

export const TODAY_FIXED = "2026-11-24";

export function withDb(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

export function makePool(url: string, readOnly = false): pg.Pool {
  return new pg.Pool({ connectionString: url, max: 4, options: `-c search_path=fm -c timezone=Europe/London${readOnly ? " -c default_transaction_read_only=on" : ""}` });
}

/** Creates (if needed) and reseeds a throwaway database, returning owner, app and read-only pools. */
export async function freshDatabase(name: string, today?: string) {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  const appUrl = process.env.DATABASE_URL;
  if (!ownerUrl || !appUrl) throw new Error("Set DATABASE_OWNER_URL and DATABASE_URL in .env (see .env.example)");
  const admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
  if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const owner = makePool(withDb(ownerUrl, name));
  const app = makePool(withDb(appUrl, name));
  const read = makePool(withDb(appUrl, name), true);
  const boardUrl = process.env.BOARD_DATABASE_URL;
  if (!boardUrl) throw new Error("Set BOARD_DATABASE_URL in .env (see .env.example)");
  const board = new pg.Pool({ connectionString: withDb(boardUrl, name), max: 3, options: "-c search_path=board -c timezone=Europe/London -c default_transaction_read_only=on -c statement_timeout=3000" });
  const facts = await seed(owner, { today, log: () => undefined });
  return { owner, app, read, board, facts, close: () => Promise.all([owner.end(), app.end(), read.end(), board.end()]) };
}
