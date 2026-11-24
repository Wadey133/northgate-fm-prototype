-- 005_engineer_journey: what the engineer's phone journey needs.
--  * job_attachments: photos and signatures, stored with their SHA-256 and linked to the job event that
--    recorded them (written in the same transaction). Append-only, like the events themselves.
--  * library_documents: the procedure shown on the "Library" card, one or more per asset type.
--  * job_events.event_type gains 'part_collected' (trade-counter collection recorded on the job).
SET search_path = fm, public;

ALTER TABLE job_events DROP CONSTRAINT job_events_event_type_check;
ALTER TABLE job_events ADD CONSTRAINT job_events_event_type_check CHECK (event_type IN (
  'travel_start','arrived','checklist_done','work_start','reading_recorded','part_used','part_collected',
  'photo_added','note_added','work_end','signed_off','departed','correction'));

CREATE TABLE job_attachments (
  id            uuid PRIMARY KEY,
  job_id        uuid NOT NULL REFERENCES jobs(id),
  job_event_id  uuid NOT NULL UNIQUE REFERENCES job_events(id),
  kind          text NOT NULL CHECK (kind IN ('photo_before','photo_after','signature')),
  mime_type     text NOT NULL CHECK (mime_type IN ('image/jpeg','image/png','image/webp')),
  size_bytes    int NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5000000),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  content       bytea NOT NULL,
  version       int NOT NULL DEFAULT 1,
  user_id       uuid NOT NULL REFERENCES users(id),
  device_id     text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (octet_length(content) = size_bytes),
  CHECK (encode(sha256(content), 'hex') = sha256)
);
CREATE INDEX job_attachments_job ON job_attachments (job_id);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON job_attachments FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON job_attachments FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

CREATE TABLE library_documents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         text NOT NULL UNIQUE,
  asset_type   text NOT NULL,
  title        text NOT NULL,
  applies_to   text NOT NULL CHECK (applies_to IN ('reactive','planned','any')),
  summary      text NOT NULL,
  steps        jsonb NOT NULL CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) > 0),
  safety_notes jsonb NOT NULL DEFAULT '[]'::jsonb,
  revision     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT ON job_attachments TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON job_attachments FROM northgate_app;
GRANT SELECT ON library_documents TO northgate_app;
