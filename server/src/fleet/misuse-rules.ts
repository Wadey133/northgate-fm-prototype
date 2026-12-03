// Fleet F3a and F3b misuse checks. Like the fraud rules, each is one INSERT ... SELECT raising an alert per finding, with
// the evidence captured when it fired; dedupe_key makes each idempotent. They go to the same review process
// (assign a reviewer, mark as explained), on the Fleet screen, and never to the engineer's line manager.
//
// Privacy: private miles come from mileage alone (van_mileage_days), never from where the van went. Fuel purchases
// are placed by the forecourt's own location (the card provider's data); outside the tracking hours they are
// compared with the engineer's home, since no van location is kept then.
import type { Rule } from "../fraud/rules.js";

export const TANK_LITRES = 80; // the largest tank in the fleet's models
export const FAR_KM = 40; // a purchase this far from anywhere the van is known to have been is flagged

const INSERT = `INSERT INTO fm.alerts (alert_type, severity, status, title, summary, evidence, job_id, invoice_id, engineer_id, asset_id, customer_id, van_id, dedupe_key, raised_at)`;

const TAX_YEAR = `(SELECT CASE WHEN d >= make_date(extract(year FROM d)::int, 4, 6) THEN make_date(extract(year FROM d)::int, 4, 6)
                              ELSE make_date(extract(year FROM d)::int - 1, 4, 6) END AS start, d AS today
                     FROM (SELECT (now() AT TIME ZONE 'Europe/London')::date AS d) x)`;

