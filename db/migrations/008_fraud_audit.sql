-- 008_fraud_audit: continuous fraud detection, reviewer workflow, and the demo-only tamper backup.
--  * alerts: two new fraud types; dedupe_key so a rule never raises the same alert twice; customer scope;
--    reviewer assignment; a resolution that must carry a written explanation; live notifications.
--  * alert_actions: append-only log of every assignment and explanation.
--  * fm.distance_m(): great-circle distance used by the arrival rule.
--  * demo_tamper_backups: owner-only. Holds the original of a ledger row while the demo tamper is active.
SET search_path = fm, public;

ALTER TABLE alerts DROP CONSTRAINT alerts_alert_type_check;
ALTER TABLE alerts ADD CONSTRAINT alerts_alert_type_check CHECK (alert_type IN (
  'sensor_threshold','sensor_trend','fraud_time_claim','fraud_approval_limit','fraud_self_approval','fraud_orphan_parts',
  'certification_expiry','stock_low','integrity'));
ALTER TABLE alerts
  ADD COLUMN dedupe_key text UNIQUE,
  ADD COLUMN summary text,
  ADD COLUMN customer_id uuid REFERENCES customers(id),
  ADD COLUMN assigned_to uuid REFERENCES users(id),
  ADD COLUMN assigned_at timestamptz,
  ADD COLUMN resolution text CHECK (resolution IN ('explained','confirmed','false_positive')),
  ADD COLUMN resolution_note text,
  ADD CONSTRAINT alerts_resolution_explained CHECK (resolution IS NULL OR length(btrim(coalesce(resolution_note, ''))) >= 10),
  ADD CONSTRAINT alerts_assignment CHECK ((assigned_to IS NULL) = (assigned_at IS NULL));
CREATE INDEX alerts_open_fraud ON alerts (raised_at DESC) WHERE alert_type LIKE 'fraud%';

CREATE TABLE alert_actions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_id    uuid NOT NULL REFERENCES alerts(id),
  action      text NOT NULL CHECK (action IN ('assigned','explained')),
  reviewer_id uuid REFERENCES users(id),
  note        text,
  user_id     uuid NOT NULL REFERENCES users(id),
  device_id   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (action <> 'explained' OR length(btrim(coalesce(note, ''))) >= 10),
  CHECK (action <> 'assigned' OR reviewer_id IS NOT NULL)
);
CREATE INDEX alert_actions_alert ON alert_actions (alert_id, created_at);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON alert_actions FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON alert_actions FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

CREATE TRIGGER notify_live AFTER INSERT OR UPDATE ON alerts FOR EACH ROW EXECUTE FUNCTION fm.notify_live();
CREATE TRIGGER notify_live AFTER INSERT ON stock_movements FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

CREATE FUNCTION fm.distance_m(lat1 numeric, lng1 numeric, lat2 numeric, lng2 numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT (6371000 * 2 * asin(sqrt(
            power(sin(radians(lat2 - lat1) / 2), 2)
            + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2))))::numeric
$$;

-- Demo only. Owner-only: the app role has no privileges here (see server/src/demo/tamper.ts).
CREATE TABLE demo_tamper_backups (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_name   text NOT NULL CHECK (table_name = 'ledger_entries'),
  seq          bigint NOT NULL,
  original     jsonb NOT NULL,
  tampered_at  timestamptz NOT NULL DEFAULT now(),
  restored_at  timestamptz
);
REVOKE ALL ON demo_tamper_backups FROM northgate_app, northgate_board, PUBLIC;

GRANT SELECT, INSERT ON alert_actions TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON alert_actions FROM northgate_app;
GRANT EXECUTE ON FUNCTION fm.distance_m(numeric, numeric, numeric, numeric) TO northgate_app;
