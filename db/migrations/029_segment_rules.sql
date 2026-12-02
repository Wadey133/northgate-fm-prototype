-- 029_segment_rules: left and right rules between neighbouring segments (Prompt 20c).
-- A rule says which values the segment to the right may take when the segment to its left holds a given value, for
-- example "when cost centre (seg3) is 1130 Engineering Ireland, location (seg4) must be under Ireland".
--  * segment_rules: one rule, SR-0001 on (numbered by the database, with no gaps). Its left segment and value, its right segment (always
--    the next one), allow or deny, and why. Either side may name a heading, which covers every value under it. A rule is
--    never deleted or changed, only retired (with a reason), like a segment value.
--  * segment_rule_values: the right-hand values or headings the rule allows or denies. Fixed when the rule is made.
--  * fm.segment_problem() checks the live rules on every line it is asked about, so the database refuses a ledger line or
--    invoice line that breaks one, with the rule's number and why. A rule applies from when it is made: history is never
--    re-checked or rewritten, and a reversal keeps its original codes whatever the rules say now (as with retired values).
--    A blank right-hand segment passes: whether a segment is needed at all is the account rules' business.
--  * One check is built in rather than held as rules: a contract or job in seg7 must belong to the customer in seg6.
--  * fm.segment_rule_breaks() counts the earlier ledger lines a rule would refuse, for the screen and the Data IO check.
--  * segment_events (the segment log, eighth chain) records rule_added and rule_retired. The details go in the existing
--    payload column, so the row fingerprint is unchanged and existing rows verify as before.
--  * Data IO gets a master data file type, segment_rules.
SET search_path = fm, public;

CREATE TABLE segment_rules (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_no         varchar(12) NOT NULL UNIQUE CHECK (rule_no ~ '^SR-[0-9]{4,}$'),
  left_slot       smallint NOT NULL REFERENCES segment_definitions(slot) CHECK (left_slot BETWEEN 1 AND 7),
  left_code       varchar(50) NOT NULL,
  right_slot      smallint NOT NULL REFERENCES segment_definitions(slot),
  mode            text NOT NULL CHECK (mode IN ('allow','deny')),
  reason          text NOT NULL CHECK (length(btrim(reason)) >= 5),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid NOT NULL REFERENCES users(id),
  created_device  text NOT NULL,
  retired_at      timestamptz,
  retired_by      uuid REFERENCES users(id),
  retired_reason  text,
  CHECK (right_slot = left_slot + 1),
  CHECK ((retired_at IS NULL) = (retired_by IS NULL) AND (retired_at IS NULL) = (retired_reason IS NULL)),
  CHECK (retired_reason IS NULL OR length(btrim(retired_reason)) >= 5)
);
CREATE INDEX segment_rules_live ON segment_rules (left_slot, left_code) WHERE retired_at IS NULL;

CREATE TABLE segment_rule_values (
  rule_id  uuid NOT NULL REFERENCES segment_rules(id),
  code     varchar(50) NOT NULL,
  PRIMARY KEY (rule_id, code)
);
CREATE TRIGGER append_only BEFORE UPDATE OR DELETE ON segment_rule_values FOR EACH ROW EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON segment_rule_values FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();
CREATE TRIGGER append_only_truncate BEFORE TRUNCATE ON segment_rules FOR EACH STATEMENT EXECUTE FUNCTION fm.reject_mutation();

