-- 024_data_io_reversals_exports: Data IO version 3, step 19d: reversal batches, logged exports and archive.
--  * document_reversals (write-once): what was reversed (a purchase invoice, a journal or a fuel card statement), by which
--    reversal batch, why, and the opposite posting it made. Each is reversed once; nothing is edited or deleted. At commit
--    the reversal's posting must be the exact opposite of the original's.
--  * import_batches: the type "reversal" and the batch it reverses; posting_group, the posting a fuel statement made.
--  * "Only once" becomes "once unless reversed" for a supplier's invoice number, a journal reference and a fuel transaction:
--    three unique constraints become triggers that take a lock first, so two loads at the same moment cannot both pass.
--  * fuel_card_live: fuel transactions not reversed. Everything that counts fuel reads this.
--  * import_archive_actions (append-only): archiving hides a settled batch from the list, restoring shows it again. Nothing is
--    purged and import_batches does not change. New capability batch.archive.
--  * export_jobs and export_files (write-once): each export, its purpose, its file and SHA-256. export_events: APPEND-ONLY,
--    hash-chained (the ninth chain): every export and every download.
SET search_path = fm, public;

-- ------------------------------------------------------------------ batches
ALTER TABLE import_batches DROP CONSTRAINT import_batches_import_type_check, DROP CONSTRAINT import_batches_company;
ALTER TABLE import_batches
  ADD COLUMN reverses_batch uuid REFERENCES import_batches(id),
  ADD COLUMN posting_group  uuid,
  ADD CONSTRAINT import_batches_import_type_check
    CHECK (import_type IN ('fuel_card_uk','fuel_card_ie','fx_rates','segment_values','organisations','sites','parts','certifications','purchase_invoices','journals','reversal')),
  ADD CONSTRAINT import_batches_company CHECK (import_type NOT IN ('purchase_invoices','journals','reversal') OR entity_id IS NOT NULL),
  ADD CONSTRAINT import_batches_reverses CHECK ((import_type = 'reversal') = (reverses_batch IS NOT NULL) AND reverses_batch <> id);
CREATE INDEX import_batches_reverses_batch ON import_batches (reverses_batch) WHERE reverses_batch IS NOT NULL;

