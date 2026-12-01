-- 023_data_io_finance: Data IO version 3, step 19c: purchase invoices and journals through stage, approve and load (Part 2 of
-- the colleagues' document, Option 3). ledger_entries is not changed: each document names the posting group it made.
--  * purchase_invoices (NGP-000001 on) and purchase_invoice_lines: a supplier's invoice, its coded lines and its posting. One
--    supplier's invoice number can be used once.
--  * journals (JNL-000001 on): a reference, a reason and its posting; its lines are the ledger lines.
--  * All three are write-once (a correction is a reversal, step 19d). A document can only be added by loading an approved
--    batch, and at commit its totals must equal its lines and its posting.
--  * import_batches, import_rows and fm.import_subject(): the two new types, the effect "posted" and the two records.
--  * Approving: purchase invoices above the company's approval limit need the second approver's capability
--    (invoice.approve_second); journals need journal.approve. In the database, as with the other approvals.
SET search_path = fm, public;

ALTER TABLE import_batches DROP CONSTRAINT import_batches_import_type_check;
ALTER TABLE import_batches ADD CONSTRAINT import_batches_import_type_check
  CHECK (import_type IN ('fuel_card_uk','fuel_card_ie','fx_rates','segment_values','organisations','sites','parts','certifications','purchase_invoices','journals'));
ALTER TABLE import_batches ADD CONSTRAINT import_batches_company CHECK (import_type NOT IN ('purchase_invoices','journals') OR entity_id IS NOT NULL);

CREATE OR REPLACE FUNCTION fm.import_subject(p_type text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  CASE
    WHEN p_type IN ('fuel_card_uk','fuel_card_ie','fx_rates','purchase_invoices','journals') THEN RETURN 'transaction';
    WHEN p_type IN ('segment_values','organisations','sites','parts','certifications') THEN RETURN 'master';
    ELSE RAISE EXCEPTION 'Unknown kind of import: %', p_type USING ERRCODE = 'check_violation';
  END CASE;
END $$;

ALTER TABLE import_rows DROP CONSTRAINT import_rows_effect_check, DROP CONSTRAINT import_rows_record_type_check;
ALTER TABLE import_rows
  ADD CONSTRAINT import_rows_effect_check CHECK (effect IN ('added','role_added','renamed','retired','held','posted')),
  ADD CONSTRAINT import_rows_record_type_check CHECK (record_type IN ('segment','organisation','site','part','certification','purchase_invoice','journal'));

-- ------------------------------------------------------------------ purchase invoices
CREATE TABLE purchase_invoices (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number           text NOT NULL UNIQUE CHECK (number ~ '^NGP-[0-9]{6}$'),
  entity_id        uuid NOT NULL REFERENCES legal_entities(id),
  organisation_id  uuid NOT NULL REFERENCES registry_organisations(id),
  supplier_code    varchar(50) NOT NULL REFERENCES seg6_values(code),
  supplier_ref     text NOT NULL CHECK (supplier_ref = btrim(supplier_ref) AND length(supplier_ref) BETWEEN 1 AND 40),
  invoice_date     date NOT NULL,
  due_date         date NOT NULL CHECK (due_date >= invoice_date),
  currency         text NOT NULL CHECK (currency IN ('GBP','EUR')),
  net              numeric(12,2) NOT NULL CHECK (net > 0),
  vat              numeric(12,2) NOT NULL CHECK (vat >= 0),
  gross            numeric(12,2) NOT NULL CHECK (gross = net + vat),
  entry_group      uuid NOT NULL UNIQUE,
  batch_id         uuid NOT NULL REFERENCES import_batches(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL REFERENCES users(id),
  created_device   text NOT NULL
);
CREATE UNIQUE INDEX purchase_invoices_once ON purchase_invoices (organisation_id, lower(supplier_ref));
CREATE INDEX purchase_invoices_batch ON purchase_invoices (batch_id);

CREATE TABLE purchase_invoice_lines (
  invoice_id   uuid NOT NULL REFERENCES purchase_invoices(id),
  line_no      int NOT NULL CHECK (line_no > 0),
  description  text NOT NULL CHECK (length(btrim(description)) >= 3),
  seg2         varchar(50) NOT NULL REFERENCES seg2_values(code),
  seg3         varchar(50) REFERENCES seg3_values(code),
  seg4         varchar(50) REFERENCES seg4_values(code),
  seg5         varchar(50) REFERENCES seg5_values(code),
  seg6         varchar(50) REFERENCES seg6_values(code),
  seg7         varchar(50) REFERENCES seg7_values(code),
  net          numeric(12,2) NOT NULL CHECK (net > 0),
  vat_rate     numeric(5,4) NOT NULL CHECK (vat_rate >= 0 AND vat_rate < 1),
  vat          numeric(12,2) NOT NULL CHECK (abs(vat - round(net * vat_rate, 2)) <= 0.01),
  PRIMARY KEY (invoice_id, line_no)
);

-- ------------------------------------------------------------------ journals
CREATE TABLE journals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  number          text NOT NULL UNIQUE CHECK (number ~ '^JNL-[0-9]{6}$'),
  entity_id       uuid NOT NULL REFERENCES legal_entities(id),
  reference       text NOT NULL CHECK (reference = btrim(reference) AND length(reference) BETWEEN 1 AND 40),
  journal_date    date NOT NULL,
  reason          text NOT NULL CHECK (length(btrim(reason)) >= 10),
  currency        text NOT NULL CHECK (currency IN ('GBP','EUR')),
  total           numeric(12,2) NOT NULL CHECK (total > 0),
  entry_group     uuid NOT NULL UNIQUE,
  batch_id        uuid NOT NULL REFERENCES import_batches(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL REFERENCES users(id),
  created_device  text NOT NULL
);
CREATE UNIQUE INDEX journals_once ON journals (entity_id, lower(reference));
CREATE INDEX journals_batch ON journals (batch_id);

-- ------------------------------------------------------------------ write-once, only from an approved batch, and it adds up
DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['purchase_invoices','purchase_invoice_lines','journals'] LOOP
    EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON fm.%I FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation()', tab);
    EXECUTE format('CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON fm.%I FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation()', tab);
    EXECUTE format('GRANT SELECT, INSERT ON fm.%I TO northgate_app', tab);
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON fm.%I FROM northgate_app', tab);
  END LOOP;
END $$;

CREATE FUNCTION fm.imported_document_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b record;
BEGIN
  SELECT status, import_type, entity_id, reference INTO b FROM fm.import_batches WHERE id = NEW.batch_id;
  IF b.status <> 'approved' OR b.import_type <> TG_TABLE_NAME THEN
    RAISE EXCEPTION 'A document is only made by loading an approved batch of its kind' USING ERRCODE = 'check_violation';
  END IF;
  IF b.entity_id <> NEW.entity_id THEN RAISE EXCEPTION 'The document is for a different company from its batch' USING ERRCODE = 'check_violation'; END IF;
  IF NEW.currency <> (SELECT currency FROM fm.legal_entities WHERE id = NEW.entity_id) THEN RAISE EXCEPTION 'The document is not in its company''s currency' USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER imported_document_rules BEFORE INSERT ON purchase_invoices FOR EACH ROW EXECUTE FUNCTION fm.imported_document_rules();
CREATE TRIGGER imported_document_rules BEFORE INSERT ON journals FOR EACH ROW EXECUTE FUNCTION fm.imported_document_rules();

-- Checked at commit: lines, document and posting agree, and the posting is in the document's company.
CREATE FUNCTION fm.imported_document_adds_up() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE
  g record;
  l record;
BEGIN
  SELECT coalesce(sum(debit), 0) AS debit, coalesce(sum(credit) FILTER (WHERE account = '3110' AND seg6 = to_jsonb(NEW) ->> 'supplier_code'), 0) AS owed,
         coalesce(sum(debit) FILTER (WHERE account = '2420'), 0) AS vat, coalesce(bool_and(entity_id = NEW.entity_id), false) AS own
    INTO g FROM fm.ledger_lines WHERE entry_group = NEW.entry_group;
  IF NOT g.own THEN RAISE EXCEPTION '% has no posting in its company', NEW.number USING ERRCODE = 'check_violation'; END IF;
  IF TG_TABLE_NAME = 'journals' THEN
    IF g.debit <> NEW.total THEN RAISE EXCEPTION '% does not equal its posting', NEW.number USING ERRCODE = 'check_violation'; END IF;
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(net), 0) AS net, coalesce(sum(vat), 0) AS vat INTO l FROM fm.purchase_invoice_lines WHERE invoice_id = NEW.id;
  IF l.net <> NEW.net OR l.vat <> NEW.vat THEN RAISE EXCEPTION '% does not equal its lines', NEW.number USING ERRCODE = 'check_violation'; END IF;
  IF g.debit <> NEW.gross OR g.owed <> NEW.gross OR g.vat <> NEW.vat THEN RAISE EXCEPTION '% does not equal its posting', NEW.number USING ERRCODE = 'check_violation'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER adds_up AFTER INSERT ON purchase_invoices DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fm.imported_document_adds_up();
CREATE CONSTRAINT TRIGGER adds_up AFTER INSERT ON journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fm.imported_document_adds_up();

-- Lines cannot be added to an invoice afterwards.
CREATE FUNCTION fm.purchase_line_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT b.status FROM fm.purchase_invoices i JOIN fm.import_batches b ON b.id = i.batch_id WHERE i.id = NEW.invoice_id) <> 'approved' THEN
    RAISE EXCEPTION 'The invoice is already loaded: its lines cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_line_rules BEFORE INSERT ON purchase_invoice_lines FOR EACH ROW EXECUTE FUNCTION fm.purchase_line_rules();

-- ------------------------------------------------------------------ approving
/** Does a batch hold a purchase invoice above its company's approval limit? (Net, as with sales invoices.) */
CREATE FUNCTION fm.import_over_limit(p_batch uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM fm.import_batches b JOIN fm.legal_entities e ON e.id = b.entity_id JOIN fm.import_rows r ON r.batch_id = b.id AND r.outcome <> 'error'
     WHERE b.id = p_batch AND b.import_type = 'purchase_invoices'
     GROUP BY r.mapped ->> 'doc', e.approval_limit HAVING sum((r.mapped ->> 'net')::numeric) > e.approval_limit)
$$;
GRANT EXECUTE ON FUNCTION fm.import_over_limit(uuid) TO northgate_app;

CREATE FUNCTION fm.import_finance_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'approved' AND OLD.status = 'staged' THEN
    IF NEW.import_type = 'journals' AND NOT fm.holds_level(NEW.decided_by, 'journal.approve', ARRAY['A'], NEW.decided_at) THEN
      RAISE EXCEPTION 'This person cannot approve journals (needs journal.approve)' USING ERRCODE = 'check_violation';
    END IF;
    IF fm.import_over_limit(NEW.id) AND NOT fm.holds_level(NEW.decided_by, 'invoice.approve_second', ARRAY['A'], NEW.decided_at) THEN
      RAISE EXCEPTION 'An invoice in this batch is above the approval limit (needs invoice.approve_second)' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
-- Named to run after import_batch_rules.
CREATE TRIGGER import_finance_approval BEFORE UPDATE ON import_batches FOR EACH ROW EXECUTE FUNCTION fm.import_finance_approval();
