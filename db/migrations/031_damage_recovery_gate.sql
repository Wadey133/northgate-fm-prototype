-- 031_damage_recovery_gate: fleet F3c part 2 (Prompt 21b): recovering the cost of new van damage, and the connection
-- point for a drive-through camera gate run by another company.
--  * gate_passes: each pass a gate provider sends us, signed: the provider and its own event id (a resend is the same
--    pass), the lane, the number plate as the gate read it, the direction, when, how many angles, the lane's tread and
--    weight if it has them, and the provider's own damage findings if it has them. Write-once. A plate that matches no
--    van keeps its images on the pass (held_images) until the fleet manager says which van it was; never guessed.
--  * gate_pass_matches: which van a pass was, by the plate or by hand (with a reason), the van event and, when the lane
--    sent tread and weight, the inspection it made. Write-once; one per pass.
--  * van_photos gains gate_pass_id and the gate's angles (the four sides, the roof and the four corners).
--  * damage_findings gains gate_pass_id (a third owner, beside a photo check and a handover) and source 'provider': a
--    mark the gate provider's own software suggested, decided by the fleet manager like an AI suggestion.
--  * recovery_events: APPEND-ONLY and hash-chained (the tenth chain): what the fleet manager decided about recovering
--    the cost of a confirmed new mark (an internal recharge to the depot, an insurance claim, a third party, or no
--    recovery), the driver it was put to, the estimate in the van company's currency, each evidence pack downloaded,
--    the amount recovered and the closing. A case's state is its latest event; a change of mind is a new event with
--    a reason. Nothing here posts to the ledger: repairs post through work orders as before.
--  * Capabilities damage_recovery.review (fleet manager writes; internal auditor reads) and van_damage.confirm
--    (engineers, their own van), for a database being upgraded; a new one gets them with the matrix in the demo data.
SET search_path = fm, public;

ALTER TABLE van_events DROP CONSTRAINT van_events_event_type_check;
ALTER TABLE van_events ADD CONSTRAINT van_events_event_type_check CHECK (event_type IN (
  'assigned','unassigned','paired','odometer','walkround_ok','defect_reported','defect_cleared','service_completed','mot_passed',
  'status_changed','correction','fault_detected','fault_cleared','work_order_raised','work_order_booked','work_completed','jobs_reassigned',
  'door_opened','alarm','stock_count','handover','inspection','photo_check','gate_pass'));

-- ------------------------------------------------------------------ the gate
CREATE TABLE gate_passes (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider           text NOT NULL CHECK (provider ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  provider_event_id  text NOT NULL CHECK (length(provider_event_id) BETWEEN 1 AND 120),
  lane_id            uuid NOT NULL REFERENCES fleet_suppliers(id),
  plate_read         text NOT NULL CHECK (length(plate_read) BETWEEN 1 AND 20),
  direction          text NOT NULL CHECK (direction IN ('in','out')),
  captured_at        timestamptz NOT NULL,
  angle_count        int NOT NULL CHECK (angle_count BETWEEN 1 AND 12),
  tread              jsonb,                                  -- {fl, fr, rl, rr} in mm, if the lane measures tread
  weight_kg          int CHECK (weight_kg BETWEEN 500 AND 8000),
  provider_findings  jsonb NOT NULL DEFAULT '[]'::jsonb,     -- [{angle, panel, kind, size_mm, location, confidence}] as sent
  held_images        jsonb,                                  -- [{angle, mime, sha256, data}] while no van matches the plate
  body_sha256        text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  user_id            uuid NOT NULL REFERENCES users(id),      -- the platform, which received it
  device_id          text NOT NULL,
  received_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_event_id),
  CHECK (jsonb_typeof(provider_findings) = 'array'),
  CHECK (held_images IS NULL OR jsonb_typeof(held_images) = 'array'),
  CHECK ((tread IS NULL) = (weight_kg IS NULL))
);
CREATE INDEX gate_passes_received ON gate_passes (received_at DESC);