CREATE OR REPLACE FUNCTION fm.import_subject(p_type text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  CASE
    WHEN p_type IN ('fuel_card_uk','fuel_card_ie','fx_rates','purchase_invoices','journals','reversal') THEN RETURN 'transaction';
    WHEN p_type IN ('segment_values','organisations','sites','parts','certifications') THEN RETURN 'master';
    ELSE RAISE EXCEPTION 'Unknown kind of import: %', p_type USING ERRCODE = 'check_violation';
  END CASE;
END $$;

ALTER TABLE import_rows DROP CONSTRAINT import_rows_effect_check, DROP CONSTRAINT import_rows_record_type_check;
ALTER TABLE import_rows
  ADD CONSTRAINT import_rows_effect_check CHECK (effect IN ('added','role_added','renamed','retired','held','posted','reversed')),
  ADD CONSTRAINT import_rows_record_type_check CHECK (record_type IN ('segment','organisation','site','part','certification','purchase_invoice','journal','fuel_statement'));

-- Fuel statements loaded in the app before this migration: the posting each made (found by its batch number).
ALTER TABLE import_batches DISABLE TRIGGER import_batch_rules;
UPDATE import_batches b SET posting_group = (SELECT l.entry_group FROM ledger_entries l WHERE l.reason LIKE 'Fuel card statement ' || b.reference || ' (%' ORDER BY l.seq LIMIT 1)
 WHERE b.status = 'loaded' AND b.import_type LIKE 'fuel_card%' AND EXISTS (SELECT 1 FROM import_rows r WHERE r.batch_id = b.id);
ALTER TABLE import_batches ENABLE TRIGGER import_batch_rules;

-- As in 021, with posting_group set at the load, and the rules for a reversal batch.
CREATE OR REPLACE FUNCTION fm.import_batch_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  later text[] := ARRAY['status','loaded_rows','decided_by','decided_at','decided_device','decision_note','loaded_by','loaded_at','loaded_device','lookup_term','failure_reason','posting_group'];
  subject text := fm.import_subject(NEW.import_type);
  o record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Past loads are only set up with the demo data; the app always begins at staged.
    IF current_user = 'northgate_app' AND NEW.status <> 'staged' THEN RAISE EXCEPTION 'A batch starts as staged' USING ERRCODE = 'check_violation'; END IF;
    IF NEW.import_type = 'reversal' THEN
      SELECT status, import_type, entity_id, reference INTO o FROM fm.import_batches WHERE id = NEW.reverses_batch;
      IF o.status <> 'loaded' THEN RAISE EXCEPTION 'Only a loaded batch can be reversed' USING ERRCODE = 'check_violation'; END IF;
      IF o.import_type NOT IN ('purchase_invoices','journals','fuel_card_uk','fuel_card_ie') THEN RAISE EXCEPTION 'A batch of this kind cannot be reversed' USING ERRCODE = 'check_violation'; END IF;
      IF o.entity_id <> NEW.entity_id THEN RAISE EXCEPTION 'A reversal is in its batch''s own company' USING ERRCODE = 'check_violation'; END IF;
      IF NOT fm.holds_level(NEW.uploaded_by, 'batch.stage_reversal', ARRAY['W'], coalesce(NEW.uploaded_at, now())) THEN
        RAISE EXCEPTION 'This person cannot stage a reversal (needs batch.stage_reversal)' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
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
  IF NEW.posting_group IS DISTINCT FROM OLD.posting_group AND NEW.status <> 'loaded' THEN RAISE EXCEPTION 'A posting is recorded with the load' USING ERRCODE = 'check_violation'; END IF;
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

/** As in 023, also for a reversal of purchase invoices. */
CREATE OR REPLACE FUNCTION fm.import_over_limit(p_batch uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM fm.import_batches b JOIN fm.legal_entities e ON e.id = b.entity_id JOIN fm.import_rows r ON r.batch_id = b.id AND r.outcome <> 'error'
     WHERE b.id = p_batch AND (b.import_type = 'purchase_invoices' OR (b.import_type = 'reversal' AND r.mapped ->> 'record_type' = 'purchase_invoice'))
     GROUP BY r.mapped ->> 'doc', e.approval_limit HAVING sum((r.mapped ->> 'net')::numeric) > e.approval_limit)
$$;

CREATE OR REPLACE FUNCTION fm.import_finance_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'approved' AND OLD.status = 'staged' THEN
    IF (NEW.import_type = 'journals' OR EXISTS (SELECT 1 FROM fm.import_batches o WHERE o.id = NEW.reverses_batch AND o.import_type = 'journals'))
       AND NOT fm.holds_level(NEW.decided_by, 'journal.approve', ARRAY['A'], NEW.decided_at) THEN
      RAISE EXCEPTION 'This person cannot approve journals (needs journal.approve)' USING ERRCODE = 'check_violation';
    END IF;
    IF fm.import_over_limit(NEW.id) AND NOT fm.holds_level(NEW.decided_by, 'invoice.approve_second', ARRAY['A'], NEW.decided_at) THEN
      RAISE EXCEPTION 'An invoice in this batch is above the approval limit (needs invoice.approve_second)' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ------------------------------------------------------------------ reversals
CREATE TABLE document_reversals (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                 text NOT NULL CHECK (kind IN ('purchase_invoice','journal','fuel_statement')),
  purchase_invoice_id  uuid UNIQUE REFERENCES purchase_invoices(id),
  journal_id           uuid UNIQUE REFERENCES journals(id),
  fuel_batch_id        uuid UNIQUE REFERENCES import_batches(id),
  original_group       uuid NOT NULL UNIQUE,
  entry_group          uuid NOT NULL UNIQUE,
  batch_id             uuid NOT NULL REFERENCES import_batches(id),
  reason               text NOT NULL CHECK (length(btrim(reason)) >= 10),
  created_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid NOT NULL REFERENCES users(id),
  created_device       text NOT NULL,
  CHECK (original_group <> entry_group),
  CHECK ((kind = 'purchase_invoice') = (purchase_invoice_id IS NOT NULL) AND (kind = 'journal') = (journal_id IS NOT NULL) AND (kind = 'fuel_statement') = (fuel_batch_id IS NOT NULL))
);
CREATE INDEX document_reversals_batch ON document_reversals (batch_id);

CREATE FUNCTION fm.document_reversal_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b record;
  d record;
BEGIN
  SELECT status, import_type, reverses_batch INTO b FROM fm.import_batches WHERE id = NEW.batch_id;
  IF b.import_type <> 'reversal' OR b.status <> 'approved' THEN RAISE EXCEPTION 'A document is only reversed by loading an approved reversal batch' USING ERRCODE = 'check_violation'; END IF;
  IF NEW.kind = 'purchase_invoice' THEN SELECT batch_id AS batch, entry_group AS grp INTO d FROM fm.purchase_invoices WHERE id = NEW.purchase_invoice_id;
  ELSIF NEW.kind = 'journal' THEN SELECT batch_id AS batch, entry_group AS grp INTO d FROM fm.journals WHERE id = NEW.journal_id;
  ELSE SELECT id AS batch, posting_group AS grp INTO d FROM fm.import_batches WHERE id = NEW.fuel_batch_id; END IF;
  IF d.batch IS DISTINCT FROM b.reverses_batch THEN RAISE EXCEPTION 'The document is not in the batch being reversed' USING ERRCODE = 'check_violation'; END IF;
  IF d.grp IS DISTINCT FROM NEW.original_group THEN RAISE EXCEPTION 'The reversal names the wrong posting' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_reversal_rules BEFORE INSERT ON document_reversals FOR EACH ROW EXECUTE FUNCTION fm.document_reversal_rules();

-- Checked at commit: the reversal's posting is the exact opposite of the original's, code by code, in the same company.
CREATE FUNCTION fm.document_reversal_opposite() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fm.ledger_entries WHERE entry_group = NEW.entry_group)
     OR EXISTS (SELECT 1 FROM fm.ledger_entries WHERE entry_group = NEW.entry_group AND reverses_group IS DISTINCT FROM NEW.original_group)
     OR EXISTS (SELECT 1 FROM fm.ledger_lines WHERE entry_group IN (NEW.original_group, NEW.entry_group)
                 GROUP BY entity_id, code, job_id HAVING sum(debit) - sum(credit) <> 0) THEN
    RAISE EXCEPTION 'A reversal must be the exact opposite of what it reverses' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER opposite AFTER INSERT ON document_reversals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fm.document_reversal_opposite();