/** Is this value the heading, or under it (at any depth)? */
CREATE FUNCTION fm.segment_under(p_slot int, p_code text, p_heading text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE found boolean;
BEGIN
  IF p_code IS NULL OR p_heading IS NULL THEN RETURN false; END IF;
  IF p_code = p_heading THEN RETURN true; END IF;
  EXECUTE format(
    'WITH RECURSIVE up(code, parent_code, depth) AS (
       SELECT code, parent_code, 0 FROM fm.seg%1$s_values WHERE code = $1
       UNION ALL SELECT v.code, v.parent_code, u.depth + 1 FROM fm.seg%1$s_values v JOIN up u ON v.code = u.parent_code WHERE u.depth < 20)
     SELECT EXISTS (SELECT 1 FROM up WHERE code = $2)', p_slot) INTO found USING p_code, p_heading;
  RETURN found;
END $$;

-- A rule is made whole in one go and then only retired: its number from the database, values that exist, never edited.
CREATE FUNCTION fm.segment_rule_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE ok boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'Segment rules are never deleted (append-only): retire them instead'; END IF;
  IF TG_OP = 'INSERT' THEN
    -- The next number under a lock, not from a sequence: a rule tried and undone (a Data IO check) leaves no gap.
    PERFORM pg_advisory_xact_lock(hashtext('fm.segment_rules'));
    NEW.rule_no := 'SR-' || lpad((coalesce((SELECT max(substr(rule_no, 4)::int) FROM fm.segment_rules), 0) + 1)::text, 4, '0');
    EXECUTE format('SELECT retired_at IS NULL FROM fm.seg%s_values WHERE code = $1', NEW.left_slot) INTO ok USING NEW.left_code;
    IF ok IS NULL THEN RAISE EXCEPTION '% % does not exist', (SELECT name FROM fm.segment_definitions WHERE slot = NEW.left_slot), NEW.left_code USING ERRCODE = 'check_violation'; END IF;
    IF NOT ok THEN RAISE EXCEPTION '% % is retired', (SELECT name FROM fm.segment_definitions WHERE slot = NEW.left_slot), NEW.left_code USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['retired_at','retired_by','retired_reason']) <> (to_jsonb(OLD) - ARRAY['retired_at','retired_by','retired_reason']) THEN
    RAISE EXCEPTION 'A segment rule cannot be changed, only retired' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.retired_at IS NOT NULL THEN RAISE EXCEPTION 'Rule % is already retired', OLD.rule_no USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER segment_rule_guard BEFORE INSERT OR UPDATE OR DELETE ON segment_rules FOR EACH ROW EXECUTE FUNCTION fm.segment_rule_guard();

-- Not SECURITY DEFINER: it asks who is inserting (current_user), as fm.segment_value_rules() does.
CREATE FUNCTION fm.segment_rule_value_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = fm, pg_catalog AS $$
DECLARE
  r fm.segment_rules%ROWTYPE;
  ok boolean;
BEGIN
  SELECT * INTO r FROM fm.segment_rules WHERE id = NEW.rule_id;
  -- The app gives a rule its values in the transaction that makes it; afterwards they are fixed.
  IF current_user = 'northgate_app' AND r.created_at <> now() THEN
    RAISE EXCEPTION 'Rule %''s values were fixed when it was made: retire it and make a new one', r.rule_no USING ERRCODE = 'check_violation';
  END IF;
  EXECUTE format('SELECT retired_at IS NULL FROM fm.seg%s_values WHERE code = $1', r.right_slot) INTO ok USING NEW.code;
  IF ok IS NULL THEN RAISE EXCEPTION '% % does not exist', (SELECT name FROM fm.segment_definitions WHERE slot = r.right_slot), NEW.code USING ERRCODE = 'check_violation'; END IF;
  IF NOT ok THEN RAISE EXCEPTION '% % is retired', (SELECT name FROM fm.segment_definitions WHERE slot = r.right_slot), NEW.code USING ERRCODE = 'check_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER segment_rule_value_guard BEFORE INSERT ON segment_rule_values FOR EACH ROW EXECUTE FUNCTION fm.segment_rule_value_guard();

-- Every rule has at least one value, checked at commit.
CREATE FUNCTION fm.segment_rule_has_values() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fm.segment_rule_values WHERE rule_id = NEW.id) THEN
    RAISE EXCEPTION 'Rule % names no values', NEW.rule_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER segment_rule_has_values AFTER INSERT ON segment_rules DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION fm.segment_rule_has_values();

