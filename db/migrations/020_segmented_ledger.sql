-- 020_segmented_ledger: the ledger coded with the eight segments (part 3b of the finance, data, users and master data work;
-- Part 1 of the colleagues' document).
--  * ledger_entries and invoice_lines gain seg1 to seg8, each with a foreign key to its own values table. A new ledger row
--    has its natural account in seg2 and no account_code; a row written before this migration keeps its four-digit
--    account_code and is never rewritten. ledger_entries.reverses_group: the posting group a reversal reverses.
--  * Versioned fingerprints, as in 012: rows before this migration (hash_version NULL or 2) are verified without the new
--    columns, so the chain stays valid; new rows are version 3 and are hashed with them.
--  * ledger_account_map: each old account's new natural account, per company (the bank account depends on the currency).
--  * ledger_lines: every row, old or new, with its company, natural account, name, type and dotted code. Everything that
--    reads the ledger reads this view: an old 2100 is creditors, a new 2100 is inventory, so the raw codes must not be mixed.
--  * fill_segments: the database fills what the job, invoice and site already say (company, customer, job, location, cost
--    centre, service line), then refuses a line that breaks its account's rules (fm.segment_problem). A reversal must carry
--    the same segments as a line of the group it reverses, and is allowed even if the rules have since changed.
--  * sites.location_code: the nearest operating area (location_points), by the database. Never typed.
--  * posting_suppliers: which organisation supplies parts and fuel to each company, for the creditor lines.
--  * invoice_balances and the Board's two ledger views read ledger_lines.
SET search_path = fm, public;

-- ------------------------------------------------------------------ locations of sites
CREATE TABLE location_points (
  code       varchar(50) PRIMARY KEY REFERENCES seg4_values(code),
  country    text NOT NULL CHECK (country IN ('GB','IE')),
  latitude   numeric(9,6) NOT NULL,
  longitude  numeric(9,6) NOT NULL
);
INSERT INTO location_points (code, country, latitude, longitude) VALUES
  ('LE01','GB',53.7997,-1.5492), ('WA01','GB',53.6833,-1.4977), ('YO01','GB',53.9590,-1.0815), ('HU01','GB',53.7676,-0.3274), ('SH01','GB',53.3811,-1.4701),
  ('NE01','GB',54.9783,-1.6178), ('TE01','GB',54.5742,-1.2350), ('MA01','GB',53.4808,-2.2426), ('LI01','GB',53.4084,-2.9916), ('BI01','GB',52.4862,-1.8904),
  ('NO01','GB',52.9548,-1.1581), ('LC01','GB',52.6369,-1.1398), ('BR01','GB',51.4545,-2.5879), ('CA01','GB',51.4816,-3.1791), ('LO01','GB',51.5900,-0.1100),
  ('LO02','GB',51.4200,-0.0900), ('SO01','GB',50.9097,-1.4044), ('NR01','GB',52.6309,1.2974), ('GL01','GB',55.8642,-4.2518), ('ED01','GB',55.9533,-3.1883),
  ('DU01','IE',53.3498,-6.2603), ('CK01','IE',51.8985,-8.4756);

ALTER TABLE sites ADD COLUMN location_code varchar(50) REFERENCES seg4_values(code);
CREATE FUNCTION fm.site_location_code() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
BEGIN
  NEW.location_code := (SELECT p.code FROM fm.location_points p JOIN fm.seg4_values v ON v.code = p.code AND v.retired_at IS NULL
                         WHERE p.country = (SELECT e.country_code FROM fm.customers c JOIN fm.legal_entities e ON e.id = c.entity_id WHERE c.id = NEW.customer_id)
                         ORDER BY fm.distance_m(p.latitude, p.longitude, NEW.latitude, NEW.longitude), p.code LIMIT 1);
  RETURN NEW;
END $$;
-- Named to sort after sites_location, so it sees the location that trigger set.
CREATE TRIGGER sites_location_code BEFORE INSERT OR UPDATE OF uprn, latitude, longitude ON sites FOR EACH ROW EXECUTE FUNCTION fm.site_location_code();
UPDATE sites SET latitude = latitude;
ALTER TABLE sites ALTER COLUMN location_code SET NOT NULL;

/** The location of a van depot. */
CREATE FUNCTION fm.depot_location(p_depot text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
  SELECT code FROM fm.seg4_values WHERE name = p_depot AND posting
$$;

CREATE TABLE posting_suppliers (
  purpose          text NOT NULL CHECK (purpose IN ('parts','fuel')),
  entity_id        uuid NOT NULL REFERENCES legal_entities(id),
  organisation_id  uuid NOT NULL REFERENCES registry_organisations(id),
  PRIMARY KEY (purpose, entity_id)
);

/** An organisation's supplier code, or NULL. */
CREATE FUNCTION fm.supplier_code(p_organisation uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
  SELECT code FROM fm.seg6_values WHERE organisation_id = p_organisation AND sub_type = 'S'
$$;

-- ------------------------------------------------------------------ the columns
ALTER TABLE ledger_entries
  ADD COLUMN seg1 varchar(50) REFERENCES seg1_values(code), ADD COLUMN seg2 varchar(50) REFERENCES seg2_values(code),
  ADD COLUMN seg3 varchar(50) REFERENCES seg3_values(code), ADD COLUMN seg4 varchar(50) REFERENCES seg4_values(code),
  ADD COLUMN seg5 varchar(50) REFERENCES seg5_values(code), ADD COLUMN seg6 varchar(50) REFERENCES seg6_values(code),
  ADD COLUMN seg7 varchar(50) REFERENCES seg7_values(code), ADD COLUMN seg8 varchar(50) REFERENCES seg8_values(code),
  ADD COLUMN reverses_group uuid;
ALTER TABLE ledger_entries ALTER COLUMN account_code DROP NOT NULL, ALTER COLUMN hash_version SET DEFAULT 3;
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_hash_version;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_hash_version CHECK (hash_version IS NULL OR hash_version IN (2, 3));
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_coded CHECK (
  CASE WHEN hash_version IS NOT DISTINCT FROM 3 THEN seg1 IS NOT NULL AND seg2 IS NOT NULL AND account_code IS NULL
       ELSE account_code IS NOT NULL AND seg1 IS NULL AND seg2 IS NULL END);
CREATE INDEX ledger_entries_seg2 ON ledger_entries (seg2, posted_at);

ALTER TABLE invoice_lines
  ADD COLUMN seg1 varchar(50) REFERENCES seg1_values(code), ADD COLUMN seg2 varchar(50) REFERENCES seg2_values(code),
  ADD COLUMN seg3 varchar(50) REFERENCES seg3_values(code), ADD COLUMN seg4 varchar(50) REFERENCES seg4_values(code),
  ADD COLUMN seg5 varchar(50) REFERENCES seg5_values(code), ADD COLUMN seg6 varchar(50) REFERENCES seg6_values(code),
  ADD COLUMN seg7 varchar(50) REFERENCES seg7_values(code), ADD COLUMN seg8 varchar(50) REFERENCES seg8_values(code);

-- Versioned fingerprint: what each version of a ledger row was hashed with.
CREATE OR REPLACE FUNCTION fm.hash_input(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN NOT j ? 'hash_version' THEN j - 'hash'
    WHEN j ->> 'hash_version' IS NULL THEN j - ARRAY['hash','hash_version','entity_id','seg1','seg2','seg3','seg4','seg5','seg6','seg7','seg8','reverses_group']
    WHEN j ->> 'hash_version' = '2' THEN j - ARRAY['hash','seg1','seg2','seg3','seg4','seg5','seg6','seg7','seg8','reverses_group']
    ELSE j - 'hash' END
$$;

-- As in 012, but every new row is version 3.
CREATE OR REPLACE FUNCTION fm.ledger_entity() RETURNS trigger LANGUAGE plpgsql AS $$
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
  NEW.hash_version := 3;
  RETURN NEW;
END $$;

-- ------------------------------------------------------------------ old accounts, and one view over old and new rows
CREATE TABLE ledger_account_map (
  old_code   text NOT NULL CHECK (old_code ~ '^[0-9]{4}$'),
  entity_id  uuid NOT NULL REFERENCES legal_entities(id),
  seg2       varchar(50) NOT NULL REFERENCES seg2_values(code),
  PRIMARY KEY (old_code, entity_id)
);
INSERT INTO ledger_account_map (old_code, entity_id, seg2)
  SELECT m.old, e.id, CASE WHEN m.old = '1200' AND e.currency = 'EUR' THEN '2520' ELSE m.new END
    FROM legal_entities e, (VALUES ('1100','2210'), ('1200','2510'), ('1300','2110'), ('1400','2420'), ('2100','3110'), ('2200','3310'),
                                   ('4000','5120'), ('4010','5110'), ('5100','6210'), ('5200','6430'), ('5300','6410')) AS m(old, new);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON ledger_account_map FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();

CREATE VIEW ledger_lines AS
SELECT l.*, coalesce(l.seg1, s1.code) AS company, a.code::text AS account, a.name AS account_name, a.account_type,
       fm.account_code(coalesce(l.seg1, s1.code), a.code, l.seg3, l.seg4, l.seg5, l.seg6, l.seg7, l.seg8) AS code
  FROM ledger_entries l
  JOIN seg1_values s1 ON s1.entity_id = l.entity_id
  LEFT JOIN ledger_account_map m ON m.old_code = l.account_code AND m.entity_id = l.entity_id
  JOIN seg2_values a ON a.code = coalesce(l.seg2, m.seg2);

-- ------------------------------------------------------------------ filling and checking a line's segments
/** Fill the blanks a line's job, invoice and site already answer, for the segments its account uses. */
CREATE FUNCTION fm.derive_segments(p_entity uuid, p text[], p_job uuid, p_site uuid, p_customer uuid) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE
  s text[] := p;
  rule jsonb;
  region text;
BEGIN
  s[1] := (SELECT code FROM fm.seg1_values WHERE entity_id = p_entity);
  SELECT coalesce(jsonb_object_agg(a.slot::text, a.rule), '{}') INTO rule FROM fm.account_rules a WHERE a.account_code = s[2];
  IF s[4] IS NULL AND rule ->> '4' = 'required' THEN
    IF s[2] = '2110' THEN -- van stock sits at the depot of the van the job's engineer drives
      s[4] := (SELECT fm.depot_location(v.depot) FROM fm.jobs j JOIN fm.engineers e ON e.id = j.scheduled_engineer_id JOIN fm.vans v ON v.id = e.van_id WHERE j.id = p_job);
    ELSE
      s[4] := (SELECT location_code FROM fm.sites WHERE id = p_site);
    END IF;
  END IF;
  IF s[3] IS NULL AND rule ->> '3' = 'required' AND p_job IS NOT NULL THEN
    region := (SELECT parent_code FROM fm.seg4_values WHERE code = s[4]);
    s[3] := CASE WHEN region = 'IE00' THEN '1130' WHEN region IN ('NTH0','SCO0') THEN '1110' WHEN region IN ('MID0','STH0','WAL0') THEN '1120' END;
  END IF;
  -- All our maintenance work is mechanical and electrical so far.
  IF s[5] IS NULL AND rule ->> '5' = 'required' AND p_job IS NOT NULL THEN s[5] := 'MEC'; END IF;
  IF s[6] IS NULL AND EXISTS (SELECT 1 FROM fm.account_rules WHERE account_code = s[2] AND slot = 6 AND limit_type = 'C') THEN
    s[6] := (SELECT v.code FROM fm.customers c JOIN fm.seg6_values v ON v.organisation_id = c.organisation_id AND v.sub_type = 'C' WHERE c.id = p_customer);
  END IF;
  IF s[7] IS NULL AND rule ->> '7' IN ('required','optional') AND p_job IS NOT NULL THEN s[7] := (SELECT code FROM fm.seg7_values WHERE job_id = p_job); END IF;
  RETURN s;
END $$;

CREATE FUNCTION fm.ledger_segments() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE
  s text[] := ARRAY[NEW.seg1, NEW.seg2, NEW.seg3, NEW.seg4, NEW.seg5, NEW.seg6, NEW.seg7, NEW.seg8]::text[];
  given text := NEW.seg1;
  v_site uuid;
  v_customer uuid;
  why text;
BEGIN
  IF NEW.account_code IS NOT NULL THEN RAISE EXCEPTION 'Post to a natural account (seg2): the four-digit account codes are closed' USING ERRCODE = 'check_violation'; END IF;
  IF NEW.seg2 IS NULL THEN RAISE EXCEPTION 'Ledger posting "%" needs a natural account (seg2)', NEW.reason USING ERRCODE = 'check_violation'; END IF;
  IF NEW.reverses_group IS NOT NULL THEN
    -- A reversal keeps the original codes, whatever the rules say now. (A row from before the segments had only its account.)
    s[1] := (SELECT code FROM fm.seg1_values WHERE entity_id = NEW.entity_id);
    IF NOT EXISTS (
      SELECT 1 FROM fm.ledger_lines l
       WHERE l.entry_group = NEW.reverses_group AND l.entity_id = NEW.entity_id AND l.invoice_id IS NOT DISTINCT FROM NEW.invoice_id AND l.account = s[2]
         AND (l.seg3, l.seg4, l.seg5, l.seg6, l.seg7, l.seg8) IS NOT DISTINCT FROM (NEW.seg3, NEW.seg4, NEW.seg5, NEW.seg6, NEW.seg7, NEW.seg8)) THEN
      RAISE EXCEPTION 'A reversal must carry the segments of the line it reverses' USING ERRCODE = 'check_violation';
    END IF;
    NEW.seg1 := s[1];
    RETURN NEW;
  END IF;
  IF NEW.invoice_id IS NOT NULL THEN
    SELECT i.site_id, i.customer_id INTO v_site, v_customer FROM fm.invoices i WHERE i.id = NEW.invoice_id;
  ELSIF NEW.job_id IS NOT NULL THEN
    SELECT x.id, x.customer_id INTO v_site, v_customer FROM fm.jobs j JOIN fm.sites x ON x.id = j.site_id WHERE j.id = NEW.job_id;
  END IF;
  s := fm.derive_segments(NEW.entity_id, s, NEW.job_id, v_site, v_customer);
  IF given IS NOT NULL AND given <> s[1] THEN RAISE EXCEPTION 'Segment 1 is the posting''s own company' USING ERRCODE = 'check_violation'; END IF;
  why := fm.segment_problem(s);
  IF why IS NOT NULL THEN RAISE EXCEPTION 'Ledger posting "%" cannot be coded %: %', NEW.reason, fm.account_code(s[1],s[2],s[3],s[4],s[5],s[6],s[7],s[8]), why USING ERRCODE = 'check_violation'; END IF;
  NEW.seg1 := s[1]; NEW.seg3 := s[3]; NEW.seg4 := s[4]; NEW.seg5 := s[5]; NEW.seg6 := s[6]; NEW.seg7 := s[7]; NEW.seg8 := s[8];
  RETURN NEW;
END $$;
-- Named to sort after entity_fill (which sets the company) and before hash_chain (so the fingerprint covers the segments).
CREATE TRIGGER fill_segments BEFORE INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION fm.ledger_segments();

/** An invoice line is coded as the income it will post. */
CREATE FUNCTION fm.invoice_line_segments() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE
  s text[];
  i record;
  why text;
BEGIN
  SELECT entity_id, site_id, customer_id INTO i FROM fm.invoices WHERE id = NEW.invoice_id;
  s := ARRAY[NULL, (SELECT CASE job_type WHEN 'reactive' THEN '5120' ELSE '5110' END FROM fm.jobs WHERE id = NEW.job_id), NULL, NULL, NULL, NULL, NULL, NULL]::text[];
  s := fm.derive_segments(i.entity_id, s, NEW.job_id, i.site_id, i.customer_id);
  why := fm.segment_problem(s);
  IF why IS NOT NULL THEN RAISE EXCEPTION 'Invoice line cannot be coded: %', why USING ERRCODE = 'check_violation'; END IF;
  NEW.seg1 := s[1]; NEW.seg2 := s[2]; NEW.seg3 := s[3]; NEW.seg4 := s[4]; NEW.seg5 := s[5]; NEW.seg6 := s[6]; NEW.seg7 := s[7]; NEW.seg8 := s[8];
  RETURN NEW;
END $$;
CREATE TRIGGER fill_segments BEFORE INSERT ON invoice_lines FOR EACH ROW EXECUTE FUNCTION fm.invoice_line_segments();
-- (Lines written before this migration stay blank: they are frozen once approved. Approval codes the ledger either way.)

-- ------------------------------------------------------------------ readers
CREATE OR REPLACE VIEW invoice_balances AS
SELECT i.id AS invoice_id, i.invoice_number, i.customer_id, i.status, i.issue_date, i.due_date, i.gross_total,
       coalesce(sum(l.debit - l.credit) FILTER (WHERE l.account = '2210'), 0) AS outstanding,
       (i.status = 'sent' AND i.due_date < current_date
         AND coalesce(sum(l.debit - l.credit) FILTER (WHERE l.account = '2210'), 0) > 0) AS is_overdue
FROM invoices i LEFT JOIN ledger_lines l ON l.invoice_id = i.id
GROUP BY i.id;

CREATE OR REPLACE VIEW board.revenue_by_month AS
SELECT date_trunc('month', l.posted_at AT TIME ZONE 'Europe/London')::date AS month, e.code AS entity_code, e.currency,
       sum(l.credit - l.debit) FILTER (WHERE l.account = '5120')::numeric(12,2) AS reactive_revenue,
       sum(l.credit - l.debit) FILTER (WHERE l.account = '5110')::numeric(12,2) AS planned_revenue,
       sum(l.credit - l.debit)::numeric(12,2) AS total_revenue,
       sum(fm.to_gbp(l.credit - l.debit, e.currency, (l.posted_at AT TIME ZONE 'Europe/London')::date))::numeric(12,2) AS total_revenue_gbp
  FROM fm.ledger_lines l JOIN fm.legal_entities e ON e.id = l.entity_id
 WHERE l.account IN ('5120','5110')
 GROUP BY 1, 2, 3;

CREATE OR REPLACE VIEW board.ledger_by_month AS
SELECT date_trunc('month', l.posted_at AT TIME ZONE 'Europe/London')::date AS month, e.code AS entity_code, e.currency,
       l.account AS account_code, l.account_name, l.account_type,
       sum(l.debit)::numeric(12,2) AS debits, sum(l.credit)::numeric(12,2) AS credits, sum(l.debit - l.credit)::numeric(12,2) AS net_debit,
       sum(fm.to_gbp(l.debit - l.credit, e.currency, (l.posted_at AT TIME ZONE 'Europe/London')::date))::numeric(12,2) AS net_debit_gbp
  FROM fm.ledger_lines l JOIN fm.legal_entities e ON e.id = l.entity_id
 GROUP BY 1, 2, 3, 4, 5, 6;
COMMENT ON VIEW board.ledger_by_month IS 'Double-entry ledger totals by company, natural account and month, in the company currency; net_debit_gbp in pounds at each posting''s daily rate. Accounts: 2110 van stock, 2210 trade debtors, 2420 VAT input, 2510 bank GBP, 2520 bank EUR, 3110 trade creditors, 3310 VAT output, 5110 planned maintenance income, 5120 reactive works income, 6210 parts used, 6410 fuel, 6430 vehicle maintenance.';

-- ------------------------------------------------------------------ grants
GRANT SELECT ON location_points, posting_suppliers, ledger_account_map, ledger_lines TO northgate_app;
GRANT EXECUTE ON FUNCTION fm.depot_location(text), fm.supplier_code(uuid), fm.derive_segments(uuid, text[], uuid, uuid, uuid) TO northgate_app;
