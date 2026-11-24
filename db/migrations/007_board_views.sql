-- 007_board_views: the approved, read-only reporting surface for plain-English board questions.
--  * Schema "board": views over the system of record, with comments that double as the data dictionary
--    given to the model. The model's SQL may reference these views only.
--  * Role northgate_board: SELECT on board.* and nothing else (no fm schema, no writes). Login and password
--    are set by the migration runner from BOARD_DB_PASSWORD.
--  * fm.board_questions: append-only log of every question, its SQL, the answer and the model used.
SET search_path = fm, public;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'northgate_board') THEN
    CREATE ROLE northgate_board NOLOGIN;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS board;
REVOKE ALL ON SCHEMA board FROM PUBLIC;

-- ------------------------------------------------------------------ reference
CREATE VIEW board.customers AS
SELECT c.id AS customer_id, c.organisation_name AS customer_name, c.sector, c.company_number,
       u.display_name AS client_manager
  FROM fm.customers c JOIN fm.users u ON u.id = c.client_manager_id;
COMMENT ON VIEW board.customers IS 'Customers (client organisations) with their sector and client manager.';

CREATE VIEW board.sites AS
SELECT s.id AS site_id, s.name AS site_name, s.site_type, s.customer_id, c.organisation_name AS customer_name,
       l.town, l.county, l.postcode
  FROM fm.sites s JOIN fm.customers c ON c.id = s.customer_id JOIN fm.site_address_lookup l ON l.uprn = s.uprn;
COMMENT ON VIEW board.sites IS 'Sites (buildings) maintained for customers, with town and county.';

CREATE VIEW board.engineers AS
SELECT e.id AS engineer_id, u.display_name AS engineer_name, array_to_string(e.skills, ', ') AS skills,
       e.home_area, v.registration AS van_registration
  FROM fm.engineers e JOIN fm.users u ON u.id = e.user_id LEFT JOIN fm.vans v ON v.id = e.van_id;
COMMENT ON VIEW board.engineers IS 'Field engineers with their skills and base area.';

-- ------------------------------------------------------------------ jobs
CREATE VIEW board.jobs AS
SELECT j.id AS job_id, j.reference AS job_reference, j.job_type, j.priority, j.status, j.title,
       s.id AS site_id, s.name AS site_name, c.id AS customer_id, c.organisation_name AS customer_name,
       a.id AS asset_id, a.tag AS asset_tag, a.asset_type,
       e.id AS engineer_id, u.display_name AS engineer_name,
       j.reported_at, j.scheduled_start, t.arrived_at, t.work_start_at, t.work_end_at, t.departed_at AS completed_at,
       t.work_hours,
       round(extract(epoch FROM t.departed_at - t.arrived_at) / 3600.0, 2) AS on_site_hours,
       coalesce((SELECT sum(m.quantity * m.unit_cost) FROM fm.stock_movements m WHERE m.job_id = j.id AND m.to_type = 'site'), 0)::numeric(12,2) AS parts_cost,
       coalesce((SELECT sum(l.line_total) FROM fm.invoice_lines l WHERE l.job_id = j.id), 0)::numeric(12,2) AS invoiced_net
  FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.customers c ON c.id = s.customer_id
  JOIN fm.assets a ON a.id = j.asset_id
  LEFT JOIN fm.engineers e ON e.id = j.scheduled_engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
  LEFT JOIN fm.job_time_on_site t ON t.job_id = j.id;
COMMENT ON VIEW board.jobs IS 'Every job (reactive repair or planned maintenance). Times come from recorded job events. completed_at is when the engineer left site; NULL if not finished.';
COMMENT ON COLUMN board.jobs.status IS 'scheduled, travelling, on_site, in_progress, completed or cancelled';
COMMENT ON COLUMN board.jobs.work_hours IS 'Hours between work start and work end events';
COMMENT ON COLUMN board.jobs.parts_cost IS 'Cost price of parts used on the job (GBP)';
COMMENT ON COLUMN board.jobs.invoiced_net IS 'Net amount invoiced to the customer for this job (GBP, excluding VAT)';

