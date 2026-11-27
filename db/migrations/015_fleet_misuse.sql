-- 015_fleet_misuse: fleet slice F3a (Prompt 14, first part): private miles, fuel card checks, stock and tool
-- counts, and out-of-hours break-ins with the load-area camera.
--  * van_mileage_days: each van's mileage per day, split into inside and outside the tracking hours, with the
--    commute. Private miles come from mileage only, never from where the van went.
--  * fuel_stations: the card providers' forecourts (made up), so a purchase can be placed on the map.
--  * tools: the tool register (tools worth the threshold or more carry a QR tag), and which van each is on.
--  * stock_counts / stock_count_lines: the weekly count of a van's parts and tools on the phone. Write-once.
--    A part found short is written off through stock_movements (new destination 'written_off').
--  * van_camera_clips: write-once record of each load-area clip (what started it, when, SHA-256, kept until).
--    van_camera_clip_media holds the footage itself, which may be removed after the keep-until date unless an alert
--    holds it: the record and its hash stay.
--  * van_events gains door_opened, alarm and stock_count; alerts gain the van misuse types and a van_id.
SET search_path = fm, public;

CREATE TABLE van_mileage_days (
  van_id            uuid NOT NULL REFERENCES vans(id),
  day               date NOT NULL,
  engineer_id       uuid REFERENCES engineers(id),
  odometer_start    int NOT NULL CHECK (odometer_start >= 0),   -- at the start of the tracking hours
  odometer_end      int NOT NULL CHECK (odometer_end >= odometer_start), -- at the end of the tracking hours
  odometer_next     int NOT NULL CHECK (odometer_next >= odometer_end),  -- at the start of the next day's tracking hours
  commute_miles     int NOT NULL DEFAULT 0 CHECK (commute_miles >= 0),   -- home to first job and last job to home
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (van_id, day)
);
CREATE INDEX van_mileage_days_engineer ON van_mileage_days (engineer_id, day);
CREATE INDEX van_mileage_days_created ON van_mileage_days (created_at);
-- Miles inside the hours are business; outside, less the commute, private.
CREATE VIEW van_private_miles AS
SELECT van_id, day, engineer_id, odometer_end - odometer_start AS business_miles, odometer_next - odometer_end AS out_of_hours_miles, commute_miles,
       greatest(0, odometer_next - odometer_end - commute_miles) AS private_miles
  FROM van_mileage_days;

CREATE TABLE fuel_stations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider         text NOT NULL,
  code             text NOT NULL,
  name             text NOT NULL,
  postcode         text NOT NULL,
  latitude         numeric(9,6) NOT NULL CHECK (latitude BETWEEN 49 AND 61),
  longitude        numeric(9,6) NOT NULL CHECK (longitude BETWEEN -11 AND 2),
  three_word_label text NOT NULL CHECK (three_word_label ~ '^///[a-z]+\.[a-z]+\.[a-z]+$'),
  sells            text[] NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, code),
  UNIQUE (provider, name, postcode)
);

-- The fuel check looks up each purchase's van driver and forecourt.
CREATE INDEX van_assignments_van ON van_assignments (van_id, starts_on);
CREATE INDEX fuel_card_transactions_created ON fuel_card_transactions (created_at);

CREATE TABLE tools (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  qr_code       text NOT NULL UNIQUE CHECK (qr_code ~ '^NGT-[0-9]{6}$'),
  description   text NOT NULL,
  category      text NOT NULL,
  entity_id     uuid NOT NULL REFERENCES legal_entities(id),
  currency      text NOT NULL,
  value         numeric(10,2) NOT NULL CHECK (value > 0),
  van_id        uuid REFERENCES vans(id),
  status        text NOT NULL CHECK (status IN ('on_van','in_store','missing','retired')),
  tagged_on     date NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid REFERENCES users(id),
  updated_device text,
  FOREIGN KEY (entity_id, currency) REFERENCES legal_entities(id, currency),
  CHECK ((status = 'on_van') = (van_id IS NOT NULL))
);
CREATE INDEX tools_van ON tools (van_id) WHERE van_id IS NOT NULL;
CREATE TRIGGER touch BEFORE UPDATE ON tools FOR EACH ROW EXECUTE FUNCTION fm.touch_row();

CREATE TABLE stock_counts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  van_id           uuid NOT NULL REFERENCES vans(id),
  engineer_id      uuid NOT NULL REFERENCES engineers(id),
  reason           text NOT NULL CHECK (reason IN ('weekly','after_alarm')),
  counted_at       timestamptz NOT NULL,
  parts_short      int NOT NULL CHECK (parts_short >= 0),   -- units short across all parts
  parts_value      numeric(10,2) NOT NULL CHECK (parts_value >= 0),
  tools_missing    int NOT NULL CHECK (tools_missing >= 0),
  latitude         numeric(9,6) CHECK (latitude BETWEEN 49 AND 61),
  longitude        numeric(9,6) CHECK (longitude BETWEEN -11 AND 2),
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((latitude IS NULL) = (longitude IS NULL))
);
CREATE INDEX stock_counts_van ON stock_counts (van_id, counted_at DESC);

