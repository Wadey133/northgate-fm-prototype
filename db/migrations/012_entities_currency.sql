-- 012_entities_currency: slice 8, legal entities and euros.
--  * legal_entities: Northgate FM Ltd (UK, GBP) and Northgate FM Ireland Ltd (Dublin, EUR), each with its own VAT
--    number, VAT rate on repair and maintenance work, and invoice approval limit.
--  * fx_rates: daily EUR to GBP rates, so group figures can be added up in pounds.
--  * customers, contracts, invoices, ledger_entries, users and fleet_batches gain entity_id; contracts and invoices
--    also carry their currency, which must be their entity's currency (composite foreign key).
--  * Triggers fill an invoice's entity from its contract, and a ledger posting's entity from its invoice or job, and
--    refuse a mismatch. One ledger posting group may not mix entities, so each entity's books balance on their own.
--  * Approval rules use the invoice entity's own limit, and an approver must belong to the invoice's entity.
--  * Irish addresses (Eircodes), Irish company numbers (CRO), Irish van registrations and the RGII gas
--    registration are allowed alongside the UK formats.
--  * Versioned row fingerprints on ledger_entries: rows hashed before this migration (hash_version NULL) are
--    verified without the new columns; rows from now on (hash_version 2) are hashed with them. So existing history
--    stays verifiable without being rewritten.
--  * Board views gain the entity and currency, pound conversions, and two new views: legal_entities and fx_rates.
SET search_path = fm, public;

-- ------------------------------------------------------------------ entities and rates
CREATE TABLE legal_entities (
  id              uuid PRIMARY KEY,
  code            text NOT NULL UNIQUE CHECK (code ~ '^NGFM-[A-Z]{2}$'),
  name            text NOT NULL UNIQUE,
  short_name      text NOT NULL,
  country_code    text NOT NULL CHECK (country_code IN ('GB','IE')),
  currency        text NOT NULL CHECK (currency IN ('GBP','EUR')),
  city            text NOT NULL,
  company_number  text NOT NULL,
  vat_number      text NOT NULL,
  vat_rate        numeric(5,4) NOT NULL CHECK (vat_rate >= 0 AND vat_rate < 1),
  vat_note        text NOT NULL,
  approval_limit  numeric(12,2) NOT NULL CHECK (approval_limit > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, currency)
);
-- Reference data, fixed ids: the seed and the code refer to these companies by code. All details are fictional.
INSERT INTO legal_entities (id, code, name, short_name, country_code, currency, city, company_number, vat_number, vat_rate, vat_note, approval_limit) VALUES
  ('6e6f7274-6867-4174-8500-000000000001', 'NGFM-UK', 'Northgate FM Ltd', 'UK', 'GB', 'GBP', 'Leeds', '15873402', 'GB 298 4471 06', 0.2000,
   'UK standard rate (20%)', 5000.00),
  ('6e6f7274-6867-4174-8500-000000000002', 'NGFM-IE', 'Northgate FM Ireland Ltd', 'Ireland', 'IE', 'EUR', 'Dublin', '742318', 'IE 3874412TH', 0.1350,
   'Irish reduced rate (13.5%) for repair and maintenance of buildings', 5750.00);

CREATE TABLE fx_rates (
  rate_date      date NOT NULL,
  from_currency  text NOT NULL CHECK (from_currency IN ('GBP','EUR')),
  to_currency    text NOT NULL CHECK (to_currency IN ('GBP','EUR')),
  rate           numeric(12,6) NOT NULL CHECK (rate > 0),
  source         text NOT NULL,
  PRIMARY KEY (rate_date, from_currency, to_currency),
  CHECK (from_currency <> to_currency)
);

-- The rate to pounds for a day: that day's rate, else the latest before it, else the earliest one. 1 for GBP.
-- SECURITY DEFINER so the board views can convert without the board role reading fm tables itself.
CREATE FUNCTION fm.rate_to_gbp(currency text, on_date date) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
  SELECT CASE WHEN currency = 'GBP' THEN 1::numeric ELSE coalesce(
      (SELECT r.rate FROM fm.fx_rates r WHERE r.from_currency = currency AND r.to_currency = 'GBP' AND r.rate_date <= on_date ORDER BY r.rate_date DESC LIMIT 1),
      (SELECT r.rate FROM fm.fx_rates r WHERE r.from_currency = currency AND r.to_currency = 'GBP' ORDER BY r.rate_date LIMIT 1)) END
$$;