CREATE TABLE gate_pass_matches (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pass_id        uuid NOT NULL UNIQUE REFERENCES gate_passes(id),
  van_id         uuid NOT NULL REFERENCES vans(id),
  method         text NOT NULL CHECK (method IN ('plate','by_hand')),
  reason         text CHECK (length(btrim(reason)) BETWEEN 5 AND 300),
  van_event_id   uuid NOT NULL UNIQUE REFERENCES van_events(id),
  inspection_id  uuid UNIQUE REFERENCES van_inspections(id),
  user_id        uuid NOT NULL REFERENCES users(id),
  device_id      text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((method = 'by_hand') = (reason IS NOT NULL))
);
CREATE INDEX gate_pass_matches_van ON gate_pass_matches (van_id, created_at DESC);

ALTER TABLE van_photos ADD COLUMN gate_pass_id uuid REFERENCES gate_passes(id);
ALTER TABLE van_photos DROP CONSTRAINT van_photos_one_owner;
ALTER TABLE van_photos ADD CONSTRAINT van_photos_one_owner CHECK (num_nonnulls(handover_id, inspection_id, check_id, gate_pass_id) = 1);
ALTER TABLE van_photos DROP CONSTRAINT van_photos_view_check;
ALTER TABLE van_photos ADD CONSTRAINT van_photos_view_check CHECK (view IN (
  'front','rear','nearside','offside','load_area','dashboard','scanner','roof','front_nearside','front_offside','rear_nearside','rear_offside'));
ALTER TABLE van_photos ADD CONSTRAINT van_photos_gate_view UNIQUE (gate_pass_id, view);

-- ------------------------------------------------------------------ findings at the gate
ALTER TABLE damage_findings ADD COLUMN gate_pass_id uuid REFERENCES gate_passes(id);
ALTER TABLE damage_findings DROP CONSTRAINT damage_findings_check;   -- num_nonnulls(check_id, handover_id) = 1
ALTER TABLE damage_findings ADD CONSTRAINT damage_findings_one_owner CHECK (num_nonnulls(check_id, handover_id, gate_pass_id) = 1);
ALTER TABLE damage_findings DROP CONSTRAINT damage_findings_source_check;
ALTER TABLE damage_findings ADD CONSTRAINT damage_findings_source_check CHECK (source IN ('ai','person','provider'));
ALTER TABLE damage_findings DROP CONSTRAINT damage_findings_check1;  -- (source = 'ai') = (ai_suggestion IS NOT NULL)
ALTER TABLE damage_findings ADD CONSTRAINT damage_findings_suggested CHECK ((source IN ('ai','provider')) = (ai_suggestion IS NOT NULL));
ALTER TABLE damage_findings DROP CONSTRAINT damage_findings_check2;  -- (source = 'ai') = (confidence IS NOT NULL)
ALTER TABLE damage_findings ADD CONSTRAINT damage_findings_confidence CHECK (source <> 'person' OR confidence IS NULL);
ALTER TABLE damage_findings ADD CONSTRAINT damage_findings_ai_confidence CHECK (source <> 'ai' OR confidence IS NOT NULL);
CREATE INDEX damage_findings_gate ON damage_findings (gate_pass_id);

-- ------------------------------------------------------------------ recovery
CREATE TABLE recovery_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq                 bigint UNIQUE,
  event_type          text NOT NULL CHECK (event_type IN ('decided','pack_downloaded','recovered','closed')),
  finding_id          uuid NOT NULL REFERENCES damage_findings(id),
  van_id              uuid NOT NULL REFERENCES vans(id),
  entity_id           uuid NOT NULL,
  currency            text NOT NULL,
  route               text CHECK (route IN ('recharge','insurance','third_party','none')),
  driver_engineer_id  uuid REFERENCES engineers(id),
  estimate            numeric(12,2) CHECK (estimate >= 0),
  amount_recovered    numeric(12,2) CHECK (amount_recovered >= 0),
  claim_reference     text CHECK (length(claim_reference) BETWEEN 3 AND 40),
  reason              text NOT NULL CHECK (length(btrim(reason)) BETWEEN 5 AND 500),
  occurred_at         timestamptz NOT NULL,
  user_id             uuid NOT NULL REFERENCES users(id),
  device_id           text NOT NULL,
  idempotency_key     text NOT NULL UNIQUE,
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb,
  recorded_at         timestamptz NOT NULL DEFAULT now(),
  prev_hash           text,
  hash                text,
  FOREIGN KEY (entity_id, currency) REFERENCES legal_entities(id, currency),
  CHECK ((event_type = 'decided') = (route IS NOT NULL)),
  CHECK (event_type <> 'decided' OR route = 'none' OR estimate IS NOT NULL),
  CHECK ((event_type = 'recovered') = (amount_recovered IS NOT NULL))
);
CREATE INDEX recovery_events_finding ON recovery_events (finding_id, seq DESC);

