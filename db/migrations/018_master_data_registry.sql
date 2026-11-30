-- 018_master_data_registry: the reference registry (part 2 of the finance, data, users and master data work; Part 4,
-- Option 2 of the colleagues' document). One place for reference data, one resolver used by every module.
--  * registry_sources: the four authoritative sources (address gazetteer, company register, parts catalogue,
--    certification registers) with the version of our local copy. The copies: site_address_lookup (already here, gains
--    source_version), registry_companies, registry_parts, registry_certifications.
--  * registry_source_updates: entries a source has published that our copy has not taken yet (a simulated feed).
--  * registry_organisations: one record per organisation, keyed on its company number. organisation_roles: customer,
--    supplier or both. customers and fleet_suppliers gain organisation_id, so one organisation is one record.
--  * registry_exceptions: the controlled exception route, for something with no key in its source yet: a reason, a map
--    pin (addresses), and a second person who decides. Nobody decides their own.
--  * sites: uprn may be empty only while the site is held by an exception (exception_id). Its location then comes from
--    the exception's map pin. An invoice for such a site cannot be approved until the exception is approved or the
--    address is matched (enforced here, not just on screen).
--  * registry_events: APPEND-ONLY, hash-chained (the seventh chain): every registry change.
--  * fm.holds_level(): whether a person holds a capability at one of the given levels (raise = W, decide = A).
SET search_path = fm, public;

-- ------------------------------------------------------------------ sources and their local copies
CREATE TABLE registry_sources (
  code          text PRIMARY KEY CHECK (code IN ('address','company','part','certification')),
  name          text NOT NULL,
  version       int NOT NULL DEFAULT 1 CHECK (version >= 1),
  refreshed_at  timestamptz NOT NULL DEFAULT now(),
  refreshed_by  uuid REFERENCES users(id)
);
INSERT INTO registry_sources (code, name) VALUES
  ('address', 'Address gazetteer'), ('company', 'Company register'), ('part', 'Parts catalogue'), ('certification', 'Certification registers');

ALTER TABLE site_address_lookup ADD COLUMN source_version int NOT NULL DEFAULT 1;

CREATE TABLE registry_companies (
  company_number  text PRIMARY KEY CHECK (company_number ~ '^([0-9]{8}|(SC|NI|OC)[0-9]{6}|[0-9]{6})$'),
  name            text NOT NULL,
  country_code    text NOT NULL CHECK (country_code IN ('GB','IE')),
  status          text NOT NULL CHECK (status IN ('active','dissolved')),
  source_version  int NOT NULL DEFAULT 1
);

CREATE TABLE registry_parts (
  catalogue_code  text PRIMARY KEY CHECK (catalogue_code ~ '^NG-[A-Z]{3}-[0-9]{4}$'),
  description     text NOT NULL,
  category        text NOT NULL,
  unit_cost       numeric(10,2) NOT NULL CHECK (unit_cost > 0),
  source_version  int NOT NULL DEFAULT 1
);

-- The holder is part of the key: two schemes' registers can reuse a short number for different people.
CREATE TABLE registry_certifications (
  cert_type        text NOT NULL,
  reference        text NOT NULL,
  employee_number  text NOT NULL CHECK (employee_number ~ '^NG[0-9]{4}$'),
  issued_on        date NOT NULL,
  expires_on       date NOT NULL CHECK (expires_on > issued_on),
  source_version   int NOT NULL DEFAULT 1,
  PRIMARY KEY (cert_type, reference, employee_number)
);

CREATE TABLE registry_source_updates (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_code      text NOT NULL REFERENCES registry_sources(code),
  key              text NOT NULL,
  payload          jsonb NOT NULL,
  published_at     timestamptz NOT NULL,
  applied_version  int,
  applied_at       timestamptz,
  CHECK ((applied_version IS NULL) = (applied_at IS NULL))
);
CREATE INDEX registry_source_updates_waiting ON registry_source_updates (source_code) WHERE applied_at IS NULL;

-- ------------------------------------------------------------------ the controlled exception route
CREATE TABLE registry_exceptions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         text NOT NULL UNIQUE CHECK (reference ~ '^EXC-[0-9]{6}$'),
  kind              text NOT NULL REFERENCES registry_sources(code),
  proposed_name     text NOT NULL CHECK (length(btrim(proposed_name)) >= 3),
  expected_key      text,                                   -- the key we expect the source to publish, if known
  reason            text NOT NULL CHECK (length(btrim(reason)) >= 10),
  customer_id       uuid REFERENCES customers(id),
  latitude          numeric(9,6) CHECK (latitude BETWEEN 49 AND 61),
  longitude         numeric(9,6) CHECK (longitude BETWEEN -8 AND 2),
  three_word_label  text,
  details           jsonb NOT NULL DEFAULT '{}'::jsonb,
  raised_by         uuid NOT NULL REFERENCES users(id),
  raised_at         timestamptz NOT NULL DEFAULT now(),
  raised_device     text NOT NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','matched')),
  decided_by        uuid REFERENCES users(id),
  decided_at        timestamptz,
  decided_device    text,
  decision_note     text,
  matched_key       text,
  matched_at        timestamptz,
  CHECK (kind <> 'address' OR (customer_id IS NOT NULL AND latitude IS NOT NULL AND longitude IS NOT NULL AND three_word_label IS NOT NULL)),
  CHECK (decided_by IS NULL OR decided_by <> raised_by),    -- nobody decides their own exception
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (status NOT IN ('approved','rejected') OR decided_by IS NOT NULL),
  CHECK (status <> 'pending' OR decided_by IS NULL),
  CHECK (status <> 'rejected' OR length(btrim(coalesce(decision_note, ''))) >= 5),
  CHECK ((status = 'matched') = (matched_key IS NOT NULL)),
  CHECK ((matched_key IS NULL) = (matched_at IS NULL))
);
CREATE UNIQUE INDEX registry_exceptions_one_open ON registry_exceptions (kind, lower(proposed_name)) WHERE status = 'pending';

