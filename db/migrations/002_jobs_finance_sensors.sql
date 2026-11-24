-- 002_jobs_finance_sensors: jobs and their event stream, checklists, stock movements, the ledger,
-- invoices, sensor readings and alerts.
SET search_path = fm, public;

CREATE TABLE jobs (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reference              text NOT NULL UNIQUE CHECK (reference ~ '^NG-[0-9]{6}$'),
  site_id                uuid NOT NULL REFERENCES sites(id),
  asset_id               uuid,
  job_type               text NOT NULL CHECK (job_type IN ('reactive','planned')),
  priority               text NOT NULL CHECK (priority IN ('P1','P2','P3','P4')),
  status                 text NOT NULL CHECK (status IN ('scheduled','travelling','on_site','in_progress','completed','cancelled')),
  title                  text NOT NULL,
  description            text NOT NULL,
  reported_at            timestamptz NOT NULL,
  scheduled_engineer_id  uuid REFERENCES engineers(id),
  scheduled_start        timestamptz,
  scheduled_end          timestamptz,
  scheduled_by           uuid REFERENCES users(id),
  sla_due                timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid REFERENCES users(id),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by             uuid REFERENCES users(id),
  updated_device         text,
  FOREIGN KEY (asset_id, site_id) REFERENCES assets(id, site_id),
  CHECK (scheduled_end IS NULL OR scheduled_end > scheduled_start),
  UNIQUE (id, site_id)
);
CREATE INDEX jobs_engineer_start ON jobs (scheduled_engineer_id, scheduled_start);
CREATE INDEX jobs_site ON jobs (site_id);
CREATE TRIGGER touch BEFORE UPDATE ON jobs FOR EACH ROW EXECUTE FUNCTION fm.touch_row();

-- Parts the planner expects the job to need (drives the "Prepare" van-stock check).
CREATE TABLE job_parts_required (
  job_id    uuid NOT NULL REFERENCES jobs(id),
  part_id   uuid NOT NULL REFERENCES parts(id),
  quantity  int NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (job_id, part_id)
);

-- APPEND-ONLY. seq, prev_hash and hash are set by the database (migration 003), never by the app.
CREATE TABLE job_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq              bigint UNIQUE,
  job_id           uuid NOT NULL REFERENCES jobs(id),
  event_type       text NOT NULL CHECK (event_type IN ('travel_start','arrived','checklist_done','work_start','reading_recorded','part_used','photo_added','note_added','work_end','signed_off','departed','correction')),
  occurred_at      timestamptz NOT NULL,
  latitude         numeric(9,6) CHECK (latitude BETWEEN 49 AND 61),
  longitude        numeric(9,6) CHECK (longitude BETWEEN -8 AND 2),
  location_accuracy_m numeric(7,1),
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  corrects_event_id uuid REFERENCES job_events(id),
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  prev_hash        text,
  hash             text,
  CHECK (event_type <> 'correction' OR (corrects_event_id IS NOT NULL AND payload ? 'reason'))
);
CREATE INDEX job_events_job ON job_events (job_id, occurred_at);

CREATE TABLE checklist_templates (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL,
  phase       text NOT NULL CHECK (phase IN ('pre_journey','pre_task','post_task')),
  asset_type  text,              -- NULL means it applies to every asset type
  version     int NOT NULL DEFAULT 1,
  items       jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE checklist_responses (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id        uuid NOT NULL REFERENCES jobs(id),
  template_id   uuid NOT NULL REFERENCES checklist_templates(id),
  user_id       uuid NOT NULL REFERENCES users(id),
  device_id     text NOT NULL,
  answers       jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'object'),
  all_passed    boolean NOT NULL,
  completed_at  timestamptz NOT NULL,
  latitude      numeric(9,6),
  longitude     numeric(9,6),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, template_id)
);

-- APPEND-ONLY. Every stock change: supplier -> van, van -> site (used on a job), van -> van, van -> supplier (returns).
CREATE TABLE stock_movements (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq              bigint UNIQUE,
  part_id          uuid NOT NULL REFERENCES parts(id),
  from_type        text NOT NULL CHECK (from_type IN ('supplier','van','site')),
  from_van_id      uuid REFERENCES vans(id),
  to_type          text NOT NULL CHECK (to_type IN ('supplier','van','site')),
  to_van_id        uuid REFERENCES vans(id),
  quantity         int NOT NULL CHECK (quantity > 0),
  unit_cost        numeric(10,2) NOT NULL CHECK (unit_cost >= 0),
  job_id           uuid REFERENCES jobs(id),
  reason           text NOT NULL,
  occurred_at      timestamptz NOT NULL,
  user_id          uuid NOT NULL REFERENCES users(id),
  device_id        text NOT NULL,
  idempotency_key  text NOT NULL UNIQUE,
  recorded_at      timestamptz NOT NULL DEFAULT now(),
  prev_hash        text,
  hash             text,
  CHECK ((from_type = 'van') = (from_van_id IS NOT NULL)),
  CHECK ((to_type = 'van') = (to_van_id IS NOT NULL)),
  CHECK (to_type <> 'site' OR job_id IS NOT NULL),
  CHECK (from_type <> to_type OR from_van_id IS DISTINCT FROM to_van_id)
);
CREATE INDEX stock_movements_job ON stock_movements (job_id);

