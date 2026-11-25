-- 010_module_switches: which product modules are switched on.
--  * One row per module that someone has switched; a module with no row is on (the default).
--  * Each change records who, when and from which device, like every other write.
--  * The demo reset (and `npm run seed`) carries these rows over, so a hidden module stays hidden after a reset.
SET search_path = fm, public;

CREATE TABLE module_switches (
  module_key      text PRIMARY KEY CHECK (module_key ~ '^[a-z][a-z_]{1,30}$'),
  enabled         boolean NOT NULL,
  changed_at      timestamptz NOT NULL DEFAULT now(),
  changed_by      uuid REFERENCES users(id),
  changed_device  text NOT NULL
);
COMMENT ON TABLE module_switches IS 'Product modules switched on or off (no row = on). Written from the settings panel.';

GRANT SELECT, INSERT, UPDATE ON module_switches TO northgate_app;
