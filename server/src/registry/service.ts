// The registry screen's reads, the decisions on exceptions, and the refresh that brings a source's published entries
// into our copy and re-matches the exceptions waiting for them. Matching is by exact key only, never by likeness: a
// person links anything else. In the demo the "source" is a set of prepared, made-up entries (MOCKED-FEATURES.md).
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { inTx, logEvent, type Kind, type RegistryActor } from "./resolver.js";

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : null);

export async function registryOverview(db: pg.Pool) {
  const [sources, exceptions, orgs, people, customers, log, counts] = await Promise.all([
    db.query(
      `SELECT s.code, s.name, s.version, s.refreshed_at, u.display_name AS refreshed_by,
              (SELECT count(*)::int FROM fm.registry_source_updates x WHERE x.source_code = s.code AND x.applied_at IS NULL) AS waiting,
              CASE s.code WHEN 'address' THEN (SELECT count(*)::int FROM fm.site_address_lookup) WHEN 'company' THEN (SELECT count(*)::int FROM fm.registry_companies)
                          WHEN 'part' THEN (SELECT count(*)::int FROM fm.registry_parts) ELSE (SELECT count(*)::int FROM fm.registry_certifications) END AS entries
         FROM fm.registry_sources s LEFT JOIN fm.users u ON u.id = s.refreshed_by ORDER BY array_position(ARRAY['address','company','part','certification'], s.code)`),
    db.query(
      `SELECT x.*, c.organisation_name AS customer, ru.display_name AS raised_by_name, du.display_name AS decided_by_name
         FROM fm.registry_exceptions x LEFT JOIN fm.customers c ON c.id = x.customer_id JOIN fm.users ru ON ru.id = x.raised_by LEFT JOIN fm.users du ON du.id = x.decided_by
        ORDER BY (x.status = 'pending') DESC, x.raised_at DESC LIMIT 40`),
    db.query(
      `SELECT o.id, o.name, o.company_number, x.reference AS exception_ref,
              (SELECT array_agg(r.role ORDER BY r.role) FROM fm.organisation_roles r WHERE r.organisation_id = o.id) AS roles,
              (SELECT count(*)::int FROM fm.fleet_suppliers f WHERE f.organisation_id = o.id) AS branches
         FROM fm.registry_organisations o LEFT JOIN fm.registry_exceptions x ON x.id = o.exception_id AND o.company_number IS NULL ORDER BY o.name`),
    db.query(
      `SELECT id, name, main_role, manage, raise, decide FROM (
         SELECT u.id, u.display_name AS name, coalesce(r.name, u.role) AS main_role, fm.can(u.id, 'master_record.manage') AS manage,
                fm.holds_level(u.id, 'exception.decide', ARRAY['W','A']) AS raise, fm.holds_level(u.id, 'exception.decide', ARRAY['A']) AS decide,
                fm.can(u.id, 'supplier.request') AS supplier
           FROM fm.users u LEFT JOIN fm.roles r ON r.code = u.role WHERE u.role <> 'engineer' AND u.is_active) p
        WHERE manage IS NOT NULL OR raise OR supplier IS NOT NULL ORDER BY decide DESC, name`),
    db.query("SELECT id, organisation_name AS name, client_manager_id FROM fm.customers ORDER BY organisation_name"),
    db.query(
      `SELECT e.seq, e.event_type, e.kind, e.subject, e.occurred_at, e.device_id, e.hash, e.payload, u.display_name AS who, x.reference
         FROM fm.registry_events e JOIN fm.users u ON u.id = e.user_id LEFT JOIN fm.registry_exceptions x ON x.id = e.exception_id
        ORDER BY e.seq DESC LIMIT 25`),
    db.query("SELECT (SELECT count(*)::int FROM fm.sites) AS sites, (SELECT count(*)::int FROM fm.sites WHERE uprn IS NULL) AS unverified"),
  ]);
  return {
    sources: sources.rows.map((s) => ({ code: s.code as Kind, name: s.name as string, version: s.version as number, refreshedAt: iso(s.refreshed_at), refreshedBy: s.refreshed_by as string | null, waiting: s.waiting as number, entries: s.entries as number })),
    exceptions: exceptions.rows.map((x) => ({
      id: x.id as string, reference: x.reference as string, kind: x.kind as Kind, name: x.proposed_name as string, expectedKey: x.expected_key as string | null, reason: x.reason as string,
      customer: x.customer as string | null, latitude: x.latitude === null ? null : Number(x.latitude), longitude: x.longitude === null ? null : Number(x.longitude), words: x.three_word_label as string | null,
      raisedBy: x.raised_by_name as string, raisedById: x.raised_by as string, raisedAt: iso(x.raised_at), status: x.status as string, decidedBy: x.decided_by_name as string | null,
      decidedAt: iso(x.decided_at), note: x.decision_note as string | null, matchedKey: x.matched_key as string | null, matchedAt: iso(x.matched_at),
    })),
    organisations: orgs.rows.map((o) => ({ id: o.id as string, name: o.name as string, companyNumber: o.company_number as string | null, exception: o.exception_ref as string | null, roles: (o.roles as string[] | null) ?? [], branches: o.branches as number })),
    people: people.rows.map((p) => ({ id: p.id as string, name: p.name as string, role: p.main_role as string, manage: p.manage as string | null, raise: p.raise as boolean, decide: p.decide as boolean })),
    customers: customers.rows.map((c) => ({ id: c.id as string, name: c.name as string, managerId: c.client_manager_id as string })),
    log: log.rows.map((e) => ({ seq: Number(e.seq), type: e.event_type as string, kind: e.kind as Kind, subject: e.subject as string, at: iso(e.occurred_at), device: e.device_id as string, who: e.who as string, reference: e.reference as string | null, hash: e.hash as string })),
    sites: { total: counts.rows[0].sites as number, unverified: counts.rows[0].unverified as number },
  };
}

