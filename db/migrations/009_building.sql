-- 009_building: what the Building view needs.
--  * assets: system (heating, water_hygiene, electrical, fire, fabric), asset_class (plant, distribution,
--    building), expected_life_years and replacement_cost; new types for valves, heating zones, hot water outlets
--    and electrical, fire and fabric components.
--  * asset_connections: dhw_flow (hot water to outlets).
--  * sensor_readings: zone_temp_c and outlet_temp_c.
--  * compliance_certificates: append-only; a renewal is a new row.
--  * job_source_readings: append-only; the readings attached to a job raised from the schematic.
--  * sensor_faults: the simulator's active faults (SIMULATION ONLY), cleared when a job on the cause asset ends work.
--  * board.assets is limited to plant, so board "failure risk" answers stay about plant equipment.
SET search_path = fm, public;

ALTER TABLE assets DROP CONSTRAINT assets_asset_type_check;
ALTER TABLE assets ADD CONSTRAINT assets_asset_type_check CHECK (asset_type IN (
  'boiler','chiller','pump','ahu','water_heater','heat_exchanger','pressurisation_unit',
  'valve','heating_zone','dhw_outlet','distribution_board','emergency_lighting','fire_alarm_panel','fire_doors','roof','windows'));
ALTER TABLE assets
  ADD COLUMN system text CHECK (system IN ('heating','water_hygiene','electrical','fire','fabric')),
  ADD COLUMN asset_class text NOT NULL DEFAULT 'plant' CHECK (asset_class IN ('plant','distribution','building')),
  ADD COLUMN expected_life_years int CHECK (expected_life_years > 0),
  ADD COLUMN replacement_cost numeric(12,2) CHECK (replacement_cost >= 0);

-- Existing plant (the seed sets these on new data; this covers a database migrated in place).
UPDATE assets SET
  system = CASE asset_type WHEN 'water_heater' THEN 'water_hygiene' ELSE 'heating' END,
  expected_life_years = CASE asset_type WHEN 'boiler' THEN 20 WHEN 'chiller' THEN 20 WHEN 'pump' THEN 15 WHEN 'ahu' THEN 25
                          WHEN 'water_heater' THEN 20 WHEN 'heat_exchanger' THEN 20 ELSE 15 END,
  replacement_cost = CASE asset_type WHEN 'boiler' THEN 18000 WHEN 'chiller' THEN 45000 WHEN 'pump' THEN 3200 WHEN 'ahu' THEN 28000
                       WHEN 'water_heater' THEN 9500 WHEN 'heat_exchanger' THEN 6500 ELSE 2800 END
 WHERE system IS NULL;
ALTER TABLE assets ALTER COLUMN system SET NOT NULL;

ALTER TABLE asset_connections DROP CONSTRAINT asset_connections_medium_check;
ALTER TABLE asset_connections ADD CONSTRAINT asset_connections_medium_check CHECK (medium IN (
  'heating_flow','heating_return','chilled_water_flow','chilled_water_return','dhw_primary_flow','dhw_primary_return','cold_feed','condenser_water','dhw_flow'));

ALTER TABLE sensor_readings DROP CONSTRAINT sensor_readings_metric_check;
ALTER TABLE sensor_readings ADD CONSTRAINT sensor_readings_metric_check CHECK (metric IN (
  'flow_temp_c','return_temp_c','system_pressure_bar','chw_flow_temp_c','vibration_mm_s','supply_air_temp_c','filter_dp_pa','stored_temp_c',
  'zone_temp_c','outlet_temp_c'));

CREATE TABLE compliance_certificates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id     uuid NOT NULL REFERENCES sites(id),
  asset_id    uuid,
  cert_type   text NOT NULL CHECK (cert_type IN ('gas_safety','fgas_leak_check','legionella_risk_assessment','eicr','emergency_lighting_test',
                                                  'fire_alarm_service','fire_risk_assessment','asbestos_survey')),
  system      text NOT NULL CHECK (system IN ('heating','water_hygiene','electrical','fire','fabric')),
  reference   text NOT NULL UNIQUE,
  provider    text NOT NULL,
  issued_on   date NOT NULL,
  expires_on  date NOT NULL CHECK (expires_on > issued_on),
  outcome     text NOT NULL DEFAULT 'satisfactory' CHECK (outcome IN ('satisfactory','satisfactory_with_actions','unsatisfactory')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (asset_id, site_id) REFERENCES assets(id, site_id)
);
CREATE INDEX compliance_certificates_site ON compliance_certificates (site_id, cert_type, expires_on DESC);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON compliance_certificates FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON compliance_certificates FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

