-- 014_data_io: the Data IO module, the one safe way for outside files to get in (Prompt 13).
--  * import_batches: each import (type, file name and SHA-256, status, who uploaded and who approved). The person who
--    uploads a file cannot approve it (enforced here).
--  * import_files: the file exactly as received, write-once, its SHA-256 checked by constraint.
--  * import_rows: each row as received, as mapped, and its checks (errors stop a row; warnings are loaded and kept).
--  * import_events: APPEND-ONLY, hash-chained import log (uploaded, approved, loaded, rejected), the fifth chain.
--  * fuel_cards (one per van, last four digits only) and fuel_card_transactions (write-once: a correction comes in
--    as a new import).
--  * fx_rates gains import_batch_id: which import each rate came from.
--  * Ledger account 5300 Fuel: each approved fuel import posts its total (net, VAT reclaimable, owed to the provider).
SET search_path = fm, public;

CREATE TABLE import_batches (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference       text NOT NULL UNIQUE CHECK (reference ~ '^IMP-[0-9]{6}$'),
  import_type     text NOT NULL CHECK (import_type IN ('fuel_card_uk','fuel_card_ie','fx_rates')),
  entity_id       uuid REFERENCES legal_entities(id),
  file_name       text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  file_sha256     text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  status          text NOT NULL CHECK (status IN ('staged','loaded','rejected')),
  row_count       int NOT NULL CHECK (row_count >= 0),
  ok_rows         int NOT NULL DEFAULT 0 CHECK (ok_rows >= 0),
  warning_rows    int NOT NULL DEFAULT 0 CHECK (warning_rows >= 0),
  error_rows      int NOT NULL DEFAULT 0 CHECK (error_rows >= 0),
  loaded_rows     int CHECK (loaded_rows >= 0),
  uploaded_by     uuid NOT NULL REFERENCES users(id),
  uploaded_at     timestamptz NOT NULL DEFAULT now(),
  uploaded_device text NOT NULL,
  decided_by      uuid REFERENCES users(id),
  decided_at      timestamptz,
  decided_device  text,
  decision_note   text,
  -- Two people: whoever uploaded the file cannot approve or reject it.
  CONSTRAINT import_batches_two_people CHECK (decided_by IS NULL OR decided_by <> uploaded_by),
  CHECK ((status = 'staged') = (decided_by IS NULL)),
  CHECK (status <> 'loaded' OR loaded_rows IS NOT NULL),
  CHECK (status <> 'rejected' OR length(btrim(coalesce(decision_note, ''))) >= 5)
);
CREATE INDEX import_batches_recent ON import_batches (uploaded_at DESC);

CREATE TABLE import_files (
  batch_id    uuid PRIMARY KEY REFERENCES import_batches(id),
  mime_type   text NOT NULL CHECK (mime_type IN ('text/csv')),
  size_bytes  int NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10000000),
  sha256      text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content     bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (octet_length(content) = size_bytes),
  CHECK (encode(sha256(content), 'hex') = sha256)
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON import_files FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON import_files FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

CREATE TABLE import_rows (
  batch_id   uuid NOT NULL REFERENCES import_batches(id),
  row_no     int NOT NULL CHECK (row_no > 0),
  raw        jsonb NOT NULL,
  mapped     jsonb,
  outcome    text NOT NULL CHECK (outcome IN ('ok','warning','error')),
  messages   jsonb NOT NULL DEFAULT '[]'::jsonb,
  loaded     boolean NOT NULL DEFAULT false,
  PRIMARY KEY (batch_id, row_no),
  CHECK (NOT loaded OR outcome <> 'error')
);

CREATE TABLE import_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq              bigint UNIQUE,
  batch_id         uuid NOT NULL REFERENCES import_batches(id),
  event_type       text NOT NULL CHECK (event_type IN ('uploaded','approved','loaded','rejected')),
  occurred_at      timestamptz NOT NULL,
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  prev_hash        text,
  hash             text
);
CREATE INDEX import_events_batch ON import_events (batch_id, seq);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON import_events FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON import_events FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

ALTER TABLE chain_heads DROP CONSTRAINT chain_heads_table_name_check;
ALTER TABLE chain_heads ADD CONSTRAINT chain_heads_table_name_check
  CHECK (table_name IN ('job_events','ledger_entries','stock_movements','van_events','import_events'));
INSERT INTO chain_heads (table_name) VALUES ('import_events');
CREATE TRIGGER hash_chain BEFORE INSERT ON import_events FOR EACH ROW EXECUTE FUNCTION fm.chain_row();
ALTER TABLE import_events ALTER COLUMN seq SET NOT NULL, ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;

-- verify_chain learns the import log (same body as 012, longer list).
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
  IF p_table NOT IN ('job_events','ledger_entries','stock_movements','van_events','import_events') THEN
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

CREATE TABLE fuel_cards (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider    text NOT NULL,
  entity_id   uuid NOT NULL REFERENCES legal_entities(id),
  card_last4  text NOT NULL CHECK (card_last4 ~ '^[0-9]{4}$'),
  van_id      uuid NOT NULL REFERENCES vans(id),
  status      text NOT NULL CHECK (status IN ('active','stopped')),
  issued_on   date NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- Only the last four digits are ever stored: never a full card number.
  UNIQUE (provider, card_last4)
);
CREATE UNIQUE INDEX fuel_cards_one_active_per_van ON fuel_cards (van_id) WHERE status = 'active';

CREATE TABLE fuel_card_transactions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider         text NOT NULL,
  provider_ref     text NOT NULL,
  card_id          uuid NOT NULL REFERENCES fuel_cards(id),
  van_id           uuid NOT NULL REFERENCES vans(id),
  entity_id        uuid NOT NULL,
  currency         text NOT NULL,
  transacted_at    timestamptz NOT NULL,
  site_name        text NOT NULL,
  site_postcode    text,
  product          text NOT NULL CHECK (product IN ('diesel','petrol','adblue','electricity','shop')),
  quantity         numeric(10,2) NOT NULL CHECK (quantity > 0),
  unit             text NOT NULL CHECK (unit IN ('litre','kWh','item')),
  unit_price       numeric(10,3) NOT NULL CHECK (unit_price >= 0),
  net              numeric(10,2) NOT NULL CHECK (net >= 0),
  vat              numeric(10,2) NOT NULL CHECK (vat >= 0),
  gross            numeric(10,2) NOT NULL CHECK (gross >= 0),
  entered_registration text,
  entered_odometer int,
  import_batch_id  uuid NOT NULL REFERENCES import_batches(id),
  row_no           int NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_ref),
  FOREIGN KEY (entity_id, currency) REFERENCES legal_entities(id, currency),
  CHECK (abs(net + vat - gross) <= 0.01)
);
CREATE INDEX fuel_card_transactions_van ON fuel_card_transactions (van_id, transacted_at DESC);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON fuel_card_transactions FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON fuel_card_transactions FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

ALTER TABLE fx_rates ADD COLUMN import_batch_id uuid REFERENCES import_batches(id);

CREATE TRIGGER notify_live AFTER INSERT OR UPDATE ON import_batches FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

-- ------------------------------------------------------------------ grants
GRANT SELECT, INSERT, UPDATE ON import_batches, import_rows TO northgate_app;
GRANT SELECT, INSERT ON import_files, import_events, fuel_card_transactions, fx_rates TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON import_files, import_events, fuel_card_transactions FROM northgate_app;
GRANT SELECT ON fuel_cards TO northgate_app;
