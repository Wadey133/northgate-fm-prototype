-- 030_damage_detection: fleet F3c part 1 (Prompt 21a): AI damage detection on the engineer's photos, before and after.
--  * van_photo_checks: an engineer photographs one or more sides of their van at any time (a "photo check"). Who,
--    when, the phone, the mileage, and what looked at the photos: Claude (with the model), a stand-in (tests only) or
--    nobody (no API key, or the AI was not used: the engineer marked damage by hand). Write-once. Its photos are in
--    van_photos, which gains check_id.
--  * damage_findings: every mark considered at a photo check or a handover: what the AI suggested (kept unchanged in
--    ai_suggestion, with its confidence), and what the person decided: agreed, changed, rejected, or added by hand.
--    The AI never writes here: the row is written when the engineer saves, with their decision. Write-once. A
--    finding shows the photo the mark is on and the same view at the van's previous check, for before and after.
--  * van_events gains photo_check (its hash chain covers the check); notify_live tells the Fleet screens.
SET search_path = fm, public;

ALTER TABLE van_events DROP CONSTRAINT van_events_event_type_check;
ALTER TABLE van_events ADD CONSTRAINT van_events_event_type_check CHECK (event_type IN (
  'assigned','unassigned','paired','odometer','walkround_ok','defect_reported','defect_cleared','service_completed','mot_passed',
  'status_changed','correction','fault_detected','fault_cleared','work_order_raised','work_order_booked','work_completed','jobs_reassigned',
  'door_opened','alarm','stock_count','handover','inspection','photo_check'));

CREATE TABLE van_photo_checks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  van_id           uuid NOT NULL REFERENCES vans(id),
  engineer_id      uuid NOT NULL REFERENCES engineers(id),
  checked_at       timestamptz NOT NULL,
  odometer_miles   int NOT NULL CHECK (odometer_miles >= 0),
  analyser         text NOT NULL CHECK (analyser IN ('claude','stand_in','by_hand')),
  model            text,                                  -- the Claude model, when Claude looked at the photos
  analyser_note    text CHECK (length(analyser_note) <= 300), -- why it was by hand, when it was
  van_event_id     uuid NOT NULL UNIQUE REFERENCES van_events(id),
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((analyser = 'claude') = (model IS NOT NULL))
);
CREATE INDEX van_photo_checks_van ON van_photo_checks (van_id, checked_at DESC);

ALTER TABLE van_photos ADD COLUMN check_id uuid REFERENCES van_photo_checks(id);
ALTER TABLE van_photos DROP CONSTRAINT van_photos_check;
ALTER TABLE van_photos ADD CONSTRAINT van_photos_one_owner CHECK (num_nonnulls(handover_id, inspection_id, check_id) = 1);
ALTER TABLE van_photos ADD CONSTRAINT van_photos_check_view UNIQUE (check_id, view);
CREATE INDEX van_photos_van_view ON van_photos (van_id, view, created_at DESC);

CREATE TABLE damage_findings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  van_id           uuid NOT NULL REFERENCES vans(id),
  check_id         uuid REFERENCES van_photo_checks(id),
  handover_id      uuid REFERENCES van_handovers(id),
  photo_id         uuid NOT NULL REFERENCES van_photos(id),  -- the photo the mark is on
  before_photo_id  uuid REFERENCES van_photos(id),           -- the same view at the van's previous check, if there was one
  panel            text NOT NULL CHECK (panel IN ('front','rear','nearside','offside','roof','load_area')),
  kind             text NOT NULL CHECK (kind IN ('scrape','dent','crack','chip','broken_light','other')),
  size_mm          int CHECK (size_mm BETWEEN 1 AND 3000),
  location         text NOT NULL DEFAULT '' CHECK (length(location) <= 200),
  is_new           boolean NOT NULL,                         -- new since the previous check, as the person decided
  source           text NOT NULL CHECK (source IN ('ai','person')),
  decision         text NOT NULL CHECK (decision IN ('agreed','changed','rejected','added')),
  ai_suggestion    jsonb,                                    -- exactly what the AI suggested
  confidence       numeric(3,2) CHECK (confidence BETWEEN 0 AND 1),
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(check_id, handover_id) = 1),
  CHECK ((source = 'ai') = (ai_suggestion IS NOT NULL)),
  CHECK ((source = 'ai') = (confidence IS NOT NULL)),
  CHECK ((source = 'person') = (decision = 'added')),
  CHECK (ai_suggestion IS NULL OR jsonb_typeof(ai_suggestion) = 'object')
);
CREATE INDEX damage_findings_van ON damage_findings (van_id, created_at DESC);
CREATE INDEX damage_findings_check ON damage_findings (check_id);
CREATE INDEX damage_findings_handover ON damage_findings (handover_id);

CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON van_photo_checks FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON damage_findings FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON van_photo_checks FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON damage_findings FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

CREATE TRIGGER notify_live AFTER INSERT ON van_photo_checks FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

GRANT SELECT, INSERT ON van_photo_checks, damage_findings TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON van_photo_checks, damage_findings FROM northgate_app;