CREATE TABLE job_source_readings (
  job_id       uuid NOT NULL REFERENCES jobs(id),
  asset_id     uuid NOT NULL REFERENCES assets(id),
  metric       text NOT NULL,
  value        numeric(10,3) NOT NULL,
  recorded_at  timestamptz NOT NULL,
  state        text NOT NULL CHECK (state IN ('ok','warning','alarm')),
  rule         text NOT NULL,
  PRIMARY KEY (job_id, asset_id, metric)
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON job_source_readings FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();

-- SIMULATION ONLY: faults the sensor simulator plays out until a job on the cause asset finishes work.
CREATE TABLE sensor_faults (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id        uuid NOT NULL REFERENCES assets(id),
  metric          text NOT NULL,
  fault_value     numeric(10,3) NOT NULL,
  cause_asset_id  uuid NOT NULL REFERENCES assets(id),
  description     text NOT NULL,
  started_at      timestamptz NOT NULL,
  cleared_at      timestamptz,
  cleared_by_job_id uuid REFERENCES jobs(id)
);
CREATE UNIQUE INDEX sensor_faults_active ON sensor_faults (asset_id, metric) WHERE cleared_at IS NULL;
CREATE TRIGGER notify_live AFTER INSERT OR UPDATE ON sensor_faults FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

GRANT SELECT, INSERT ON compliance_certificates, job_source_readings TO northgate_app;
REVOKE UPDATE, DELETE, TRUNCATE ON compliance_certificates, job_source_readings FROM northgate_app;
GRANT SELECT, INSERT, UPDATE ON sensor_faults TO northgate_app;

-- Board "failure risk" stays about plant equipment (same definition as 007, filtered to plant).
CREATE OR REPLACE VIEW board.assets AS
WITH drift AS (
  SELECT asset_id,
         max(CASE WHEN metric IN ('vibration_mm_s','filter_dp_pa','chw_flow_temp_c') THEN pct
                  WHEN metric IN ('system_pressure_bar','stored_temp_c') THEN -pct END) AS worst_drift_pct
    FROM (SELECT asset_id, metric,
                 100 * (avg(value) FILTER (WHERE recorded_at >= now() - interval '7 days')
                        - avg(value) FILTER (WHERE recorded_at BETWEEN now() - interval '120 days' AND now() - interval '30 days'))
                     / nullif(avg(value) FILTER (WHERE recorded_at BETWEEN now() - interval '120 days' AND now() - interval '30 days'), 0) AS pct
            FROM fm.sensor_readings WHERE recorded_at >= now() - interval '120 days' GROUP BY asset_id, metric) m
   GROUP BY asset_id
), faults AS (
  SELECT asset_id, count(*) FILTER (WHERE reported_at >= now() - interval '12 months') AS reactive_jobs_12m, max(reported_at) AS last_fault_at
    FROM fm.jobs WHERE job_type = 'reactive' AND status <> 'cancelled' GROUP BY asset_id
), alerts AS (
  SELECT asset_id, count(*) AS open_alerts FROM fm.alerts WHERE status IN ('open','acknowledged') AND asset_id IS NOT NULL GROUP BY asset_id
), base AS (
  SELECT a.id AS asset_id, a.tag AS asset_tag, a.name AS asset_name, a.asset_type, s.id AS site_id, s.name AS site_name,
         c.organisation_name AS customer_name, a.make, a.model, extract(year FROM a.install_date)::int AS install_year,
         (extract(year FROM age(current_date, a.install_date)))::int AS age_years, a.condition_grade,
         coalesce(f.reactive_jobs_12m, 0)::int AS reactive_jobs_12m, f.last_fault_at::date AS last_fault_date,
         round(d.worst_drift_pct, 1) AS sensor_drift_pct, coalesce(al.open_alerts, 0)::int AS open_alerts
    FROM fm.assets a JOIN fm.sites s ON s.id = a.site_id JOIN fm.customers c ON c.id = s.customer_id
    LEFT JOIN faults f ON f.asset_id = a.id LEFT JOIN drift d ON d.asset_id = a.id LEFT JOIN alerts al ON al.asset_id = a.id
   WHERE a.asset_class = 'plant'
)
SELECT base.*,
       least(100,
         CASE condition_grade WHEN 'A' THEN 0 WHEN 'B' THEN 10 WHEN 'C' THEN 25 ELSE 40 END
         + least(age_years, 20)
         + least(reactive_jobs_12m * 8, 24)
         + least(greatest(coalesce(sensor_drift_pct, 0), 0) / 2, 25)
         + least(open_alerts * 10, 20))::int AS failure_risk_score
  FROM base;
