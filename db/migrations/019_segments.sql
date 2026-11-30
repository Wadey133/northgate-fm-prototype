-- 019_segments: the eight nominal segments, their values and the account rules (part 3a of the finance, data, users and
-- master data work; Part 1 of the colleagues' document). The ledger itself is not changed here: that is part 3b.
--  * segment_definitions: what each slot, seg1 to seg8, holds.
--  * seg1_values to seg8_values: one table per slot, so each ledger column can later have its own foreign key. A value has
--    a parent (levels), posts or only groups others, and is never deleted, re-coded or reused: it is retired. No dots,
--    because the dot separates segments.
--  * seg2_values is the natural account list (the document's chart: 64 posting accounts); account_rules says whether each
--    account needs, allows or forbids each of seg3 to seg8, and whether seg6 must be a customer (C) or supplier (S).
--  * seg6 and seg7 codes are assigned by the database when the record they stand for is created: E employee, S supplier,
--    C customer, V van, P project, then 8 digits; K contract (8 digits) and J- job (9 digits). segment_sequences holds the
--    last number of each. A job's parent is its customer's contract, so figures roll up either way.
--  * users.employee_no (E00000001 on) for everyone except the System identity. Engineers keep their NG numbers too.
--  * segment_events: APPEND-ONLY, hash-chained (the eighth chain): values people add, rename or retire. Automatic codes are
--    not logged here: the record they stand for already says who and when, and the value cannot be changed.
--  * fm.account_code() joins eight segments with dots (a blank is an empty slot); fm.segment_problem() says why a
--    combination cannot be posted, or NULL. Part 3b calls it on every ledger line.
SET search_path = fm, public;

CREATE TABLE segment_definitions (
  slot             smallint PRIMARY KEY CHECK (slot BETWEEN 1 AND 8),
  name             text NOT NULL UNIQUE,
  holds            text NOT NULL,
  source           text NOT NULL CHECK (source IN ('list','records')),
  always_required  boolean NOT NULL
);
INSERT INTO segment_definitions (slot, name, holds, source, always_required) VALUES
  (1, 'Company', 'Legal entity. Each company keeps its own trial balance and currency.', 'records', true),
  (2, 'Natural account', 'What the money is: asset, liability, equity, income or expense. Holds the account rules.', 'list', true),
  (3, 'Cost centre', 'Who is responsible: operational team or support function.', 'list', false),
  (4, 'Location', 'Where: region and operating area.', 'list', false),
  (5, 'Service line', 'Which service.', 'list', false),
  (6, 'Sub-analysis', 'Customers, suppliers, employees, vans and projects.', 'records', false),
  (7, 'Contract or job', 'The job, under its contract.', 'records', false),
  (8, 'Intercompany', 'The partner company on an intercompany item.', 'records', false);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON segment_definitions FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();

DO $$
BEGIN
  FOR i IN 1..8 LOOP
    EXECUTE format($t$
      CREATE TABLE fm.seg%1$s_values (
        code            varchar(50) PRIMARY KEY CHECK (code ~ '^[A-Z0-9][A-Z0-9-]*$'),
        name            text NOT NULL CHECK (length(btrim(name)) >= 2),
        parent_code     varchar(50) REFERENCES fm.seg%1$s_values(code),
        posting         boolean NOT NULL DEFAULT true,
        created_at      timestamptz NOT NULL DEFAULT now(),
        created_by      uuid REFERENCES fm.users(id),
        created_device  text NOT NULL DEFAULT 'platform-core',
        retired_at      timestamptz,
        retired_by      uuid REFERENCES fm.users(id),
        CHECK (parent_code <> code),
        CHECK ((retired_at IS NULL) = (retired_by IS NULL)))$t$, i);
  END LOOP;
END $$;

ALTER TABLE seg1_values ADD COLUMN entity_id uuid UNIQUE REFERENCES legal_entities(id), ADD CHECK (posting = (entity_id IS NOT NULL));
ALTER TABLE seg8_values ADD COLUMN entity_id uuid UNIQUE REFERENCES legal_entities(id), ADD CHECK (posting = (entity_id IS NOT NULL));
ALTER TABLE seg2_values ADD COLUMN account_type text CHECK (account_type IN ('asset','liability','equity','income','expense')),
                        ADD COLUMN control text CHECK (control IN ('AR','AP')),
                        ADD CHECK (posting = (account_type IS NOT NULL));
ALTER TABLE seg6_values ADD COLUMN sub_type text NOT NULL CHECK (sub_type IN ('E','S','C','V','P')),
                        ADD COLUMN user_id uuid UNIQUE REFERENCES users(id),
                        ADD COLUMN organisation_id uuid REFERENCES registry_organisations(id),
                        ADD COLUMN van_id uuid UNIQUE REFERENCES vans(id),
                        ADD CHECK (code ~ ('^' || sub_type || '[0-9]{8}$')),
                        ADD CHECK ((user_id IS NOT NULL) = (posting AND sub_type = 'E')),
                        ADD CHECK ((organisation_id IS NOT NULL) = (posting AND sub_type IN ('C','S'))),
                        ADD CHECK ((van_id IS NOT NULL) = (posting AND sub_type = 'V')),
                        ADD UNIQUE (organisation_id, sub_type);
ALTER TABLE seg7_values ADD COLUMN sub_type text NOT NULL CHECK (sub_type IN ('J','K')),
                        ADD COLUMN job_id uuid UNIQUE REFERENCES jobs(id),
                        ADD COLUMN contract_id uuid UNIQUE REFERENCES contracts(id),
                        ADD CHECK (code ~ CASE sub_type WHEN 'J' THEN '^J-[0-9]{9}$' ELSE '^K[0-9]{8}$' END),
                        ADD CHECK ((job_id IS NOT NULL) = (posting AND sub_type = 'J')),
                        ADD CHECK ((contract_id IS NOT NULL) = (posting AND sub_type = 'K'));
CREATE INDEX seg6_values_type ON seg6_values (sub_type, code);
CREATE INDEX seg7_values_parent ON seg7_values (parent_code);

-- A value keeps its code, parent and meaning for good: only its name may change, and it may be retired once.
CREATE FUNCTION fm.segment_value_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_retired boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Segment values are never deleted (append-only): retire them instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    -- The app may add only projects to sub-analysis: every other code there is made by the database for its record.
    IF TG_TABLE_NAME = 'seg6_values' AND current_user = 'northgate_app' AND to_jsonb(NEW) ->> 'sub_type' <> 'P' THEN
      RAISE EXCEPTION 'Sub-analysis codes are made automatically from their records' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.parent_code IS NOT NULL THEN
      EXECUTE format('SELECT retired_at IS NOT NULL FROM fm.%I WHERE code = $1', TG_TABLE_NAME) INTO parent_retired USING NEW.parent_code;
      IF parent_retired THEN RAISE EXCEPTION 'The value % sits under is retired', NEW.code USING ERRCODE = 'check_violation'; END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['name','retired_at','retired_by']) <> (to_jsonb(OLD) - ARRAY['name','retired_at','retired_by']) THEN
    RAISE EXCEPTION 'A segment value cannot be changed, only renamed or retired' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.retired_at IS NOT NULL AND (NEW.retired_at, NEW.retired_by) IS DISTINCT FROM (OLD.retired_at, OLD.retired_by) THEN
    RAISE EXCEPTION 'A retired segment value stays retired' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DO $$ BEGIN
  FOR i IN 1..8 LOOP
    EXECUTE format('CREATE TRIGGER segment_value_rules BEFORE INSERT OR UPDATE OR DELETE ON fm.seg%s_values FOR EACH ROW EXECUTE FUNCTION fm.segment_value_rules()', i);
  END LOOP;
END $$;

CREATE TABLE account_rules (
  account_code  varchar(50) NOT NULL REFERENCES seg2_values(code),
  slot          smallint NOT NULL CHECK (slot BETWEEN 3 AND 8),
  rule          text NOT NULL CHECK (rule IN ('required','optional','not_used')),
  limit_type    text CHECK (limit_type IN ('C','S')),
  PRIMARY KEY (account_code, slot),
  CHECK (limit_type IS NULL OR (slot = 6 AND rule <> 'not_used'))
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON account_rules FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();

-- ------------------------------------------------------------------ the lists
INSERT INTO seg1_values (code, name, parent_code, posting, entity_id) VALUES ('GROUP', 'Northgate Group', NULL, false, NULL);
INSERT INTO seg1_values (code, name, parent_code, entity_id) SELECT replace(code, 'NGFM-', 'NFM'), name, 'GROUP', id FROM legal_entities WHERE code = 'NGFM-IE';
INSERT INTO seg1_values (code, name, parent_code, entity_id) SELECT replace(code, 'NGFM-', 'NFM'), name, 'GROUP', id FROM legal_entities WHERE code = 'NGFM-UK';
INSERT INTO seg8_values (code, name, parent_code, posting, entity_id) VALUES ('ICALL', 'Group companies', NULL, false, NULL);
INSERT INTO seg8_values (code, name, parent_code, entity_id) SELECT code, name, 'ICALL', entity_id FROM seg1_values WHERE posting;

INSERT INTO seg2_values (code, name, parent_code, posting, account_type, control) VALUES
  ('1000', 'Non-current assets', NULL, false, NULL, NULL),
  ('1100', 'Property, plant and equipment', '1000', false, NULL, NULL),
  ('1110', 'Vans and vehicles', '1100', true, 'asset', NULL),
  ('1120', 'Plant and tools', '1100', true, 'asset', NULL),
  ('1130', 'IT equipment', '1100', true, 'asset', NULL),
  ('1190', 'Accumulated depreciation', '1100', true, 'asset', NULL),
  ('1200', 'Right-of-use assets', '1000', false, NULL, NULL),
  ('1210', 'Leased vans', '1200', true, 'asset', NULL),
  ('2000', 'Current assets', NULL, false, NULL, NULL),
  ('2100', 'Inventory', '2000', false, NULL, NULL),
  ('2110', 'Van stock', '2100', true, 'asset', NULL),
  ('2130', 'Stock in transit', '2100', true, 'asset', NULL),
  ('2200', 'Trade receivables', '2000', false, NULL, NULL),
  ('2210', 'Trade debtors control', '2200', true, 'asset', 'AR'),
  ('2220', 'Retentions receivable', '2200', true, 'asset', 'AR'),
  ('2230', 'Bad debt provision', '2200', true, 'asset', NULL),
  ('2300', 'Accrued income and WIP', '2000', false, NULL, NULL),
  ('2310', 'Unbilled work (WIP)', '2300', true, 'asset', NULL),
  ('2320', 'Accrued income', '2300', true, 'asset', NULL),
  ('2400', 'Other receivables', '2000', false, NULL, NULL),
  ('2410', 'Prepayments', '2400', true, 'asset', NULL),
  ('2420', 'VAT input', '2400', true, 'asset', NULL),
  ('2430', 'Rebates receivable', '2400', true, 'asset', NULL),
  ('2440', 'Intercompany receivable', '2400', true, 'asset', NULL),
  ('2500', 'Cash and bank', '2000', false, NULL, NULL),
  ('2510', 'Bank current account GBP', '2500', true, 'asset', NULL),
  ('2520', 'Bank current account EUR', '2500', true, 'asset', NULL),
  ('2530', 'Petty cash', '2500', true, 'asset', NULL),
  ('3000', 'Current liabilities', NULL, false, NULL, NULL),
  ('3100', 'Trade payables', '3000', false, NULL, NULL),
  ('3110', 'Trade creditors control', '3100', true, 'liability', 'AP'),
  ('3120', 'Subcontractor creditors', '3100', true, 'liability', 'AP'),
  ('3130', 'Goods received not invoiced', '3100', true, 'liability', NULL),
  ('3200', 'Accruals and deferred income', '3000', false, NULL, NULL),
  ('3210', 'Accruals', '3200', true, 'liability', NULL),
  ('3220', 'Deferred income', '3200', true, 'liability', NULL),
  ('3300', 'Tax', '3000', false, NULL, NULL),
  ('3310', 'VAT output', '3300', true, 'liability', NULL),
  ('3320', 'PAYE and NI', '3300', true, 'liability', NULL),
  ('3330', 'CIS deductions payable', '3300', true, 'liability', NULL),
  ('3340', 'Corporation tax', '3300', true, 'liability', NULL),
  ('3400', 'Payroll', '3000', false, NULL, NULL),
  ('3410', 'Net wages control', '3400', true, 'liability', NULL),
  ('3420', 'Pension contributions', '3400', true, 'liability', NULL),
  ('3500', 'Intercompany payable', '3000', false, NULL, NULL),
  ('3510', 'Intercompany payable', '3500', true, 'liability', NULL),
  ('3600', 'Lease liabilities', '3000', false, NULL, NULL),
  ('3610', 'Van lease liability', '3600', true, 'liability', NULL),
  ('4000', 'Equity', NULL, false, NULL, NULL),
  ('4100', 'Share capital', '4000', true, 'equity', NULL),
  ('4200', 'Retained earnings', '4000', true, 'equity', NULL),
  ('4300', 'Translation reserve', '4000', true, 'equity', NULL),
  ('5000', 'Revenue', NULL, false, NULL, NULL),
  ('5100', 'Hard FM revenue', '5000', false, NULL, NULL),
  ('5110', 'Planned maintenance income', '5100', true, 'income', NULL),
  ('5120', 'Reactive works income', '5100', true, 'income', NULL),
  ('5130', 'Projects income', '5100', true, 'income', NULL),
  ('5200', 'Soft FM revenue', '5000', false, NULL, NULL),
  ('5210', 'Cleaning income', '5200', true, 'income', NULL),
  ('5220', 'Security income', '5200', true, 'income', NULL),
  ('5300', 'Other income', '5000', false, NULL, NULL),
  ('5310', 'Supplier rebate income', '5300', true, 'income', NULL),
  ('5320', 'Intercompany recharges', '5300', true, 'income', NULL),
  ('6000', 'Direct costs', NULL, false, NULL, NULL),
  ('6100', 'Direct labour', '6000', false, NULL, NULL),
  ('6110', 'Engineer wages', '6100', true, 'expense', NULL),
  ('6120', 'Overtime', '6100', true, 'expense', NULL),
  ('6130', 'Travel time', '6100', true, 'expense', NULL),
  ('6200', 'Materials', '6000', false, NULL, NULL),
  ('6210', 'Parts used', '6200', true, 'expense', NULL),
  ('6220', 'Consumables', '6200', true, 'expense', NULL),
  ('6230', 'Stock adjustments', '6200', true, 'expense', NULL),
  ('6300', 'Subcontract', '6000', false, NULL, NULL),
  ('6310', 'Specialist subcontractors', '6300', true, 'expense', NULL),
  ('6320', 'Agency labour', '6300', true, 'expense', NULL),
  ('6400', 'Fleet', '6000', false, NULL, NULL),
  ('6410', 'Fuel', '6400', true, 'expense', NULL),
  ('6420', 'Vehicle lease', '6400', true, 'expense', NULL),
  ('6430', 'Vehicle maintenance', '6400', true, 'expense', NULL),
  ('6440', 'Telematics', '6400', true, 'expense', NULL),
  ('6450', 'Fines and charges', '6400', true, 'expense', NULL),
  ('7000', 'Overheads', NULL, false, NULL, NULL),
  ('7100', 'Staff costs', '7000', false, NULL, NULL),
  ('7110', 'Salaries', '7100', true, 'expense', NULL),
  ('7200', 'Premises', '7000', false, NULL, NULL),
  ('7210', 'Rent and rates', '7200', true, 'expense', NULL),
  ('7300', 'Technology', '7000', false, NULL, NULL),
  ('7310', 'Software and licences', '7300', true, 'expense', NULL),
  ('7400', 'Professional fees', '7000', false, NULL, NULL),
  ('7410', 'Audit and legal', '7400', true, 'expense', NULL),
  ('7500', 'Depreciation', '7000', false, NULL, NULL),
  ('7510', 'Depreciation', '7500', true, 'expense', NULL),
  ('7900', 'Bad debts', '7000', false, NULL, NULL),
  ('7910', 'Bad debt expense', '7900', true, 'expense', NULL),
  ('8000', 'Finance and tax', NULL, false, NULL, NULL),
  ('8100', 'Interest', '8000', false, NULL, NULL),
  ('8110', 'Lease interest', '8100', true, 'expense', NULL),
  ('8200', 'Foreign exchange', '8000', false, NULL, NULL),
  ('8210', 'FX gains and losses', '8200', true, 'expense', NULL),
  ('8300', 'Taxation', '8000', false, NULL, NULL),
  ('8310', 'Corporation tax charge', '8300', true, 'expense', NULL);

INSERT INTO account_rules (account_code, slot, rule, limit_type) VALUES
  ('1110', 3, 'not_used', NULL),
  ('1110', 4, 'not_used', NULL),
  ('1110', 5, 'not_used', NULL),
  ('1110', 6, 'not_used', NULL),
  ('1110', 7, 'not_used', NULL),
  ('1110', 8, 'not_used', NULL),
  ('1120', 3, 'not_used', NULL),
  ('1120', 4, 'not_used', NULL),
  ('1120', 5, 'not_used', NULL),
  ('1120', 6, 'not_used', NULL),
  ('1120', 7, 'not_used', NULL),
  ('1120', 8, 'not_used', NULL),
  ('1130', 3, 'not_used', NULL),
  ('1130', 4, 'not_used', NULL),
  ('1130', 5, 'not_used', NULL),
  ('1130', 6, 'not_used', NULL),
  ('1130', 7, 'not_used', NULL),
  ('1130', 8, 'not_used', NULL),
  ('1190', 3, 'not_used', NULL),
  ('1190', 4, 'not_used', NULL),
  ('1190', 5, 'not_used', NULL),
  ('1190', 6, 'not_used', NULL),
  ('1190', 7, 'not_used', NULL),
  ('1190', 8, 'not_used', NULL),
  ('1210', 3, 'not_used', NULL),
  ('1210', 4, 'not_used', NULL),
  ('1210', 5, 'not_used', NULL),
  ('1210', 6, 'not_used', NULL),
  ('1210', 7, 'not_used', NULL),
  ('1210', 8, 'not_used', NULL),
  ('2110', 3, 'not_used', NULL),
  ('2110', 4, 'required', NULL),
  ('2110', 5, 'not_used', NULL),
  ('2110', 6, 'not_used', NULL),
  ('2110', 7, 'not_used', NULL),
  ('2110', 8, 'not_used', NULL),
  ('2130', 3, 'not_used', NULL),
  ('2130', 4, 'not_used', NULL),
  ('2130', 5, 'not_used', NULL),
  ('2130', 6, 'not_used', NULL),
  ('2130', 7, 'not_used', NULL),
  ('2130', 8, 'not_used', NULL),
  ('2210', 3, 'not_used', NULL),
  ('2210', 4, 'not_used', NULL),
  ('2210', 5, 'not_used', NULL),
  ('2210', 6, 'required', 'C'),
  ('2210', 7, 'optional', NULL),
  ('2210', 8, 'not_used', NULL),
  ('2220', 3, 'not_used', NULL),
  ('2220', 4, 'not_used', NULL),
  ('2220', 5, 'not_used', NULL),
  ('2220', 6, 'required', 'C'),
  ('2220', 7, 'optional', NULL),
  ('2220', 8, 'not_used', NULL),
  ('2230', 3, 'not_used', NULL),
  ('2230', 4, 'not_used', NULL),
  ('2230', 5, 'not_used', NULL),
  ('2230', 6, 'optional', NULL),
  ('2230', 7, 'not_used', NULL),
  ('2230', 8, 'not_used', NULL),
  ('2310', 3, 'not_used', NULL),
  ('2310', 4, 'not_used', NULL),
  ('2310', 5, 'not_used', NULL),
  ('2310', 6, 'required', 'C'),
  ('2310', 7, 'required', NULL),
  ('2310', 8, 'not_used', NULL),
  ('2320', 3, 'not_used', NULL),
  ('2320', 4, 'not_used', NULL),
  ('2320', 5, 'not_used', NULL),
  ('2320', 6, 'required', 'C'),
  ('2320', 7, 'optional', NULL),
  ('2320', 8, 'not_used', NULL),
  ('2410', 3, 'not_used', NULL),
  ('2410', 4, 'not_used', NULL),
  ('2410', 5, 'not_used', NULL),
  ('2410', 6, 'not_used', NULL),
  ('2410', 7, 'not_used', NULL),
  ('2410', 8, 'not_used', NULL),
  ('2420', 3, 'not_used', NULL),
  ('2420', 4, 'not_used', NULL),
  ('2420', 5, 'not_used', NULL),
  ('2420', 6, 'not_used', NULL),
  ('2420', 7, 'not_used', NULL),
  ('2420', 8, 'not_used', NULL),
  ('2430', 3, 'not_used', NULL),
  ('2430', 4, 'not_used', NULL),
  ('2430', 5, 'not_used', NULL),
  ('2430', 6, 'required', 'S'),
  ('2430', 7, 'not_used', NULL),
  ('2430', 8, 'not_used', NULL),
  ('2440', 3, 'not_used', NULL),
  ('2440', 4, 'not_used', NULL),
  ('2440', 5, 'not_used', NULL),
  ('2440', 6, 'not_used', NULL),
  ('2440', 7, 'not_used', NULL),
  ('2440', 8, 'required', NULL),
  ('2510', 3, 'not_used', NULL),
  ('2510', 4, 'not_used', NULL),
  ('2510', 5, 'not_used', NULL),
  ('2510', 6, 'not_used', NULL),
  ('2510', 7, 'not_used', NULL),
  ('2510', 8, 'not_used', NULL),
  ('2520', 3, 'not_used', NULL),
  ('2520', 4, 'not_used', NULL),
  ('2520', 5, 'not_used', NULL),
  ('2520', 6, 'not_used', NULL),
  ('2520', 7, 'not_used', NULL),
  ('2520', 8, 'not_used', NULL),
  ('2530', 3, 'not_used', NULL),
  ('2530', 4, 'not_used', NULL),
  ('2530', 5, 'not_used', NULL),
  ('2530', 6, 'not_used', NULL),
  ('2530', 7, 'not_used', NULL),
  ('2530', 8, 'not_used', NULL),
  ('3110', 3, 'not_used', NULL),
  ('3110', 4, 'not_used', NULL),
  ('3110', 5, 'not_used', NULL),
  ('3110', 6, 'required', 'S'),
  ('3110', 7, 'optional', NULL),
  ('3110', 8, 'not_used', NULL),
  ('3120', 3, 'not_used', NULL),
  ('3120', 4, 'not_used', NULL),
  ('3120', 5, 'not_used', NULL),
  ('3120', 6, 'required', 'S'),
  ('3120', 7, 'optional', NULL),
  ('3120', 8, 'not_used', NULL),
  ('3130', 3, 'not_used', NULL),
  ('3130', 4, 'not_used', NULL),
  ('3130', 5, 'not_used', NULL),
  ('3130', 6, 'optional', NULL),
  ('3130', 7, 'not_used', NULL),
  ('3130', 8, 'not_used', NULL),
  ('3210', 3, 'not_used', NULL),
  ('3210', 4, 'not_used', NULL),
  ('3210', 5, 'not_used', NULL),
  ('3210', 6, 'optional', NULL),
  ('3210', 7, 'not_used', NULL),
  ('3210', 8, 'not_used', NULL),
  ('3220', 3, 'not_used', NULL),
  ('3220', 4, 'not_used', NULL),
  ('3220', 5, 'not_used', NULL),
  ('3220', 6, 'required', 'C'),
  ('3220', 7, 'optional', NULL),
  ('3220', 8, 'not_used', NULL),
  ('3310', 3, 'not_used', NULL),
  ('3310', 4, 'not_used', NULL),
  ('3310', 5, 'not_used', NULL),
  ('3310', 6, 'not_used', NULL),
  ('3310', 7, 'not_used', NULL),
  ('3310', 8, 'not_used', NULL),
  ('3320', 3, 'not_used', NULL),
  ('3320', 4, 'not_used', NULL),
  ('3320', 5, 'not_used', NULL),
  ('3320', 6, 'not_used', NULL),
  ('3320', 7, 'not_used', NULL),
  ('3320', 8, 'not_used', NULL),
  ('3330', 3, 'not_used', NULL),
  ('3330', 4, 'not_used', NULL),
  ('3330', 5, 'not_used', NULL),
  ('3330', 6, 'not_used', NULL),
  ('3330', 7, 'not_used', NULL),
  ('3330', 8, 'not_used', NULL),
  ('3340', 3, 'not_used', NULL),
  ('3340', 4, 'not_used', NULL),
  ('3340', 5, 'not_used', NULL),
  ('3340', 6, 'not_used', NULL),
  ('3340', 7, 'not_used', NULL),
  ('3340', 8, 'not_used', NULL),
  ('3410', 3, 'not_used', NULL),
  ('3410', 4, 'not_used', NULL),
  ('3410', 5, 'not_used', NULL),
  ('3410', 6, 'not_used', NULL),
  ('3410', 7, 'not_used', NULL),
  ('3410', 8, 'not_used', NULL),
  ('3420', 3, 'not_used', NULL),
  ('3420', 4, 'not_used', NULL),
  ('3420', 5, 'not_used', NULL),
  ('3420', 6, 'not_used', NULL),
  ('3420', 7, 'not_used', NULL),
  ('3420', 8, 'not_used', NULL),
  ('3510', 3, 'not_used', NULL),
  ('3510', 4, 'not_used', NULL),
  ('3510', 5, 'not_used', NULL),
  ('3510', 6, 'not_used', NULL),
  ('3510', 7, 'not_used', NULL),
  ('3510', 8, 'required', NULL),
  ('3610', 3, 'not_used', NULL),
  ('3610', 4, 'not_used', NULL),
  ('3610', 5, 'not_used', NULL),
  ('3610', 6, 'not_used', NULL),
  ('3610', 7, 'not_used', NULL),
  ('3610', 8, 'not_used', NULL),
  ('4100', 3, 'not_used', NULL),
  ('4100', 4, 'not_used', NULL),
  ('4100', 5, 'not_used', NULL),
  ('4100', 6, 'not_used', NULL),
  ('4100', 7, 'not_used', NULL),
  ('4100', 8, 'not_used', NULL),
  ('4200', 3, 'not_used', NULL),
  ('4200', 4, 'not_used', NULL),
  ('4200', 5, 'not_used', NULL),
  ('4200', 6, 'not_used', NULL),
  ('4200', 7, 'not_used', NULL),
  ('4200', 8, 'not_used', NULL),
  ('4300', 3, 'not_used', NULL),
  ('4300', 4, 'not_used', NULL),
  ('4300', 5, 'not_used', NULL),
  ('4300', 6, 'not_used', NULL),
  ('4300', 7, 'not_used', NULL),
  ('4300', 8, 'not_used', NULL),
  ('5110', 3, 'required', NULL),
  ('5110', 4, 'required', NULL),
  ('5110', 5, 'required', NULL),
  ('5110', 6, 'required', 'C'),
  ('5110', 7, 'required', NULL),
  ('5110', 8, 'optional', NULL),
  ('5120', 3, 'required', NULL),
  ('5120', 4, 'required', NULL),
  ('5120', 5, 'required', NULL),
  ('5120', 6, 'required', 'C'),
  ('5120', 7, 'required', NULL),
  ('5120', 8, 'optional', NULL),
  ('5130', 3, 'required', NULL),
  ('5130', 4, 'required', NULL),
  ('5130', 5, 'required', NULL),
  ('5130', 6, 'required', 'C'),
  ('5130', 7, 'required', NULL),
  ('5130', 8, 'optional', NULL),
  ('5210', 3, 'required', NULL),
  ('5210', 4, 'required', NULL),
  ('5210', 5, 'required', NULL),
  ('5210', 6, 'required', 'C'),
  ('5210', 7, 'required', NULL),
  ('5210', 8, 'optional', NULL),
  ('5220', 3, 'required', NULL),
  ('5220', 4, 'required', NULL),
  ('5220', 5, 'required', NULL),
  ('5220', 6, 'required', 'C'),
  ('5220', 7, 'required', NULL),
  ('5220', 8, 'optional', NULL),
  ('5310', 3, 'required', NULL),
  ('5310', 4, 'optional', NULL),
  ('5310', 5, 'not_used', NULL),
  ('5310', 6, 'required', 'S'),
  ('5310', 7, 'not_used', NULL),
  ('5310', 8, 'not_used', NULL),
  ('5320', 3, 'required', NULL),
  ('5320', 4, 'optional', NULL),
  ('5320', 5, 'not_used', NULL),
  ('5320', 6, 'not_used', NULL),
  ('5320', 7, 'not_used', NULL),
  ('5320', 8, 'required', NULL),
  ('6110', 3, 'required', NULL),
  ('6110', 4, 'required', NULL),
  ('6110', 5, 'required', NULL),
  ('6110', 6, 'optional', NULL),
  ('6110', 7, 'required', NULL),
  ('6110', 8, 'not_used', NULL),
  ('6120', 3, 'required', NULL),
  ('6120', 4, 'required', NULL),
  ('6120', 5, 'required', NULL),
  ('6120', 6, 'optional', NULL),
  ('6120', 7, 'required', NULL),
  ('6120', 8, 'not_used', NULL),
  ('6130', 3, 'required', NULL),
  ('6130', 4, 'required', NULL),
  ('6130', 5, 'required', NULL),
  ('6130', 6, 'optional', NULL),
  ('6130', 7, 'required', NULL),
  ('6130', 8, 'not_used', NULL),
  ('6210', 3, 'required', NULL),
  ('6210', 4, 'required', NULL),
  ('6210', 5, 'required', NULL),
  ('6210', 6, 'optional', NULL),
  ('6210', 7, 'required', NULL),
  ('6210', 8, 'not_used', NULL),
  ('6220', 3, 'required', NULL),
  ('6220', 4, 'required', NULL),
  ('6220', 5, 'required', NULL),
  ('6220', 6, 'optional', NULL),
  ('6220', 7, 'required', NULL),
  ('6220', 8, 'not_used', NULL),
  ('6230', 3, 'required', NULL),
  ('6230', 4, 'required', NULL),
  ('6230', 5, 'not_used', NULL),
  ('6230', 6, 'not_used', NULL),
  ('6230', 7, 'not_used', NULL),
  ('6230', 8, 'not_used', NULL),
  ('6310', 3, 'required', NULL),
  ('6310', 4, 'required', NULL),
  ('6310', 5, 'required', NULL),
  ('6310', 6, 'required', 'S'),
  ('6310', 7, 'required', NULL),
  ('6310', 8, 'not_used', NULL),
  ('6320', 3, 'required', NULL),
  ('6320', 4, 'required', NULL),
  ('6320', 5, 'required', NULL),
  ('6320', 6, 'required', 'S'),
  ('6320', 7, 'required', NULL),
  ('6320', 8, 'not_used', NULL),
  ('6410', 3, 'required', NULL),
  ('6410', 4, 'required', NULL),
  ('6410', 5, 'not_used', NULL),
  ('6410', 6, 'optional', NULL),
  ('6410', 7, 'not_used', NULL),
  ('6410', 8, 'not_used', NULL),
  ('6420', 3, 'required', NULL),
  ('6420', 4, 'required', NULL),
  ('6420', 5, 'not_used', NULL),
  ('6420', 6, 'optional', NULL),
  ('6420', 7, 'not_used', NULL),
  ('6420', 8, 'not_used', NULL),
  ('6430', 3, 'required', NULL),
  ('6430', 4, 'required', NULL),
  ('6430', 5, 'not_used', NULL),
  ('6430', 6, 'optional', NULL),
  ('6430', 7, 'not_used', NULL),
  ('6430', 8, 'not_used', NULL),
  ('6440', 3, 'required', NULL),
  ('6440', 4, 'optional', NULL),
  ('6440', 5, 'not_used', NULL),
  ('6440', 6, 'optional', NULL),
  ('6440', 7, 'not_used', NULL),
  ('6440', 8, 'not_used', NULL),
  ('6450', 3, 'required', NULL),
  ('6450', 4, 'optional', NULL),
  ('6450', 5, 'not_used', NULL),
  ('6450', 6, 'optional', NULL),
  ('6450', 7, 'not_used', NULL),
  ('6450', 8, 'not_used', NULL),
  ('7110', 3, 'required', NULL),
  ('7110', 4, 'optional', NULL),
  ('7110', 5, 'not_used', NULL),
  ('7110', 6, 'not_used', NULL),
  ('7110', 7, 'not_used', NULL),
  ('7110', 8, 'not_used', NULL),
  ('7210', 3, 'required', NULL),
  ('7210', 4, 'optional', NULL),
  ('7210', 5, 'not_used', NULL),
  ('7210', 6, 'not_used', NULL),
  ('7210', 7, 'not_used', NULL),
  ('7210', 8, 'not_used', NULL),
  ('7310', 3, 'required', NULL),
  ('7310', 4, 'optional', NULL),
  ('7310', 5, 'not_used', NULL),
  ('7310', 6, 'not_used', NULL),
  ('7310', 7, 'not_used', NULL),
  ('7310', 8, 'optional', NULL),
  ('7410', 3, 'required', NULL),
  ('7410', 4, 'optional', NULL),
  ('7410', 5, 'not_used', NULL),
  ('7410', 6, 'not_used', NULL),
  ('7410', 7, 'not_used', NULL),
  ('7410', 8, 'not_used', NULL),
  ('7510', 3, 'required', NULL),
  ('7510', 4, 'optional', NULL),
  ('7510', 5, 'not_used', NULL),
  ('7510', 6, 'not_used', NULL),
  ('7510', 7, 'not_used', NULL),
  ('7510', 8, 'not_used', NULL),
  ('7910', 3, 'required', NULL),
  ('7910', 4, 'not_used', NULL),
  ('7910', 5, 'not_used', NULL),
  ('7910', 6, 'optional', NULL),
  ('7910', 7, 'not_used', NULL),
  ('7910', 8, 'not_used', NULL),
  ('8110', 3, 'not_used', NULL),
  ('8110', 4, 'not_used', NULL),
  ('8110', 5, 'not_used', NULL),
  ('8110', 6, 'not_used', NULL),
  ('8110', 7, 'not_used', NULL),
  ('8110', 8, 'not_used', NULL),
  ('8210', 3, 'not_used', NULL),
  ('8210', 4, 'not_used', NULL),
  ('8210', 5, 'not_used', NULL),
  ('8210', 6, 'not_used', NULL),
  ('8210', 7, 'not_used', NULL),
  ('8210', 8, 'not_used', NULL),
  ('8310', 3, 'not_used', NULL),
  ('8310', 4, 'not_used', NULL),
  ('8310', 5, 'not_used', NULL),
  ('8310', 6, 'not_used', NULL),
  ('8310', 7, 'not_used', NULL),
  ('8310', 8, 'not_used', NULL);

INSERT INTO seg3_values (code, name, parent_code, posting) VALUES
  ('1000', 'Operations', NULL, false), ('1100', 'Field engineering', '1000', false),
  ('1110', 'Engineering North', '1100', true), ('1120', 'Engineering South', '1100', true), ('1130', 'Engineering Ireland', '1100', true),
  ('1200', 'Helpdesk', '1000', true), ('1300', 'Planning and scheduling', '1000', true),
  ('2000', 'Support functions', NULL, false), ('2100', 'Finance', '2000', true), ('2200', 'People', '2000', true),
  ('2300', 'Technology', '2000', true), ('2400', 'Fleet management', '2000', true), ('2500', 'Procurement', '2000', true);

-- The document's locations, extended to every depot.
INSERT INTO seg4_values (code, name, parent_code, posting) VALUES
  ('UK00', 'United Kingdom', NULL, false), ('IE00', 'Ireland', NULL, false),
  ('NTH0', 'North', 'UK00', false), ('MID0', 'Midlands', 'UK00', false), ('STH0', 'South', 'UK00', false), ('SCO0', 'Scotland', 'UK00', false), ('WAL0', 'Wales', 'UK00', false),
  ('NE01', 'Newcastle', 'NTH0', true), ('LE01', 'Leeds', 'NTH0', true), ('MA01', 'Manchester', 'NTH0', true), ('WA01', 'Wakefield', 'NTH0', true),
  ('YO01', 'York', 'NTH0', true), ('HU01', 'Hull', 'NTH0', true), ('SH01', 'Sheffield', 'NTH0', true), ('TE01', 'Teesside', 'NTH0', true), ('LI01', 'Liverpool', 'NTH0', true),
  ('BI01', 'Birmingham', 'MID0', true), ('NO01', 'Nottingham', 'MID0', true), ('LC01', 'Leicester', 'MID0', true),
  ('LO01', 'London North', 'STH0', true), ('LO02', 'London South', 'STH0', true), ('BR01', 'Bristol', 'STH0', true), ('SO01', 'Southampton', 'STH0', true), ('NR01', 'Norwich', 'STH0', true),
  ('GL01', 'Glasgow', 'SCO0', true), ('ED01', 'Edinburgh', 'SCO0', true), ('CA01', 'Cardiff', 'WAL0', true),
  ('DU01', 'Dublin', 'IE00', true), ('CK01', 'Cork', 'IE00', true);

INSERT INTO seg5_values (code, name, parent_code, posting) VALUES
  ('HFM', 'Hard FM', NULL, false), ('SFM', 'Soft FM', NULL, false), ('PRJ', 'Projects', NULL, false), ('ENE', 'Energy and sustainability', NULL, false),
  ('MEC', 'Mechanical and electrical', 'HFM', true), ('FIR', 'Fire and security systems', 'HFM', true), ('LIF', 'Lifts and escalators', 'HFM', true), ('FAB', 'Building fabric', 'HFM', true),
  ('CLN', 'Cleaning', 'SFM', true), ('SEC', 'Security services', 'SFM', true), ('FIT', 'Fit-out', 'PRJ', true), ('LCR', 'Lifecycle replacement', 'PRJ', true), ('EMG', 'Energy management', 'ENE', true);

INSERT INTO seg6_values (code, name, posting, sub_type) VALUES
  ('C00000000', 'Customers', false, 'C'), ('S00000000', 'Suppliers', false, 'S'), ('E00000000', 'Employees', false, 'E'), ('V00000000', 'Vans', false, 'V'), ('P00000000', 'Projects', false, 'P');
INSERT INTO seg7_values (code, name, posting, sub_type) VALUES ('K00000000', 'Contracts', false, 'K'), ('J-000000000', 'Jobs without a contract', false, 'J');

-- ------------------------------------------------------------------ automatic codes
CREATE TABLE segment_sequences (
  sub_type  text PRIMARY KEY CHECK (sub_type IN ('E','S','C','V','P','K','J')),
  last_no   bigint NOT NULL DEFAULT 0
);
INSERT INTO segment_sequences (sub_type) VALUES ('E'), ('S'), ('C'), ('V'), ('P'), ('K'), ('J');

/** The next code of a type. The row lock keeps codes in order with none repeated. */
CREATE FUNCTION fm.next_segment_code(p_type text) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
  UPDATE fm.segment_sequences SET last_no = last_no + 1 WHERE sub_type = p_type
  RETURNING CASE WHEN p_type = 'J' THEN 'J-' || lpad(last_no::text, 9, '0') ELSE p_type || lpad(last_no::text, 8, '0') END
$$;
REVOKE EXECUTE ON FUNCTION fm.next_segment_code(text) FROM PUBLIC;

ALTER TABLE users ADD COLUMN employee_no varchar(50) UNIQUE CHECK (employee_no ~ '^E[0-9]{8}$');
CREATE FUNCTION fm.user_employee_no() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.employee_no := CASE WHEN NEW.role IN ('admin','system') THEN NULL ELSE fm.next_segment_code('E') END;
  ELSIF OLD.employee_no IS NOT NULL AND NEW.employee_no IS DISTINCT FROM OLD.employee_no THEN
    RAISE EXCEPTION 'An employee number cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

/** The segment value for a new record: one code each, made by the database. */
CREATE FUNCTION fm.segment_value_for_record() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE t text;
BEGIN
  IF TG_TABLE_NAME = 'users' THEN
    IF TG_OP = 'UPDATE' THEN UPDATE fm.seg6_values SET name = NEW.display_name WHERE user_id = NEW.id AND name <> NEW.display_name; RETURN NULL; END IF;
    IF NEW.employee_no IS NOT NULL THEN
      INSERT INTO fm.seg6_values (code, name, parent_code, sub_type, user_id, created_at) VALUES (NEW.employee_no, NEW.display_name, 'E00000000', 'E', NEW.id, NEW.created_at);
    END IF;
  ELSIF TG_TABLE_NAME = 'registry_organisations' THEN
    UPDATE fm.seg6_values SET name = NEW.name WHERE organisation_id = NEW.id AND name <> NEW.name;
  ELSIF TG_TABLE_NAME = 'organisation_roles' THEN
    t := CASE NEW.role WHEN 'customer' THEN 'C' ELSE 'S' END;
    INSERT INTO fm.seg6_values (code, name, parent_code, sub_type, organisation_id, created_at, created_by, created_device)
      SELECT fm.next_segment_code(t), o.name, t || '00000000', t, o.id, NEW.starts_at, NEW.created_by, NEW.created_device FROM fm.registry_organisations o WHERE o.id = NEW.organisation_id;
  ELSIF TG_TABLE_NAME = 'vans' THEN
    INSERT INTO fm.seg6_values (code, name, parent_code, sub_type, van_id, created_at) VALUES (fm.next_segment_code('V'), NEW.registration, 'V00000000', 'V', NEW.id, NEW.created_at);
  ELSIF TG_TABLE_NAME = 'contracts' THEN
    INSERT INTO fm.seg7_values (code, name, parent_code, sub_type, contract_id, created_at)
      SELECT fm.next_segment_code('K'), NEW.reference || ', ' || c.organisation_name, 'K00000000', 'K', NEW.id, NEW.created_at FROM fm.customers c WHERE c.id = NEW.customer_id;
  ELSIF TG_TABLE_NAME = 'jobs' THEN
    INSERT INTO fm.seg7_values (code, name, parent_code, sub_type, job_id, created_at, created_by)
      VALUES (fm.next_segment_code('J'), NEW.reference || ', ' || NEW.title,
              coalesce((SELECT v.code FROM fm.sites s JOIN fm.contracts k ON k.customer_id = s.customer_id JOIN fm.seg7_values v ON v.contract_id = k.id
                         WHERE s.id = NEW.site_id ORDER BY k.starts_on DESC, v.code LIMIT 1), 'J-000000000'), 'J', NEW.id, NEW.created_at, NEW.created_by);
  END IF;
  RETURN NULL;
END $$;

-- Existing records (an upgrade rather than a fresh seed), in the order they were created.
DO $$
DECLARE r record; t text;
BEGIN
  FOR r IN SELECT id, display_name, created_at FROM fm.users WHERE role NOT IN ('admin','system') ORDER BY created_at, display_name, id LOOP
    UPDATE fm.users SET employee_no = fm.next_segment_code('E') WHERE id = r.id;
    INSERT INTO fm.seg6_values (code, name, parent_code, sub_type, user_id, created_at) SELECT employee_no, r.display_name, 'E00000000', 'E', r.id, r.created_at FROM fm.users WHERE id = r.id;
  END LOOP;
  FOR r IN SELECT o.id, o.name, x.role, x.starts_at FROM fm.organisation_roles x JOIN fm.registry_organisations o ON o.id = x.organisation_id ORDER BY x.starts_at, o.name, x.role LOOP
    t := CASE r.role WHEN 'customer' THEN 'C' ELSE 'S' END;
    INSERT INTO fm.seg6_values (code, name, parent_code, sub_type, organisation_id, created_at) VALUES (fm.next_segment_code(t), r.name, t || '00000000', t, r.id, r.starts_at);
  END LOOP;
  FOR r IN SELECT id, registration, created_at FROM fm.vans ORDER BY created_at, registration LOOP
    INSERT INTO fm.seg6_values (code, name, parent_code, sub_type, van_id, created_at) VALUES (fm.next_segment_code('V'), r.registration, 'V00000000', 'V', r.id, r.created_at);
  END LOOP;
  FOR r IN SELECT k.id, k.reference, c.organisation_name, k.created_at FROM fm.contracts k JOIN fm.customers c ON c.id = k.customer_id ORDER BY k.reference LOOP
    INSERT INTO fm.seg7_values (code, name, parent_code, sub_type, contract_id, created_at) VALUES (fm.next_segment_code('K'), r.reference || ', ' || r.organisation_name, 'K00000000', 'K', r.id, r.created_at);
  END LOOP;
  FOR r IN SELECT j.id, j.reference, j.title, j.created_at, j.site_id FROM fm.jobs j ORDER BY j.reference LOOP
    INSERT INTO fm.seg7_values (code, name, parent_code, sub_type, job_id, created_at)
      VALUES (fm.next_segment_code('J'), r.reference || ', ' || r.title,
              coalesce((SELECT v.code FROM fm.sites s JOIN fm.contracts k ON k.customer_id = s.customer_id JOIN fm.seg7_values v ON v.contract_id = k.id
                         WHERE s.id = r.site_id ORDER BY k.starts_on DESC, v.code LIMIT 1), 'J-000000000'), 'J', r.id, r.created_at);
  END LOOP;
END $$;
ALTER TABLE users ADD CONSTRAINT users_employee_no_required CHECK (role IN ('admin','system') OR employee_no IS NOT NULL);

CREATE TRIGGER employee_no BEFORE INSERT OR UPDATE OF employee_no ON users FOR EACH ROW EXECUTE FUNCTION fm.user_employee_no();
CREATE TRIGGER segment_value AFTER INSERT OR UPDATE OF display_name ON users FOR EACH ROW EXECUTE FUNCTION fm.segment_value_for_record();
CREATE TRIGGER segment_value AFTER UPDATE OF name ON registry_organisations FOR EACH ROW EXECUTE FUNCTION fm.segment_value_for_record();
CREATE TRIGGER segment_value AFTER INSERT ON organisation_roles FOR EACH ROW EXECUTE FUNCTION fm.segment_value_for_record();
CREATE TRIGGER segment_value AFTER INSERT ON vans FOR EACH ROW EXECUTE FUNCTION fm.segment_value_for_record();
CREATE TRIGGER segment_value AFTER INSERT ON contracts FOR EACH ROW EXECUTE FUNCTION fm.segment_value_for_record();
CREATE TRIGGER segment_value AFTER INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION fm.segment_value_for_record();

-- A project (P) is added by a person, but its code still comes from the sequence.
CREATE FUNCTION fm.project_code() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
BEGIN
  IF NEW.sub_type = 'P' AND NEW.posting THEN NEW.code := fm.next_segment_code('P'); NEW.parent_code := 'P00000000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a_project_code BEFORE INSERT ON seg6_values FOR EACH ROW EXECUTE FUNCTION fm.project_code();

-- ------------------------------------------------------------------ the dotted code, and why a combination cannot be posted
CREATE FUNCTION fm.account_code(s1 text, s2 text, s3 text, s4 text, s5 text, s6 text, s7 text, s8 text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT coalesce(s1,'') || '.' || coalesce(s2,'') || '.' || coalesce(s3,'') || '.' || coalesce(s4,'') || '.' || coalesce(s5,'') || '.' || coalesce(s6,'') || '.' || coalesce(s7,'') || '.' || coalesce(s8,'')
$$;

CREATE FUNCTION fm.segment_problem(p text[]) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE
  s text[];
  v record;
  d record;
  r record;
BEGIN
  IF coalesce(array_length(p, 1), 0) <> 8 THEN RETURN 'An account code has eight segments (seven dots)'; END IF;
  FOR i IN 1..8 LOOP s[i] := nullif(p[i], ''); END LOOP;
  FOR d IN SELECT slot, name, always_required FROM fm.segment_definitions ORDER BY slot LOOP
    IF s[d.slot] IS NULL THEN
      IF d.always_required THEN RETURN format('%s (segment %s) is always required', d.name, d.slot); END IF;
      CONTINUE;
    END IF;
    EXECUTE format('SELECT posting, retired_at FROM fm.seg%s_values WHERE code = $1', d.slot) INTO v USING s[d.slot];
    IF v.posting IS NULL THEN RETURN format('%s %s does not exist', d.name, s[d.slot]); END IF;
    IF NOT v.posting THEN RETURN format('%s %s is a summary value: it groups others and cannot be posted to', d.name, s[d.slot]); END IF;
    IF v.retired_at IS NOT NULL THEN RETURN format('%s %s is retired', d.name, s[d.slot]); END IF;
  END LOOP;
  FOR r IN SELECT a.slot, a.rule, a.limit_type, sd.name FROM fm.account_rules a JOIN fm.segment_definitions sd ON sd.slot = a.slot WHERE a.account_code = s[2] ORDER BY a.slot LOOP
    IF r.rule = 'required' AND s[r.slot] IS NULL THEN RETURN format('Account %s needs a %s', s[2], CASE r.limit_type WHEN 'C' THEN 'customer' WHEN 'S' THEN 'supplier' ELSE lower(r.name) END); END IF;
    IF r.rule = 'not_used' AND s[r.slot] IS NOT NULL THEN RETURN format('Account %s does not use %s', s[2], lower(r.name)); END IF;
    IF r.limit_type IS NOT NULL AND s[r.slot] IS NOT NULL AND left(s[r.slot], 1) <> r.limit_type THEN
      RETURN format('Account %s takes a %s in %s', s[2], CASE r.limit_type WHEN 'C' THEN 'customer' ELSE 'supplier' END, lower(r.name));
    END IF;
  END LOOP;
  IF s[8] = s[1] THEN RETURN 'The intercompany partner cannot be the posting company'; END IF;
  RETURN NULL;
END $$;

CREATE VIEW segment_values AS
            SELECT 1 AS slot, code, name, parent_code, posting, created_at, retired_at, NULL::text AS sub_type FROM seg1_values
  UNION ALL SELECT 2, code, name, parent_code, posting, created_at, retired_at, account_type FROM seg2_values
  UNION ALL SELECT 3, code, name, parent_code, posting, created_at, retired_at, NULL FROM seg3_values
  UNION ALL SELECT 4, code, name, parent_code, posting, created_at, retired_at, NULL FROM seg4_values
  UNION ALL SELECT 5, code, name, parent_code, posting, created_at, retired_at, NULL FROM seg5_values
  UNION ALL SELECT 6, code, name, parent_code, posting, created_at, retired_at, sub_type FROM seg6_values
  UNION ALL SELECT 7, code, name, parent_code, posting, created_at, retired_at, sub_type FROM seg7_values
  UNION ALL SELECT 8, code, name, parent_code, posting, created_at, retired_at, NULL FROM seg8_values;

-- ------------------------------------------------------------------ the segment log (eighth hash chain)
CREATE TABLE segment_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq              bigint UNIQUE,
  event_type       text NOT NULL CHECK (event_type IN ('value_added','value_renamed','value_retired')),
  slot             smallint NOT NULL REFERENCES segment_definitions(slot),
  code             varchar(50) NOT NULL,
  occurred_at      timestamptz NOT NULL,
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  prev_hash        text,
  hash             text
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON segment_events FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON segment_events FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
ALTER TABLE chain_heads DROP CONSTRAINT chain_heads_table_name_check;
ALTER TABLE chain_heads ADD CONSTRAINT chain_heads_table_name_check
  CHECK (table_name IN ('job_events','ledger_entries','stock_movements','van_events','import_events','access_events','registry_events','segment_events'));
INSERT INTO chain_heads (table_name) VALUES ('segment_events');
CREATE TRIGGER hash_chain BEFORE INSERT ON segment_events FOR EACH ROW EXECUTE FUNCTION fm.chain_row();
ALTER TABLE segment_events ALTER COLUMN seq SET NOT NULL, ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;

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
  IF p_table NOT IN ('job_events','ledger_entries','stock_movements','van_events','import_events','access_events','registry_events','segment_events') THEN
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

CREATE TRIGGER notify_live AFTER INSERT ON segment_events FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

-- ------------------------------------------------------------------ grants (people add values to the lists and projects only)
GRANT SELECT ON segment_definitions, account_rules, segment_values, segment_events, seg1_values, seg2_values, seg3_values, seg4_values, seg5_values, seg6_values, seg7_values, seg8_values TO northgate_app;
GRANT INSERT ON seg2_values, seg3_values, seg4_values, seg5_values, seg6_values, account_rules, segment_events TO northgate_app;
GRANT UPDATE (name, retired_at, retired_by) ON seg2_values, seg3_values, seg4_values, seg5_values, seg6_values TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON segment_events, account_rules FROM northgate_app;
GRANT EXECUTE ON FUNCTION fm.account_code(text, text, text, text, text, text, text, text), fm.segment_problem(text[]) TO northgate_app;
