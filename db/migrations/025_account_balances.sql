-- 025_account_balances: monthly balances kept by the database and proved against the ledger (Prompt 20a; Part 1 of the
-- colleagues' document).
--  * ledger_entries.journal_type: what kind of posting a line is, set by whatever makes it. Versioned fingerprint, as in 012 and
--    020: rows from before this migration (hash_version NULL, 2 or 3) are verified without it and are not rewritten; their type
--    is worked out from their wording (fm.old_journal_type). New rows are version 4 and must have one. A posting group has
--    one type, and a reversal takes the type of what it reverses, so it cancels within its type.
--  * account_balances: one row per month, company, journal type and segment combination, in the company's own currency. No
--    pounds: a monthly total cannot convert each posting at its own day's rate. Written only by the trigger on ledger_entries.
--  * fm.verify_balances(): every balance compared with the ledger, both ways. fm.rebuild_balances(): remakes the table from the
--    ledger, for the database owner only.
SET search_path = fm, public;

-- ------------------------------------------------------------------ the journal type
CREATE TABLE journal_types (
  code  text PRIMARY KEY CHECK (code ~ '^[A-Z]{3}$'),
  name  text NOT NULL,
  sort  int NOT NULL
);
INSERT INTO journal_types VALUES ('SAL','Sales invoices',1), ('REC','Receipts from customers',2), ('PUR','Purchase invoices',3), ('PAY','Payments to suppliers',4),
  ('FUE','Fuel statements',5), ('STK','Parts and van stock',6), ('FLT','Fleet repairs',7), ('JNL','Journals',8), ('UNK','Unknown (from before types)',9);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON journal_types FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();

ALTER TABLE ledger_entries ADD COLUMN journal_type text REFERENCES journal_types(code);
ALTER TABLE ledger_entries ALTER COLUMN hash_version SET DEFAULT 4;
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_hash_version, DROP CONSTRAINT ledger_entries_coded;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_hash_version CHECK (hash_version IS NULL OR hash_version IN (2, 3, 4));
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_coded CHECK (
  CASE WHEN coalesce(hash_version, 0) >= 3 THEN seg1 IS NOT NULL AND seg2 IS NOT NULL AND account_code IS NULL
       ELSE account_code IS NOT NULL AND seg1 IS NULL AND seg2 IS NULL END);
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_typed CHECK ((hash_version IS NOT DISTINCT FROM 4) = (journal_type IS NOT NULL) AND journal_type IS DISTINCT FROM 'UNK');

-- Versioned fingerprint: what each version of a row was hashed with. (As in 021, with version 3 ledger rows.)
CREATE OR REPLACE FUNCTION fm.hash_input(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN NOT j ? 'hash_version' THEN j - 'hash'
    WHEN j ->> 'hash_version' IS NULL THEN j - ARRAY['hash','hash_version','entity_id','seg1','seg2','seg3','seg4','seg5','seg6','seg7','seg8','reverses_group','lookup_term','journal_type']
    WHEN j ->> 'hash_version' = '2' THEN j - ARRAY['hash','seg1','seg2','seg3','seg4','seg5','seg6','seg7','seg8','reverses_group','journal_type']
    WHEN j ->> 'hash_version' = '3' THEN j - ARRAY['hash','journal_type']
    ELSE j - 'hash' END
$$;

-- As in 020, but every new row is version 4.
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
  NEW.hash_version := 4;
  RETURN NEW;
END $$;

/** The type of a posting from before types, from its wording (the only thing that says). */
CREATE FUNCTION fm.old_journal_type(p_reason text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_reason LIKE 'Invoice %' OR p_reason LIKE 'Reversal: approval of %' THEN 'SAL'
    WHEN p_reason LIKE 'Payment received for %' THEN 'REC'
    WHEN p_reason LIKE 'Purchase invoice NGP-%' OR p_reason LIKE 'Reversal of NGP-%' THEN 'PUR'
    WHEN p_reason LIKE 'Journal JNL-%' OR p_reason LIKE 'Reversal of JNL-%' THEN 'JNL'
    WHEN p_reason LIKE 'Fuel card statement %' OR p_reason LIKE 'Reversal of IMP-%' THEN 'FUE'
    WHEN p_reason LIKE 'Supplier payment%' OR p_reason LIKE 'Fleet suppliers paid%' OR p_reason LIKE '% paid: statement IMP-%' THEN 'PAY'
    WHEN p_reason LIKE 'Fleet repairs and servicing %' OR p_reason LIKE 'WO-%' THEN 'FLT'
    WHEN p_reason LIKE 'Materials used on job%' OR p_reason LIKE 'Weekly restock,%' OR p_reason LIKE 'Opening stock for %' OR p_reason LIKE 'Trade counter collection,%' OR p_reason LIKE 'Top-up,%' THEN 'STK'
    ELSE 'UNK' END
$$;

CREATE FUNCTION fm.ledger_journal_type() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE
  other text;
BEGIN
  IF NEW.reverses_group IS NOT NULL THEN
    other := (SELECT coalesce(l.journal_type, fm.old_journal_type(l.reason)) FROM fm.ledger_entries l WHERE l.entry_group = NEW.reverses_group ORDER BY l.seq LIMIT 1);
    IF NEW.journal_type IS NULL THEN NEW.journal_type := other; END IF;
    IF NEW.journal_type IS DISTINCT FROM other THEN RAISE EXCEPTION 'A reversal takes the journal type of what it reverses (%)', other USING ERRCODE = 'check_violation'; END IF;
  END IF;
  IF NEW.journal_type IS NULL THEN RAISE EXCEPTION 'Ledger posting "%" needs a journal type', NEW.reason USING ERRCODE = 'not_null_violation'; END IF;
  IF EXISTS (SELECT 1 FROM fm.ledger_entries l WHERE l.entry_group = NEW.entry_group AND l.journal_type <> NEW.journal_type) THEN
    RAISE EXCEPTION 'A posting has one journal type' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
-- Named to sort after fill_segments and before hash_chain (so the fingerprint covers the type).
CREATE TRIGGER fill_type BEFORE INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION fm.ledger_journal_type();

-- Every line, old or new, with its type. (As in 020, with journal_type added at the end.)
CREATE OR REPLACE VIEW ledger_lines AS
SELECT l.id, l.seq, l.entry_group, l.account_code, l.debit, l.credit, l.job_id, l.invoice_id, l.reason, l.posted_at, l.user_id, l.device_id, l.idempotency_key, l.recorded_at, l.prev_hash, l.hash,
       l.entity_id, l.hash_version, l.seg1, l.seg2, l.seg3, l.seg4, l.seg5, l.seg6, l.seg7, l.seg8, l.reverses_group,
       coalesce(l.seg1, s1.code) AS company, a.code::text AS account, a.name AS account_name, a.account_type,
       fm.account_code(coalesce(l.seg1, s1.code), a.code, l.seg3, l.seg4, l.seg5, l.seg6, l.seg7, l.seg8) AS code,
       coalesce(l.journal_type, fm.old_journal_type(l.reason)) AS journal_type
  FROM ledger_entries l
  JOIN seg1_values s1 ON s1.entity_id = l.entity_id
  LEFT JOIN ledger_account_map m ON m.old_code = l.account_code AND m.entity_id = l.entity_id
  JOIN seg2_values a ON a.code = coalesce(l.seg2, m.seg2);

-- ------------------------------------------------------------------ the balances
CREATE TABLE account_balances (
  month         date NOT NULL CHECK (extract(day FROM month) = 1),
  entity_id     uuid NOT NULL REFERENCES legal_entities(id),
  journal_type  text NOT NULL REFERENCES journal_types(code),
  seg1          varchar(50) NOT NULL REFERENCES seg1_values(code),
  seg2          varchar(50) NOT NULL REFERENCES seg2_values(code),
  seg3          varchar(50) REFERENCES seg3_values(code),
  seg4          varchar(50) REFERENCES seg4_values(code),
  seg5          varchar(50) REFERENCES seg5_values(code),
  seg6          varchar(50) REFERENCES seg6_values(code),
  seg7          varchar(50) REFERENCES seg7_values(code),
  seg8          varchar(50) REFERENCES seg8_values(code),
  debit         numeric(14,2) NOT NULL,
  credit        numeric(14,2) NOT NULL,
  lines         int NOT NULL CHECK (lines > 0),
  CONSTRAINT account_balances_key UNIQUE NULLS NOT DISTINCT (month, entity_id, journal_type, seg1, seg2, seg3, seg4, seg5, seg6, seg7, seg8)
);
CREATE INDEX account_balances_account ON account_balances (entity_id, seg2, month);

-- The month a line belongs to: London time, as everywhere else.
CREATE FUNCTION fm.ledger_month(p_at timestamptz) RETURNS date LANGUAGE sql STABLE AS $$ SELECT date_trunc('month', p_at AT TIME ZONE 'Europe/London')::date $$;

-- Only the ledger's own trigger writes here, or the owner's rebuild. Nobody else, the owner included.
CREATE FUNCTION fm.balances_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('fm.balances_writer', true) IS DISTINCT FROM 'ledger' THEN
    RAISE EXCEPTION 'Balances are kept by the database from the ledger: they cannot be written directly' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER balances_guard BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON account_balances FOR EACH STATEMENT EXECUTE FUNCTION fm.balances_guard();

-- Ledger writes already wait for each other (the hash chain's lock), so balances cannot be updated out of step or deadlock.
CREATE FUNCTION fm.balances_add() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
BEGIN
  PERFORM set_config('fm.balances_writer', 'ledger', true);
  INSERT INTO fm.account_balances AS b (month, entity_id, journal_type, seg1, seg2, seg3, seg4, seg5, seg6, seg7, seg8, debit, credit, lines)
    SELECT fm.ledger_month(l.posted_at), l.entity_id, l.journal_type, l.company, l.account, l.seg3, l.seg4, l.seg5, l.seg6, l.seg7, l.seg8, l.debit, l.credit, 1
      FROM fm.ledger_lines l WHERE l.id = NEW.id
    ON CONFLICT ON CONSTRAINT account_balances_key DO UPDATE SET debit = b.debit + EXCLUDED.debit, credit = b.credit + EXCLUDED.credit, lines = b.lines + 1;
  PERFORM set_config('fm.balances_writer', '', true);
  RETURN NULL;
END $$;
CREATE TRIGGER keep_balances AFTER INSERT ON ledger_entries FOR EACH ROW EXECUTE FUNCTION fm.balances_add();

CREATE FUNCTION fm.rebuild_balances() RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  LOCK TABLE fm.ledger_entries IN SHARE ROW EXCLUSIVE MODE;
  PERFORM set_config('fm.balances_writer', 'ledger', true);
  DELETE FROM fm.account_balances;
  INSERT INTO fm.account_balances (month, entity_id, journal_type, seg1, seg2, seg3, seg4, seg5, seg6, seg7, seg8, debit, credit, lines)
    SELECT fm.ledger_month(l.posted_at), l.entity_id, l.journal_type, l.company, l.account, l.seg3, l.seg4, l.seg5, l.seg6, l.seg7, l.seg8, sum(l.debit), sum(l.credit), count(*)
      FROM fm.ledger_lines l GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('fm.balances_writer', '', true);
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION fm.rebuild_balances() FROM PUBLIC;

/** Do the balances equal the ledger? Every row compared, both ways. */
CREATE FUNCTION fm.verify_balances() RETURNS TABLE (rows_checked bigint, valid boolean, differences bigint, problem text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
  WITH ledger AS (
    SELECT fm.ledger_month(l.posted_at) AS month, l.entity_id, l.journal_type, l.company::text AS seg1, l.account AS seg2, l.seg3::text, l.seg4::text, l.seg5::text, l.seg6::text, l.seg7::text, l.seg8::text,
           sum(l.debit)::numeric(14,2) AS debit, sum(l.credit)::numeric(14,2) AS credit, count(*)::int AS lines
      FROM fm.ledger_lines l GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11
  ), kept AS (
    SELECT month, entity_id, journal_type, seg1::text, seg2::text, seg3::text, seg4::text, seg5::text, seg6::text, seg7::text, seg8::text, debit, credit, lines FROM fm.account_balances
  ), d AS (
    SELECT 'ledger' AS side, x.* FROM (SELECT * FROM ledger EXCEPT SELECT * FROM kept) x
    UNION ALL SELECT 'balances', x.* FROM (SELECT * FROM kept EXCEPT SELECT * FROM ledger) x
  ), k AS (
    SELECT month, journal_type, fm.account_code(seg1, seg2, seg3, seg4, seg5, seg6, seg7, seg8) AS code,
           sum(debit) FILTER (WHERE side = 'ledger') AS ld, sum(credit) FILTER (WHERE side = 'ledger') AS lc, sum(debit) FILTER (WHERE side = 'balances') AS bd, sum(credit) FILTER (WHERE side = 'balances') AS bc
      FROM d GROUP BY 1, 2, 3
  )
  SELECT (SELECT count(*) FROM kept), NOT EXISTS (SELECT 1 FROM k), (SELECT count(*) FROM k),
         (SELECT format('%s in %s (%s): the ledger says debit %s, credit %s; the balance says debit %s, credit %s', code, to_char(month, 'Mon YYYY'), journal_type, coalesce(ld, 0), coalesce(lc, 0), coalesce(bd, 0), coalesce(bc, 0))
            FROM k ORDER BY month DESC, code LIMIT 1)
$$;

SELECT fm.rebuild_balances();

-- ------------------------------------------------------------------ exports and grants
ALTER TABLE export_jobs DROP CONSTRAINT export_jobs_export_type_check;
ALTER TABLE export_jobs ADD CONSTRAINT export_jobs_export_type_check CHECK (export_type IN ('ledger','trial_balance','balances','purchase_invoices','journals','segment_values','organisations','import_batches'));
GRANT SELECT ON journal_types, account_balances TO northgate_app;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON journal_types, account_balances FROM northgate_app;
GRANT EXECUTE ON FUNCTION fm.verify_balances(), fm.old_journal_type(text), fm.ledger_month(timestamptz) TO northgate_app;
