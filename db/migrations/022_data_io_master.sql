-- 022_data_io_master: Data IO version 3, step 19b: master data and segment values come in through the same stage, approve
-- and load steps (Part 2 of the colleagues' document, Option 3). Only the import tables change.
--  * import_batches: five more file types (segment values, organisations, sites, parts, certifications).
--  * import_rows: what each loaded row did (effect) and the record it made or changed (record_type, record_key), so every
--    record traces back to its row. Set once, with the load.
--  * fm.import_subject(): each type is listed by name, so a new type gets no permissions until it is added here.
-- The registry and segment logs are unchanged: their entries name the batch and its approver in the payload.
SET search_path = fm, public;

ALTER TABLE import_batches DROP CONSTRAINT import_batches_import_type_check;
ALTER TABLE import_batches ADD CONSTRAINT import_batches_import_type_check
  CHECK (import_type IN ('fuel_card_uk','fuel_card_ie','fx_rates','segment_values','organisations','sites','parts','certifications'));

CREATE OR REPLACE FUNCTION fm.import_subject(p_type text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  CASE
    WHEN p_type IN ('fuel_card_uk','fuel_card_ie','fx_rates') THEN RETURN 'transaction';
    WHEN p_type IN ('segment_values','organisations','sites','parts','certifications') THEN RETURN 'master';
    ELSE RAISE EXCEPTION 'Unknown kind of import: %', p_type USING ERRCODE = 'check_violation';
  END CASE;
END $$;

ALTER TABLE import_rows
  ADD COLUMN effect       text CHECK (effect IN ('added','role_added','renamed','retired','held')),
  ADD COLUMN record_type  text CHECK (record_type IN ('segment','organisation','site','part','certification')),
  ADD COLUMN record_key   text,
  ADD CONSTRAINT import_rows_effect CHECK ((effect IS NULL) = (record_type IS NULL) AND (effect IS NULL) = (record_key IS NULL) AND (effect IS NULL OR loaded));
CREATE INDEX import_rows_record ON import_rows (record_type, record_key) WHERE record_key IS NOT NULL;

-- As in 021, with the three new columns set once, at the moment the row loads.
CREATE OR REPLACE FUNCTION fm.import_row_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  later text[] := ARRAY['loaded','excluded_by','excluded_at','excluded_reason','effect','record_type','record_key'];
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
  IF (NEW.effect, NEW.record_type, NEW.record_key) IS DISTINCT FROM (OLD.effect, OLD.record_type, OLD.record_key) AND NEW.loaded = OLD.loaded THEN
    RAISE EXCEPTION 'What a row did is recorded once, when it loads' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