-- An amount in pounds at that day's rate, to the penny.
CREATE FUNCTION fm.to_gbp(amount numeric, currency text, on_date date) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
  SELECT round(amount * fm.rate_to_gbp(currency, on_date), 2)
$$;

-- ------------------------------------------------------------------ Irish formats alongside the UK ones
ALTER TABLE site_address_lookup ADD COLUMN country_code text NOT NULL DEFAULT 'GB' CHECK (country_code IN ('GB','IE'));
ALTER TABLE site_address_lookup DROP CONSTRAINT site_address_lookup_postcode_check;
ALTER TABLE site_address_lookup ADD CONSTRAINT site_address_lookup_postcode_check CHECK (
  (country_code = 'GB' AND postcode ~ '^[A-Z]{1,2}[0-9][0-9A-Z]? [0-9][A-Z]{2}$') OR
  (country_code = 'IE' AND postcode ~ '^[ACDEFHKNPRTVWXY][0-9][0-9W] [0-9ACDEFHKNPRTVWXY]{4}$'));
COMMENT ON COLUMN site_address_lookup.uprn IS 'UPRN-style reference (UK) or ECAD-style reference (Ireland), 12 digits';
COMMENT ON COLUMN site_address_lookup.postcode IS 'UK postcode, or Irish Eircode when country_code = IE';

ALTER TABLE customers DROP CONSTRAINT customers_company_number_check;
ALTER TABLE customers ADD CONSTRAINT customers_company_number_check CHECK (company_number ~ '^([0-9]{8}|(SC|NI|OC)[0-9]{6}|[0-9]{6})$');

ALTER TABLE vans DROP CONSTRAINT vans_registration_check;
ALTER TABLE vans ADD CONSTRAINT vans_registration_check CHECK (
  registration ~ '^[A-Z]{2}[0-9]{2} [A-Z]{3}$' OR registration ~ '^[0-9]{2}[12]-[A-Z]{1,2}-[0-9]{1,6}$');

ALTER TABLE engineer_certifications DROP CONSTRAINT engineer_certifications_cert_type_check;
ALTER TABLE engineer_certifications ADD CONSTRAINT engineer_certifications_cert_type_check CHECK (cert_type IN
  ('gas_safe','rgii','f_gas_cat1','18th_edition','legionella_control','asbestos_awareness','ipaf','confined_spaces','cscs'));

-- ------------------------------------------------------------------ entity on every financial record
-- Existing rows belong to the UK company. The defaults are dropped straight after, so new rows must say (or be
-- given by trigger) which company they belong to.
ALTER TABLE customers ADD COLUMN entity_id uuid NOT NULL DEFAULT '6e6f7274-6867-4174-8500-000000000001' REFERENCES legal_entities(id);
ALTER TABLE customers ALTER COLUMN entity_id DROP DEFAULT;

ALTER TABLE contracts ADD COLUMN entity_id uuid NOT NULL DEFAULT '6e6f7274-6867-4174-8500-000000000001',
                      ADD COLUMN currency text NOT NULL DEFAULT 'GBP',
                      ADD CONSTRAINT contracts_entity_currency FOREIGN KEY (entity_id, currency) REFERENCES legal_entities(id, currency);
ALTER TABLE contracts ALTER COLUMN entity_id DROP DEFAULT, ALTER COLUMN currency DROP DEFAULT;

ALTER TABLE invoices ADD COLUMN entity_id uuid NOT NULL DEFAULT '6e6f7274-6867-4174-8500-000000000001',
                     ADD COLUMN currency text NOT NULL DEFAULT 'GBP',
                     ADD CONSTRAINT invoices_entity_currency FOREIGN KEY (entity_id, currency) REFERENCES legal_entities(id, currency);
ALTER TABLE invoices ALTER COLUMN entity_id DROP DEFAULT, ALTER COLUMN currency DROP DEFAULT;
CREATE INDEX invoices_entity ON invoices (entity_id, status);

-- Who belongs to which company. NULL = group-wide (board, auditor, the platform itself).
ALTER TABLE users ADD COLUMN entity_id uuid REFERENCES legal_entities(id);
UPDATE users SET entity_id = '6e6f7274-6867-4174-8500-000000000001' WHERE role IN ('engineer','client_manager','finance','scheduler','fleet_manager');

ALTER TABLE fleet_batches ADD COLUMN entity_id uuid NOT NULL DEFAULT '6e6f7274-6867-4174-8500-000000000001' REFERENCES legal_entities(id);
ALTER TABLE fleet_batches ALTER COLUMN entity_id DROP DEFAULT;