-- ------------------------------------------------------------------ once, unless reversed
DROP INDEX purchase_invoices_once;
DROP INDEX journals_once;
ALTER TABLE fuel_card_transactions DROP CONSTRAINT fuel_card_transactions_provider_provider_ref_key;
CREATE INDEX purchase_invoices_ref ON purchase_invoices (organisation_id, lower(supplier_ref));
CREATE INDEX journals_ref ON journals (entity_id, lower(reference));
CREATE INDEX fuel_card_transactions_ref ON fuel_card_transactions (provider, provider_ref);

-- The lock makes a second load wait until the first commits; the check after it then sees what the first one added.
CREATE FUNCTION fm.once_unless_reversed() RETURNS trigger LANGUAGE plpgsql VOLATILE AS $$
DECLARE dup boolean;
BEGIN
  IF TG_TABLE_NAME = 'purchase_invoices' THEN
    PERFORM pg_advisory_xact_lock(hashtext('fm.once.purchase_invoices'));
    dup := EXISTS (SELECT 1 FROM fm.purchase_invoices p WHERE p.organisation_id = NEW.organisation_id AND lower(p.supplier_ref) = lower(NEW.supplier_ref)
                     AND NOT EXISTS (SELECT 1 FROM fm.document_reversals r WHERE r.purchase_invoice_id = p.id));
  ELSIF TG_TABLE_NAME = 'journals' THEN
    PERFORM pg_advisory_xact_lock(hashtext('fm.once.journals'));
    dup := EXISTS (SELECT 1 FROM fm.journals p WHERE p.entity_id = NEW.entity_id AND lower(p.reference) = lower(NEW.reference)
                     AND NOT EXISTS (SELECT 1 FROM fm.document_reversals r WHERE r.journal_id = p.id));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('fm.once.fuel.' || NEW.provider)); -- one lock per provider, not per row
    dup := EXISTS (SELECT 1 FROM fm.fuel_card_transactions p WHERE p.provider = NEW.provider AND p.provider_ref = NEW.provider_ref
                     AND NOT EXISTS (SELECT 1 FROM fm.document_reversals r WHERE r.fuel_batch_id = p.import_batch_id));
  END IF;
  IF dup THEN RAISE EXCEPTION 'This is already entered and has not been reversed' USING ERRCODE = 'unique_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER once_unless_reversed BEFORE INSERT ON purchase_invoices FOR EACH ROW EXECUTE FUNCTION fm.once_unless_reversed();