-- A decision names a mark that was confirmed as new damage, and the van and company it belongs to.
CREATE FUNCTION fm.recovery_event_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  f record;
BEGIN
  SELECT d.van_id, d.is_new, d.decision, b.entity_id INTO f
    FROM fm.damage_findings d JOIN fm.vans v ON v.id = d.van_id JOIN fm.fleet_batches b ON b.id = v.batch_id WHERE d.id = NEW.finding_id;
  IF f.decision = 'rejected' OR NOT f.is_new THEN
    RAISE EXCEPTION 'Only a mark confirmed as new damage can be recovered' USING ERRCODE = 'check_violation';
  END IF;
  IF f.van_id <> NEW.van_id OR f.entity_id <> NEW.entity_id THEN
    RAISE EXCEPTION 'The recovery must name the van and company of the mark' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.event_type <> 'decided' AND NOT EXISTS (SELECT 1 FROM fm.recovery_events WHERE finding_id = NEW.finding_id AND event_type = 'decided') THEN
    RAISE EXCEPTION 'Decide the recovery first' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER recovery_event_rules BEFORE INSERT ON recovery_events FOR EACH ROW EXECUTE FUNCTION fm.recovery_event_rules();

ALTER TABLE chain_heads DROP CONSTRAINT chain_heads_table_name_check;
ALTER TABLE chain_heads ADD CONSTRAINT chain_heads_table_name_check
  CHECK (table_name IN ('job_events','ledger_entries','stock_movements','van_events','import_events','access_events','registry_events','segment_events','export_events','recovery_events'));
INSERT INTO chain_heads (table_name) VALUES ('recovery_events');
CREATE TRIGGER hash_chain BEFORE INSERT ON recovery_events FOR EACH ROW EXECUTE FUNCTION fm.chain_row();
ALTER TABLE recovery_events ALTER COLUMN seq SET NOT NULL, ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;

-- As in 024, with the tenth chain.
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
  IF p_table NOT IN ('job_events','ledger_entries','stock_movements','van_events','import_events','access_events','registry_events','segment_events','export_events','recovery_events') THEN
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

-- ------------------------------------------------------------------ capabilities, when upgrading
INSERT INTO capabilities (code, area, label, sort)
  SELECT 'damage_recovery.review', 'Fleet (added)', 'Decide how van damage is recovered', (SELECT max(sort) + 1 FROM capabilities) WHERE EXISTS (SELECT 1 FROM roles);
INSERT INTO capabilities (code, area, label, sort)
  SELECT 'van_damage.confirm', 'Fleet (added)', 'Confirm or reject damage the AI or a gate suggests', (SELECT max(sort) + 1 FROM capabilities) WHERE EXISTS (SELECT 1 FROM roles);
INSERT INTO role_capabilities (role_code, capability_code, level, scope, second_person, valid_from)
  SELECT g.role, g.cap, g.level, g.scope, false, now() FROM roles r JOIN (VALUES
    ('fleet_manager', 'damage_recovery.review', 'W', 'all'), ('internal_auditor', 'damage_recovery.review', 'R', 'all'),
    ('fleet_manager', 'van_damage.confirm', 'W', 'all'), ('engineer', 'van_damage.confirm', 'W', 'own')) g(role, cap, level, scope) ON g.role = r.code;

-- ------------------------------------------------------------------ write-once, grants, live updates
DO $$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['gate_passes','gate_pass_matches','recovery_events'] LOOP
    EXECUTE format('CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON fm.%I FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation()', tab);
    EXECUTE format('CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON fm.%I FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation()', tab);
    EXECUTE format('GRANT SELECT, INSERT ON fm.%I TO northgate_app', tab);
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON fm.%I FROM northgate_app', tab);
    EXECUTE format('CREATE TRIGGER notify_live AFTER INSERT ON fm.%I FOR EACH ROW EXECUTE FUNCTION fm.notify_live()', tab);
  END LOOP;
END $$;
