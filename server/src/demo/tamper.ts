// ┌──────────────────────────────────────────────────────────────────────────────────────────────────────┐
// │ DEMO ONLY: SIMULATED DIRECT DATABASE TAMPER                                                          │
// │                                                                                                      │
// │ This is the ONLY code in the platform permitted to bypass the append-only trigger. It exists so the  │
// │ auditor's "Verify integrity" can be shown catching a change made directly in the database, then the  │
// │ row restored. It is registered only when DEMO_MODE=true, uses the database owner role (the only role │
// │ able to suspend a trigger), keeps the original row in an owner-only backup table, and touches one    │
// │ ledger amount. Nothing else in the code base may UPDATE or DELETE a history table.                   │
// └──────────────────────────────────────────────────────────────────────────────────────────────────────┘
import type { FastifyInstance } from "fastify";
import type pg from "pg";

export const demoModeEnabled = () => process.env.DEMO_MODE === "true";

const TAMPER_AMOUNT = 1000;

async function withTriggerSuspended<T>(owner: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await owner.connect();
  try {
    await c.query("BEGIN");
    // Transactional DDL: the trigger is off only inside this transaction, and the table is locked meanwhile.
    await c.query("ALTER TABLE fm.ledger_entries DISABLE TRIGGER append_only");
    const out = await fn(c);
    await c.query("ALTER TABLE fm.ledger_entries ENABLE TRIGGER append_only");
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

async function status(owner: pg.Pool) {
  const r = await owner.query(
    `SELECT b.seq, b.tampered_at, (b.original ->> 'credit')::numeric AS original_credit, l.credit AS current_credit, l.account AS account_code, i.invoice_number
       FROM fm.demo_tamper_backups b JOIN fm.ledger_lines l ON l.seq = b.seq LEFT JOIN fm.invoices i ON i.id = l.invoice_id
      WHERE b.restored_at IS NULL ORDER BY b.tampered_at`);
  return {
    enabled: true,
    active: r.rows.map((x) => ({ seq: Number(x.seq), account: x.account_code, invoiceNumber: x.invoice_number, before: Number(x.original_credit), after: Number(x.current_credit), at: x.tampered_at })),
  };
}

export function demoRoutes(app: FastifyInstance, owner: pg.Pool) {
  app.get("/api/demo/status", async () => status(owner));

  app.post("/api/demo/tamper", async (_req, reply) => {
    const current = await status(owner);
    if (current.active.length) return reply.code(409).send({ error: "A tamper is already active. Restore it first.", ...current });
    const out = await withTriggerSuspended(owner, async (c) => {
      // The most recent sales posting on an invoice: easy to find in the ledger and in the invoice's evidence.
      const target = (await c.query(
        `SELECT l.seq, l.credit, to_jsonb(l) AS original FROM fm.ledger_entries l
          WHERE l.seg2 IN ('5110','5120') AND l.credit > 0 AND l.invoice_id IS NOT NULL ORDER BY l.seq DESC LIMIT 1`)).rows[0];
      if (!target) throw new Error("No ledger row to tamper with");
      await c.query("INSERT INTO fm.demo_tamper_backups (table_name, seq, original) VALUES ('ledger_entries', $1, $2)", [target.seq, target.original]);
      await c.query("UPDATE fm.ledger_entries SET credit = credit + $2 WHERE seq = $1", [target.seq, TAMPER_AMOUNT]);
      return target.seq;
    });
    app.log.warn(`DEMO: ledger row #${out} altered directly in the database (append-only trigger suspended for one transaction)`);
    return status(owner);
  });

  app.post("/api/demo/restore", async () => {
    const restored = await withTriggerSuspended(owner, async (c) => {
      const backups = (await c.query("SELECT id, seq, original FROM fm.demo_tamper_backups WHERE restored_at IS NULL")).rows;
      for (const b of backups) {
        await c.query("UPDATE fm.ledger_entries SET debit = $2, credit = $3 WHERE seq = $1", [b.seq, b.original.debit, b.original.credit]);
        await c.query("UPDATE fm.demo_tamper_backups SET restored_at = now() WHERE id = $1", [b.id]);
      }
      return backups.map((b) => Number(b.seq));
    });
    app.log.warn(`DEMO: restored ledger row(s) ${restored.join(", ") || "none"} to their original values`);
    return { ...(await status(owner)), restored };
  });
}
