-- 013_fleet_telemetry: fleet slice F2 (docs/fleet-module-plan.pdf), telemetry and servicing.
--  * van_readings: readings from each van's dashboard tablet (mileage, fuel or battery level, tyre pressures).
--    High volume, like sensor_readings: not hash-chained. Faults found in them are recorded as van_events.
--  * fleet_fault_rules: each fault with its urgency (safety, urgent, routine), the kind of supplier that fixes it,
--    and the expected time and parts.
--  * fleet_suppliers: made-up mobile tyre fitters, mobile mechanics and garages, per company, with a map pin.
--  * fleet_work_orders: each repair or service, with the options compared, the one booked, and its cost in the van's
--    company currency. Status changes are recorded as van_events. Completion posts the cost to the ledger.
--  * van_events and job_events gain event types (faults, work orders, jobs moved off a van that is off the road).
--  * board.vans and board.van_costs let the Board ask about cost per mile by batch, make and model, and powertrain.
SET search_path = fm, public;

CREATE TABLE van_readings (
  van_id       uuid NOT NULL REFERENCES vans(id),
  recorded_at  timestamptz NOT NULL,
  metric       text NOT NULL CHECK (metric IN ('odometer_miles','fuel_pct','battery_pct','tyre_fl_psi','tyre_fr_psi','tyre_rl_psi','tyre_rr_psi')),
  value        numeric(10,2) NOT NULL,
  PRIMARY KEY (van_id, metric, recorded_at)
);
CREATE INDEX van_readings_recent ON van_readings (van_id, recorded_at DESC);

CREATE TABLE fleet_fault_rules (
  code           text PRIMARY KEY CHECK (code ~ '^[a-z0-9_]{3,40}$'),
  label          text NOT NULL,
  category       text NOT NULL CHECK (category IN ('tyres','brakes','lights','engine','battery','charging','service','mot','glass','bodywork')),
  urgency        text NOT NULL CHECK (urgency IN ('safety','urgent','routine')),
  supplier_kind  text NOT NULL CHECK (supplier_kind IN ('mobile_tyre','mobile_mechanic','garage')),
  est_minutes    int NOT NULL CHECK (est_minutes BETWEEN 10 AND 600),
  est_parts_gbp  numeric(8,2) NOT NULL CHECK (est_parts_gbp >= 0),
  action         text NOT NULL
);