CREATE TABLE stock_count_lines (
  count_id   uuid NOT NULL REFERENCES stock_counts(id),
  line_no    int NOT NULL CHECK (line_no > 0),
  part_id    uuid REFERENCES parts(id),
  tool_id    uuid REFERENCES tools(id),
  expected   int NOT NULL CHECK (expected >= 0),
  counted    int NOT NULL CHECK (counted >= 0),
  PRIMARY KEY (count_id, line_no),
  CHECK ((part_id IS NULL) <> (tool_id IS NULL)),
  CHECK (tool_id IS NULL OR (expected = 1 AND counted IN (0, 1)))
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON stock_counts FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON stock_counts FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON stock_count_lines FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON stock_count_lines FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

-- A part found short at a count leaves the van as a write-off. Only the allowed values change; no row changes.
ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_to_type_check;
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_to_type_check CHECK (to_type IN ('supplier','van','site','written_off'));

ALTER TABLE van_events DROP CONSTRAINT van_events_event_type_check;
ALTER TABLE van_events ADD CONSTRAINT van_events_event_type_check CHECK (event_type IN (
  'assigned','unassigned','paired','odometer','walkround_ok','defect_reported','defect_cleared','service_completed','mot_passed',
  'status_changed','correction','fault_detected','fault_cleared','work_order_raised','work_order_booked','work_completed','jobs_reassigned',
  'door_opened','alarm','stock_count'));

CREATE TABLE van_camera_clips (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  van_id            uuid NOT NULL REFERENCES vans(id),
  trigger_event_id  uuid NOT NULL UNIQUE REFERENCES van_events(id),
  started_at        timestamptz NOT NULL,
  duration_s        int NOT NULL CHECK (duration_s BETWEEN 1 AND 600),
  camera            text NOT NULL CHECK (camera = 'load_area'),  -- faces the load area, never the driver
  sha256            text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  keep_until        date NOT NULL,
  device_id         text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON van_camera_clips FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON van_camera_clips FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

-- The footage (in the demo, a still frame). Its SHA-256 must match the clip record. Never changed; removed only
-- after the clip's keep-until date, and never while an alert holds it.
CREATE TABLE van_camera_clip_media (
  clip_id     uuid PRIMARY KEY REFERENCES van_camera_clips(id),
  mime_type   text NOT NULL CHECK (mime_type IN ('image/png')),
  content     bytea NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION fm.clip_media_rules() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c fm.van_camera_clips%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'Camera footage is never changed (append-only)'; END IF;
  SELECT * INTO c FROM fm.van_camera_clips WHERE id = COALESCE(NEW.clip_id, OLD.clip_id);
  IF TG_OP = 'INSERT' THEN
    IF encode(sha256(NEW.content), 'hex') <> c.sha256 THEN RAISE EXCEPTION 'Footage does not match the clip''s SHA-256'; END IF;
    RETURN NEW;
  END IF;
  IF c.keep_until >= (now() AT TIME ZONE 'Europe/London')::date THEN RAISE EXCEPTION 'Footage is kept until %', c.keep_until; END IF;
  IF EXISTS (SELECT 1 FROM fm.alerts a WHERE a.evidence -> 'clip' ->> 'id' = OLD.clip_id::text) THEN
    RAISE EXCEPTION 'Footage attached to an alert is kept';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER clip_media_rules BEFORE INSERT OR UPDATE OR DELETE ON van_camera_clip_media FOR EACH ROW EXECUTE FUNCTION fm.clip_media_rules();

ALTER TABLE alerts DROP CONSTRAINT alerts_alert_type_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_alert_type_check CHECK (alert_type IN (
  'sensor_threshold','sensor_trend','fraud_time_claim','fraud_approval_limit','fraud_self_approval','fraud_orphan_parts',
  'certification_expiry','stock_low','integrity',
  'fraud_van_private_miles','fraud_van_fuel','fraud_van_stock_gap','fraud_van_theft'));
ALTER TABLE alerts ADD COLUMN van_id uuid REFERENCES vans(id);

CREATE TRIGGER notify_live AFTER INSERT ON stock_counts FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
CREATE TRIGGER notify_live AFTER INSERT ON van_camera_clips FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
CREATE TRIGGER notify_live AFTER INSERT OR UPDATE ON tools FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

-- ------------------------------------------------------------------ grants
GRANT SELECT, INSERT ON van_mileage_days, stock_counts, stock_count_lines, van_camera_clips, van_camera_clip_media TO northgate_app;
GRANT DELETE ON van_camera_clip_media TO northgate_app;  -- the retention job; the trigger decides what may go
GRANT SELECT ON fuel_stations, van_private_miles TO northgate_app;
GRANT SELECT, UPDATE ON tools TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON stock_counts, stock_count_lines, van_camera_clips FROM northgate_app;