-- Repeat visits and first-time fix, for reactive jobs that have been completed.
CREATE VIEW board.reactive_visits AS
WITH r AS (
  SELECT bj.*, coalesce((SELECT (value #>> '{}')::numeric FROM fm.settings WHERE key = 'engineer_cost_rate_gbp_per_hour'), 38) AS cost_rate
    FROM board.jobs bj WHERE bj.job_type = 'reactive' AND bj.status = 'completed'
)
SELECT r.job_id, r.job_reference, r.title, r.site_id, r.site_name, r.customer_id, r.customer_name,
       r.asset_id, r.asset_tag, r.asset_type, r.engineer_id, r.engineer_name, r.reported_at, r.completed_at,
       EXISTS (SELECT 1 FROM board.jobs p WHERE p.asset_id = r.asset_id AND p.job_type = 'reactive' AND p.status = 'completed'
                 AND p.job_id <> r.job_id AND p.completed_at < r.reported_at AND p.completed_at >= r.reported_at - interval '30 days') AS is_repeat_visit,
       NOT EXISTS (SELECT 1 FROM board.jobs n WHERE n.asset_id = r.asset_id AND n.job_type = 'reactive' AND n.job_id <> r.job_id
                     AND n.status <> 'cancelled' AND n.reported_at > r.completed_at AND n.reported_at <= r.completed_at + interval '30 days') AS fixed_first_time,
       r.on_site_hours, r.parts_cost, r.invoiced_net,
       round(coalesce(r.on_site_hours, 0) * r.cost_rate + r.parts_cost, 2) AS internal_cost
  FROM r;
COMMENT ON VIEW board.reactive_visits IS 'Completed reactive (breakdown) visits. A repeat visit is a reactive visit to an asset that had a completed reactive visit in the 30 days before it was reported. Fixed first time means no further reactive job was reported on the same asset within 30 days of completion (visits from the last 30 days count as fixed unless already followed up).';
COMMENT ON COLUMN board.reactive_visits.internal_cost IS 'What the visit cost Northgate FM: on-site hours at the internal engineer cost rate (setting engineer_cost_rate_gbp_per_hour, an assumed GBP 38/h) plus parts at cost';

-- ------------------------------------------------------------------ money
CREATE VIEW board.invoices AS
SELECT i.id AS invoice_id, i.invoice_number, i.status, c.id AS customer_id, c.organisation_name AS customer_name,
       s.name AS site_name, i.issue_date, i.due_date, i.net_total, i.vat_total, i.gross_total,
       (i.gross_total - b.outstanding)::numeric(12,2) AS amount_paid, b.outstanding,
       CASE WHEN b.outstanding > 0 AND i.status = 'sent' AND i.due_date < current_date THEN current_date - i.due_date ELSE 0 END AS days_overdue,
       (SELECT string_agg(DISTINCT j.reference, ', ') FROM fm.invoice_lines l JOIN fm.jobs j ON j.id = l.job_id WHERE l.invoice_id = i.id) AS job_references,
       ua.display_name AS approved_by, i.created_at
  FROM fm.invoices i JOIN fm.customers c ON c.id = i.customer_id JOIN fm.sites s ON s.id = i.site_id
  JOIN fm.invoice_balances b ON b.invoice_id = i.id LEFT JOIN fm.users ua ON ua.id = i.approved_by;
COMMENT ON VIEW board.invoices IS 'Invoices with amounts paid and outstanding from the ledger. status: draft (not yet approved), pending_second_approval, approved (not yet sent) or sent. days_overdue is 0 unless a sent invoice is past its due date with money outstanding.';

CREATE VIEW board.revenue_by_month AS
SELECT date_trunc('month', l.posted_at AT TIME ZONE 'Europe/London')::date AS month,
       sum(l.credit - l.debit) FILTER (WHERE l.account_code = '4000')::numeric(12,2) AS reactive_revenue,
       sum(l.credit - l.debit) FILTER (WHERE l.account_code = '4010')::numeric(12,2) AS planned_revenue,
       sum(l.credit - l.debit)::numeric(12,2) AS total_revenue
  FROM fm.ledger_entries l WHERE l.account_code IN ('4000','4010')
 GROUP BY 1;
COMMENT ON VIEW board.revenue_by_month IS 'Revenue (net of VAT) recognised in the ledger when invoices are approved, by calendar month. Reversals are netted off.';

CREATE VIEW board.ledger_by_month AS
SELECT date_trunc('month', l.posted_at AT TIME ZONE 'Europe/London')::date AS month, a.code AS account_code, a.name AS account_name, a.account_type,
       sum(l.debit)::numeric(12,2) AS debits, sum(l.credit)::numeric(12,2) AS credits, sum(l.debit - l.credit)::numeric(12,2) AS net_debit
  FROM fm.ledger_entries l JOIN fm.ledger_accounts a ON a.code = l.account_code
 GROUP BY 1, 2, 3, 4;
COMMENT ON VIEW board.ledger_by_month IS 'Double-entry ledger totals by account and month. Accounts: 1100 trade debtors, 1200 bank, 1300 van stock, 2100 trade creditors, 2200 VAT output, 4000 reactive sales, 4010 planned sales, 5100 cost of materials.';

-- ------------------------------------------------------------------ assets and condition
CREATE VIEW board.sensor_daily AS
SELECT r.asset_id, a.tag AS asset_tag, r.metric, (r.recorded_at AT TIME ZONE 'Europe/London')::date AS day,
       round(avg(r.value), 3) AS avg_value, min(r.value) AS min_value, max(r.value) AS max_value
  FROM fm.sensor_readings r JOIN fm.assets a ON a.id = r.asset_id
 GROUP BY 1, 2, 3, 4;
COMMENT ON VIEW board.sensor_daily IS 'Daily sensor summaries per asset. Metrics: flow_temp_c, system_pressure_bar, chw_flow_temp_c, vibration_mm_s, supply_air_temp_c, filter_dp_pa, stored_temp_c.';

CREATE VIEW board.assets AS
WITH drift AS (
  -- Recent week against the earlier baseline, signed so that a positive number means "getting worse".
  SELECT asset_id,
         max(CASE WHEN metric IN ('vibration_mm_s','filter_dp_pa','chw_flow_temp_c') THEN pct
                  WHEN metric IN ('system_pressure_bar','stored_temp_c') THEN -pct END) AS worst_drift_pct
    FROM (SELECT asset_id, metric,
                 100 * (avg(value) FILTER (WHERE recorded_at >= now() - interval '7 days')
                        - avg(value) FILTER (WHERE recorded_at BETWEEN now() - interval '120 days' AND now() - interval '30 days'))
                     / nullif(avg(value) FILTER (WHERE recorded_at BETWEEN now() - interval '120 days' AND now() - interval '30 days'), 0) AS pct
            FROM fm.sensor_readings WHERE recorded_at >= now() - interval '120 days' GROUP BY asset_id, metric) m
   GROUP BY asset_id
), faults AS (
  SELECT asset_id, count(*) FILTER (WHERE reported_at >= now() - interval '12 months') AS reactive_jobs_12m, max(reported_at) AS last_fault_at
    FROM fm.jobs WHERE job_type = 'reactive' AND status <> 'cancelled' GROUP BY asset_id
), alerts AS (
  SELECT asset_id, count(*) AS open_alerts FROM fm.alerts WHERE status IN ('open','acknowledged') AND asset_id IS NOT NULL GROUP BY asset_id
), base AS (
  SELECT a.id AS asset_id, a.tag AS asset_tag, a.name AS asset_name, a.asset_type, s.id AS site_id, s.name AS site_name,
         c.organisation_name AS customer_name, a.make, a.model, extract(year FROM a.install_date)::int AS install_year,
         (extract(year FROM age(current_date, a.install_date)))::int AS age_years, a.condition_grade,
         coalesce(f.reactive_jobs_12m, 0)::int AS reactive_jobs_12m, f.last_fault_at::date AS last_fault_date,
         round(d.worst_drift_pct, 1) AS sensor_drift_pct, coalesce(al.open_alerts, 0)::int AS open_alerts
    FROM fm.assets a JOIN fm.sites s ON s.id = a.site_id JOIN fm.customers c ON c.id = s.customer_id
    LEFT JOIN faults f ON f.asset_id = a.id LEFT JOIN drift d ON d.asset_id = a.id LEFT JOIN alerts al ON al.asset_id = a.id
)
SELECT base.*,
       least(100,
         CASE condition_grade WHEN 'A' THEN 0 WHEN 'B' THEN 10 WHEN 'C' THEN 25 ELSE 40 END
         + least(age_years, 20)
         + least(reactive_jobs_12m * 8, 24)
         + least(greatest(coalesce(sensor_drift_pct, 0), 0) / 2, 25)
         + least(open_alerts * 10, 20))::int AS failure_risk_score
  FROM base;
COMMENT ON VIEW board.assets IS 'Plant assets with condition, age, fault history, sensor drift and a simple failure-risk score. The score is a transparent heuristic, not a trained prediction: grade (A 0, B 10, C 25, D 40) + age in years (max 20) + 8 per reactive job in 12 months (max 24) + half the adverse sensor drift % (max 25) + 10 per open alert (max 20), capped at 100.';
COMMENT ON COLUMN board.assets.sensor_drift_pct IS 'Worst adverse change in the last 7 days against the baseline 30 to 120 days ago, in percent (positive = worse)';
COMMENT ON COLUMN board.assets.failure_risk_score IS '0 to 100; higher means more likely to need a reactive repair soon (heuristic, see view comment)';

-- ------------------------------------------------------------------ grants
GRANT USAGE ON SCHEMA board TO northgate_board, northgate_app;
GRANT SELECT ON ALL TABLES IN SCHEMA board TO northgate_board, northgate_app;

-- ------------------------------------------------------------------ question log
CREATE TABLE board_questions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asked_at        timestamptz NOT NULL DEFAULT now(),
  user_id         uuid NOT NULL REFERENCES users(id),
  device_id       text NOT NULL,
  question        text NOT NULL CHECK (length(question) BETWEEN 3 AND 500),
  outcome         text NOT NULL CHECK (outcome IN ('answered','no_data','unanswerable','rejected','error')),
  sql             text,
  row_count       int,
  answer          text,
  chart           jsonb,
  model           text,
  input_tokens    int,
  output_tokens   int,
  cache_read_tokens int,
  duration_ms     int,
  error           text
);
CREATE INDEX board_questions_asked ON board_questions (asked_at DESC);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON board_questions FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON board_questions FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
GRANT SELECT, INSERT ON board_questions TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON board_questions FROM northgate_app;