CREATE TRIGGER once_unless_reversed BEFORE INSERT ON journals FOR EACH ROW EXECUTE FUNCTION fm.once_unless_reversed();
CREATE TRIGGER once_unless_reversed BEFORE INSERT ON fuel_card_transactions FOR EACH ROW EXECUTE FUNCTION fm.once_unless_reversed();

CREATE VIEW fuel_card_live AS
  SELECT t.* FROM fuel_card_transactions t WHERE NOT EXISTS (SELECT 1 FROM document_reversals r WHERE r.fuel_batch_id = t.import_batch_id);

-- ------------------------------------------------------------------ archive
CREATE TABLE import_archive_actions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id   uuid NOT NULL REFERENCES import_batches(id),
  action     text NOT NULL CHECK (action IN ('archived','restored')),
  reason     text NOT NULL CHECK (length(btrim(reason)) >= 5),
  acted_at   timestamptz NOT NULL DEFAULT now(),
  acted_by   uuid NOT NULL REFERENCES users(id),
  device_id  text NOT NULL
);
CREATE INDEX import_archive_actions_batch ON import_archive_actions (batch_id, acted_at DESC);
CREATE FUNCTION fm.import_archived(p_batch uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT action = 'archived' FROM fm.import_archive_actions WHERE batch_id = p_batch ORDER BY acted_at DESC, action DESC LIMIT 1), false)
$$;
CREATE FUNCTION fm.import_archive_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b record;
BEGIN
  SELECT status, reference INTO b FROM fm.import_batches WHERE id = NEW.batch_id FOR UPDATE;
  IF b.status IN ('staged','approved') THEN RAISE EXCEPTION 'Batch % is still %: only a settled batch can be archived', b.reference, b.status USING ERRCODE = 'check_violation'; END IF;
  IF NOT fm.holds_level(NEW.acted_by, 'batch.archive', ARRAY['W'], NEW.acted_at) THEN RAISE EXCEPTION 'This person cannot archive a batch (needs batch.archive)' USING ERRCODE = 'check_violation'; END IF;
  IF fm.import_archived(NEW.batch_id) = (NEW.action = 'archived') THEN RAISE EXCEPTION 'Batch % is already %', b.reference, NEW.action USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER import_archive_rules BEFORE INSERT ON import_archive_actions FOR EACH ROW EXECUTE FUNCTION fm.import_archive_rules();

ALTER TABLE import_events DROP CONSTRAINT import_events_event_type_check;
ALTER TABLE import_events ADD CONSTRAINT import_events_event_type_check CHECK (event_type IN ('uploaded','row_excluded','approved','loaded','rejected','failed','archived','restored'));

-- The capability and its grants, when upgrading. (A new database gets them with the matrix in the demo data.)
INSERT INTO capabilities (code, area, label, sort)
  SELECT 'batch.archive', 'Data IO', 'Archive or restore a batch', (SELECT max(sort) + 1 FROM capabilities) WHERE EXISTS (SELECT 1 FROM roles);
INSERT INTO role_capabilities (role_code, capability_code, level, scope, second_person, valid_from)
  SELECT r.code, 'batch.archive', 'W', 'all', false, now() FROM roles r WHERE r.code IN ('finance_supervisor','finance_director','data_steward');