/** The rule a set of segments breaks, if any (live rules only), worded for a person. */
CREATE FUNCTION fm.segment_rule_problem(s text[]) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE
  r record;
  hit boolean;
  names text;
  lname text;
  rname text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM fm.segment_rules WHERE retired_at IS NULL) THEN RETURN NULL; END IF;
  FOR r IN
    SELECT x.id, x.rule_no, x.left_slot, x.right_slot, x.left_code, x.mode, dl.name AS lseg, dr.name AS rseg
      FROM fm.segment_rules x JOIN fm.segment_definitions dl ON dl.slot = x.left_slot JOIN fm.segment_definitions dr ON dr.slot = x.right_slot
     WHERE x.retired_at IS NULL ORDER BY x.rule_no
  LOOP
    CONTINUE WHEN s[r.left_slot] IS NULL OR s[r.right_slot] IS NULL;
    CONTINUE WHEN NOT fm.segment_under(r.left_slot, s[r.left_slot], r.left_code);
    SELECT bool_or(fm.segment_under(r.right_slot, s[r.right_slot], v.code)),
           string_agg(v.code || coalesce(' ' || sv.name, ''), ', ' ORDER BY v.code)
      INTO hit, names
      FROM fm.segment_rule_values v LEFT JOIN fm.segment_values sv ON sv.slot = r.right_slot AND sv.code = v.code WHERE v.rule_id = r.id;
    IF (r.mode = 'allow' AND NOT hit) OR (r.mode = 'deny' AND hit) THEN
      lname := (SELECT name FROM fm.segment_values WHERE slot = r.left_slot AND code = r.left_code);
      rname := (SELECT name FROM fm.segment_values WHERE slot = r.right_slot AND code = s[r.right_slot]);
      IF r.mode = 'allow' THEN
        RETURN format('Rule %s: %s %s%s takes a %s under %s, not %s%s', r.rule_no, lower(r.lseg), r.left_code, coalesce(' ' || lname, ''),
          lower(r.rseg), names, s[r.right_slot], coalesce(' ' || rname, ''));
      END IF;
      RETURN format('Rule %s: %s %s%s does not take %s %s%s%s', r.rule_no, lower(r.lseg), r.left_code, coalesce(' ' || lname, ''),
        lower(r.rseg), s[r.right_slot], coalesce(' ' || rname, ''),
        CASE WHEN names = s[r.right_slot] || coalesce(' ' || rname, '') THEN '' ELSE format(' (it refuses %s)', names) END);
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

-- As in 019, with the neighbouring-segment rules and the contract's customer at the end.
CREATE OR REPLACE FUNCTION fm.segment_problem(p text[]) RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE
  s text[];
  v record;
  d record;
  r record;
  owner_org uuid;
BEGIN
  IF coalesce(array_length(p, 1), 0) <> 8 THEN RETURN 'An account code has eight segments (seven dots)'; END IF;
  FOR i IN 1..8 LOOP s[i] := nullif(p[i], ''); END LOOP;
  FOR d IN SELECT slot, name, always_required FROM fm.segment_definitions ORDER BY slot LOOP
    IF s[d.slot] IS NULL THEN
      IF d.always_required THEN RETURN format('%s (segment %s) is always required', d.name, d.slot); END IF;
      CONTINUE;
    END IF;
    EXECUTE format('SELECT posting, retired_at FROM fm.seg%s_values WHERE code = $1', d.slot) INTO v USING s[d.slot];
    IF v.posting IS NULL THEN RETURN format('%s %s does not exist', d.name, s[d.slot]); END IF;
    IF NOT v.posting THEN RETURN format('%s %s is a summary value: it groups others and cannot be posted to', d.name, s[d.slot]); END IF;
    IF v.retired_at IS NOT NULL THEN RETURN format('%s %s is retired', d.name, s[d.slot]); END IF;
  END LOOP;
  FOR r IN SELECT a.slot, a.rule, a.limit_type, sd.name FROM fm.account_rules a JOIN fm.segment_definitions sd ON sd.slot = a.slot WHERE a.account_code = s[2] ORDER BY a.slot LOOP
    IF r.rule = 'required' AND s[r.slot] IS NULL THEN RETURN format('Account %s needs a %s', s[2], CASE r.limit_type WHEN 'C' THEN 'customer' WHEN 'S' THEN 'supplier' ELSE lower(r.name) END); END IF;
    IF r.rule = 'not_used' AND s[r.slot] IS NOT NULL THEN RETURN format('Account %s does not use %s', s[2], lower(r.name)); END IF;
    IF r.limit_type IS NOT NULL AND s[r.slot] IS NOT NULL AND left(s[r.slot], 1) <> r.limit_type THEN
      RETURN format('Account %s takes a %s in %s', s[2], CASE r.limit_type WHEN 'C' THEN 'customer' ELSE 'supplier' END, lower(r.name));
    END IF;
  END LOOP;
  IF s[8] = s[1] THEN RETURN 'The intercompany partner cannot be the posting company'; END IF;
  -- Built in: a contract or job belongs to one customer.
  IF left(s[6], 1) = 'C' AND s[7] IS NOT NULL THEN
    SELECT c.organisation_id INTO owner_org
      FROM fm.seg7_values j LEFT JOIN fm.seg7_values k ON k.code = j.parent_code
      JOIN fm.contracts ct ON ct.id = coalesce(j.contract_id, k.contract_id) JOIN fm.customers c ON c.id = ct.customer_id
     WHERE j.code = s[7];
    IF owner_org IS NOT NULL AND owner_org IS DISTINCT FROM (SELECT organisation_id FROM fm.seg6_values WHERE code = s[6]) THEN
      RETURN format('Contract or job %s belongs to another customer, not %s', s[7], s[6]);
    END IF;
  END IF;
  RETURN fm.segment_rule_problem(s);
