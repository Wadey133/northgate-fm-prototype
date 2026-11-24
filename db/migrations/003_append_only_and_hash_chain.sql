-- 003_append_only_and_hash_chain:
--  * reject UPDATE, DELETE and TRUNCATE on job_events, ledger_entries, stock_movements (for every role)
--  * the database assigns seq, prev_hash and hash on insert (SHA-256 chain per table)
--  * ledger entry groups must balance (debits = credits) at commit
--  * fm.verify_chain(table) recomputes the chain and reports the first broken row
SET search_path = fm, public;

CREATE FUNCTION fm.reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed. Record a correction as a new row with a reason.',
    TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON job_events      FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON ledger_entries  FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON stock_movements FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON job_events      FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON ledger_entries  FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON stock_movements FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

-- Head of each chain. Locking this row serialises inserts, so seq order = chain order even under concurrency.
-- The app role has no privileges on it; only the SECURITY DEFINER trigger touches it.
CREATE TABLE chain_heads (
  table_name  text PRIMARY KEY CHECK (table_name IN ('job_events','ledger_entries','stock_movements')),
  last_seq    bigint NOT NULL DEFAULT 0,
  last_hash   text NOT NULL DEFAULT repeat('0', 64)
);
INSERT INTO chain_heads (table_name) VALUES ('job_events'), ('ledger_entries'), ('stock_movements');

-- Hash = SHA-256 of the canonical JSON of the row (all columns except hash, including prev_hash and seq).
-- timezone is pinned to UTC so timestamps serialise identically in every session.
CREATE FUNCTION fm.chain_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog SET timezone = 'UTC' AS $$
DECLARE
  head fm.chain_heads%ROWTYPE;
BEGIN
  UPDATE fm.chain_heads SET last_seq = last_seq + 1
   WHERE table_name = TG_TABLE_NAME
   RETURNING * INTO head;
  NEW.seq := head.last_seq;
  NEW.prev_hash := head.last_hash;
  NEW.recorded_at := now();
  NEW.hash := encode(sha256(convert_to((to_jsonb(NEW) - 'hash')::text, 'UTF8')), 'hex');
  UPDATE fm.chain_heads SET last_hash = NEW.hash WHERE table_name = TG_TABLE_NAME;
  RETURN NEW;
END $$;

CREATE TRIGGER hash_chain BEFORE INSERT ON job_events      FOR EACH ROW EXECUTE FUNCTION fm.chain_row();
CREATE TRIGGER hash_chain BEFORE INSERT ON ledger_entries  FOR EACH ROW EXECUTE FUNCTION fm.chain_row();
CREATE TRIGGER hash_chain BEFORE INSERT ON stock_movements FOR EACH ROW EXECUTE FUNCTION fm.chain_row();

ALTER TABLE job_events      ALTER COLUMN seq SET NOT NULL, ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;
ALTER TABLE ledger_entries  ALTER COLUMN seq SET NOT NULL, ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;
ALTER TABLE stock_movements ALTER COLUMN seq SET NOT NULL, ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;

-- Recompute a chain from genesis. Catches altered rows, broken links, gaps (deleted rows) and a truncated tail.
CREATE FUNCTION fm.verify_chain(p_table text)
RETURNS TABLE (table_name text, rows_checked bigint, valid boolean, first_bad_seq bigint, problem text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog SET timezone = 'UTC' AS $$
DECLARE
  r record;
  expected_prev text := repeat('0', 64);
  expected_seq bigint := 1;
  n bigint := 0;
  head fm.chain_heads%ROWTYPE;
BEGIN
  IF p_table NOT IN ('job_events','ledger_entries','stock_movements') THEN
    RAISE EXCEPTION 'No hash chain on table %', p_table;
  END IF;
  FOR r IN EXECUTE format(
    'SELECT seq, prev_hash, hash,
            encode(sha256(convert_to((to_jsonb(t) - ''hash'')::text, ''UTF8'')), ''hex'') AS recomputed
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

-- Double entry: every entry_group must balance. Deferred so a group can be inserted row by row in one transaction.
CREATE FUNCTION fm.check_ledger_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE diff numeric;
BEGIN
  SELECT sum(debit) - sum(credit) INTO diff FROM fm.ledger_entries WHERE entry_group = NEW.entry_group;
  IF diff <> 0 THEN
    RAISE EXCEPTION 'Ledger entry group % does not balance (debits - credits = %)', NEW.entry_group, diff;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER ledger_balanced AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fm.check_ledger_balanced();
