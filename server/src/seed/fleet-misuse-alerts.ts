// After the seed is loaded: run the fleet misuse checks (F3a) over the seeded history, so the Fleet screen starts with
// the alerts they would have raised, each dated when its evidence arrived. A few were already reviewed and explained
// by the fleet manager, through the same steps the screen uses (alert_actions is append-only).
import type pg from "pg";
import { runRules } from "../fraud/rules.js";
import { VAN_RULES } from "../fleet/misuse-rules.js";

const EXPLAINED: { where: string; note: string }[] = [
  { where: "alert_type = 'fraud_van_theft'", note: "Break-in reported to the police (crime reference 13/40271/26) and the insurer. Rear door lock replaced; stock and press tool replaced the next day." },
  { where: "alert_type = 'fraud_van_fuel' AND evidence ->> 'in_tracking_hours' = 'true' AND evidence -> 'reasons' ->> 0 LIKE 'Bought%'", note: "Checked with the scheduler: covering jobs at another depot that week. Fuel bought near the job; nothing wrong." },
  { where: "alert_type = 'fraud_van_fuel' AND evidence ->> 'product' = 'shop'", note: "Screen wash and a bulb for the van: allowed. Reminded the engineer to keep the receipt." },
];

export async function raiseSeededVanAlerts(pool: pg.Pool): Promise<string> {
  const raised = await runRules(pool, null, VAN_RULES);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    // Dated when the evidence arrived: the fuel statement's approval, the van check, or the nightly mileage run.
    await c.query(`UPDATE fm.alerts a SET raised_at = t.created_at + interval '4 minutes' FROM fm.fuel_card_transactions t WHERE a.dedupe_key = 'van_fuel:' || t.id`);
    await c.query(`UPDATE fm.alerts a SET raised_at = s.created_at + interval '2 minutes' FROM fm.stock_counts s WHERE a.dedupe_key = 'van_count:' || s.id`);
    await c.query(`UPDATE fm.alerts a SET raised_at = i.created_at + interval '6 minutes' FROM fm.van_inspections i WHERE a.dedupe_key IN ('van_damage:' || i.id, 'van_overload:' || i.id)`);
    await c.query(`UPDATE fm.alerts SET raised_at = date_trunc('day', now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'Europe/London' + interval '6 hours 5 minutes'
                    WHERE alert_type = 'fraud_van_private_miles'`);
    const fm = (await c.query("SELECT id FROM fm.users WHERE role = 'fleet_manager' ORDER BY created_at LIMIT 1")).rows[0]?.id as string | undefined;
    let explained = 0;
    if (fm) {
      for (const e of EXPLAINED) {
        const a = (await c.query(`SELECT id, raised_at FROM fm.alerts WHERE ${e.where} AND status = 'open' ORDER BY raised_at LIMIT 1`)).rows[0];
        if (!a) continue;
        const at = new Date(Math.min((a.raised_at as Date).getTime() + 2 * 86_400_000, Date.now() - 3_600_000));
        await c.query(`UPDATE fm.alerts SET status = 'resolved', resolution = 'explained', resolution_note = $2, resolved_at = $3, resolved_by = $4 WHERE id = $1`, [a.id, e.note, at, fm]);
        await c.query(`INSERT INTO fm.alert_actions (alert_id, action, note, user_id, device_id, created_at) VALUES ($1, 'explained', $2, $3, 'laptop-bc-01', $4)`, [a.id, e.note, fm, at]);
        explained++;
      }
    }
    await c.query("COMMIT");
    return `${Object.entries(raised).map(([k, n]) => `${k.replace("fraud_van_", "")} ${n}`).join(", ")}; ${explained} already explained`;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}