/** Does a person hold a capability at one of these levels (W raise, A decide) at a time? */
CREATE FUNCTION fm.holds_level(p_user uuid, p_capability text, p_levels text[], p_at timestamptz DEFAULT now()) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM fm.person_roles pr
      JOIN LATERAL (SELECT x.level FROM fm.role_capabilities x
                     WHERE x.role_code = pr.role_code AND x.capability_code = p_capability AND x.valid_from <= p_at
                     ORDER BY x.valid_from DESC LIMIT 1) rc ON rc.level = ANY (p_levels)
     WHERE pr.user_id = p_user AND pr.starts_at <= p_at AND (pr.ends_at IS NULL OR pr.ends_at > p_at))
$$;

CREATE FUNCTION fm.registry_exception_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE open_cols text[] := ARRAY['status','decided_by','decided_at','decided_device','decision_note','matched_key','matched_at'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT fm.holds_level(NEW.raised_by, 'exception.decide', ARRAY['W','A'], NEW.raised_at) THEN
      RAISE EXCEPTION 'This person cannot raise an exception (needs the exception.decide capability)' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - open_cols) <> (to_jsonb(OLD) - open_cols) THEN RAISE EXCEPTION 'An exception cannot be changed, only decided or matched'; END IF;
  IF OLD.status = 'matched' THEN RAISE EXCEPTION 'Exception % is closed: it has been matched', OLD.reference; END IF;
  IF OLD.decided_by IS NOT NULL AND (NEW.decided_by, NEW.decided_at, NEW.decided_device, NEW.decision_note) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at, OLD.decided_device, OLD.decision_note) THEN
    RAISE EXCEPTION 'Exception % has already been decided', OLD.reference;
  END IF;
  IF OLD.status <> 'pending' AND NEW.status NOT IN (OLD.status, 'matched') THEN RAISE EXCEPTION 'Exception % has already been decided', OLD.reference; END IF;
  IF NEW.decided_by IS NOT NULL AND OLD.decided_by IS NULL AND NOT fm.holds_level(NEW.decided_by, 'exception.decide', ARRAY['A'], NEW.decided_at) THEN
    RAISE EXCEPTION 'Only a data steward can decide an exception (exception.decide, approve)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER registry_exception_rules BEFORE INSERT OR UPDATE ON registry_exceptions FOR EACH ROW EXECUTE FUNCTION fm.registry_exception_rules();
CREATE TRIGGER append_only_delete BEFORE DELETE ON registry_exceptions FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();