-- ------------------------------------------------------------------ exports
CREATE TABLE export_jobs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         text NOT NULL UNIQUE CHECK (reference ~ '^EXP-[0-9]{6}$'),
  export_type       text NOT NULL CHECK (export_type IN ('ledger','trial_balance','purchase_invoices','journals','segment_values','organisations','import_batches')),
  entity_id         uuid REFERENCES legal_entities(id),       -- NULL: both companies, each in its own currency
  parameters        jsonb NOT NULL DEFAULT '{}'::jsonb,
  purpose           text NOT NULL CHECK (length(btrim(purpose)) >= 10),
  file_name         text NOT NULL,
  row_count         int NOT NULL CHECK (row_count >= 0),
  sha256            text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  requested_by      uuid NOT NULL REFERENCES users(id),
  requested_at      timestamptz NOT NULL DEFAULT now(),
  requested_device  text NOT NULL
);
CREATE TABLE export_files (
  job_id      uuid PRIMARY KEY REFERENCES export_jobs(id),
  mime_type   text NOT NULL CHECK (mime_type = 'text/csv'),
  size_bytes  int NOT NULL CHECK (size_bytes >= 0),
  content     bytea NOT NULL,
  CHECK (length(content) = size_bytes)
);
CREATE FUNCTION fm.export_job_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE own uuid;
BEGIN
  -- A person limited to a sample (the External auditor) cannot export: the sample limit is not built.
  IF NOT EXISTS (
    SELECT 1 FROM fm.person_roles pr JOIN fm.role_capabilities_current rc ON rc.role_code = pr.role_code
     WHERE pr.user_id = NEW.requested_by AND pr.starts_at <= NEW.requested_at AND (pr.ends_at IS NULL OR pr.ends_at > NEW.requested_at)
       AND rc.capability_code = 'export.run' AND rc.level = 'X' AND rc.scope = 'all') THEN
    RAISE EXCEPTION 'This person cannot run exports (needs export.run)' USING ERRCODE = 'check_violation';
  END IF;
  SELECT entity_id INTO own FROM fm.users WHERE id = NEW.requested_by;
  IF own IS NOT NULL AND NEW.entity_id IS DISTINCT FROM own THEN RAISE EXCEPTION 'This person exports only their own company' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER export_job_rules BEFORE INSERT ON export_jobs FOR EACH ROW EXECUTE FUNCTION fm.export_job_rules();
CREATE FUNCTION fm.export_file_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF encode(sha256(NEW.content), 'hex') <> (SELECT sha256 FROM fm.export_jobs WHERE id = NEW.job_id) THEN RAISE EXCEPTION 'The file does not match its SHA-256' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER export_file_rules BEFORE INSERT ON export_files FOR EACH ROW EXECUTE FUNCTION fm.export_file_rules();

CREATE TABLE export_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq              bigint UNIQUE,
  event_type       text NOT NULL CHECK (event_type IN ('run','downloaded','import_file_downloaded','audit_exported')),
  job_id           uuid REFERENCES export_jobs(id),
  batch_id         uuid REFERENCES import_batches(id),
  subject          text NOT NULL,
  occurred_at      timestamptz NOT NULL,
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  prev_hash        text,
  hash             text,
  CHECK ((event_type IN ('run','downloaded')) = (job_id IS NOT NULL) AND (event_type = 'import_file_downloaded') = (batch_id IS NOT NULL))
);
ALTER TABLE chain_heads DROP CONSTRAINT chain_heads_table_name_check;
ALTER TABLE chain_heads ADD CONSTRAINT chain_heads_table_name_check
  CHECK (table_name IN ('job_events','ledger_entries','stock_movements','van_events','import_events','access_events','registry_events','segment_events','export_events'));
INSERT INTO chain_heads (table_name) VALUES ('export_events');
CREATE TRIGGER hash_chain BEFORE INSERT ON export_events FOR EACH ROW EXECUTE FUNCTION fm.chain_row();
ALTER TABLE export_events ALTER COLUMN seq SET NOT NULL, ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;

-- As in 019, with the ninth chain.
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
  IF p_table NOT IN ('job_events','ledger_entries','stock_movements','van_events','import_events','access_events','registry_events','segment_events','export_events') THEN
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

-- ------------------------------------------------------------------ write-once, grants, live updates
DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['document_reversals','import_archive_actions','export_jobs','export_files','export_events'] LOOP
    EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON fm.%I FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation()', tab);
    EXECUTE format('CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON fm.%I FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation()', tab);
    EXECUTE format('GRANT SELECT, INSERT ON fm.%I TO northgate_app', tab);
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON fm.%I FROM northgate_app', tab);
  END LOOP;
END $$;
GRANT SELECT ON fuel_card_live TO northgate_app;
GRANT EXECUTE ON FUNCTION fm.import_archived(uuid) TO northgate_app;
CREATE TRIGGER notify_live AFTER INSERT ON export_events FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
