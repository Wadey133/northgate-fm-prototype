-- 017_roles_capabilities: user roles and capabilities as data (part 1 of the finance, data, users and master data
-- work; Part 3 of the colleagues' document).
--  * roles and capabilities: the 21 roles of the matrix plus Fleet manager, and 52 capabilities named subject.verb
--    plus one for fleet. role_capabilities is the matrix: level, scope and whether a second person must approve.
--    Effective-dated and never edited: a change is a new row (role_capabilities_current shows the latest).
--  * person_roles: who holds which role, from and to the moment, optionally for one company. A person may hold
--    several. An External auditor grant must end. Only ends_at may be set afterwards (a removal takes effect at once).
--  * superusers: the Superuser capability (grants and removes roles). At most six active holders, enforced here.
--  * role_requests: a grant or removal requested by one Superuser and decided by another. Nobody grants a role to
--    themselves or decides their own request.
--  * access_events: APPEND-ONLY, hash-chained (the sixth chain): every request, decision, grant and removal.
--  * fm.can_at(user, capability, at) / fm.can(user, capability): the scope a person holds a capability with at a
--    time (all, own or sample), or NULL. Invoice approvals now check it in the database: a first approval needs
--    invoice.approve (own customers only for a client manager), a second approval invoice.approve_second.
--  * users.role keeps each person's main role for the "Acting as" pickers; it now accepts the new role codes too.
SET search_path = fm, public;

CREATE TABLE roles (
  code        text PRIMARY KEY CHECK (code ~ '^[a-z_]+$'),
  name        text NOT NULL UNIQUE,
  who         text NOT NULL,
  hard_limit  text NOT NULL,
  sort        int NOT NULL
);

CREATE TABLE capabilities (
  code   text PRIMARY KEY CHECK (code ~ '^[a-z_]+\.[a-z_]+$'),
  area   text NOT NULL,
  label  text NOT NULL,
  sort   int NOT NULL
);

CREATE TABLE role_capabilities (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role_code        text NOT NULL REFERENCES roles(code),
  capability_code  text NOT NULL REFERENCES capabilities(code),
  level            text NOT NULL CHECK (level IN ('R','W','A','X','V','-')),  -- '-' withdraws the capability
  scope            text NOT NULL CHECK (scope IN ('all','own','sample')),
  second_person    boolean NOT NULL DEFAULT false,
  valid_from       timestamptz NOT NULL,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (role_code, capability_code, valid_from)
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON role_capabilities FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();

CREATE VIEW role_capabilities_current AS
SELECT DISTINCT ON (role_code, capability_code) role_code, capability_code, level, scope, second_person, valid_from
  FROM role_capabilities ORDER BY role_code, capability_code, valid_from DESC;

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN (
  'engineer','client_manager','finance','board','auditor','scheduler','admin','fleet_manager',
  'ap_clerk','ar_clerk','gl_clerk','reporting','finance_supervisor','finance_director','buyer','data_steward','dataio_operator',
  'master_data_loader','transaction_loader','internal_auditor','external_auditor','fraud_reviewer','platform_admin','system'));

CREATE TABLE role_requests (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference        text NOT NULL UNIQUE CHECK (reference ~ '^ACC-[0-9]{6}$'),
  kind             text NOT NULL CHECK (kind IN ('grant','remove','superuser_add','superuser_remove')),
  user_id          uuid NOT NULL REFERENCES users(id),         -- whose access changes
  role_code        text REFERENCES roles(code),
  entity_id        uuid REFERENCES legal_entities(id),         -- a grant for one company only
  person_role_id   uuid,                                       -- the grant a removal ends
  ends_on          date,                                       -- a grant's end date
  reason           text NOT NULL CHECK (length(btrim(reason)) >= 5),
  requested_by     uuid NOT NULL REFERENCES users(id),
  requested_at     timestamptz NOT NULL DEFAULT now(),
  requested_device text NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by       uuid REFERENCES users(id),
  decided_at       timestamptz,
  decided_device   text,
  decision_note    text,
  CHECK ((kind IN ('grant','remove')) = (role_code IS NOT NULL)),
  CHECK (kind <> 'remove' OR person_role_id IS NOT NULL),
  CHECK (requested_by <> user_id),                             -- nobody grants or removes their own access
  CHECK (decided_by IS NULL OR (decided_by <> requested_by AND decided_by <> user_id)),
  CHECK ((status = 'pending') = (decided_by IS NULL)),
  CHECK (status <> 'rejected' OR length(btrim(coalesce(decision_note, ''))) >= 5),
  CHECK (role_code IS DISTINCT FROM 'external_auditor' OR kind <> 'grant' OR ends_on IS NOT NULL)
);
CREATE INDEX role_requests_pending ON role_requests (requested_at) WHERE status = 'pending';

CREATE TABLE person_roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id),
  role_code    text NOT NULL REFERENCES roles(code),
  entity_id    uuid REFERENCES legal_entities(id),
  starts_at    timestamptz NOT NULL,
  ends_at      timestamptz,
  request_id   uuid REFERENCES role_requests(id),
  granted_by   uuid REFERENCES users(id),
  approved_by  uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at IS NULL OR ends_at >= starts_at),
  CHECK (role_code <> 'external_auditor' OR ends_at IS NOT NULL),
  CHECK (granted_by IS NULL OR approved_by IS NULL OR granted_by <> approved_by)
);
CREATE INDEX person_roles_user ON person_roles (user_id);
CREATE UNIQUE INDEX person_roles_one_open ON person_roles (user_id, role_code, coalesce(entity_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE ends_at IS NULL;
ALTER TABLE role_requests ADD CONSTRAINT role_requests_person_role FOREIGN KEY (person_role_id) REFERENCES person_roles(id);

-- A grant is never edited: only its end date may be set, once (a removal or an early end).
CREATE FUNCTION fm.person_role_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Role grants are never deleted (append-only): end them instead'; END IF;
  IF (to_jsonb(NEW) - 'ends_at') <> (to_jsonb(OLD) - 'ends_at') THEN RAISE EXCEPTION 'A role grant cannot be changed, only ended'; END IF;
  IF OLD.ends_at IS NOT NULL AND NEW.ends_at IS DISTINCT FROM OLD.ends_at AND NEW.ends_at > OLD.ends_at THEN
    RAISE EXCEPTION 'An ended role cannot be extended: grant it again';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER person_role_rules BEFORE UPDATE OR DELETE ON person_roles FOR EACH ROW EXECUTE FUNCTION fm.person_role_rules();

CREATE TABLE superusers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id),
  since       timestamptz NOT NULL,
  until       timestamptz,
  request_id  uuid REFERENCES role_requests(id),
  granted_by  uuid REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  CHECK (until IS NULL OR until >= since)
);
CREATE UNIQUE INDEX superusers_one_open ON superusers (user_id) WHERE until IS NULL;

