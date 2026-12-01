-- 021_data_io_load: Data IO version 3, step 19a: loading is its own step (Part 2 of the colleagues' document, Option 3).
--  * A batch is staged by one person, approved by another, then loaded by a loader who enters its batch number or load
--    reference. import_batches gains load_reference, the loader (loaded_by, loaded_at, loaded_device, lookup_term),
--    failure_reason, and the statuses approved and failed. The uploader still cannot approve (as in 014).
--  * A batch loads whole or not at all. Each failed row must be excluded first, by the approver, with a reason:
--    import_rows gains excluded_by, excluded_at and excluded_reason.
--  * import_batch_rules and import_row_rules enforce the order of the steps and who may take each one, in the database.
--  * import_events gains row_excluded and failed, and lookup_term (what the loader typed). It is hash-chained, so its
--    fingerprint is versioned: entries written before this migration (hash_version NULL) are verified without the new
--    columns and are not rewritten; new entries are version 2.
--  * Batches loaded before this migration were loaded by their approver, and say so.
SET search_path = fm, public;

-- ------------------------------------------------------------------ batches
ALTER TABLE import_batches
  ADD COLUMN load_reference  text CHECK (length(btrim(load_reference)) BETWEEN 3 AND 50 AND load_reference = btrim(load_reference) AND load_reference !~* '^IMP-'),
  ADD COLUMN loaded_by       uuid REFERENCES users(id),
  ADD COLUMN loaded_at       timestamptz,
  ADD COLUMN loaded_device   text,
  ADD COLUMN lookup_term     text,
  ADD COLUMN failure_reason  text;

-- The status rules are replaced: drop every check that mentions the status, then state them afresh.
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'fm.import_batches'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%status%' LOOP
    EXECUTE format('ALTER TABLE fm.import_batches DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
UPDATE import_batches SET loaded_by = decided_by, loaded_at = decided_at, loaded_device = decided_device WHERE status = 'loaded';
ALTER TABLE import_batches
  ADD CONSTRAINT import_batches_status CHECK (status IN ('staged','approved','loaded','rejected','failed')),
  ADD CONSTRAINT import_batches_decided CHECK ((status = 'staged') = (decided_by IS NULL)),
  ADD CONSTRAINT import_batches_loaded CHECK ((status = 'loaded') = (loaded_by IS NOT NULL) AND (loaded_by IS NULL) = (loaded_at IS NULL) AND (status <> 'loaded' OR loaded_rows IS NOT NULL)),
  ADD CONSTRAINT import_batches_rejected CHECK (status <> 'rejected' OR length(btrim(coalesce(decision_note, ''))) >= 5),
  ADD CONSTRAINT import_batches_failed CHECK ((status = 'failed') = (length(btrim(coalesce(failure_reason, ''))) >= 5));
-- A load reference finds exactly one live batch: it can be used again once a batch is rejected or failed.
CREATE UNIQUE INDEX import_batches_load_reference ON import_batches (lower(load_reference)) WHERE status NOT IN ('rejected','failed');
CREATE INDEX import_batches_waiting ON import_batches (decided_at) WHERE status = 'approved';

-- ------------------------------------------------------------------ rows
ALTER TABLE import_rows
  ADD COLUMN excluded_by      uuid REFERENCES users(id),
  ADD COLUMN excluded_at      timestamptz,
  ADD COLUMN excluded_reason  text,
  ADD CONSTRAINT import_rows_excluded CHECK ((excluded_by IS NULL) = (excluded_at IS NULL) AND (excluded_by IS NULL) = (excluded_reason IS NULL)
    AND (excluded_by IS NULL OR (outcome = 'error' AND length(btrim(excluded_reason)) >= 5)));
CREATE INDEX import_rows_unresolved ON import_rows (batch_id) WHERE outcome = 'error' AND excluded_by IS NULL;

-- ------------------------------------------------------------------ who may do what, and in what order
/** The half of the matrix a file type belongs to: transactions, or master data (from step 19b). */
CREATE FUNCTION fm.import_subject(p_type text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_type IN ('fuel_card_uk','fuel_card_ie','fx_rates') THEN 'transaction' ELSE 'master' END
$$;

CREATE FUNCTION fm.import_batch_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  later text[] := ARRAY['status','loaded_rows','decided_by','decided_at','decided_device','decision_note','loaded_by','loaded_at','loaded_device','lookup_term','failure_reason'];
  subject text := fm.import_subject(NEW.import_type);
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Past loads are only set up with the demo data; the app always begins at staged.
    IF current_user = 'northgate_app' AND NEW.status <> 'staged' THEN RAISE EXCEPTION 'A batch starts as staged' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - later) <> (to_jsonb(OLD) - later) THEN RAISE EXCEPTION 'A batch cannot be changed, only decided and loaded' USING ERRCODE = 'check_violation'; END IF;
  IF NEW.status = OLD.status THEN
    IF to_jsonb(NEW) <> to_jsonb(OLD) THEN RAISE EXCEPTION 'Batch % has already been %', OLD.reference, OLD.status USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF NOT ((OLD.status = 'staged' AND NEW.status IN ('approved','rejected')) OR (OLD.status = 'approved' AND NEW.status IN ('loaded','failed','rejected'))) THEN
    RAISE EXCEPTION 'Batch % is %: it cannot become %', OLD.reference, OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('approved','rejected') AND NEW.decided_by IS DISTINCT FROM NEW.uploaded_by
     AND NOT fm.holds_level(NEW.decided_by, 'batch.approve_' || subject, ARRAY['A'], NEW.decided_at) THEN
    RAISE EXCEPTION 'This person cannot decide on this batch (needs batch.approve_%)', subject USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IN ('loaded','failed') AND (NEW.decided_by, NEW.decided_at) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at) THEN
    RAISE EXCEPTION 'Loading does not change who approved the batch' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'approved' OR NEW.status = 'loaded' THEN
    IF EXISTS (SELECT 1 FROM fm.import_rows r WHERE r.batch_id = NEW.id AND r.outcome = 'error' AND r.excluded_by IS NULL) THEN
      RAISE EXCEPTION 'Batch % has failed rows: exclude each with a reason, or reject it', NEW.reference USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM fm.import_rows r WHERE r.batch_id = NEW.id AND r.outcome <> 'error') THEN
      RAISE EXCEPTION 'Batch % has no rows to load', NEW.reference USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.status = 'loaded' THEN
    IF NOT fm.holds_level(NEW.loaded_by, 'batch.load_' || subject, ARRAY['X'], NEW.loaded_at) THEN
      RAISE EXCEPTION 'This person cannot load this batch (needs batch.load_%)', subject USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM fm.import_rows r WHERE r.batch_id = NEW.id AND r.outcome <> 'error' AND NOT r.loaded) THEN
      RAISE EXCEPTION 'Batch % must load whole', NEW.reference USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER import_batch_rules BEFORE INSERT OR UPDATE ON import_batches FOR EACH ROW EXECUTE FUNCTION fm.import_batch_rules();