CREATE TABLE fleet_suppliers (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL UNIQUE,
  kind             text NOT NULL CHECK (kind IN ('mobile_tyre','mobile_mechanic','garage')),
  entity_id        uuid NOT NULL REFERENCES legal_entities(id),
  depot            text NOT NULL,
  latitude         numeric(9,6) NOT NULL CHECK (latitude BETWEEN 49 AND 61),
  longitude        numeric(9,6) NOT NULL CHECK (longitude BETWEEN -11 AND 2),
  three_word_label text NOT NULL,
  radius_km        int NOT NULL CHECK (radius_km BETWEEN 5 AND 120),
  callout          numeric(8,2) NOT NULL CHECK (callout >= 0),
  hourly           numeric(8,2) NOT NULL CHECK (hourly > 0),
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE fleet_work_orders (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference         text NOT NULL UNIQUE CHECK (reference ~ '^WO-[0-9]{6}$'),
  van_id            uuid NOT NULL REFERENCES vans(id),
  entity_id         uuid NOT NULL,
  currency          text NOT NULL,
  rule_code         text NOT NULL REFERENCES fleet_fault_rules(code),
  urgency           text NOT NULL CHECK (urgency IN ('safety','urgent','routine')),
  status            text NOT NULL CHECK (status IN ('proposed','booked','done','cancelled')),
  title             text NOT NULL,
  items             jsonb NOT NULL DEFAULT '[]'::jsonb,
  options           jsonb NOT NULL DEFAULT '[]'::jsonb,
  source_event_id   uuid REFERENCES van_events(id),
  due_by            timestamptz NOT NULL,
  chosen_option     text CHECK (chosen_option IN ('on_site','home_overnight','at_van','garage')),
  supplier_id       uuid REFERENCES fleet_suppliers(id),
  slot_start        timestamptz,
  slot_end          timestamptz,
  place_label       text,
  place_latitude    numeric(9,6),
  place_longitude   numeric(9,6),
  job_id            uuid REFERENCES jobs(id),
  est_cost          numeric(10,2) CHECK (est_cost >= 0),
  lost_hours        numeric(5,2) CHECK (lost_hours >= 0),
  actual_cost       numeric(10,2) CHECK (actual_cost >= 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid NOT NULL REFERENCES users(id),
  created_device    text NOT NULL,
  booked_at         timestamptz,
  booked_by         uuid REFERENCES users(id),
  completed_at      timestamptz,
  completed_by      uuid REFERENCES users(id),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_device    text,
  -- The cost is in the van's company currency.
  FOREIGN KEY (entity_id, currency) REFERENCES legal_entities(id, currency),
  CHECK (status NOT IN ('booked','done') OR (supplier_id IS NOT NULL AND chosen_option IS NOT NULL AND slot_start IS NOT NULL AND booked_at IS NOT NULL)),
  CHECK (status <> 'done' OR (completed_at IS NOT NULL AND actual_cost IS NOT NULL)),
  CHECK (slot_end IS NULL OR slot_end > slot_start)
);
CREATE INDEX fleet_work_orders_open ON fleet_work_orders (status, due_by) WHERE status IN ('proposed','booked');
CREATE INDEX fleet_work_orders_van ON fleet_work_orders (van_id, created_at DESC);

-- New van history events. Old rows keep their meaning; nothing else about the table changes.
ALTER TABLE van_events DROP CONSTRAINT van_events_event_type_check;
ALTER TABLE van_events ADD CONSTRAINT van_events_event_type_check CHECK (event_type IN (
  'assigned','unassigned','paired','odometer','walkround_ok','defect_reported','defect_cleared','service_completed','mot_passed',
  'status_changed','correction','fault_detected','fault_cleared','work_order_raised','work_order_booked','work_completed','jobs_reassigned'));

-- A job moved to another engineer (its van came off the road) is part of the job's history.
ALTER TABLE job_events DROP CONSTRAINT job_events_event_type_check;
ALTER TABLE job_events ADD CONSTRAINT job_events_event_type_check CHECK (event_type IN (
  'travel_start','arrived','checklist_done','work_start','reading_recorded','part_used','part_collected','photo_added','note_added',
  'work_end','signed_off','departed','correction','reassigned'));
ALTER TABLE job_events ADD CONSTRAINT job_events_reassigned_reason CHECK (event_type <> 'reassigned' OR (payload ? 'reason' AND payload ? 'to_engineer_id'));

CREATE TRIGGER notify_live AFTER INSERT OR UPDATE ON fleet_work_orders FOR EACH ROW EXECUTE FUNCTION fm.notify_live();

-- ------------------------------------------------------------------ board views
CREATE VIEW board.vans AS
SELECT v.registration, v.status, v.depot, m.make, m.model, m.powertrain, b.code AS batch_code, b.funding,
       e.code AS entity_code, v.first_registered,
       (SELECT r.value FROM fm.van_readings r WHERE r.van_id = v.id AND r.metric = 'odometer_miles' ORDER BY r.recorded_at DESC LIMIT 1)::int AS odometer_miles
  FROM fm.vans v LEFT JOIN fm.vehicle_models m ON m.id = v.model_id LEFT JOIN fm.fleet_batches b ON b.id = v.batch_id
  LEFT JOIN fm.legal_entities e ON e.id = b.entity_id;
COMMENT ON VIEW board.vans IS 'The fleet: each van with its make, model, powertrain (diesel or electric), batch (purchase or lease), depot, company and latest mileage from its dashboard tablet.';

CREATE VIEW board.van_costs AS
SELECT w.reference AS work_order, w.completed_at, date_trunc('month', w.completed_at AT TIME ZONE 'Europe/London')::date AS month,
       v.registration, m.make, m.model, m.powertrain, b.code AS batch_code, e.code AS entity_code, w.currency,
       r.category, r.label AS work, w.actual_cost AS cost, fm.to_gbp(w.actual_cost, w.currency, (w.completed_at AT TIME ZONE 'Europe/London')::date) AS cost_gbp,
       w.lost_hours
  FROM fm.fleet_work_orders w JOIN fm.vans v ON v.id = w.van_id JOIN fm.fleet_fault_rules r ON r.code = w.rule_code
  LEFT JOIN fm.vehicle_models m ON m.id = v.model_id LEFT JOIN fm.fleet_batches b ON b.id = v.batch_id
  JOIN fm.legal_entities e ON e.id = w.entity_id
 WHERE w.status = 'done';
COMMENT ON VIEW board.van_costs IS 'Completed van repairs, services and MOTs with their cost (net of VAT) in the van''s company currency, and cost_gbp in pounds at that day''s rate. Join to board.vans on registration for mileage: cost per mile = sum of cost over odometer_miles.';

-- ------------------------------------------------------------------ grants
GRANT SELECT, INSERT ON van_readings TO northgate_app;
GRANT SELECT ON fleet_fault_rules, fleet_suppliers TO northgate_app;
GRANT SELECT, INSERT, UPDATE ON fleet_work_orders TO northgate_app;
GRANT SELECT ON board.vans, board.van_costs TO northgate_board, northgate_app;