-- Ledger: entity on every posting, and a versioned fingerprint (see the header).
ALTER TABLE ledger_entries ADD COLUMN entity_id uuid NOT NULL DEFAULT '6e6f7274-6867-4174-8500-000000000001' REFERENCES legal_entities(id),
                           ADD COLUMN hash_version smallint;
ALTER TABLE ledger_entries ALTER COLUMN entity_id DROP DEFAULT, ALTER COLUMN hash_version SET DEFAULT 2;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_hash_version CHECK (hash_version IS NULL OR hash_version = 2);
CREATE INDEX ledger_entries_entity ON ledger_entries (entity_id, posted_at);

-- ------------------------------------------------------------------ fill and check the entity
CREATE FUNCTION fm.contract_entity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.entity_id IS NULL THEN NEW.entity_id := (SELECT entity_id FROM fm.customers WHERE id = NEW.customer_id); END IF;
  IF NEW.currency IS NULL THEN NEW.currency := (SELECT currency FROM fm.legal_entities WHERE id = NEW.entity_id); END IF;
  IF NEW.entity_id <> (SELECT entity_id FROM fm.customers WHERE id = NEW.customer_id) THEN
    RAISE EXCEPTION 'Contract % belongs to a different company from its customer', NEW.reference USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER entity_fill BEFORE INSERT OR UPDATE OF entity_id, currency, customer_id ON contracts FOR EACH ROW EXECUTE FUNCTION fm.contract_entity();

CREATE FUNCTION fm.invoice_entity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ct record;
BEGIN
  SELECT entity_id, currency INTO ct FROM fm.contracts WHERE id = NEW.contract_id;
  IF NEW.entity_id IS NULL THEN NEW.entity_id := ct.entity_id; END IF;
  IF NEW.currency IS NULL THEN NEW.currency := ct.currency; END IF;
  IF NEW.entity_id <> ct.entity_id OR NEW.currency <> ct.currency THEN
    RAISE EXCEPTION 'Invoice % must be in its contract''s company and currency', NEW.invoice_number USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
-- Named to sort before enforce_rules, so the approval rules see the entity.
CREATE TRIGGER entity_fill BEFORE INSERT OR UPDATE OF entity_id, currency, contract_id ON invoices FOR EACH ROW EXECUTE FUNCTION fm.invoice_entity();

-- A posting's entity comes from its invoice, else its job (via site and customer); one with neither must say.
-- Named to sort before hash_chain, so the fingerprint covers the entity.
CREATE FUNCTION fm.ledger_entity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  expected uuid;
BEGIN
  IF NEW.invoice_id IS NOT NULL THEN
    expected := (SELECT entity_id FROM fm.invoices WHERE id = NEW.invoice_id);
  ELSIF NEW.job_id IS NOT NULL THEN
    expected := (SELECT c.entity_id FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.customers c ON c.id = s.customer_id WHERE j.id = NEW.job_id);
  END IF;
  IF NEW.entity_id IS NULL THEN NEW.entity_id := expected; END IF;
  IF NEW.entity_id IS NULL THEN
    RAISE EXCEPTION 'Ledger posting "%" needs a company: give entity_id, an invoice or a job', NEW.reason USING ERRCODE = 'not_null_violation';
  END IF;
  IF expected IS NOT NULL AND NEW.entity_id <> expected THEN
    RAISE EXCEPTION 'Ledger posting "%" is for a different company from its invoice or job', NEW.reason USING ERRCODE = 'check_violation';
  END IF;
  -- Every new row is fingerprinted with the new columns: nobody can insert a row that claims the old format.
  NEW.hash_version := 2;
  RETURN NEW;
END $$;
CREATE TRIGGER entity_fill BEFORE INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION fm.ledger_entity();

-- Each entry group balances, and stays within one company.
CREATE OR REPLACE FUNCTION fm.check_ledger_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  diff numeric;
  entities int;
BEGIN
  SELECT sum(debit) - sum(credit), count(DISTINCT entity_id) INTO diff, entities FROM fm.ledger_entries WHERE entry_group = NEW.entry_group;
  IF diff <> 0 THEN
    RAISE EXCEPTION 'Ledger entry group % does not balance (debits - credits = %)', NEW.entry_group, diff;
  END IF;
  IF entities > 1 THEN
    RAISE EXCEPTION 'Ledger entry group % mixes companies: each company''s books must balance on their own', NEW.entry_group;
  END IF;
  RETURN NULL;