CREATE FUNCTION fm.import_row_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  later text[] := ARRAY['loaded','excluded_by','excluded_at','excluded_reason'];
  b record;
BEGIN
  IF (to_jsonb(NEW) - later) <> (to_jsonb(OLD) - later) THEN RAISE EXCEPTION 'A staged row cannot be changed: fix it in a new batch' USING ERRCODE = 'check_violation'; END IF;
  SELECT status, import_type, uploaded_by, reference INTO b FROM fm.import_batches WHERE id = NEW.batch_id;
  IF (NEW.excluded_by, NEW.excluded_at, NEW.excluded_reason) IS DISTINCT FROM (OLD.excluded_by, OLD.excluded_at, OLD.excluded_reason) THEN
    IF OLD.excluded_by IS NOT NULL THEN RAISE EXCEPTION 'Row % has already been excluded', OLD.row_no USING ERRCODE = 'check_violation'; END IF;
    IF b.status <> 'staged' THEN RAISE EXCEPTION 'Batch % is %: its rows are settled', b.reference, b.status USING ERRCODE = 'check_violation'; END IF;
    IF NEW.excluded_by = b.uploaded_by THEN RAISE EXCEPTION 'The person who uploaded a file cannot exclude its rows' USING ERRCODE = 'check_violation'; END IF;
    IF NOT fm.holds_level(NEW.excluded_by, 'batch.approve_' || fm.import_subject(b.import_type), ARRAY['A'], NEW.excluded_at) THEN
      RAISE EXCEPTION 'Only an approver can exclude a row' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.loaded IS DISTINCT FROM OLD.loaded AND (OLD.loaded OR b.status <> 'approved') THEN
    RAISE EXCEPTION 'Rows load only with their approved batch' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER import_row_rules BEFORE UPDATE ON import_rows FOR EACH ROW EXECUTE FUNCTION fm.import_row_rules();

-- ------------------------------------------------------------------ the import log: new entries, versioned fingerprint
ALTER TABLE import_events DROP CONSTRAINT import_events_event_type_check;
ALTER TABLE import_events ADD CONSTRAINT import_events_event_type_check CHECK (event_type IN ('uploaded','row_excluded','approved','loaded','rejected','failed'));
ALTER TABLE import_events ADD COLUMN lookup_term text, ADD COLUMN hash_version smallint;
ALTER TABLE import_events ADD CONSTRAINT import_events_hash_version CHECK (hash_version IS NULL OR hash_version = 2);
ALTER TABLE import_events ALTER COLUMN hash_version SET DEFAULT 2;

-- Nobody can add an entry that claims the old format. Named to sort before hash_chain.
CREATE FUNCTION fm.import_event_version() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.hash_version := 2; RETURN NEW; END $$;
CREATE TRIGGER event_version BEFORE INSERT ON import_events FOR EACH ROW EXECUTE FUNCTION fm.import_event_version();

-- As in 020, with the import log's new column left out of its old entries.
CREATE OR REPLACE FUNCTION fm.hash_input(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN NOT j ? 'hash_version' THEN j - 'hash'
    WHEN j ->> 'hash_version' IS NULL THEN j - ARRAY['hash','hash_version','entity_id','seg1','seg2','seg3','seg4','seg5','seg6','seg7','seg8','reverses_group','lookup_term']
    WHEN j ->> 'hash_version' = '2' THEN j - ARRAY['hash','seg1','seg2','seg3','seg4','seg5','seg6','seg7','seg8','reverses_group']
    ELSE j - 'hash' END
$$;

-- Open screens follow the log (an exclusion changes rows, not the batch).
CREATE TRIGGER notify_live AFTER INSERT ON import_events FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

GRANT EXECUTE ON FUNCTION fm.import_subject(text) TO northgate_app;
