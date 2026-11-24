-- 004_app_role_and_views: least-privilege grants for the app role and read-only reporting views.
SET search_path = fm, public;

GRANT USAGE ON SCHEMA fm TO northgate_app;

-- Read everything except the internal chain heads.
GRANT SELECT ON ALL TABLES IN SCHEMA fm TO northgate_app;
REVOKE ALL ON chain_heads FROM northgate_app;
REVOKE ALL ON schema_migrations FROM northgate_app;

-- Mutable operational tables: insert and update (no deletes; records are closed, not removed).
GRANT INSERT, UPDATE ON customers, contracts, sites, access_points, assets, vans, van_stock, engineers,
  engineer_certifications, jobs, job_parts_required, checklist_responses, invoices, invoice_lines, alerts
  TO northgate_app;
GRANT INSERT ON sensor_readings TO northgate_app;

-- History tables: INSERT only. UPDATE, DELETE and TRUNCATE are revoked here and also rejected by trigger.
GRANT INSERT ON job_events, ledger_entries, stock_movements TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON job_events, ledger_entries, stock_movements FROM northgate_app;

GRANT EXECUTE ON FUNCTION fm.verify_chain(text) TO northgate_app;

-- Elapsed time on site is derived from events, never typed.
CREATE VIEW job_time_on_site AS
SELECT j.id AS job_id, j.reference,
       min(e.occurred_at) FILTER (WHERE e.event_type = 'arrived')    AS arrived_at,
       min(e.occurred_at) FILTER (WHERE e.event_type = 'work_start') AS work_start_at,
       max(e.occurred_at) FILTER (WHERE e.event_type = 'work_end')   AS work_end_at,
       max(e.occurred_at) FILTER (WHERE e.event_type = 'departed')   AS departed_at,
       round(extract(epoch FROM max(e.occurred_at) FILTER (WHERE e.event_type = 'work_end')
                              - min(e.occurred_at) FILTER (WHERE e.event_type = 'work_start')) / 3600.0, 2) AS work_hours
FROM jobs j LEFT JOIN job_events e ON e.job_id = j.id
GROUP BY j.id, j.reference;

-- Amount still owed on each issued invoice, from the ledger (trade debtors account 1100).
CREATE VIEW invoice_balances AS
SELECT i.id AS invoice_id, i.invoice_number, i.customer_id, i.status, i.issue_date, i.due_date, i.gross_total,
       coalesce(sum(l.debit - l.credit) FILTER (WHERE l.account_code = '1100'), 0) AS outstanding,
       (i.status = 'sent' AND i.due_date < current_date
         AND coalesce(sum(l.debit - l.credit) FILTER (WHERE l.account_code = '1100'), 0) > 0) AS is_overdue
FROM invoices i LEFT JOIN ledger_entries l ON l.invoice_id = i.id
GROUP BY i.id;

-- Van stock reconciles to the movement history.
CREATE VIEW van_stock_reconciliation AS
SELECT vs.van_id, vs.part_id, vs.quantity AS recorded_quantity,
       coalesce((SELECT sum(CASE WHEN m.to_van_id = vs.van_id THEN m.quantity ELSE 0 END)
                      - sum(CASE WHEN m.from_van_id = vs.van_id THEN m.quantity ELSE 0 END)
                   FROM stock_movements m
                  WHERE m.part_id = vs.part_id AND (m.to_van_id = vs.van_id OR m.from_van_id = vs.van_id)), 0) AS movement_quantity
FROM van_stock vs;

GRANT SELECT ON job_time_on_site, invoice_balances, van_stock_reconciliation, site_addresses TO northgate_app;