export const VAN_RULES: Rule[] = [
  {
    type: "fraud_van_private_miles",
    name: "Private miles on course to pass the yearly allowance",
    sql: `${INSERT}
WITH ty AS ${TAX_YEAR},
changed AS (SELECT DISTINCT engineer_id FROM fm.van_mileage_days WHERE created_at > $1::timestamptz AND engineer_id IS NOT NULL),
per AS (
  SELECT a.engineer_id, a.van_id, a.use_policy, a.private_miles_per_year AS allowance, u.display_name AS engineer, v.registration, ty.start, ty.today,
         sum(p.private_miles)::int AS ytd, count(*) FILTER (WHERE p.private_miles > 0)::int AS private_days,
         greatest(1, ty.today - ty.start) AS days_elapsed
    FROM fm.van_assignments a CROSS JOIN ty
    JOIN fm.engineers e ON e.id = a.engineer_id JOIN fm.users u ON u.id = e.user_id JOIN fm.vans v ON v.id = a.van_id
    JOIN changed ch ON ch.engineer_id = a.engineer_id
    JOIN fm.van_private_miles p ON p.engineer_id = a.engineer_id AND p.day >= ty.start
   WHERE a.ends_on IS NULL
   GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
), flagged AS (
  SELECT *, round(ytd::numeric * 365 / days_elapsed)::int AS projected FROM per
)
SELECT 'fraud_van_private_miles', CASE WHEN ytd > coalesce(allowance, 0) THEN 'high' ELSE 'medium' END, 'open',
       CASE WHEN use_policy = 'business_commute' THEN 'Private miles in a business-only van' ELSE 'Private miles on course to pass the allowance' END,
       CASE WHEN use_policy = 'business_commute'
            THEN format('%s has driven %s private miles in %s this tax year; their van is for business and commuting only', engineer, ytd, registration)
            ELSE format('%s: %s private miles in %s so far this tax year, on course for about %s against the %s-mile allowance', engineer, ytd, registration, projected, allowance) END,
       jsonb_build_object(
         'rule', 'Private miles are worked out from the dashboard tablet''s mileage at the start and end of the tracking hours: miles driven outside the hours, less the commute. Where the van went is never used.',
         'engineer', engineer, 'registration', registration, 'policy', use_policy, 'allowance_miles', allowance,
         'tax_year_from', start, 'private_miles_so_far', ytd, 'projected_for_the_year', projected, 'days_with_private_miles', private_days,
         'by_month', (SELECT jsonb_agg(jsonb_build_object('month', m, 'miles', s) ORDER BY m) FROM (
                        SELECT to_char(day, 'YYYY-MM') m, sum(private_miles)::int s FROM fm.van_private_miles x WHERE x.engineer_id = f.engineer_id AND x.day >= f.start GROUP BY 1) q),
         'largest_days', (SELECT jsonb_agg(jsonb_build_object('day', day, 'out_of_hours_miles', out_of_hours_miles, 'commute_miles', commute_miles, 'private_miles', private_miles) ORDER BY private_miles DESC) FROM (
                        SELECT * FROM fm.van_private_miles x WHERE x.engineer_id = f.engineer_id AND x.day >= f.start ORDER BY private_miles DESC LIMIT 5) q),
         'tax_note', 'Regular private use is likely to bring the yearly van benefit charge (and a fuel benefit charge if private fuel is paid for). To be confirmed with a tax adviser.'),
       NULL, NULL, engineer_id, NULL, NULL, van_id, 'van_private_miles:' || engineer_id || ':' || start, now()
  FROM flagged f
 WHERE (use_policy = 'private_allowed' AND projected > allowance AND ytd >= 200)
    OR (use_policy = 'business_commute' AND ytd > 50)
ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
  },
  {
    type: "fraud_van_fuel",
    name: "Fuel card purchase that doesn't fit the van",
    sql: `${INSERT}
WITH hours AS (
  SELECT coalesce((SELECT value ->> 'start' FROM fm.settings WHERE key = 'fleet_tracking_hours'), '07:00')::time AS h_start,
         coalesce((SELECT value ->> 'end' FROM fm.settings WHERE key = 'fleet_tracking_hours'), '19:00')::time AS h_end
), tx AS (
  SELECT t.*, v.registration, m.powertrain, m.make || ' ' || m.model AS model, a.engineer_id, u.display_name AS engineer, e.home_latitude, e.home_longitude,
         s.name AS station, s.latitude AS s_lat, s.longitude AS s_lng, s.three_word_label AS s_words,
         (t.transacted_at AT TIME ZONE 'Europe/London')::time BETWEEN h.h_start AND h.h_end AS in_hours,
         date_trunc('day', t.transacted_at AT TIME ZONE 'Europe/London') AT TIME ZONE 'Europe/London' AS day_from
    FROM fm.fuel_card_live t CROSS JOIN hours h
    JOIN fm.vans v ON v.id = t.van_id LEFT JOIN fm.vehicle_models m ON m.id = v.model_id
    LEFT JOIN fm.van_assignments a ON a.van_id = t.van_id AND a.starts_on <= (t.transacted_at AT TIME ZONE 'Europe/London')::date
                                   AND (a.ends_on IS NULL OR a.ends_on >= (t.transacted_at AT TIME ZONE 'Europe/London')::date)
    LEFT JOIN fm.engineers e ON e.id = a.engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
    LEFT JOIN fm.fuel_stations s ON s.provider = t.provider AND s.name = t.site_name AND s.postcode = t.site_postcode
   WHERE t.created_at > $1::timestamptz
), placed AS (
  SELECT tx.*,
         CASE WHEN tx.s_lat IS NOT NULL THEN least(
           CASE WHEN tx.home_latitude IS NOT NULL THEN fm.distance_m(tx.s_lat, tx.s_lng, tx.home_latitude, tx.home_longitude) END,
           CASE WHEN tx.in_hours THEN (SELECT min(fm.distance_m(tx.s_lat, tx.s_lng, ap.latitude, ap.longitude)) FROM fm.jobs j JOIN fm.access_points ap ON ap.site_id = j.site_id
                                        WHERE j.scheduled_engineer_id = tx.engineer_id AND j.scheduled_start >= tx.day_from AND j.scheduled_start < tx.day_from + interval '1 day') END,
           CASE WHEN tx.in_hours THEN (SELECT min(fm.distance_m(tx.s_lat, tx.s_lng, ve.latitude, ve.longitude)) FROM fm.van_events ve
                                        WHERE ve.van_id = tx.van_id AND ve.latitude IS NOT NULL AND ve.occurred_at >= tx.day_from AND ve.occurred_at < tx.day_from + interval '1 day') END) END AS nearest_m
    FROM tx
), flagged AS (
  SELECT p.*, array_remove(ARRAY[
           CASE WHEN p.powertrain = 'electric' AND p.product IN ('diesel','petrol') THEN format('%s bought for an electric van', initcap(p.product))
                WHEN p.powertrain = 'diesel' AND p.product = 'petrol' THEN 'Petrol bought for a diesel van'
                WHEN p.powertrain = 'diesel' AND p.product = 'electricity' THEN 'Electric charging paid for a diesel van' END,
           CASE WHEN p.product = 'shop' THEN 'Shop items on the fuel card' END,
           CASE WHEN p.unit = 'litre' AND p.product IN ('diesel','petrol') AND p.quantity > ${TANK_LITRES} THEN format('%s litres: more than the van''s tank holds (%s litres)', p.quantity, ${TANK_LITRES}) END,
           CASE WHEN p.nearest_m > ${FAR_KM * 1000} THEN
             CASE WHEN p.in_hours THEN format('Bought %s km from anywhere the van was known to be that day', round(p.nearest_m / 1000))
                  ELSE format('Bought out of hours, %s km from the engineer''s home', round(p.nearest_m / 1000)) END END
         ], NULL) AS reasons
    FROM placed p
)
SELECT 'fraud_van_fuel',
       CASE WHEN f.product IN ('diesel','petrol') AND (f.powertrain = 'electric' OR f.quantity > ${TANK_LITRES} OR f.product = 'petrol') THEN 'high' ELSE 'medium' END, 'open',
       'Fuel card purchase that doesn''t fit the van',
       format('%s on %s: %s at %s, %s%s. %s', f.provider_ref, f.registration,
              CASE WHEN f.product = 'shop' THEN format('%s shop item%s', f.quantity::int, CASE WHEN f.quantity = 1 THEN '' ELSE 's' END)
                   WHEN f.unit = 'kWh' THEN format('%s kWh of charging', f.quantity)
                   ELSE format('%s litres of %s', f.quantity, f.product) END,
              f.site_name, CASE f.currency WHEN 'EUR' THEN '€' ELSE '£' END, to_char(f.gross, 'FM999,990.00'), array_to_string(f.reasons, '; ')),
       jsonb_build_object(
         'rule', 'Each fuel card purchase is matched to the van: the fuel it takes, the size of its tank, and where it was. In the tracking hours the forecourt is compared with where the van was known to be that day (the engineer''s jobs and van records); outside them, with the engineer''s home only.',
         'reasons', to_jsonb(f.reasons), 'transaction', f.provider_ref, 'provider', f.provider, 'at', f.transacted_at, 'in_tracking_hours', f.in_hours,
         'registration', f.registration, 'model', f.model, 'powertrain', f.powertrain, 'engineer', f.engineer,
         'product', f.product, 'quantity', f.quantity, 'unit', f.unit, 'gross', f.gross, 'currency', f.currency,
         'forecourt', jsonb_build_object('name', f.site_name, 'postcode', f.site_postcode, 'words', f.s_words),
         'nearest_known_km', round(f.nearest_m / 1000, 1), 'entered_registration', f.entered_registration, 'entered_odometer', f.entered_odometer),
       NULL, NULL, f.engineer_id, NULL, NULL, f.van_id, 'van_fuel:' || f.id, now()
  FROM flagged f
 WHERE cardinality(f.reasons) > 0
ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
  },
  {
    type: "fraud_van_stock_gap",
    name: "Van stock or tools missing at a count (with any out-of-hours door or alarm since the last count)",
    sql: `${INSERT}
WITH counts AS (
  SELECT c.*, v.registration, u.display_name AS engineer,
         (SELECT max(p.counted_at) FROM fm.stock_counts p WHERE p.van_id = c.van_id AND p.counted_at < c.counted_at) AS previous_at
    FROM fm.stock_counts c JOIN fm.vans v ON v.id = c.van_id JOIN fm.engineers e ON e.id = c.engineer_id JOIN fm.users u ON u.id = e.user_id
   WHERE (c.parts_short > 0 OR c.tools_missing > 0) AND c.created_at > $1::timestamptz
), withdoors AS (
  SELECT c.*,
         (SELECT jsonb_agg(jsonb_build_object('seq', ve.seq, 'type', ve.event_type, 'at', ve.occurred_at, 'hash', ve.hash, 'payload', ve.payload) ORDER BY ve.occurred_at)
            FROM fm.van_events ve WHERE ve.van_id = c.van_id AND ve.event_type IN ('door_opened','alarm')
             AND ve.occurred_at > coalesce(c.previous_at, c.counted_at - interval '7 days') AND ve.occurred_at < c.counted_at) AS doors,
         (SELECT jsonb_build_object('id', cl.id, 'started_at', cl.started_at, 'duration_s', cl.duration_s, 'sha256', cl.sha256, 'keep_until', cl.keep_until)
            FROM fm.van_camera_clips cl JOIN fm.van_events ve ON ve.id = cl.trigger_event_id
           WHERE cl.van_id = c.van_id AND ve.occurred_at > coalesce(c.previous_at, c.counted_at - interval '7 days') AND ve.occurred_at < c.counted_at
           ORDER BY ve.occurred_at LIMIT 1) AS clip,
         (SELECT jsonb_agg(jsonb_build_object('code', p.catalogue_code, 'description', p.description, 'expected', l.expected, 'counted', l.counted, 'short', l.expected - l.counted, 'value', round((l.expected - l.counted) * p.unit_cost, 2)) ORDER BY l.line_no)
            FROM fm.stock_count_lines l JOIN fm.parts p ON p.id = l.part_id WHERE l.count_id = c.id AND l.counted < l.expected) AS parts,
         (SELECT jsonb_agg(jsonb_build_object('qr', t.qr_code, 'description', t.description, 'value', t.value, 'currency', t.currency) ORDER BY l.line_no)
            FROM fm.stock_count_lines l JOIN fm.tools t ON t.id = l.tool_id WHERE l.count_id = c.id AND l.counted < l.expected) AS tools
    FROM counts c
)
SELECT CASE WHEN w.doors IS NULL THEN 'fraud_van_stock_gap' ELSE 'fraud_van_theft' END,
       CASE WHEN w.doors IS NULL THEN 'medium' ELSE 'high' END, 'open',
       CASE WHEN w.doors IS NULL THEN 'Van stock missing at the weekly count' ELSE 'Possible theft from a van: out-of-hours door or alarm, then items missing' END,
       format('%s (%s): %s%s%s', w.registration, w.engineer,
              CASE WHEN w.parts_short > 0 THEN format('%s part%s short', w.parts_short, CASE WHEN w.parts_short = 1 THEN '' ELSE 's' END) ELSE '' END,
              CASE WHEN w.parts_short > 0 AND w.tools_missing > 0 THEN ', ' ELSE '' END
                || CASE WHEN w.tools_missing > 0 THEN format('%s tool%s missing', w.tools_missing, CASE WHEN w.tools_missing = 1 THEN '' ELSE 's' END) ELSE '' END,
              CASE WHEN w.doors IS NULL THEN ' at the weekly count' ELSE format(', after %s out of hours', (SELECT string_agg(DISTINCT CASE x ->> 'type' WHEN 'alarm' THEN 'the alarm' ELSE 'a load-area door opening' END, ' and ') FROM jsonb_array_elements(w.doors) x)) END),
       jsonb_build_object(
         'rule', CASE WHEN w.doors IS NULL THEN 'The weekly count found less on the van than its records show. The difference is written off and needs explaining.'
                      ELSE 'A load-area door opened or the alarm went off outside working hours, and the next count found items missing. The door or alarm event, the camera clip and the count go to a reviewer together.' END,
         'registration', w.registration, 'engineer', w.engineer, 'counted_at', w.counted_at, 'previous_count_at', w.previous_at,
         'parts', coalesce(w.parts, '[]'::jsonb), 'parts_value', w.parts_value, 'tools', coalesce(w.tools, '[]'::jsonb),
         'doors_and_alarms', w.doors, 'clip', w.clip),
       NULL, NULL, w.engineer_id, NULL, NULL, w.van_id, 'van_count:' || w.id, now()
  FROM withdoors w
ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
  },
  {
    type: "fraud_van_damage",
    name: "Damage found at the monthly inspection that was never reported",
    sql: `${INSERT}
WITH insp AS (
  SELECT i.*, v.registration, u.display_name AS engineer,
         (SELECT p.inspected_at FROM fm.van_inspections p WHERE p.van_id = i.van_id AND p.inspected_at < i.inspected_at ORDER BY p.inspected_at DESC LIMIT 1) AS prev_at,
         (SELECT p.damage FROM fm.van_inspections p WHERE p.van_id = i.van_id AND p.inspected_at < i.inspected_at ORDER BY p.inspected_at DESC LIMIT 1) AS prev_damage,
         (SELECT jsonb_build_object('id', h.id, 'at', h.handed_over_at, 'damage', h.damage, 'to', hu.display_name) FROM fm.van_handovers h
            JOIN fm.engineers he ON he.id = h.to_engineer_id JOIN fm.users hu ON hu.id = he.user_id
           WHERE h.van_id = i.van_id AND h.handed_over_at <= i.inspected_at ORDER BY h.handed_over_at DESC LIMIT 1) AS handover,
         (SELECT ph.id FROM fm.van_photos ph WHERE ph.inspection_id = i.id AND ph.view = 'scanner') AS scanner_photo
    FROM fm.van_inspections i JOIN fm.vans v ON v.id = i.van_id
    LEFT JOIN fm.engineers e ON e.id = i.engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
   WHERE jsonb_array_length(i.damage) > 0 AND i.created_at > $1::timestamptz
), found AS (
  SELECT x.id, d AS item,
         (x.prev_damage IS NOT NULL AND x.prev_damage @> jsonb_build_array(jsonb_build_object('panel', d ->> 'panel')))
           OR coalesce((x.handover -> 'damage') @> jsonb_build_array(jsonb_build_object('panel', d ->> 'panel')), false)
           OR EXISTS (SELECT 1 FROM fm.van_events r WHERE r.van_id = x.van_id AND r.event_type = 'defect_reported'
                        AND r.occurred_at <= x.inspected_at AND r.occurred_at > coalesce(x.prev_at, x.inspected_at - interval '45 days')
                        AND r.payload ->> 'category' IN ('bodywork', 'mirrors', 'windscreen')
                        AND (r.payload ->> 'description' ILIKE '%' || replace(d ->> 'panel', '_', ' ') || '%'
                             OR (r.payload ->> 'category' = 'windscreen' AND d ->> 'panel' = 'front')
                             OR (r.payload ->> 'category' = 'mirrors' AND r.payload ->> 'description' ILIKE '%' || (d ->> 'panel') || '%')))
           -- Confirmed at a photo check or handover since the last inspection (Prompt 21a): reported, so known.
           OR EXISTS (SELECT 1 FROM fm.damage_findings f WHERE f.van_id = x.van_id AND f.panel = d ->> 'panel' AND f.decision <> 'rejected'
                        AND f.created_at <= x.inspected_at AND f.created_at > coalesce(x.prev_at, x.inspected_at - interval '45 days')) AS known
    FROM insp x CROSS JOIN LATERAL jsonb_array_elements(x.damage) d
), unreported AS (
  SELECT id, jsonb_agg(item) AS items FROM found WHERE NOT known GROUP BY id
)
SELECT 'fraud_van_damage', 'medium', 'open', 'Damage found at inspection that was never reported',
       format('%s (%s): %s found at the %s inspection, with no defect report and not noted at handover', x.registration, coalesce(x.engineer, 'no driver'),
              (SELECT string_agg(format('%s on the %s', d ->> 'kind', replace(d ->> 'panel', '_', ' ')), ', ') FROM jsonb_array_elements(u.items) d),
              to_char(x.inspected_at AT TIME ZONE 'Europe/London', 'FMDD Mon')),
       jsonb_build_object(
         'rule', 'The drive-through scanner found damage that was not there at the last inspection, was not ticked at the last handover, and was not reported as a defect in between. Damage should be reported on the walk-round check when it happens.',
         'registration', x.registration, 'engineer', x.engineer, 'inspected_at', x.inspected_at, 'previous_inspection_at', x.prev_at,
         'damage', u.items, 'last_handover', x.handover, 'scanner_photo', x.scanner_photo,
         'defects_reported', (SELECT jsonb_agg(jsonb_build_object('at', r.occurred_at, 'category', r.payload ->> 'category', 'description', r.payload ->> 'description') ORDER BY r.occurred_at)
                                FROM fm.van_events r WHERE r.van_id = x.van_id AND r.event_type = 'defect_reported' AND r.occurred_at <= x.inspected_at
                                 AND r.occurred_at > coalesce(x.prev_at, x.inspected_at - interval '45 days'))),
       NULL, NULL, x.engineer_id, NULL, NULL, x.van_id, 'van_damage:' || x.id, now()
  FROM insp x JOIN unreported u ON u.id = x.id
ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
  },
  {
    type: "fraud_van_overload",
    name: "Van over its legal maximum weight at the weighbridge",
    sql: `${INSERT}
SELECT 'fraud_van_overload', 'high', 'open', 'Van over its legal maximum weight',
       format('%s (%s): %s kg at the weighbridge on %s, %s kg over its %s kg maximum', v.registration, coalesce(u.display_name, 'no driver'), to_char(i.weight_kg, 'FM99,990'),
              to_char(i.inspected_at AT TIME ZONE 'Europe/London', 'FMDD Mon'), to_char(i.weight_kg - i.gross_weight_kg, 'FM99,990'), to_char(i.gross_weight_kg, 'FM99,990')),
       jsonb_build_object(
         'rule', 'A van heavier than its gross vehicle weight is illegal to drive and wears brakes, tyres and suspension. Check what is being carried and whether some of it can stay at the depot.',
         'registration', v.registration, 'engineer', u.display_name, 'inspected_at', i.inspected_at, 'weight_kg', i.weight_kg, 'gross_weight_kg', i.gross_weight_kg,
         'over_kg', i.weight_kg - i.gross_weight_kg, 'over_pct', round(100.0 * (i.weight_kg - i.gross_weight_kg) / i.gross_weight_kg, 1), 'lane', s.name),
       NULL, NULL, i.engineer_id, NULL, NULL, i.van_id, 'van_overload:' || i.id, now()
  FROM fm.van_inspections i JOIN fm.vans v ON v.id = i.van_id JOIN fm.fleet_suppliers s ON s.id = i.lane_id
  LEFT JOIN fm.engineers e ON e.id = i.engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
 WHERE i.weight_kg > i.gross_weight_kg AND i.created_at > $1::timestamptz
ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
  },
];