CREATE TABLE ledger_accounts (
  code         text PRIMARY KEY CHECK (code ~ '^[0-9]{4}$'),
  name         text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('asset','liability','equity','income','expense'))
);

CREATE TABLE invoices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number      text NOT NULL UNIQUE CHECK (invoice_number ~ '^INV-[0-9]{6}$'),
  customer_id         uuid NOT NULL REFERENCES customers(id),
  site_id             uuid NOT NULL REFERENCES sites(id),
  contract_id         uuid NOT NULL REFERENCES contracts(id),
  status              text NOT NULL CHECK (status IN ('draft','approved','sent')),
  issue_date          date,
  due_date            date,
  net_total           numeric(12,2) NOT NULL CHECK (net_total >= 0),
  vat_rate            numeric(5,4) NOT NULL DEFAULT 0.20,
  vat_total           numeric(12,2) NOT NULL,
  gross_total         numeric(12,2) NOT NULL,
  approved_by         uuid REFERENCES users(id),
  approved_at         timestamptz,
  second_approved_by  uuid REFERENCES users(id),
  second_approved_at  timestamptz,
  sent_at             timestamptz,
  created_at          timestamptz NOT NULL,
  created_by          uuid REFERENCES users(id),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid REFERENCES users(id),
  updated_device      text,
  CHECK (gross_total = net_total + vat_total),
  CHECK (status = 'draft' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL AND issue_date IS NOT NULL AND due_date IS NOT NULL)),
  CHECK (status <> 'sent' OR sent_at IS NOT NULL),
  CHECK (second_approved_by IS NULL OR second_approved_by <> approved_by)
);
CREATE INDEX invoices_customer ON invoices (customer_id, status);
CREATE TRIGGER touch BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION fm.touch_row();

-- Every line cites its evidence: a job event (time) or a stock movement (parts).
CREATE TABLE invoice_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id         uuid NOT NULL REFERENCES invoices(id),
  line_no            int NOT NULL CHECK (line_no > 0),
  job_id             uuid NOT NULL REFERENCES jobs(id),
  line_type          text NOT NULL CHECK (line_type IN ('labour','callout','parts')),
  description        text NOT NULL,
  quantity           numeric(10,2) NOT NULL CHECK (quantity > 0),
  unit_price         numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  line_total         numeric(12,2) NOT NULL,
  job_event_id       uuid REFERENCES job_events(id),
  stock_movement_id  uuid REFERENCES stock_movements(id),
  UNIQUE (invoice_id, line_no),
  CHECK (line_total = round(quantity * unit_price, 2)),
  CHECK (job_event_id IS NOT NULL OR stock_movement_id IS NOT NULL),
  CHECK (line_type <> 'parts' OR stock_movement_id IS NOT NULL),
  CHECK (line_type = 'parts' OR job_event_id IS NOT NULL)
);

-- APPEND-ONLY double entry. Rows sharing entry_group must balance (checked at commit, see 003).
CREATE TABLE ledger_entries (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq           bigint UNIQUE,
  entry_group   uuid NOT NULL,
  account_code  text NOT NULL REFERENCES ledger_accounts(code),
  debit         numeric(12,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit        numeric(12,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  job_id        uuid REFERENCES jobs(id),
  invoice_id    uuid REFERENCES invoices(id),
  reason        text NOT NULL,
  posted_at     timestamptz NOT NULL,
  user_id       uuid NOT NULL REFERENCES users(id),
  device_id     text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  prev_hash     text,
  hash          text,
  CHECK ((debit > 0) <> (credit > 0))
);
CREATE INDEX ledger_entries_group ON ledger_entries (entry_group);
CREATE INDEX ledger_entries_invoice ON ledger_entries (invoice_id);

CREATE TABLE sensor_readings (
  asset_id     uuid NOT NULL REFERENCES assets(id),
  metric       text NOT NULL CHECK (metric IN ('flow_temp_c','return_temp_c','system_pressure_bar','chw_flow_temp_c','vibration_mm_s','supply_air_temp_c','filter_dp_pa','stored_temp_c')),
  recorded_at  timestamptz NOT NULL,
  value        numeric(10,3) NOT NULL,
  PRIMARY KEY (asset_id, metric, recorded_at)
);
CREATE INDEX sensor_readings_time ON sensor_readings (recorded_at);

CREATE TABLE alerts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_type    text NOT NULL CHECK (alert_type IN ('sensor_threshold','sensor_trend','fraud_time_claim','fraud_approval_limit','certification_expiry','stock_low','integrity')),
  severity      text NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  status        text NOT NULL CHECK (status IN ('open','acknowledged','resolved','dismissed')),
  title         text NOT NULL,
  evidence      jsonb NOT NULL,
  asset_id      uuid REFERENCES assets(id),
  job_id        uuid REFERENCES jobs(id),
  engineer_id   uuid REFERENCES engineers(id),
  invoice_id    uuid REFERENCES invoices(id),
  raised_at     timestamptz NOT NULL,
  resolved_at   timestamptz,
  resolved_by   uuid REFERENCES users(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid REFERENCES users(id),
  updated_device text,
  CHECK (status NOT IN ('resolved','dismissed') OR resolved_at IS NOT NULL)
);
CREATE TRIGGER touch BEFORE UPDATE ON alerts FOR EACH ROW EXECUTE FUNCTION fm.touch_row();
