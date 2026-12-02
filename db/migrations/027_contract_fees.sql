-- 027_contract_fees: monthly contract fees on invoices (step 1 of putting the books at the scale of the company).
-- Most of a facilities management company's income is a fixed monthly fee for planned maintenance under each contract;
-- reactive jobs are on top. Until now every invoice line had to come from a job.
--  * contracts.monthly_fee (0 = no fee: the existing contracts bill by the job, as before) and contracts.service_line
--    (seg5: which service the contract is for; the existing contracts are mechanical and electrical, MEC).
--  * invoice_lines: a 'contract_fee' line has no job, event or stock movement; its evidence is the contract and the month
--    (contract_id, period_month). One fee per contract per month. A fee line's contract must be its invoice's contract,
--    and an invoice is either fees or work, never both.
--  * The line is coded like any other: income by the contract's service line (5110 hard FM, 5210 cleaning, 5220
--    security), cost centre and location from the invoice's site, the customer, and the contract in seg7.
--  * No existing row changes: the existing contracts get a fee of 0 and service line MEC.
SET search_path = fm, public;

ALTER TABLE contracts
  ADD COLUMN monthly_fee numeric(12,2) NOT NULL DEFAULT 0 CHECK (monthly_fee >= 0),
  ADD COLUMN service_line varchar(50) NOT NULL DEFAULT 'MEC' REFERENCES seg5_values(code);

ALTER TABLE invoice_lines
  ALTER COLUMN job_id DROP NOT NULL,
  ADD COLUMN contract_id uuid REFERENCES contracts(id),
  ADD COLUMN period_month date CHECK (extract(day FROM period_month) = 1),
  DROP CONSTRAINT invoice_lines_line_type_check,
  DROP CONSTRAINT invoice_lines_check1,
  DROP CONSTRAINT invoice_lines_check3;
ALTER TABLE invoice_lines
  ADD CONSTRAINT invoice_lines_line_type_check CHECK (line_type IN ('labour','callout','parts','contract_fee')),
  -- Work lines cite a job and its evidence, as before; a fee line cites its contract and month and nothing else.
  ADD CONSTRAINT invoice_lines_evidence CHECK (CASE WHEN line_type = 'contract_fee'
    THEN job_id IS NULL AND job_event_id IS NULL AND stock_movement_id IS NULL AND contract_id IS NOT NULL AND period_month IS NOT NULL
    ELSE job_id IS NOT NULL AND contract_id IS NULL AND period_month IS NULL AND (job_event_id IS NOT NULL OR stock_movement_id IS NOT NULL)
         AND (line_type = 'parts' OR job_event_id IS NOT NULL) END);
CREATE UNIQUE INDEX invoice_lines_one_fee_a_month ON invoice_lines (contract_id, period_month) WHERE line_type = 'contract_fee';

-- As in 020, with the fee line: its account from the contract's service line, its codes from the invoice's site and contract.
CREATE OR REPLACE FUNCTION fm.invoice_line_segments() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE
  s text[];
  i record;
  k record;
  why text;
  region text;
BEGIN
  SELECT entity_id, site_id, customer_id, contract_id INTO i FROM fm.invoices WHERE id = NEW.invoice_id;
  IF EXISTS (SELECT 1 FROM fm.invoice_lines l WHERE l.invoice_id = NEW.invoice_id AND l.id <> NEW.id AND (l.line_type = 'contract_fee') <> (NEW.line_type = 'contract_fee')) THEN
    RAISE EXCEPTION 'An invoice is for contract fees or for work, not both' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.line_type = 'contract_fee' THEN
    SELECT c.id, c.service_line, v.code AS seg7 INTO k FROM fm.contracts c LEFT JOIN fm.seg7_values v ON v.contract_id = c.id WHERE c.id = NEW.contract_id;
    IF k.id IS DISTINCT FROM i.contract_id THEN
      RAISE EXCEPTION 'A contract fee belongs on an invoice for the same contract' USING ERRCODE = 'check_violation';
    END IF;
    s := ARRAY[NULL, CASE k.service_line WHEN 'CLN' THEN '5210' WHEN 'SEC' THEN '5220' ELSE '5110' END, NULL, (SELECT location_code FROM fm.sites WHERE id = i.site_id), k.service_line, NULL, k.seg7, NULL]::text[];
    region := (SELECT parent_code FROM fm.seg4_values WHERE code = s[4]);
    s[3] := CASE WHEN region = 'IE00' THEN '1130' WHEN region IN ('NTH0','SCO0') THEN '1110' WHEN region IN ('MID0','STH0','WAL0') THEN '1120' END;
  ELSE
    s := ARRAY[NULL, (SELECT CASE job_type WHEN 'reactive' THEN '5120' ELSE '5110' END FROM fm.jobs WHERE id = NEW.job_id), NULL, NULL, NULL, NULL, NULL, NULL]::text[];
  END IF;
  s := fm.derive_segments(i.entity_id, s, NEW.job_id, i.site_id, i.customer_id);
  why := fm.segment_problem(s);
  IF why IS NOT NULL THEN RAISE EXCEPTION 'Invoice line cannot be coded: %', why USING ERRCODE = 'check_violation'; END IF;
  NEW.seg1 := s[1]; NEW.seg2 := s[2]; NEW.seg3 := s[3]; NEW.seg4 := s[4]; NEW.seg5 := s[5]; NEW.seg6 := s[6]; NEW.seg7 := s[7]; NEW.seg8 := s[8];
  RETURN NEW;
END $$;

