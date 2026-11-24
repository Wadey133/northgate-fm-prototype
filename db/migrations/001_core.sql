-- 001_core: identity, customers, the address lookup, sites, access points, assets, parts, vans, engineers.
-- All objects live in the "fm" schema so a dev reset can drop and rebuild it cleanly.

CREATE SCHEMA IF NOT EXISTS fm;
SET search_path = fm, public;

-- Restricted application role. Login and password are set by the migration runner from APP_DB_PASSWORD.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'northgate_app') THEN
    CREATE ROLE northgate_app NOLOGIN;
  END IF;
END $$;

-- Generic "who and when" stamping for mutable tables. The app sets app.user_id / app.device_id per transaction.
CREATE FUNCTION fm.current_actor() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.user_id', true), '')::uuid
$$;

CREATE FUNCTION fm.current_device() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.device_id', true), '')
$$;

CREATE FUNCTION fm.touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  NEW.updated_by := coalesce(fm.current_actor(), NEW.updated_by);
  NEW.updated_device := coalesce(fm.current_device(), NEW.updated_device);
  RETURN NEW;
END $$;

-- One identity for everyone: engineers, client managers, board, auditors.
CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name   text NOT NULL,
  email          text NOT NULL UNIQUE CHECK (email ~ '^[a-z0-9.\-]+@northgatefm\.example$'),
  role           text NOT NULL CHECK (role IN ('engineer','client_manager','finance','board','auditor','scheduler','admin')),
  is_active      boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Key/value settings, e.g. the invoice approval limit.
CREATE TABLE settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  description text NOT NULL
);

CREATE TABLE customers (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_name  text NOT NULL,
  company_number     text NOT NULL UNIQUE CHECK (company_number ~ '^([0-9]{8}|(SC|NI|OC)[0-9]{6})$'),
  sector             text NOT NULL,
  client_manager_id  uuid NOT NULL REFERENCES users(id),
  billing_email      text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES users(id),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid REFERENCES users(id),
  updated_device     text
);
CREATE UNIQUE INDEX customers_name_uq ON customers (lower(organisation_name));

-- Contract terms per customer: rates used to build invoices.
CREATE TABLE contracts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id         uuid NOT NULL REFERENCES customers(id),
  reference           text NOT NULL UNIQUE,
  starts_on           date NOT NULL,
  ends_on             date NOT NULL CHECK (ends_on > starts_on),
  hourly_rate         numeric(8,2) NOT NULL CHECK (hourly_rate > 0),
  callout_fee         numeric(8,2) NOT NULL CHECK (callout_fee >= 0),
  parts_markup_pct    numeric(5,2) NOT NULL CHECK (parts_markup_pct >= 0),
  payment_terms_days  int NOT NULL CHECK (payment_terms_days BETWEEN 7 AND 90),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          uuid REFERENCES users(id),
  updated_device      text
);

-- The address lookup (stand-in for an AddressBase-style gazetteer). Sites can only be created from a row here.
CREATE TABLE site_address_lookup (
  uprn           text PRIMARY KEY CHECK (uprn ~ '^[0-9]{12}$'),
  building_name  text,
  street         text NOT NULL,
  locality       text,
  town           text NOT NULL,
  county         text NOT NULL,
  postcode       text NOT NULL CHECK (postcode ~ '^[A-Z]{1,2}[0-9][0-9A-Z]? [0-9][A-Z]{2}$'),
  latitude       numeric(9,6) NOT NULL CHECK (latitude BETWEEN 49 AND 61),
  longitude      numeric(9,6) NOT NULL CHECK (longitude BETWEEN -8 AND 2)
);

CREATE TABLE sites (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uprn         text NOT NULL UNIQUE REFERENCES site_address_lookup(uprn),
  customer_id  uuid NOT NULL REFERENCES customers(id),
  name         text NOT NULL,
  site_type    text NOT NULL,
  latitude     numeric(9,6) NOT NULL,
  longitude    numeric(9,6) NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid REFERENCES users(id),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid REFERENCES users(id),
  updated_device text
);

-- Site location always comes from the lookup, never typed.
CREATE FUNCTION fm.site_location_from_lookup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT l.latitude, l.longitude INTO NEW.latitude, NEW.longitude
  FROM fm.site_address_lookup l WHERE l.uprn = NEW.uprn;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'UPRN % is not in the address lookup', NEW.uprn;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sites_location BEFORE INSERT OR UPDATE OF uprn, latitude, longitude ON sites
  FOR EACH ROW EXECUTE FUNCTION fm.site_location_from_lookup();

CREATE VIEW site_addresses AS
  SELECT s.id AS site_id, s.name AS site_name, s.customer_id, l.*
  FROM sites s JOIN site_address_lookup l USING (uprn);

CREATE TABLE access_points (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id           uuid NOT NULL REFERENCES sites(id),
  label             text NOT NULL,
  latitude          numeric(9,6) NOT NULL CHECK (latitude BETWEEN 49 AND 61),
  longitude         numeric(9,6) NOT NULL CHECK (longitude BETWEEN -8 AND 2),
  three_word_label  text NOT NULL UNIQUE CHECK (three_word_label ~ '^///[a-z]+\.[a-z]+\.[a-z]+$'),
  instructions      text NOT NULL,
  photo_url         text NOT NULL,
  is_primary        boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid REFERENCES users(id),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid REFERENCES users(id),
  updated_device    text,
  UNIQUE (site_id, label)
);
CREATE UNIQUE INDEX access_points_one_primary ON access_points (site_id) WHERE is_primary;