-- At most six people hold the Superuser capability at once.
CREATE FUNCTION fm.superuser_limit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM fm.superusers WHERE until IS NULL) > 6 THEN
    RAISE EXCEPTION 'At most six people may hold the Superuser capability' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER superuser_limit AFTER INSERT OR UPDATE ON superusers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fm.superuser_limit();
CREATE TRIGGER append_only_delete BEFORE DELETE ON superusers FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();

CREATE FUNCTION fm.is_superuser(p_user uuid, p_at timestamptz DEFAULT now()) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
  SELECT EXISTS (SELECT 1 FROM fm.superusers s WHERE s.user_id = p_user AND s.since <= p_at AND (s.until IS NULL OR s.until > p_at))
$$;

-- Requests are made and decided by Superusers (the database checks, not just the screen).
CREATE FUNCTION fm.role_request_rules() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NOT fm.is_superuser(NEW.requested_by) THEN
    RAISE EXCEPTION 'Only a Superuser can request an access change' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'pending' THEN RAISE EXCEPTION 'Request % has already been decided', OLD.reference; END IF;
    IF (to_jsonb(NEW) - ARRAY['status','decided_by','decided_at','decided_device','decision_note']) <> (to_jsonb(OLD) - ARRAY['status','decided_by','decided_at','decided_device','decision_note']) THEN
      RAISE EXCEPTION 'A request cannot be changed, only decided';
    END IF;
    IF NOT fm.is_superuser(NEW.decided_by) THEN RAISE EXCEPTION 'Only a Superuser can decide an access change' USING ERRCODE = 'check_violation'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER role_request_rules BEFORE INSERT OR UPDATE ON role_requests FOR EACH ROW EXECUTE FUNCTION fm.role_request_rules();
CREATE TRIGGER append_only_delete BEFORE DELETE ON role_requests FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();

-- ------------------------------------------------------------------ the access log (sixth hash chain)
CREATE TABLE access_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq              bigint UNIQUE,
  event_type       text NOT NULL CHECK (event_type IN ('requested','approved','rejected','granted','removed','superuser_added','superuser_removed')),
  request_id       uuid REFERENCES role_requests(id),
  subject_user_id  uuid NOT NULL REFERENCES users(id),
  role_code        text REFERENCES roles(code),
  occurred_at      timestamptz NOT NULL,
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  prev_hash        text,
  hash             text
);
CREATE INDEX access_events_subject ON access_events (subject_user_id, seq);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON access_events FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON access_events FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

