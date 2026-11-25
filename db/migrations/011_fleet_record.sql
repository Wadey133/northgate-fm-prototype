-- 011_fleet_record: the Fleet module's record (slice F1 of docs/fleet-module-plan.pdf).
--  * vehicle_models: makes and models (petrol/diesel or electric), with payload, weight, battery and service interval
--  * fleet_batches: vans bought or leased together, with a lease's shared (pooled) mileage allowance
--  * vans: gains model, batch, VIN, first registration and status. Nullable so this applies to a database built
--    before it; every seeded van has them.
--  * van_assignments: which engineer has which van, from when, and their private-use allowance (history kept)
--  * van_due_dates: MOT, tax, insurance and service due dates for each van (current state; changes are van_events)
--  * van_events: APPEND-ONLY, hash-chained van history (pairing, mileage, walk-round, defects, services, status).
--    Mileage and van data come from the tablet mounted in each van's dashboard, which reads the van's telemetry;
--    the engineer's phone pairs with that tablet.
--  * van_attachments: defect photos, write-once (like documents)
--  * users.role gains fleet_manager
SET search_path = fm, public;

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('engineer','client_manager','finance','board','auditor','scheduler','admin','fleet_manager'));

CREATE TABLE vehicle_models (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  make                   text NOT NULL,
  model                  text NOT NULL,
  powertrain             text NOT NULL CHECK (powertrain IN ('diesel','petrol','electric')),
  payload_kg             int NOT NULL CHECK (payload_kg BETWEEN 300 AND 2500),
  gross_weight_kg        int NOT NULL CHECK (gross_weight_kg BETWEEN 1500 AND 4250),
  battery_kwh            numeric(5,1) CHECK (battery_kwh > 0),
  range_miles            int CHECK (range_miles > 0),
  service_interval_miles int NOT NULL CHECK (service_interval_miles > 0),
  service_interval_months int NOT NULL CHECK (service_interval_months BETWEEN 6 AND 36),
  created_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (make, model),
  -- An electric van has a battery and a range; a petrol or diesel van has neither.
  CHECK ((powertrain = 'electric') = (battery_kwh IS NOT NULL AND range_miles IS NOT NULL))
);

CREATE TABLE fleet_batches (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                       text NOT NULL UNIQUE CHECK (code ~ '^NGB-[0-9]{2}[A-Z]$'),
  funding                    text NOT NULL CHECK (funding IN ('purchase','lease')),
  lessor                     text,
  starts_on                  date NOT NULL,
  term_months                int CHECK (term_months BETWEEN 12 AND 84),
  -- Leases: the whole batch shares one mileage allowance; miles over it cost excess_rate_gbp each at the end.
  allowance_miles_per_van_year int CHECK (allowance_miles_per_van_year > 0),
  excess_rate_gbp            numeric(6,3) CHECK (excess_rate_gbp >= 0),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  created_by                 uuid REFERENCES users(id),
  CHECK ((funding = 'lease') = (lessor IS NOT NULL AND term_months IS NOT NULL
                                AND allowance_miles_per_van_year IS NOT NULL AND excess_rate_gbp IS NOT NULL))
);

ALTER TABLE vans
  ADD COLUMN model_id         uuid REFERENCES vehicle_models(id),
  ADD COLUMN batch_id         uuid REFERENCES fleet_batches(id),
  ADD COLUMN vin              text UNIQUE CHECK (vin ~ '^[A-HJ-NPR-Z0-9]{17}$'),
  ADD COLUMN first_registered date,
  ADD COLUMN status           text NOT NULL DEFAULT 'in_use' CHECK (status IN ('in_use','spare','off_road','disposed')),
  ADD COLUMN status_reason    text,
  ADD CONSTRAINT vans_off_road_reason CHECK (status <> 'off_road' OR status_reason IS NOT NULL);
CREATE INDEX vans_batch ON vans (batch_id);