-- ------------------------------------------------------------------ organisations: one record, customer and/or supplier
CREATE TABLE registry_organisations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_number  text UNIQUE REFERENCES registry_companies(company_number),
  name            text NOT NULL,
  exception_id    uuid REFERENCES registry_exceptions(id) DEFERRABLE INITIALLY DEFERRED,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid REFERENCES users(id),
  created_device  text NOT NULL,
  CHECK (company_number IS NOT NULL OR exception_id IS NOT NULL)   -- no number: only through an exception
);
CREATE FUNCTION fm.organisation_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Organisations are never deleted'; END IF;
  IF OLD.company_number IS NOT NULL AND NEW.company_number IS DISTINCT FROM OLD.company_number THEN
    RAISE EXCEPTION 'An organisation''s company number cannot be changed once matched';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER organisation_rules BEFORE UPDATE OR DELETE ON registry_organisations FOR EACH ROW EXECUTE FUNCTION fm.organisation_rules();

CREATE TABLE organisation_roles (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id  uuid NOT NULL REFERENCES registry_organisations(id),
  role             text NOT NULL CHECK (role IN ('customer','supplier')),
  starts_at        timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  created_device   text NOT NULL,
  UNIQUE (organisation_id, role)
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON organisation_roles FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();

ALTER TABLE customers ADD COLUMN organisation_id uuid UNIQUE REFERENCES registry_organisations(id);
ALTER TABLE fleet_suppliers ADD COLUMN organisation_id uuid REFERENCES registry_organisations(id);

-- Existing data (an upgrade rather than a fresh seed): copy what is already keyed, then link it.
INSERT INTO registry_companies (company_number, name, country_code, status)
  SELECT c.company_number, c.organisation_name, e.country_code, 'active' FROM customers c JOIN legal_entities e ON e.id = c.entity_id;
INSERT INTO registry_organisations (company_number, name, created_at, created_device)
  SELECT company_number, organisation_name, created_at, 'migration-018' FROM customers;
UPDATE customers c SET organisation_id = o.id FROM registry_organisations o WHERE o.company_number = c.company_number;
INSERT INTO organisation_roles (organisation_id, role, starts_at, created_device) SELECT organisation_id, 'customer', created_at, 'migration-018' FROM customers;
INSERT INTO registry_parts (catalogue_code, description, category, unit_cost) SELECT catalogue_code, description, category, unit_cost FROM parts;
INSERT INTO registry_certifications (cert_type, reference, employee_number, issued_on, expires_on)
  SELECT DISTINCT ON (c.cert_type, c.reference, e.employee_number) c.cert_type, c.reference, e.employee_number, c.issued_on, c.expires_on
    FROM engineer_certifications c JOIN engineers e ON e.id = c.engineer_id ORDER BY c.cert_type, c.reference, e.employee_number, c.issued_on DESC;
-- Suppliers had no company number before, so an upgraded supplier stays unlinked until a person links it.
ALTER TABLE customers ALTER COLUMN organisation_id SET NOT NULL;

-- ------------------------------------------------------------------ sites held by an exception
ALTER TABLE sites ALTER COLUMN uprn DROP NOT NULL;
ALTER TABLE sites ADD COLUMN exception_id uuid REFERENCES registry_exceptions(id);
ALTER TABLE sites ADD CONSTRAINT sites_keyed_or_held CHECK (uprn IS NOT NULL OR exception_id IS NOT NULL);

-- Site location always comes from the lookup, or from the exception's map pin while the address has no key. Never typed.
CREATE OR REPLACE FUNCTION fm.site_location_from_lookup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.uprn IS NULL THEN
    IF TG_OP = 'UPDATE' AND OLD.uprn IS NOT NULL THEN RAISE EXCEPTION 'A verified address cannot become unverified'; END IF;
    SELECT x.latitude, x.longitude INTO NEW.latitude, NEW.longitude
      FROM fm.registry_exceptions x WHERE x.id = NEW.exception_id AND x.kind = 'address' AND x.customer_id = NEW.customer_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'A site without a UPRN must be held by an address exception for its customer' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  SELECT l.latitude, l.longitude INTO NEW.latitude, NEW.longitude
  FROM fm.site_address_lookup l WHERE l.uprn = NEW.uprn;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UPRN % is not in the address lookup', NEW.uprn;
  END IF;
  RETURN NEW;
END $$;

/** Why a site cannot be invoiced yet (its address is unverified and no second person has approved it), or NULL. */
CREATE FUNCTION fm.site_invoice_block(p_site uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
  SELECT format('The address of %s is unverified (%s, %s). A second person must approve it, or it must be matched, before invoicing.', s.name, x.reference, x.status)
    FROM fm.sites s JOIN fm.registry_exceptions x ON x.id = s.exception_id
   WHERE s.id = p_site AND s.uprn IS NULL AND x.status <> 'approved'
$$;

CREATE FUNCTION fm.enforce_verified_site() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE why text;
BEGIN
  IF (NEW.approved_by IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.approved_by IS DISTINCT FROM OLD.approved_by))
     OR (NEW.second_approved_by IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.second_approved_by IS DISTINCT FROM OLD.second_approved_by)) THEN
    why := fm.site_invoice_block(NEW.site_id);
    IF why IS NOT NULL THEN RAISE EXCEPTION '%', why USING ERRCODE = 'check_violation'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER enforce_verified_site BEFORE INSERT OR UPDATE OF approved_by, second_approved_by ON invoices FOR EACH ROW EXECUTE FUNCTION fm.enforce_verified_site();