ALTER TABLE chain_heads DROP CONSTRAINT chain_heads_table_name_check;
ALTER TABLE chain_heads ADD CONSTRAINT chain_heads_table_name_check
  CHECK (table_name IN ('job_events','ledger_entries','stock_movements','van_events','import_events','access_events'));
INSERT INTO chain_heads (table_name) VALUES ('access_events');
CREATE TRIGGER hash_chain BEFORE INSERT ON access_events FOR EACH ROW EXECUTE FUNCTION fm.chain_row();
ALTER TABLE access_events ALTER COLUMN seq SET NOT NULL, ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;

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
  IF p_table NOT IN ('job_events','ledger_entries','stock_movements','van_events','import_events','access_events') THEN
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

-- ------------------------------------------------------------------ capability checks
/** The scope ('all', 'own' or 'sample') with which a person held a capability at a time, or NULL. */
CREATE FUNCTION fm.can_at(p_user uuid, p_capability text, p_at timestamptz) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
  SELECT CASE WHEN p_capability = 'role.grant' THEN (CASE WHEN fm.is_superuser(p_user, p_at) THEN 'all' END) ELSE (
    SELECT rc.scope
      FROM fm.person_roles pr
      JOIN LATERAL (SELECT x.level, x.scope FROM fm.role_capabilities x
                     WHERE x.role_code = pr.role_code AND x.capability_code = p_capability AND x.valid_from <= p_at
                     ORDER BY x.valid_from DESC LIMIT 1) rc ON rc.level <> '-'
     WHERE pr.user_id = p_user
       AND pr.starts_at <= p_at AND (pr.ends_at IS NULL OR pr.ends_at > p_at)
     ORDER BY CASE rc.scope WHEN 'all' THEN 0 WHEN 'own' THEN 1 ELSE 2 END LIMIT 1) END
$$;
CREATE FUNCTION fm.can(p_user uuid, p_capability text) RETURNS text LANGUAGE sql STABLE AS $$ SELECT fm.can_at(p_user, p_capability, now()) $$;

-- Invoice approvals: the approver must hold the capability when they approve (own customers only for client managers).
CREATE FUNCTION fm.enforce_approver_capability() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE scope text;
BEGIN
  IF NEW.approved_by IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.approved_by IS DISTINCT FROM OLD.approved_by) THEN
    scope := fm.can_at(NEW.approved_by, 'invoice.approve', coalesce(NEW.approved_at, now()));
    IF scope IS NULL OR scope = 'sample' THEN
      RAISE EXCEPTION 'This person cannot approve invoices (needs the invoice.approve capability)' USING ERRCODE = 'check_violation';
    END IF;
    IF scope = 'own' AND NOT EXISTS (SELECT 1 FROM fm.customers c WHERE c.id = NEW.customer_id AND c.client_manager_id = NEW.approved_by) THEN
      RAISE EXCEPTION 'A client manager can approve invoices for their own customers only' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.second_approved_by IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.second_approved_by IS DISTINCT FROM OLD.second_approved_by) THEN
    IF fm.can_at(NEW.second_approved_by, 'invoice.approve_second', coalesce(NEW.second_approved_at, now())) IS NULL THEN
      RAISE EXCEPTION 'The second approval above the limit needs the Finance director (invoice.approve_second)' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER enforce_approver_capability BEFORE INSERT OR UPDATE OF approved_by, second_approved_by ON invoices FOR EACH ROW EXECUTE FUNCTION fm.enforce_approver_capability();

CREATE TRIGGER notify_live AFTER INSERT OR UPDATE ON role_requests FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

-- ------------------------------------------------------------------ grants
GRANT SELECT ON roles, capabilities, role_capabilities, role_capabilities_current, person_roles, superusers, role_requests, access_events TO northgate_app;
GRANT INSERT ON role_requests, person_roles, superusers, access_events TO northgate_app;
GRANT UPDATE (status, decided_by, decided_at, decided_device, decision_note) ON role_requests TO northgate_app;
GRANT UPDATE (ends_at) ON person_roles TO northgate_app;
GRANT UPDATE (until) ON superusers TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON access_events, role_capabilities FROM northgate_app;
GRANT EXECUTE ON FUNCTION fm.can_at(uuid, text, timestamptz), fm.can(uuid, text), fm.is_superuser(uuid, timestamptz) TO northgate_app;
