// The install package's setup step (docker-compose.demo.yml). An empty database gets the migrations and the demo data;
// one that already has data keeps it and gets only new migrations. If those cannot be applied (a newer package whose
// migrations changed), the demo data is rebuilt for today, as Reset demo would.
import { ownerPool } from "../db.js";
import { migrate } from "../migrate.js";
import { seed } from "../seed/index.js";

const pool = ownerPool();
try {
  const hasUsers = (await pool.query("SELECT to_regclass('fm.users') IS NOT NULL AS t")).rows[0].t as boolean;
  const seeded = hasUsers && (await pool.query("SELECT EXISTS (SELECT 1 FROM fm.users) AS e")).rows[0].e as boolean;
  if (!seeded) {
    console.log("First start: loading the demo data (about two minutes)...");
    await seed(pool);
  } else {
    try {
      await migrate(pool);
      console.log("The demo data is already loaded; it is kept.");
    } catch (err) {
      console.log(`This version cannot update the existing data (${(err as Error).message}). Loading the demo data afresh...`);
      await seed(pool);
    }
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