-- engineers.van_id stays the engineer's current van (the stock and journey code read it). This table is the history
-- behind it, with the private-use policy for each period. The fleet code changes both in one transaction.
CREATE TABLE van_assignments (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  van_id           uuid NOT NULL REFERENCES vans(id),
  engineer_id      uuid NOT NULL REFERENCES engineers(id),
  starts_on        date NOT NULL,
  ends_on          date,
  -- Company policy: private use allowed up to a yearly mileage (settings: fleet_private_miles_per_year, 1,000).
  -- business_commute (no private use) stays available for anyone the policy excludes.
  use_policy       text NOT NULL CHECK (use_policy IN ('business_commute','private_allowed')),
  private_miles_per_year int CHECK (private_miles_per_year > 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid NOT NULL REFERENCES users(id),
  created_device   text NOT NULL,
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CHECK ((use_policy = 'private_allowed') = (private_miles_per_year IS NOT NULL))
);
CREATE UNIQUE INDEX van_assignments_open_van ON van_assignments (van_id) WHERE ends_on IS NULL;
CREATE UNIQUE INDEX van_assignments_open_engineer ON van_assignments (engineer_id) WHERE ends_on IS NULL;

CREATE TABLE van_due_dates (
  van_id         uuid NOT NULL REFERENCES vans(id),
  kind           text NOT NULL CHECK (kind IN ('mot','tax','insurance','service')),
  due_on         date NOT NULL,
  due_miles      int CHECK (due_miles > 0),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     uuid NOT NULL REFERENCES users(id),
  updated_device text NOT NULL,
  PRIMARY KEY (van_id, kind),
  CHECK (kind = 'service' OR due_miles IS NULL)
);

-- APPEND-ONLY van history, hash-chained like job_events. Location is stored only inside the tracking hours
-- (settings: fleet_tracking_hours); outside them the app records mileage and alarms without a location.
CREATE TABLE van_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq                 bigint UNIQUE,
  van_id              uuid NOT NULL REFERENCES vans(id),
  event_type          text NOT NULL CHECK (event_type IN ('assigned','unassigned','paired','odometer','walkround_ok',
                        'defect_reported','defect_cleared','service_completed','mot_passed','status_changed','correction')),
  occurred_at         timestamptz NOT NULL,
  odometer_miles      int CHECK (odometer_miles >= 0),
  engineer_id         uuid REFERENCES engineers(id),
  latitude            numeric(9,6) CHECK (latitude BETWEEN 49 AND 61),
  longitude           numeric(9,6) CHECK (longitude BETWEEN -8 AND 2),
  location_accuracy_m numeric(7,1),
  user_id             uuid NOT NULL REFERENCES users(id),
  device_id           text NOT NULL,
  idempotency_key     text NOT NULL UNIQUE,
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb,
  corrects_event_id   uuid REFERENCES van_events(id),
  recorded_at         timestamptz NOT NULL DEFAULT now(),
  prev_hash           text,
  hash                text,
  CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CHECK (event_type <> 'correction' OR (corrects_event_id IS NOT NULL AND payload ? 'reason')),
  CHECK (event_type <> 'defect_cleared' OR payload ? 'defect_event_id'),
  CHECK (event_type NOT IN ('paired','odometer') OR odometer_miles IS NOT NULL)
);
CREATE INDEX van_events_van ON van_events (van_id, occurred_at DESC);
CREATE INDEX van_events_engineer ON van_events (engineer_id, occurred_at DESC);

CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON van_events FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON van_events FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

ALTER TABLE chain_heads DROP CONSTRAINT chain_heads_table_name_check;
ALTER TABLE chain_heads ADD CONSTRAINT chain_heads_table_name_check
  CHECK (table_name IN ('job_events','ledger_entries','stock_movements','van_events'));
INSERT INTO chain_heads (table_name) VALUES ('van_events');
CREATE TRIGGER hash_chain BEFORE INSERT ON van_events FOR EACH ROW EXECUTE FUNCTION fm.chain_row();
ALTER TABLE van_events ALTER COLUMN seq SET NOT NULL, ALTER COLUMN prev_hash SET NOT NULL, ALTER COLUMN hash SET NOT NULL;

-- verify_chain learns the new table (same body as 003, longer list).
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
  IF p_table NOT IN ('job_events','ledger_entries','stock_movements','van_events') THEN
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

CREATE TABLE van_attachments (
  id            uuid PRIMARY KEY,
  van_id        uuid NOT NULL REFERENCES vans(id),
  van_event_id  uuid NOT NULL UNIQUE REFERENCES van_events(id),
  kind          text NOT NULL CHECK (kind IN ('defect_photo')),
  mime_type     text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  size_bytes    int NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5000000),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content       bytea NOT NULL,
  user_id       uuid NOT NULL REFERENCES users(id),
  device_id     text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (octet_length(content) = size_bytes),
  CHECK (encode(sha256(content), 'hex') = sha256)
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON van_attachments FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON van_attachments FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

-- Live screens: the fleet manager's home updates as vans are paired and defects reported.
CREATE TRIGGER notify_live AFTER INSERT ON van_events FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
CREATE TRIGGER notify_live AFTER UPDATE OF status ON vans FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

-- ------------------------------------------------------------------ grants
GRANT SELECT ON vehicle_models, fleet_batches, van_assignments, van_due_dates, van_events, van_attachments TO northgate_app;
GRANT INSERT, UPDATE ON van_assignments, van_due_dates TO northgate_app;
GRANT INSERT ON van_events, van_attachments TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON van_events, van_attachments FROM northgate_app;