END $$;

/** How many ledger lines already posted a rule would refuse (history stays as it is; this is for the person adding it). */
CREATE FUNCTION fm.segment_rule_breaks(p_left_slot int, p_left_code text, p_mode text, p_codes text[]) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = fm, pg_catalog AS $$
DECLARE n bigint;
BEGIN
  IF p_left_slot NOT BETWEEN 1 AND 7 OR p_mode NOT IN ('allow','deny') THEN RETURN NULL; END IF;
  -- The pairs used, each tested once (there are few distinct pairs), weighted by how many lines carry them. MATERIALIZED
  -- keeps the planner from testing the rule on every ledger line before grouping.
  EXECUTE format(
    'WITH x AS MATERIALIZED (
       SELECT %1$s AS l, %2$s AS r, count(*) AS n FROM fm.ledger_lines WHERE %1$s IS NOT NULL AND %2$s IS NOT NULL GROUP BY 1, 2)
     SELECT coalesce(sum(n), 0) FROM x
      WHERE fm.segment_under($1, x.l, $2)
        AND (EXISTS (SELECT 1 FROM unnest($4::text[]) c WHERE fm.segment_under($1 + 1, x.r, c)) <> ($3 = ''allow''))',
    CASE p_left_slot WHEN 1 THEN 'company' WHEN 2 THEN 'account' ELSE 'seg' || p_left_slot END,
    CASE p_left_slot + 1 WHEN 2 THEN 'account' ELSE 'seg' || (p_left_slot + 1) END)
    INTO n USING p_left_slot, p_left_code, p_mode, p_codes;
  RETURN n;
END $$;

-- ------------------------------------------------------------------ the segment log takes rule events
ALTER TABLE segment_events DROP CONSTRAINT segment_events_event_type_check;
ALTER TABLE segment_events ADD CONSTRAINT segment_events_event_type_check
  CHECK (event_type IN ('value_added','value_renamed','value_retired','rule_added','rule_retired'));

-- ------------------------------------------------------------------ Data IO: segment rules files
ALTER TABLE import_batches DROP CONSTRAINT import_batches_import_type_check;
ALTER TABLE import_batches ADD CONSTRAINT import_batches_import_type_check
  CHECK (import_type IN ('fuel_card_uk','fuel_card_ie','fx_rates','segment_values','segment_rules','organisations','sites','parts','certifications','purchase_invoices','journals','reversal'));
CREATE OR REPLACE FUNCTION fm.import_subject(p_type text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  CASE
    WHEN p_type IN ('fuel_card_uk','fuel_card_ie','fx_rates','purchase_invoices','journals','reversal') THEN RETURN 'transaction';
    WHEN p_type IN ('segment_values','segment_rules','organisations','sites','parts','certifications') THEN RETURN 'master';
    ELSE RAISE EXCEPTION 'Unknown kind of import: %', p_type USING ERRCODE = 'check_violation';
  END CASE;
END $$;
ALTER TABLE import_rows DROP CONSTRAINT import_rows_record_type_check;
ALTER TABLE import_rows ADD CONSTRAINT import_rows_record_type_check
  CHECK (record_type IN ('segment','segment_rule','organisation','site','part','certification','purchase_invoice','journal','fuel_statement'));

-- ------------------------------------------------------------------ grants (rules are added and retired; nothing else)
GRANT SELECT, INSERT ON segment_rules, segment_rule_values TO northgate_app;
GRANT UPDATE (retired_at, retired_by, retired_reason) ON segment_rules TO northgate_app;
REVOKE DELETE, TRUNCATE ON segment_rules, segment_rule_values FROM northgate_app;
GRANT EXECUTE ON FUNCTION fm.segment_under(int, text, text), fm.segment_rule_problem(text[]), fm.segment_rule_breaks(int, text, text, text[]) TO northgate_app;