CREATE TABLE assets (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id          uuid NOT NULL REFERENCES sites(id),
  tag              text NOT NULL,
  asset_type       text NOT NULL CHECK (asset_type IN ('boiler','chiller','pump','ahu','water_heater','heat_exchanger','pressurisation_unit')),
  name             text NOT NULL,
  location         text NOT NULL,
  make             text NOT NULL,
  model            text NOT NULL,
  serial_number    text NOT NULL,
  install_date     date NOT NULL,
  condition_grade  char(1) NOT NULL CHECK (condition_grade IN ('A','B','C','D')),
  qr_code          text NOT NULL UNIQUE,
  has_sensors      boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users(id),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid REFERENCES users(id),
  updated_device   text,
  UNIQUE (site_id, tag),
  UNIQUE (make, serial_number),
  UNIQUE (id, site_id)            -- lets jobs prove their asset is on their site
);

CREATE TABLE asset_connections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id        uuid NOT NULL REFERENCES sites(id),
  from_asset_id  uuid NOT NULL,
  to_asset_id    uuid NOT NULL,
  medium         text NOT NULL CHECK (medium IN ('heating_flow','heating_return','chilled_water_flow','chilled_water_return','dhw_primary_flow','dhw_primary_return','cold_feed','condenser_water')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (from_asset_id <> to_asset_id),
  UNIQUE (from_asset_id, to_asset_id, medium),
  FOREIGN KEY (from_asset_id, site_id) REFERENCES assets(id, site_id),
  FOREIGN KEY (to_asset_id, site_id) REFERENCES assets(id, site_id)
);

CREATE TABLE parts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  catalogue_code  text NOT NULL UNIQUE CHECK (catalogue_code ~ '^NG-[A-Z]{3}-[0-9]{4}$'),
  description     text NOT NULL,
  category        text NOT NULL,
  unit_cost       numeric(10,2) NOT NULL CHECK (unit_cost > 0),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE vans (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  registration  text NOT NULL UNIQUE CHECK (registration ~ '^[A-Z]{2}[0-9]{2} [A-Z]{3}$'),
  make_model    text NOT NULL,
  depot         text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid REFERENCES users(id),
  updated_device text
);

-- Current quantity on each van. Every change is evidenced by a stock_movements row (see 002).
CREATE TABLE van_stock (
  van_id      uuid NOT NULL REFERENCES vans(id),
  part_id     uuid NOT NULL REFERENCES parts(id),
  quantity    int NOT NULL CHECK (quantity >= 0),
  min_qty     int NOT NULL CHECK (min_qty >= 0),
  max_qty     int NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES users(id),
  updated_device text,
  PRIMARY KEY (van_id, part_id),
  CHECK (max_qty >= min_qty AND max_qty > 0)
);

CREATE TABLE engineers (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL UNIQUE REFERENCES users(id),
  employee_number   text NOT NULL UNIQUE CHECK (employee_number ~ '^NG[0-9]{4}$'),
  skills            text[] NOT NULL CHECK (cardinality(skills) > 0),
  home_area         text NOT NULL,
  home_latitude     numeric(9,6) NOT NULL CHECK (home_latitude BETWEEN 49 AND 61),
  home_longitude    numeric(9,6) NOT NULL CHECK (home_longitude BETWEEN -8 AND 2),
  van_id            uuid UNIQUE REFERENCES vans(id),
  phone_device_id   text NOT NULL UNIQUE,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid REFERENCES users(id),
  updated_device    text
);

CREATE TABLE engineer_certifications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  engineer_id     uuid NOT NULL REFERENCES engineers(id),
  cert_type       text NOT NULL CHECK (cert_type IN ('gas_safe','f_gas_cat1','18th_edition','legionella_control','asbestos_awareness','ipaf','confined_spaces','cscs')),
  reference       text NOT NULL,
  issued_on       date NOT NULL,
  expires_on      date NOT NULL CHECK (expires_on > issued_on),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (engineer_id, cert_type, issued_on)
);

CREATE TRIGGER touch BEFORE UPDATE ON customers         FOR EACH ROW EXECUTE FUNCTION fm.touch_row();
CREATE TRIGGER touch BEFORE UPDATE ON contracts         FOR EACH ROW EXECUTE FUNCTION fm.touch_row();
CREATE TRIGGER touch BEFORE UPDATE ON sites             FOR EACH ROW EXECUTE FUNCTION fm.touch_row();
CREATE TRIGGER touch BEFORE UPDATE ON access_points     FOR EACH ROW EXECUTE FUNCTION fm.touch_row();
CREATE TRIGGER touch BEFORE UPDATE ON assets            FOR EACH ROW EXECUTE FUNCTION fm.touch_row();
CREATE TRIGGER touch BEFORE UPDATE ON vans              FOR EACH ROW EXECUTE FUNCTION fm.touch_row();
CREATE TRIGGER touch BEFORE UPDATE ON van_stock         FOR EACH ROW EXECUTE FUNCTION fm.touch_row();
CREATE TRIGGER touch BEFORE UPDATE ON engineers         FOR EACH ROW EXECUTE FUNCTION fm.touch_row();