/** Search a source's local copy by key or by words in the entry; says whether we already hold a record for it. */
export async function searchRegistry(db: pg.Pool, kind: Kind, text: string) {
  const q = text.trim().slice(0, 80);
  if (q.length < 2) return { results: [] };
  const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const sql: Record<Kind, string> = {
    address: `SELECT l.uprn AS key, concat_ws(', ', l.building_name, l.street, l.locality, l.town, l.postcode) AS label, s.name AS record
                FROM fm.site_address_lookup l LEFT JOIN fm.sites s ON s.uprn = l.uprn
               WHERE l.uprn LIKE $1 OR concat_ws(', ', l.building_name, l.street, l.locality, l.town, l.postcode) ILIKE $1 ORDER BY 2 LIMIT 12`,
    company: `SELECT r.company_number AS key, r.name || CASE WHEN r.status = 'dissolved' THEN ' (dissolved)' ELSE '' END AS label, o.name AS record
                FROM fm.registry_companies r LEFT JOIN fm.registry_organisations o ON o.company_number = r.company_number
               WHERE r.company_number ILIKE $1 OR r.name ILIKE $1 ORDER BY 2 LIMIT 12`,
    part: `SELECT r.catalogue_code AS key, r.description AS label, p.description AS record
             FROM fm.registry_parts r LEFT JOIN fm.parts p ON p.catalogue_code = r.catalogue_code
            WHERE r.catalogue_code ILIKE $1 OR r.description ILIKE $1 ORDER BY 2 LIMIT 12`,
    certification: `SELECT r.reference AS key, r.cert_type AS cert_type, e.id AS engineer_id, concat(r.cert_type, ' · ', u.display_name, ' · expires ', to_char(r.expires_on, 'DD Mon YYYY')) AS label,
                           (SELECT 'On file' FROM fm.engineer_certifications c WHERE c.engineer_id = e.id AND c.cert_type = r.cert_type AND c.reference = r.reference LIMIT 1) AS record
                      FROM fm.registry_certifications r JOIN fm.engineers e ON e.employee_number = r.employee_number JOIN fm.users u ON u.id = e.user_id
                     WHERE r.reference ILIKE $1 OR u.display_name ILIKE $1 ORDER BY u.display_name, r.cert_type LIMIT 12`,
  };
  const r = await db.query(sql[kind], [like]);
  return { results: r.rows.map((x) => ({ key: x.key as string, label: x.label as string, record: (x.record as string | null) ?? null, certType: (x.cert_type as string | undefined) ?? null, engineerId: (x.engineer_id as string | undefined) ?? null })) };
}