END $$;

-- ------------------------------------------------------------------ approval rules per entity
CREATE FUNCTION fm.approval_limit_for(p_entity uuid) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT approval_limit FROM fm.legal_entities WHERE id = p_entity
$$;
-- The UK company's limit (kept for callers that predate entities).
CREATE OR REPLACE FUNCTION fm.approval_limit() RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT approval_limit FROM fm.legal_entities WHERE code = 'NGFM-UK'
$$;

CREATE OR REPLACE FUNCTION fm.enforce_invoice_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  schedulers uuid[];
  lim numeric := fm.approval_limit_for(NEW.entity_id);
  ccy text := NEW.currency;
BEGIN
  IF NEW.status IN ('approved','sent') AND NEW.net_total > lim AND NEW.second_approved_by IS NULL THEN
    RAISE EXCEPTION 'Invoice % is over the % % approval limit and needs a second approver', NEW.invoice_number, ccy, lim
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.approved_by IS NOT NULL OR NEW.second_approved_by IS NOT NULL THEN
    SELECT array_agg(DISTINCT j.scheduled_by) INTO schedulers
      FROM fm.invoice_lines l JOIN fm.jobs j ON j.id = l.job_id WHERE l.invoice_id = NEW.id;
    IF NEW.approved_by = ANY (schedulers) OR NEW.second_approved_by = ANY (schedulers) THEN
      RAISE EXCEPTION 'The person who scheduled the work cannot approve invoice %', NEW.invoice_number
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM fm.users u WHERE u.id IN (NEW.approved_by, NEW.second_approved_by)
                 AND u.entity_id IS DISTINCT FROM NEW.entity_id) THEN
      RAISE EXCEPTION 'Invoice % can only be approved by people in its own company', NEW.invoice_number
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ------------------------------------------------------------------ versioned row fingerprints
-- What a row's hash covers. Ledger rows from before 012 (hash_version NULL) did not have entity_id or hash_version.
CREATE FUNCTION fm.hash_input(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN j ? 'hash_version' AND j ->> 'hash_version' IS NULL THEN j - 'hash' - 'hash_version' - 'entity_id' ELSE j - 'hash' END
$$;

CREATE OR REPLACE FUNCTION fm.verify_chain(p_table text)
RETURNS TABLE (table_name text, rows_checked bigint, valid boolean, first_bad_seq bigint, problem text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog SET timezone = 'UTC' AS $$
DECLARE
  r record;
  expected_prev text := repeat('0', 64);
  expected_seq bigint := 1;
  n bigint := 0;
  head fm.chain_heads%ROWTYPE;
BEGIN
  IF p_table NOT IN ('job_events','ledger_entries','stock_movements','van_events') THEN
    RAISE EXCEPTION 'No hash chain on table %', p_table;
  END IF;
  FOR r IN EXECUTE format(
    'SELECT seq, prev_hash, hash,
            encode(sha256(convert_to(fm.hash_input(to_jsonb(t))::text, ''UTF8'')), ''hex'') AS recomputed
       FROM fm.%I t ORDER BY seq', p_table)
  LOOP
    n := n + 1;
    IF r.seq <> expected_seq THEN
      RETURN QUERY SELECT p_table, n, false, expected_seq, format('Row %s is missing (found %s next)', expected_seq, r.seq);
      RETURN;
    ELSIF r.prev_hash <> expected_prev THEN
      RETURN QUERY SELECT p_table, n, false, r.seq, 'Previous-hash link is broken';
      RETURN;
    ELSIF r.recomputed <> r.hash THEN
      RETURN QUERY SELECT p_table, n, false, r.seq, 'Row contents do not match their hash (altered)';
      RETURN;
    END IF;
    expected_prev := r.hash;
    expected_seq := expected_seq + 1;
  END LOOP;
  SELECT * INTO head FROM fm.chain_heads h WHERE h.table_name = p_table;
  IF head.last_seq <> n OR head.last_hash <> expected_prev THEN
    RETURN QUERY SELECT p_table, n, false, n + 1, format('Chain head expects %s rows; found %s (rows removed from the end)', head.last_seq, n);
    RETURN;
  END IF;
  RETURN QUERY SELECT p_table, n, true, NULL::bigint, NULL::text;
END $$;

-- ------------------------------------------------------------------ board views: entity, currency and pounds
CREATE VIEW board.legal_entities AS
SELECT code AS entity_code, name AS entity_name, short_name, country_code, currency, city, vat_rate, approval_limit
  FROM fm.legal_entities;
COMMENT ON VIEW board.legal_entities IS 'The group''s companies. NGFM-UK = Northgate FM Ltd (UK, GBP). NGFM-IE = Northgate FM Ireland Ltd (Dublin, EUR). Each keeps its own books in its own currency.';

CREATE VIEW board.fx_rates AS SELECT rate_date, from_currency, to_currency, rate FROM fm.fx_rates;
COMMENT ON VIEW board.fx_rates IS 'Daily exchange rates (EUR to GBP) used to add the companies'' figures together in pounds.';

CREATE OR REPLACE VIEW board.customers AS
SELECT c.id AS customer_id, c.organisation_name AS customer_name, c.sector, c.company_number,
       u.display_name AS client_manager, e.code AS entity_code, e.currency
  FROM fm.customers c JOIN fm.users u ON u.id = c.client_manager_id JOIN fm.legal_entities e ON e.id = c.entity_id;
COMMENT ON VIEW board.customers IS 'Customers (client organisations) with their sector, client manager, and the company that serves them (entity_code) in its currency.';

CREATE OR REPLACE VIEW board.sites AS
SELECT s.id AS site_id, s.name AS site_name, s.site_type, s.customer_id, c.organisation_name AS customer_name,
       l.town, l.county, l.postcode, l.country_code, e.code AS entity_code
  FROM fm.sites s JOIN fm.customers c ON c.id = s.customer_id JOIN fm.site_address_lookup l ON l.uprn = s.uprn
  JOIN fm.legal_entities e ON e.id = c.entity_id;
COMMENT ON VIEW board.sites IS 'Sites (buildings) maintained for customers, with town and county, country (GB or IE) and the company that serves them. postcode is an Eircode for Irish sites.';

CREATE OR REPLACE VIEW board.engineers AS
SELECT e.id AS engineer_id, u.display_name AS engineer_name, array_to_string(e.skills, ', ') AS skills,
       e.home_area, v.registration AS van_registration, le.code AS entity_code
  FROM fm.engineers e JOIN fm.users u ON u.id = e.user_id LEFT JOIN fm.vans v ON v.id = e.van_id
  LEFT JOIN fm.legal_entities le ON le.id = u.entity_id;
COMMENT ON VIEW board.engineers IS 'Field engineers with their skills, base area and company (entity_code).';

CREATE OR REPLACE VIEW board.jobs AS
SELECT j.id AS job_id, j.reference AS job_reference, j.job_type, j.priority, j.status, j.title,
       s.id AS site_id, s.name AS site_name, c.id AS customer_id, c.organisation_name AS customer_name,
       a.id AS asset_id, a.tag AS asset_tag, a.asset_type,
       e.id AS engineer_id, u.display_name AS engineer_name,
       j.reported_at, j.scheduled_start, t.arrived_at, t.work_start_at, t.work_end_at, t.departed_at AS completed_at,
       t.work_hours,
       round(extract(epoch FROM t.departed_at - t.arrived_at) / 3600.0, 2) AS on_site_hours,
       coalesce((SELECT sum(m.quantity * m.unit_cost) FROM fm.stock_movements m WHERE m.job_id = j.id AND m.to_type = 'site'), 0)::numeric(12,2) AS parts_cost,
       coalesce((SELECT sum(l.line_total) FROM fm.invoice_lines l WHERE l.job_id = j.id), 0)::numeric(12,2) AS invoiced_net,
       le.code AS entity_code, le.currency
  FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.customers c ON c.id = s.customer_id
  JOIN fm.legal_entities le ON le.id = c.entity_id
  JOIN fm.assets a ON a.id = j.asset_id
  LEFT JOIN fm.engineers e ON e.id = j.scheduled_engineer_id LEFT JOIN fm.users u ON u.id = e.user_id
  LEFT JOIN fm.job_time_on_site t ON t.job_id = j.id;
COMMENT ON COLUMN board.jobs.parts_cost IS 'Cost price of parts used on the job, in the job''s company currency (column currency)';
COMMENT ON COLUMN board.jobs.invoiced_net IS 'Net amount invoiced for this job, excluding VAT, in the job''s company currency (column currency)';

CREATE OR REPLACE VIEW board.invoices AS
SELECT i.id AS invoice_id, i.invoice_number, i.status, c.id AS customer_id, c.organisation_name AS customer_name,
       s.name AS site_name, i.issue_date, i.due_date, i.net_total, i.vat_total, i.gross_total,
       (i.gross_total - b.outstanding)::numeric(12,2) AS amount_paid, b.outstanding,
       CASE WHEN b.outstanding > 0 AND i.status = 'sent' AND i.due_date < current_date THEN current_date - i.due_date ELSE 0 END AS days_overdue,
       (SELECT string_agg(DISTINCT j.reference, ', ') FROM fm.invoice_lines l JOIN fm.jobs j ON j.id = l.job_id WHERE l.invoice_id = i.id) AS job_references,
       ua.display_name AS approved_by, i.created_at,
       e.code AS entity_code, i.currency,
       fm.to_gbp(i.net_total, i.currency, coalesce(i.issue_date, i.created_at::date)) AS net_total_gbp,
       fm.to_gbp(b.outstanding, i.currency, current_date) AS outstanding_gbp
  FROM fm.invoices i JOIN fm.customers c ON c.id = i.customer_id JOIN fm.sites s ON s.id = i.site_id
  JOIN fm.legal_entities e ON e.id = i.entity_id
  JOIN fm.invoice_balances b ON b.invoice_id = i.id LEFT JOIN fm.users ua ON ua.id = i.approved_by;
COMMENT ON VIEW board.invoices IS 'Invoices with amounts paid and outstanding from the ledger, in the invoice currency (GBP for NGFM-UK, EUR for NGFM-IE). net_total_gbp and outstanding_gbp convert to pounds for group totals. status: draft, pending_second_approval, approved or sent. days_overdue is 0 unless a sent invoice is past its due date with money outstanding.';

DROP VIEW board.revenue_by_month;
CREATE VIEW board.revenue_by_month AS
SELECT date_trunc('month', l.posted_at AT TIME ZONE 'Europe/London')::date AS month, e.code AS entity_code, e.currency,
       sum(l.credit - l.debit) FILTER (WHERE l.account_code = '4000')::numeric(12,2) AS reactive_revenue,
       sum(l.credit - l.debit) FILTER (WHERE l.account_code = '4010')::numeric(12,2) AS planned_revenue,
       sum(l.credit - l.debit)::numeric(12,2) AS total_revenue,
       sum(fm.to_gbp(l.credit - l.debit, e.currency, (l.posted_at AT TIME ZONE 'Europe/London')::date))::numeric(12,2) AS total_revenue_gbp
  FROM fm.ledger_entries l JOIN fm.legal_entities e ON e.id = l.entity_id
 WHERE l.account_code IN ('4000','4010')
 GROUP BY 1, 2, 3;
COMMENT ON VIEW board.revenue_by_month IS 'Revenue (net of VAT) recognised in the ledger when invoices are approved, by calendar month and company, in the company currency. total_revenue_gbp converts each posting to pounds at its day''s rate: add it up across companies for the group. Reversals are netted off.';

DROP VIEW board.ledger_by_month;
CREATE VIEW board.ledger_by_month AS
SELECT date_trunc('month', l.posted_at AT TIME ZONE 'Europe/London')::date AS month, e.code AS entity_code, e.currency,
       a.code AS account_code, a.name AS account_name, a.account_type,
       sum(l.debit)::numeric(12,2) AS debits, sum(l.credit)::numeric(12,2) AS credits, sum(l.debit - l.credit)::numeric(12,2) AS net_debit,
       sum(fm.to_gbp(l.debit - l.credit, e.currency, (l.posted_at AT TIME ZONE 'Europe/London')::date))::numeric(12,2) AS net_debit_gbp
  FROM fm.ledger_entries l JOIN fm.ledger_accounts a ON a.code = l.account_code JOIN fm.legal_entities e ON e.id = l.entity_id
 GROUP BY 1, 2, 3, 4, 5, 6;
COMMENT ON VIEW board.ledger_by_month IS 'Double-entry ledger totals by company, account and month, in the company currency; net_debit_gbp in pounds at each posting''s daily rate. Accounts: 1100 trade debtors, 1200 bank, 1300 van stock, 2100 trade creditors, 2200 VAT output, 4000 reactive sales, 4010 planned sales, 5100 cost of materials.';

-- ------------------------------------------------------------------ grants
GRANT SELECT ON legal_entities, fx_rates TO northgate_app;
GRANT EXECUTE ON FUNCTION fm.to_gbp(numeric, text, date), fm.rate_to_gbp(text, date), fm.approval_limit_for(uuid), fm.hash_input(jsonb) TO northgate_app;
GRANT SELECT ON ALL TABLES IN SCHEMA board TO northgate_board, northgate_app;