-- The Board's list of sites includes a site whose address is not verified yet (town and postcode empty).
CREATE OR REPLACE VIEW board.sites AS
SELECT s.id AS site_id, s.name AS site_name, s.site_type, s.customer_id, c.organisation_name AS customer_name,
       l.town, l.county, l.postcode, coalesce(l.country_code, e.country_code) AS country_code, e.code AS entity_code
  FROM fm.sites s JOIN fm.customers c ON c.id = s.customer_id LEFT JOIN fm.site_address_lookup l ON l.uprn = s.uprn
  JOIN fm.legal_entities e ON e.id = c.entity_id;
COMMENT ON VIEW board.sites IS 'Sites (buildings) maintained for customers, with town and county, country (GB or IE) and the company that serves them. postcode is an Eircode for Irish sites. Town, county and postcode are empty while a new address is unverified.';

-- ------------------------------------------------------------------ the registry log (seventh hash chain)
CREATE TABLE registry_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq              bigint UNIQUE,
  event_type       text NOT NULL CHECK (event_type IN ('source_refreshed','entry_changed','record_created','organisation_created','role_added','exception_raised','exception_approved','exception_rejected','matched')),
  kind             text NOT NULL REFERENCES registry_sources(code),
  subject          text NOT NULL,                            -- what it is about, in words
  record_id        uuid,                                     -- the site, organisation, part or certification
  exception_id     uuid REFERENCES registry_exceptions(id),
  occurred_at      timestamptz NOT NULL,
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  latitude         numeric(9,6),
  longitude        numeric(9,6),
  idempotency_key  text NOT NULL UNIQUE,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  prev_hash        text,
  hash             text
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON registry_events FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON registry_events FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

ALTER TABLE chain_heads DROP CONSTRAINT chain_heads_table_name_check;
ALTER TABLE chain_heads ADD CONSTRAINT chain_heads_table_name_check
  CHECK (table_name IN ('job_events','ledger_entries','stock_movements','van_events','import_events','access_events','registry_events'));
INSERT INTO chain_heads (table_name) VALUES ('registry_events');
CREATE TRIGGER hash_chain BEFORE INSERT ON registry_events FOR EACH ROW EXECUTE FUNCTION fm.chain_row();
ALTER TABLE registry_events ALTER COLUMN seq SET NOT NULL, ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;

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
  IF p_table NOT IN ('job_events','ledger_entries','stock_movements','van_events','import_events','access_events','registry_events') THEN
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

CREATE TRIGGER notify_live AFTER INSERT OR UPDATE ON registry_exceptions FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
CREATE TRIGGER notify_live AFTER INSERT ON registry_events FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

-- ------------------------------------------------------------------ grants
GRANT SELECT ON registry_sources, registry_companies, registry_parts, registry_certifications, registry_source_updates, registry_exceptions,
  registry_organisations, organisation_roles, registry_events TO northgate_app;
GRANT INSERT ON registry_companies, registry_parts, registry_certifications, registry_exceptions, registry_organisations, organisation_roles, registry_events,
  site_address_lookup, parts TO northgate_app;
GRANT UPDATE (version, refreshed_at, refreshed_by) ON registry_sources TO northgate_app;
GRANT UPDATE (name, status, source_version) ON registry_companies TO northgate_app;
GRANT UPDATE (applied_version, applied_at) ON registry_source_updates TO northgate_app;
GRANT UPDATE (status, decided_by, decided_at, decided_device, decision_note, matched_key, matched_at) ON registry_exceptions TO northgate_app;
GRANT UPDATE (company_number, name) ON registry_organisations TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON registry_events, organisation_roles FROM northgate_app;
GRANT EXECUTE ON FUNCTION fm.holds_level(uuid, text, text[], timestamptz), fm.site_invoice_block(uuid) TO northgate_app;