/** A data steward approves (the record may be used, and a site invoiced, while it waits for its key) or rejects. */
export async function decideException(db: pg.Pool, actor: RegistryActor, id: string, decision: "approve" | "reject", note?: string) {
  if (!actor.decide) throw new JourneyError("Only a data steward can decide an exception", 403);
  return inTx(db, async (c) => {
    const x = (await c.query("SELECT * FROM fm.registry_exceptions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!x) throw new JourneyError("Exception not found", 404);
    if (x.status !== "pending") throw new JourneyError(`${x.reference} is already ${x.status}`, 409);
    if (x.raised_by === actor.id) throw new JourneyError("You raised this, so someone else must decide it", 409);
    const text = String(note ?? "").trim().slice(0, 500);
    if (decision === "reject" && text.length < 5) throw new JourneyError("Say why it is rejected", 422);
    const status = decision === "approve" ? "approved" : "rejected";
    await c.query("UPDATE fm.registry_exceptions SET status = $2, decided_by = $3, decided_at = now(), decided_device = $4, decision_note = $5 WHERE id = $1", [id, status, actor.id, actor.device, text || null]);
    await logEvent(c, actor, { type: `exception_${status}`, kind: x.kind, subject: x.proposed_name, exception: id, lat: x.latitude, lng: x.longitude, payload: { reference: x.reference, ...(text ? { note: text } : {}) } });
    return { reference: x.reference as string, status };
  });
}

/** Link one exception to a key. Returns why it cannot be, or null when done. */
async function match(c: pg.PoolClient, actor: RegistryActor, x: Record<string, unknown>, key: string, how: "refresh" | "person"): Promise<string | null> {
  const id = x.id as string;
  let record: string | null = null;
  if (x.kind === "address") {
    if (!(await c.query("SELECT 1 FROM fm.site_address_lookup WHERE uprn = $1", [key])).rowCount) return "That reference is not in the gazetteer";
    if ((await c.query("SELECT 1 FROM fm.sites WHERE uprn = $1", [key])).rowCount) return "That address already has a site";
    const r = await c.query("UPDATE fm.sites SET uprn = $2, updated_by = $3, updated_device = $4 WHERE exception_id = $1 AND uprn IS NULL RETURNING id", [id, key, actor.id, actor.device]);
    record = (r.rows[0]?.id as string | undefined) ?? null;
  } else if (x.kind === "company") {
    const co = (await c.query("SELECT name, status FROM fm.registry_companies WHERE company_number = $1", [key])).rows[0];
    if (!co) return "That number is not on the company register";
    if (co.status !== "active") return "That company is dissolved";
    if ((await c.query("SELECT 1 FROM fm.registry_organisations WHERE company_number = $1", [key])).rowCount) return "That company already has a record";
    const r = await c.query("UPDATE fm.registry_organisations SET company_number = $2, name = $3 WHERE exception_id = $1 AND company_number IS NULL RETURNING id", [id, key, co.name]);
    record = (r.rows[0]?.id as string | undefined) ?? null;
  } else if (x.kind === "part") {
    if (!(await c.query("SELECT 1 FROM fm.registry_parts WHERE catalogue_code = $1", [key])).rowCount) return "That code is not in the parts catalogue";
  } else {
    const d = (x.details ?? {}) as { cert_type?: string; engineer_id?: string };
    const r = await c.query("SELECT 1 FROM fm.registry_certifications r JOIN fm.engineers e ON e.employee_number = r.employee_number WHERE r.reference = $1 AND r.cert_type = $2 AND e.id = $3", [key, d.cert_type ?? "", d.engineer_id ?? null]);
    if (!r.rowCount) return "That reference is not on the register for this engineer";
  }
  await c.query("UPDATE fm.registry_exceptions SET status = 'matched', matched_key = $2, matched_at = now() WHERE id = $1", [id, key]);
  await logEvent(c, actor, { type: "matched", kind: x.kind as Kind, subject: x.proposed_name as string, record, exception: id, lat: x.latitude as string | null, lng: x.longitude as string | null, payload: { reference: x.reference, key, how } });
  return null;
}

/** A data steward links an exception to a key they found. */
export async function linkException(db: pg.Pool, actor: RegistryActor, id: string, key: string) {
  if (!actor.decide) throw new JourneyError("Only a data steward can link an exception", 403);
  return inTx(db, async (c) => {
    const x = (await c.query("SELECT * FROM fm.registry_exceptions WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!x) throw new JourneyError("Exception not found", 404);
    if (x.status === "matched") throw new JourneyError(`${x.reference} is already matched`, 409);
    if (x.raised_by === actor.id) throw new JourneyError("You raised this, so someone else must link it", 409);
    const why = await match(c, actor, x, key.trim(), "person");
    if (why) throw new JourneyError(why, 409);
    return { reference: x.reference as string, status: "matched" };
  });
}

/** Take a source's published entries into our copy, then re-match the exceptions waiting for one of its keys. */
export async function refreshSource(db: pg.Pool, actor: RegistryActor, code: Kind) {
  if (actor.manage !== "all") throw new JourneyError("Only a data steward can refresh a source", 403);
  return inTx(db, async (c) => {
    const src = (await c.query("SELECT * FROM fm.registry_sources WHERE code = $1 FOR UPDATE", [code])).rows[0];
    if (!src) throw new JourneyError("Unknown source", 404);
    const version = (src.version as number) + 1;
    const updates = (await c.query("SELECT * FROM fm.registry_source_updates WHERE source_code = $1 AND applied_at IS NULL ORDER BY published_at, key FOR UPDATE", [code])).rows;
    for (const u of updates) {
      const p = u.payload as Record<string, string | number | null>;
      if (code === "address") {
        await c.query(
          `INSERT INTO fm.site_address_lookup (uprn, building_name, street, locality, town, county, postcode, latitude, longitude, country_code, source_version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (uprn) DO NOTHING`,
          [u.key, p.building_name, p.street, p.locality, p.town, p.county, p.postcode, p.latitude, p.longitude, p.country_code, version]);
      } else if (code === "company") {
        const old = (await c.query("SELECT name, status FROM fm.registry_companies WHERE company_number = $1", [u.key])).rows[0];
        if (!old) {
          await c.query("INSERT INTO fm.registry_companies (company_number, name, country_code, status, source_version) VALUES ($1, $2, $3, $4, $5)", [u.key, p.name, p.country_code, p.status, version]);
        } else {
          await c.query("UPDATE fm.registry_companies SET name = $2, status = $3, source_version = $4 WHERE company_number = $1", [u.key, p.name, p.status, version]);
          const org = (await c.query("UPDATE fm.registry_organisations SET name = $2 WHERE company_number = $1 RETURNING id", [u.key, p.name])).rows[0];
          await c.query("UPDATE fm.customers SET organisation_name = $2, updated_by = $3, updated_device = $4 WHERE company_number = $1 AND organisation_name <> $2", [u.key, p.name, actor.id, actor.device]);
          await logEvent(c, actor, { type: "entry_changed", kind: code, subject: String(p.name), record: (org?.id as string | undefined) ?? null, payload: { key: u.key, before: old, after: { name: p.name, status: p.status } } });
        }
      } else if (code === "part") {
        await c.query("INSERT INTO fm.registry_parts (catalogue_code, description, category, unit_cost, source_version) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING", [u.key, p.description, p.category, p.unit_cost, version]);
      } else {
        await c.query("INSERT INTO fm.registry_certifications (cert_type, reference, employee_number, issued_on, expires_on, source_version) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING", [p.cert_type, u.key, p.employee_number, p.issued_on, p.expires_on, version]);
      }
      await c.query("UPDATE fm.registry_source_updates SET applied_version = $2, applied_at = now() WHERE id = $1", [u.id, version]);
    }
    await c.query("UPDATE fm.registry_sources SET version = $2, refreshed_at = now(), refreshed_by = $3 WHERE code = $1", [code, version, actor.id]);
    await logEvent(c, actor, { type: "source_refreshed", kind: code, subject: src.name as string, payload: { version, entries: updates.length } });

    // Re-match: exact keys only. An exception whose key is already used by another record stays open for a person.
    const matched: string[] = [], conflicts: { reference: string; why: string }[] = [];
    const open = (await c.query("SELECT * FROM fm.registry_exceptions WHERE kind = $1 AND status <> 'matched' AND expected_key IS NOT NULL ORDER BY reference FOR UPDATE", [code])).rows;
    for (const x of open) {
      const why = await match(c, actor, x, x.expected_key as string, "refresh");
      if (!why) matched.push(x.reference as string);
      else if (/already/.test(why)) conflicts.push({ reference: x.reference as string, why });
    }
    return { version, entries: updates.length, matched, conflicts };
  });
}
