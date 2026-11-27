-- 016_fleet_inspections: fleet slice F3b (Prompt 15): handover photos, monthly drive-through inspections with the
-- weighbridge, and driving style for coaching.
--  * van_handovers: when a van changes hands, who to whom, the mileage and any damage the new driver ticked, by
--    panel. Write-once. Its six photos (front, rear, both sides, load area, dashboard) are in van_photos.
--  * van_inspections: each monthly drive-through: the lane, the weight against the van's legal maximum, the tread on
--    each tyre and any damage the scanner found, by panel. Write-once. The scanner's image is in van_photos.
--  * van_photos: handover and scanner photos, write-once with their SHA-256 (defect photos stay in van_attachments).
--  * driving_scores: one row per engineer per day from the in-van driving-style device: daily counts only, inside
--    the tracking hours only, never where an event happened. coaching_notes: the fleet manager's record of a
--    supportive conversation. Both write-once. Driving style is coaching, not misuse: it raises no alert.
--  * fleet_suppliers gains the inspection lanes; van_events gains handover and inspection; alerts gain
--    fraud_van_damage (damage found that was never reported) and fraud_van_overload.
SET search_path = fm, public;

ALTER TABLE fleet_suppliers DROP CONSTRAINT fleet_suppliers_kind_check;
ALTER TABLE fleet_suppliers ADD CONSTRAINT fleet_suppliers_kind_check CHECK (kind IN ('mobile_tyre','mobile_mechanic','garage','inspection_lane'));

ALTER TABLE van_events DROP CONSTRAINT van_events_event_type_check;
ALTER TABLE van_events ADD CONSTRAINT van_events_event_type_check CHECK (event_type IN (
  'assigned','unassigned','paired','odometer','walkround_ok','defect_reported','defect_cleared','service_completed','mot_passed',
  'status_changed','correction','fault_detected','fault_cleared','work_order_raised','work_order_booked','work_completed','jobs_reassigned',
  'door_opened','alarm','stock_count','handover','inspection'));

CREATE TABLE van_handovers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  van_id           uuid NOT NULL REFERENCES vans(id),
  assignment_id    uuid NOT NULL UNIQUE REFERENCES van_assignments(id),
  from_engineer_id uuid REFERENCES engineers(id),
  to_engineer_id   uuid NOT NULL REFERENCES engineers(id),
  handed_over_at   timestamptz NOT NULL,
  odometer_miles   int NOT NULL CHECK (odometer_miles >= 0),
  damage           jsonb NOT NULL DEFAULT '[]'::jsonb,  -- [{panel, note}] ticked by the new driver
  van_event_id     uuid NOT NULL UNIQUE REFERENCES van_events(id),
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(damage) = 'array')
);
CREATE INDEX van_handovers_van ON van_handovers (van_id, handed_over_at DESC);

CREATE TABLE van_inspections (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  van_id           uuid NOT NULL REFERENCES vans(id),
  engineer_id      uuid REFERENCES engineers(id),
  lane_id          uuid NOT NULL REFERENCES fleet_suppliers(id),
  inspected_at     timestamptz NOT NULL,
  weight_kg        int NOT NULL CHECK (weight_kg BETWEEN 500 AND 8000),
  gross_weight_kg  int NOT NULL CHECK (gross_weight_kg > 0),  -- the van's legal maximum, as at the inspection
  tread_fl_mm      numeric(3,1) NOT NULL CHECK (tread_fl_mm BETWEEN 0 AND 12),
  tread_fr_mm      numeric(3,1) NOT NULL CHECK (tread_fr_mm BETWEEN 0 AND 12),
  tread_rl_mm      numeric(3,1) NOT NULL CHECK (tread_rl_mm BETWEEN 0 AND 12),
  tread_rr_mm      numeric(3,1) NOT NULL CHECK (tread_rr_mm BETWEEN 0 AND 12),
  damage           jsonb NOT NULL DEFAULT '[]'::jsonb,  -- [{panel, kind, size_mm, where}] found by the scanner
  van_event_id     uuid NOT NULL UNIQUE REFERENCES van_events(id),
  device_id        text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(damage) = 'array')
);
CREATE INDEX van_inspections_van ON van_inspections (van_id, inspected_at DESC);
CREATE INDEX van_inspections_created ON van_inspections (created_at);

CREATE TABLE van_photos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  van_id         uuid NOT NULL REFERENCES vans(id),
  handover_id    uuid REFERENCES van_handovers(id),
  inspection_id  uuid REFERENCES van_inspections(id),
  view           text NOT NULL CHECK (view IN ('front','rear','nearside','offside','load_area','dashboard','scanner')),
  mime_type      text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  size_bytes     int NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5000000),
  sha256         text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content        bytea NOT NULL,
  user_id        uuid NOT NULL REFERENCES users(id),
  device_id      text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((handover_id IS NULL) <> (inspection_id IS NULL)),
  CHECK ((view = 'scanner') = (inspection_id IS NOT NULL)),
  CHECK (octet_length(content) = size_bytes),
  CHECK (encode(sha256(content), 'hex') = sha256),
  UNIQUE (handover_id, view),
  UNIQUE (inspection_id, view)
);

CREATE TABLE driving_scores (
  engineer_id        uuid NOT NULL REFERENCES engineers(id),
  day                date NOT NULL,
  van_id             uuid NOT NULL REFERENCES vans(id),
  score              int NOT NULL CHECK (score BETWEEN 0 AND 100),
  harsh_braking      int NOT NULL CHECK (harsh_braking >= 0),
  harsh_acceleration int NOT NULL CHECK (harsh_acceleration >= 0),
  speeding_minutes   int NOT NULL CHECK (speeding_minutes >= 0),
  idling_minutes     int NOT NULL CHECK (idling_minutes >= 0),
  miles              int NOT NULL CHECK (miles >= 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (engineer_id, day)
);

CREATE TABLE coaching_notes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  engineer_id  uuid NOT NULL REFERENCES engineers(id),
  note         text NOT NULL CHECK (length(btrim(note)) >= 10),
  user_id      uuid NOT NULL REFERENCES users(id),
  device_id    text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX coaching_notes_engineer ON coaching_notes (engineer_id, created_at DESC);

CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON van_handovers FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON van_inspections FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON van_photos FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON driving_scores FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON coaching_notes FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON van_handovers FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON van_inspections FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON van_photos FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON driving_scores FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON coaching_notes FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

ALTER TABLE alerts DROP CONSTRAINT alerts_alert_type_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_alert_type_check CHECK (alert_type IN (
  'sensor_threshold','sensor_trend','fraud_time_claim','fraud_approval_limit','fraud_self_approval','fraud_orphan_parts',
  'certification_expiry','stock_low','integrity',
  'fraud_van_private_miles','fraud_van_fuel','fraud_van_stock_gap','fraud_van_theft','fraud_van_damage','fraud_van_overload'));

CREATE TRIGGER notify_live AFTER INSERT ON van_handovers FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
CREATE TRIGGER notify_live AFTER INSERT ON van_inspections FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
CREATE TRIGGER notify_live AFTER INSERT ON coaching_notes FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

-- ------------------------------------------------------------------ grants
GRANT SELECT, INSERT ON van_handovers, van_inspections, van_photos, driving_scores, coaching_notes TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON van_handovers, van_inspections, van_photos, driving_scores, coaching_notes FROM northgate_app;
