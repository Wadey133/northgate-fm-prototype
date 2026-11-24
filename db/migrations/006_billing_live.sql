-- 006_billing_live: client-manager invoicing, certificates and live updates.
--  * invoices: new status pending_second_approval (over the limit, first approval given); billing_mode and
--    parent_invoice_id (partial billing moves deferred lines to a follow-on draft).
--  * invoice_adjustments: append-only log of every line change and approval action, with a reason where required.
--  * documents: append-only, versioned certificates filed to the site, job and asset, with SHA-256.
--  * Approval rules enforced in the database: the GBP limit needs two different approvers, and nobody who
--    scheduled the work may approve it. Lines are frozen once an invoice leaves draft.
--  * pg_notify on job events, jobs, invoices and documents feeds the live screens (no row changes).
SET search_path = fm, public;

-- ------------------------------------------------------------------ invoices
ALTER TABLE invoices DROP CONSTRAINT invoices_status_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_status_check CHECK (status IN ('draft','pending_second_approval','approved','sent'));
ALTER TABLE invoices DROP CONSTRAINT invoices_check1;
ALTER TABLE invoices ADD CONSTRAINT invoices_approval_recorded CHECK (status = 'draft' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL));
ALTER TABLE invoices ADD CONSTRAINT invoices_issued_dates CHECK (status NOT IN ('approved','sent') OR (issue_date IS NOT NULL AND due_date IS NOT NULL));
ALTER TABLE invoices ADD CONSTRAINT invoices_second_approval_time CHECK ((second_approved_by IS NULL) = (second_approved_at IS NULL));
ALTER TABLE invoices ADD COLUMN billing_mode text NOT NULL DEFAULT 'full' CHECK (billing_mode IN ('full','partial'));
ALTER TABLE invoices ADD COLUMN parent_invoice_id uuid REFERENCES invoices(id);

CREATE FUNCTION fm.approval_limit() RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT (value #>> '{}')::numeric FROM fm.settings WHERE key = 'invoice_approval_limit_gbp'), 5000)
$$;

CREATE FUNCTION fm.enforce_invoice_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  schedulers uuid[];
BEGIN
  IF NEW.status IN ('approved','sent') AND NEW.net_total > fm.approval_limit() AND NEW.second_approved_by IS NULL THEN
    RAISE EXCEPTION 'Invoice % is over the GBP % approval limit and needs a second approver', NEW.invoice_number, fm.approval_limit()
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.approved_by IS NOT NULL OR NEW.second_approved_by IS NOT NULL THEN
    SELECT array_agg(DISTINCT j.scheduled_by) INTO schedulers
      FROM fm.invoice_lines l JOIN fm.jobs j ON j.id = l.job_id WHERE l.invoice_id = NEW.id;
    IF NEW.approved_by = ANY (schedulers) OR NEW.second_approved_by = ANY (schedulers) THEN
      RAISE EXCEPTION 'The person who scheduled the work cannot approve invoice %', NEW.invoice_number
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER enforce_rules BEFORE INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION fm.enforce_invoice_rules();

-- Lines may change only while their invoice is a draft, or in the transaction that created the invoice.
CREATE FUNCTION fm.freeze_issued_lines() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  inv record;
  ids uuid[];
  inv_id uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN ids := ARRAY[NEW.invoice_id];
  ELSIF TG_OP = 'DELETE' THEN ids := ARRAY[OLD.invoice_id];
  ELSE ids := ARRAY[OLD.invoice_id, NEW.invoice_id];
  END IF;
  FOREACH inv_id IN ARRAY ids LOOP
    SELECT status, invoice_number, xmin::text AS x INTO inv FROM fm.invoices WHERE id = inv_id;
    IF inv.status <> 'draft' AND inv.x <> (pg_current_xact_id()::xid)::text THEN
      RAISE EXCEPTION 'Invoice % is %: its lines can no longer change. Withdraw the approval first.', inv.invoice_number, inv.status
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END LOOP;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER freeze_issued BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION fm.freeze_issued_lines();
CREATE TRIGGER touch BEFORE UPDATE ON invoice_lines FOR EACH ROW EXECUTE FUNCTION fm.touch_row();
ALTER TABLE invoice_lines ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_by uuid REFERENCES users(id), ADD COLUMN updated_device text;

-- ------------------------------------------------------------------ adjustments log
CREATE TABLE invoice_adjustments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id  uuid NOT NULL REFERENCES invoices(id),
  line_id     uuid REFERENCES invoice_lines(id),
  action      text NOT NULL CHECK (action IN ('line_adjusted','line_deferred','approved','second_approved','sent','approval_withdrawn','created_from_partial')),
  field       text,
  old_value   text,
  new_value   text,
  reason      text,
  user_id     uuid NOT NULL REFERENCES users(id),
  device_id   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (action NOT IN ('line_adjusted','line_deferred','approval_withdrawn') OR length(btrim(coalesce(reason, ''))) >= 10)
);
CREATE INDEX invoice_adjustments_invoice ON invoice_adjustments (invoice_id, created_at);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON invoice_adjustments FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON invoice_adjustments FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

-- ------------------------------------------------------------------ certificates and other documents
CREATE TABLE documents (
  id               uuid PRIMARY KEY,
  site_id          uuid NOT NULL REFERENCES sites(id),
  job_id           uuid REFERENCES jobs(id),
  asset_id         uuid REFERENCES assets(id),
  doc_type         text NOT NULL CHECK (doc_type IN ('boiler_service_record','legionella_record','fgas_record','service_record')),
  reference        text NOT NULL UNIQUE,
  title            text NOT NULL,
  version          int NOT NULL DEFAULT 1 CHECK (version > 0),
  supersedes_id    uuid REFERENCES documents(id),
  mime_type        text NOT NULL CHECK (mime_type = 'application/pdf'),
  size_bytes       int NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10000000),
  sha256           text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content          bytea NOT NULL,
  source_event_id  uuid REFERENCES job_events(id),
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, doc_type, version),
  CHECK (octet_length(content) = size_bytes),
  CHECK (encode(sha256(content), 'hex') = sha256)
);
CREATE INDEX documents_site ON documents (site_id, created_at DESC);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON documents FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON documents FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

-- ------------------------------------------------------------------ live notifications
CREATE FUNCTION fm.notify_live() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  j jsonb := to_jsonb(NEW);
BEGIN
  PERFORM pg_notify('fm_live', jsonb_build_object(
    'table', TG_TABLE_NAME, 'op', TG_OP, 'id', j -> 'id',
    'job_id', coalesce(j -> 'job_id', CASE WHEN TG_TABLE_NAME = 'jobs' THEN j -> 'id' END),
    'event_type', j -> 'event_type', 'status', j -> 'status', 'customer_id', j -> 'customer_id')::text);
  RETURN NULL;
END $$;
CREATE TRIGGER notify_live AFTER INSERT ON job_events FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
CREATE TRIGGER notify_live AFTER INSERT OR UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
CREATE TRIGGER notify_live AFTER UPDATE OF status ON jobs FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
CREATE TRIGGER notify_live AFTER INSERT ON documents FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

-- ------------------------------------------------------------------ grants
GRANT SELECT, INSERT ON invoice_adjustments, documents TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON invoice_adjustments, documents FROM northgate_app;
GRANT EXECUTE ON FUNCTION fm.approval_limit() TO northgate_app;
