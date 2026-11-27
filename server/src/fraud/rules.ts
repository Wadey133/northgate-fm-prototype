// Fraud rules. Each is one INSERT ... SELECT that raises an alert per finding, with the evidence captured at the
// time it fired. dedupe_key makes every rule idempotent: re-running it never raises the same alert twice.
import type pg from "pg";
import { VAN_RULES } from "../fleet/misuse-rules.js";

export interface Rule {
  type: string;
  name: string;
  sql: string;
}

const ALERT_INSERT = `INSERT INTO fm.alerts (alert_type, severity, status, title, summary, evidence, job_id, invoice_id, engineer_id, asset_id, customer_id, dedupe_key, raised_at)`;

export const FRAUD_RULES: Rule[] = [
  {
    type: "fraud_time_claim",
    name: "Time claimed with no arrival within 200 m of the site",
    sql: `${ALERT_INSERT}
WITH claimed AS (
  SELECT j.id AS job_id, j.reference, j.site_id, s.name AS site_name, s.customer_id, j.asset_id, j.scheduled_engineer_id AS engineer_id,
         u.display_name AS engineer_name, t.work_start_at, t.work_end_at, t.work_hours
    FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.job_time_on_site t ON t.job_id = j.id
    LEFT JOIN fm.engineers e ON e.id = j.scheduled_engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
   WHERE t.work_end_at IS NOT NULL
     AND EXISTS (SELECT 1 FROM fm.job_events z WHERE z.job_id = j.id AND z.recorded_at > $1::timestamptz)
), arrivals AS (
  SELECT e.job_id, e.seq, e.occurred_at, e.latitude, e.longitude, e.location_accuracy_m, e.hash, e.device_id,
         e.payload ->> 'location_method' AS method,
         (SELECT min(fm.distance_m(ap.latitude, ap.longitude, e.latitude, e.longitude)) FROM fm.access_points ap WHERE ap.site_id = c.site_id) AS nearest_m
    FROM fm.job_events e JOIN claimed c ON c.job_id = e.job_id
   WHERE e.event_type = 'arrived' AND e.latitude IS NOT NULL
)
SELECT 'fraud_time_claim', 'high', 'open', 'Time claimed without an arrival on site',
       format('%s h of work claimed on %s at %s by %s; %s', c.work_hours, c.reference, c.site_name, c.engineer_name,
              CASE WHEN a.nearest_m IS NULL THEN 'no arrival was recorded'
                   ELSE format('the arrival was recorded %s from the site', CASE WHEN a.nearest_m >= 1000 THEN round(a.nearest_m / 1000, 1) || ' km' ELSE round(a.nearest_m) || ' m' END) END),
       jsonb_build_object(
         'rule', 'Work time was claimed, but no arrival event was recorded within 200 m of any of the site''s access points.',
         'threshold_m', 200, 'job_reference', c.reference, 'site', c.site_name, 'engineer', c.engineer_name,
         'work', jsonb_build_object('start', c.work_start_at, 'end', c.work_end_at, 'hours', c.work_hours),
         'access_points', (SELECT jsonb_agg(jsonb_build_object('label', ap.label, 'lat', ap.latitude, 'lng', ap.longitude, 'words', ap.three_word_label)) FROM fm.access_points ap WHERE ap.site_id = c.site_id),
         'arrivals', (SELECT jsonb_agg(jsonb_build_object('seq', x.seq, 'at', x.occurred_at, 'lat', x.latitude, 'lng', x.longitude, 'accuracy_m', x.location_accuracy_m, 'method', x.method, 'distance_m', round(x.nearest_m), 'device', x.device_id, 'hash', x.hash) ORDER BY x.seq) FROM arrivals x WHERE x.job_id = c.job_id),
         'events', (SELECT jsonb_agg(jsonb_build_object('seq', ev.seq, 'type', ev.event_type, 'at', ev.occurred_at, 'lat', ev.latitude, 'lng', ev.longitude, 'hash', ev.hash) ORDER BY ev.seq) FROM fm.job_events ev WHERE ev.job_id = c.job_id),
         'invoiced', (SELECT jsonb_agg(jsonb_build_object('invoice_number', i.invoice_number, 'status', i.status, 'line', l.description, 'amount', l.line_total)) FROM fm.invoice_lines l JOIN fm.invoices i ON i.id = l.invoice_id WHERE l.job_id = c.job_id AND l.line_type IN ('labour','callout'))),
       c.job_id, (SELECT l.invoice_id FROM fm.invoice_lines l WHERE l.job_id = c.job_id LIMIT 1), c.engineer_id, c.asset_id, c.customer_id,
       'time_claim:' || c.job_id, now()
  FROM claimed c
  LEFT JOIN LATERAL (SELECT min(nearest_m) AS nearest_m FROM arrivals x WHERE x.job_id = c.job_id) a ON true
 WHERE a.nearest_m IS NULL OR a.nearest_m > 200
ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
  },
  {
    type: "fraud_approval_limit",
    name: "Invoice within 5% below its company's single-approver limit",
    sql: `${ALERT_INSERT}
SELECT 'fraud_approval_limit', 'medium', 'open', 'Invoice just under the approval limit',
       format('%s for %s approved by %s at %s%s, %s%s under the %s%s single-approver limit', i.invoice_number, c.organisation_name, u.display_name,
              sym, to_char(i.net_total, 'FM999,990.00'), sym, to_char(lim - i.net_total, 'FM999,990.00'), sym, to_char(lim, 'FM999,990')),
       jsonb_build_object(
         'rule', 'Net total within 5% below the company''s single-approver limit, approved by one person. Invoices are sometimes sized to avoid a second approval.',
         'invoice_number', i.invoice_number, 'customer', c.organisation_name, 'net_total', i.net_total, 'currency', i.currency, 'limit', lim,
         'gap', lim - i.net_total, 'band_from', round(lim * 0.95, 2),
         'approved_by', u.display_name, 'approved_at', i.approved_at,
         'lines', (SELECT jsonb_agg(jsonb_build_object('line', l.description, 'type', l.line_type, 'quantity', l.quantity, 'unit_price', l.unit_price, 'total', l.line_total,
                     'recorded_unit_cost', m.unit_cost, 'catalogue_unit_cost', p.unit_cost,
                     'over_catalogue_pct', CASE WHEN i.currency = 'GBP' AND p.unit_cost > 0 AND m.unit_cost IS NOT NULL THEN round(100 * (m.unit_cost - p.unit_cost) / p.unit_cost, 1) END) ORDER BY l.line_no)
                     FROM fm.invoice_lines l LEFT JOIN fm.stock_movements m ON m.id = l.stock_movement_id LEFT JOIN fm.parts p ON p.id = m.part_id WHERE l.invoice_id = i.id),
         'job_references', (SELECT jsonb_agg(DISTINCT j.reference) FROM fm.invoice_lines l JOIN fm.jobs j ON j.id = l.job_id WHERE l.invoice_id = i.id)),
       (SELECT l.job_id FROM fm.invoice_lines l WHERE l.invoice_id = i.id ORDER BY l.line_no LIMIT 1), i.id, NULL, NULL, i.customer_id,
       'approval_limit:' || i.id, now()
  FROM fm.invoices i JOIN fm.customers c ON c.id = i.customer_id JOIN fm.users u ON u.id = i.approved_by
  CROSS JOIN LATERAL (SELECT fm.approval_limit_for(i.entity_id) AS lim, CASE i.currency WHEN 'EUR' THEN '€' ELSE '£' END AS sym) x
 WHERE i.status IN ('approved','sent') AND i.second_approved_by IS NULL
   AND i.net_total >= lim * 0.95 AND i.net_total <= lim
   AND i.updated_at > $1::timestamptz
ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
  },
  {
    type: "fraud_self_approval",
    name: "Same person scheduled and approved the work",
    sql: `${ALERT_INSERT}
SELECT DISTINCT ON (i.id, u.id) 'fraud_self_approval', 'high', 'open', 'Same person scheduled and approved the work',
       format('%s scheduled %s and also approved invoice %s', u.display_name, j.reference, i.invoice_number),
       jsonb_build_object(
         'rule', 'Segregation of duties: whoever schedules work must not approve the invoice for it. The database normally blocks this, so a finding means the control was bypassed or data was imported.',
         'invoice_number', i.invoice_number, 'job_reference', j.reference, 'person', u.display_name,
         'scheduled_at', j.created_at, 'approved_at', CASE WHEN u.id = i.approved_by THEN i.approved_at ELSE i.second_approved_at END,
         'as', CASE WHEN u.id = i.approved_by THEN 'first approver' ELSE 'second approver' END, 'net_total', i.net_total),
       j.id, i.id, NULL, j.asset_id, i.customer_id,
       'self_approval:' || i.id || ':' || u.id, now()
  FROM fm.invoices i JOIN fm.invoice_lines l ON l.invoice_id = i.id JOIN fm.jobs j ON j.id = l.job_id
  JOIN fm.users u ON u.id = j.scheduled_by AND u.id IN (i.approved_by, i.second_approved_by)
 WHERE i.updated_at > $1::timestamptz
 ORDER BY i.id, u.id
ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
  },
  {
    type: "fraud_orphan_parts",
    name: "Parts used with no matching job",
    sql: `${ALERT_INSERT}
WITH used AS (
  SELECT m.id, m.seq, m.job_id, m.quantity, m.unit_cost, m.occurred_at, m.hash, m.from_van_id, p.catalogue_code, p.description,
         j.reference, j.site_id, s.customer_id, j.asset_id, j.scheduled_engineer_id, e_van.id AS van_engineer_id, uv.display_name AS van_engineer,
         t.arrived_at, t.departed_at,
         EXISTS (SELECT 1 FROM fm.job_events pe WHERE pe.job_id = m.job_id AND pe.event_type = 'part_used' AND pe.payload ->> 'stock_movement_id' = m.id::text) AS has_event
    FROM fm.stock_movements m JOIN fm.parts p ON p.id = m.part_id JOIN fm.jobs j ON j.id = m.job_id JOIN fm.sites s ON s.id = j.site_id
    LEFT JOIN fm.engineers e_van ON e_van.van_id = m.from_van_id LEFT JOIN fm.users uv ON uv.id = e_van.user_id
    LEFT JOIN fm.job_time_on_site t ON t.job_id = j.id
   WHERE m.from_type = 'van' AND m.to_type = 'site' AND m.recorded_at > $1::timestamptz
), flagged AS (
  SELECT *, CASE
           WHEN NOT has_event THEN 'no part-used event on the job references this stock movement'
           WHEN van_engineer_id IS DISTINCT FROM scheduled_engineer_id THEN 'the part came from a different engineer''s van'
           WHEN arrived_at IS NULL OR occurred_at < arrived_at - interval '5 minutes' OR occurred_at > coalesce(departed_at, now()) + interval '5 minutes' THEN 'the part was used outside the time the engineer was on site'
         END AS why
    FROM used
)
SELECT 'fraud_orphan_parts', 'medium', 'open', 'Parts used with no matching job',
       format('%s x %s booked to %s: %s', f.quantity, f.description, f.reference, f.why),
       jsonb_build_object('rule', 'Every part used on site must match a job the engineer attended, recorded by a part-used event while on site.',
         'reason', f.why, 'job_reference', f.reference, 'catalogue_code', f.catalogue_code, 'description', f.description,
         'quantity', f.quantity, 'value_at_cost', round(f.quantity * f.unit_cost, 2), 'movement_seq', f.seq, 'movement_hash', f.hash,
         'van_engineer', f.van_engineer, 'used_at', f.occurred_at, 'on_site', jsonb_build_object('arrived', f.arrived_at, 'departed', f.departed_at)),
       f.job_id, NULL, f.van_engineer_id, f.asset_id, f.customer_id, 'orphan_parts:' || f.id, now()
  FROM flagged f WHERE f.why IS NOT NULL
ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
  },
];

/** The fraud checks plus the fleet misuse checks (F3a). */
export const RULES: Rule[] = [...FRAUD_RULES, ...VAN_RULES];

/**
 * Runs every rule once, in one transaction. Returns how many new alerts each rule raised.
 * since: only look at activity recorded after this time (null = the whole history).
 */
export async function runRules(pool: pg.Pool, since: Date | null = null, rules: Rule[] = RULES): Promise<Record<string, number>> {
  const c = await pool.connect();
  const out: Record<string, number> = {};
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.device_id', 'fraud-detector', true)");
    // Short queries: JIT compiling them costs more (over a second) than running them.
    await c.query("SET LOCAL jit = off");
    // "Only new activity": after the watermark, and after the data set was last built (npm run seed or Reset demo).
    // Worked out in Postgres as text, keeping microseconds (a JavaScript Date would round them away).
    const cutoff = since === null ? "-infinity"
      : (await c.query("SELECT greatest($1::timestamptz, coalesce((SELECT (value #>> '{}')::timestamptz FROM fm.settings WHERE key = 'seeded_at'), '-infinity'))::text AS t", [since])).rows[0].t as string;
    for (const rule of rules) out[rule.type] = (await c.query(rule.sql, [cutoff])).rowCount ?? 0;
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}
