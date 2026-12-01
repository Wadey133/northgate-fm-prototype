// The registry resolver (part 2: master data). The one way any module gets a reference record: find it by key, create
// it from a lookup, or hold it as an exception with a reason. Modules never own a lookup table and never create a
// reference record from typed text. Every change is written to the append-only, hash-chained registry log in the same
// transaction. The database checks the exception rules too (who may raise and decide, nobody deciding their own).
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";

export type Kind = "address" | "company" | "part" | "certification";
export const KINDS: Kind[] = ["address", "company", "part", "certification"];

export interface RegistryActor { id: string; name: string; device: string; manage: "all" | "own" | null; raise: boolean; decide: boolean; requestSupplier: boolean; /** set when the change comes from a Data IO batch: named in the log */ via?: { batch: string; approved_by?: string } }

export interface Hold { name: string; reason: string; expectedKey?: string | null; latitude?: number | null; longitude?: number | null; siteType?: string | null }

export interface ResolveRequest {
  kind: Kind;
  key?: string | null;
  /** address: the customer the site is for, and what to call it. */
  customerId?: string | null;
  siteName?: string | null;
  siteType?: string | null;
  /** company: the role the organisation plays. */
  role?: "customer" | "supplier" | null;
  /** certification: the scheme and the engineer who holds it. */
  certType?: string | null;
  engineerId?: string | null;
  /** Hold it as an exception when the key is not in its source. */
  hold?: Hold | null;
}

export interface Resolved { outcome: "found" | "created" | "held"; kind: Kind; recordId: string | null; label: string; exception: string | null }

export async function registryActor(db: pg.Pool | pg.PoolClient, userId: unknown, device: string): Promise<RegistryActor> {
  if (typeof userId !== "string" || !/^[0-9a-f-]{36}$/.test(userId)) throw new JourneyError("Choose who is acting", 400);
  const r = (await db.query(
    `SELECT id, display_name, fm.can(id, 'master_record.manage') AS manage, fm.can(id, 'supplier.request') AS supplier,
            fm.holds_level(id, 'exception.decide', ARRAY['W','A']) AS raise, fm.holds_level(id, 'exception.decide', ARRAY['A']) AS decide
       FROM fm.users WHERE id = $1 AND is_active`, [userId])).rows[0];
  if (!r) throw new JourneyError("Person not found", 403);
  return { id: r.id as string, name: r.display_name as string, device, manage: r.manage as RegistryActor["manage"], raise: r.raise as boolean, decide: r.decide as boolean, requestSupplier: r.supplier !== null };
}

export async function inTx<T>(db: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

export async function logEvent(c: pg.PoolClient, actor: RegistryActor, e: { type: string; kind: Kind; subject: string; record?: string | null; exception?: string | null; lat?: string | number | null; lng?: string | number | null; payload?: Record<string, unknown> }) {
  await c.query(
    `INSERT INTO fm.registry_events (event_type, kind, subject, record_id, exception_id, occurred_at, user_id, device_id, latitude, longitude, idempotency_key, payload)
     VALUES ($1, $2, $3, $4, $5, now(), $6, $7, $8, $9, $10, $11)`,
    [e.type, e.kind, e.subject, e.record ?? null, e.exception ?? null, actor.id, actor.device, e.lat ?? null, e.lng ?? null, `${actor.device}:${randomUUID()}`, JSON.stringify({ ...(e.payload ?? {}), ...(actor.via ?? {}) })]);
}

const clean = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const WORDS = ["amber", "barley", "cinder", "drift", "ember", "fathom", "garnet", "hollow", "ivory", "juniper", "kestrel", "linden", "marble", "nettle", "otter", "pewter", "quarry", "russet", "saddle", "timber", "umber", "violet", "walnut", "yarrow"];
/** A made-up three-word label for a map pin (always the same for the same pin). Not the real service. */
export function wordsFor(lat: number, lng: number, nudge = 0): string {
  const n = Math.abs(Math.round(lat * 1e5) * 31 + Math.round(lng * 1e5) * 17) + nudge * 7;
  const w = (d: number) => WORDS[Math.floor(n / d) % WORDS.length]!;
  return `///${w(1)}.${w(WORDS.length)}.${w(WORDS.length ** 2)}`;
}

/** The pin's label, stepped on if another access point already uses it (labels are unique). */
async function freeWords(c: pg.PoolClient, lat: number, lng: number): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const words = wordsFor(lat, lng, i);
    if (!(await c.query("SELECT 1 FROM fm.access_points WHERE three_word_label = $1", [words])).rowCount) return words;
  }
  throw new JourneyError("No three-word label is free for this pin", 409);
}

async function customerFor(c: pg.PoolClient, actor: RegistryActor, customerId: unknown) {
  const id = String(customerId ?? "");
  const r = /^[0-9a-f-]{36}$/.test(id) ? (await c.query("SELECT id, organisation_name, client_manager_id FROM fm.customers WHERE id = $1", [id])).rows[0] : null;
  if (!r) throw new JourneyError("Choose the customer this site is for", 422);
  // Only a person whose capability covers every record may act for another manager's customer.
  if (actor.manage !== "all" && r.client_manager_id !== actor.id) throw new JourneyError("This customer is managed by someone else", 403);
  return r as { id: string; organisation_name: string };
}

async function insertSite(c: pg.PoolClient, actor: RegistryActor, o: { customerId: string; uprn: string | null; exceptionId: string | null; name: string; type: string; lat: string | number; lng: string | number; words: string }) {
  const id = randomUUID();
  // The location columns are always overwritten by the database, from the lookup or the exception's pin.
  await c.query(
    `INSERT INTO fm.sites (id, uprn, exception_id, customer_id, name, site_type, latitude, longitude, created_by, updated_by, updated_device)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, $10)`, [id, o.uprn, o.exceptionId, o.customerId, o.name, o.type, o.lat, o.lng, actor.id, actor.device]);
  await c.query(
    `INSERT INTO fm.access_points (site_id, label, latitude, longitude, three_word_label, instructions, photo_url, is_primary, created_by)
     VALUES ($1, 'Main entrance', $2, $3, $4, 'Report to reception on arrival.', '/placeholders/access-points/new-site.jpg', true, $5)`, [id, o.lat, o.lng, o.words, actor.id]);
  return id;
}

/** Add a role to an organisation if it does not hold it yet. */
async function ensureRole(c: pg.PoolClient, actor: RegistryActor, org: { id: string; name: string }, role: "customer" | "supplier") {
  const r = await c.query("INSERT INTO fm.organisation_roles (organisation_id, role, created_by, created_device) VALUES ($1, $2, $3, $4) ON CONFLICT (organisation_id, role) DO NOTHING RETURNING id", [org.id, role, actor.id, actor.device]);
  if (r.rowCount) await logEvent(c, actor, { type: "role_added", kind: "company", subject: org.name, record: org.id, payload: { role } });
}

/** Hold something that has no key in its source yet: a reason, a map pin for an address, and a second person to decide. */
async function holdAsException(c: pg.PoolClient, actor: RegistryActor, req: ResolveRequest, hold: Hold): Promise<Resolved> {
  if (!actor.raise) throw new JourneyError("You cannot raise an exception (a client manager or data steward can)", 403);
  const name = clean(hold.name, 120), reason = clean(hold.reason, 500), expected = clean(hold.expectedKey ?? req.key, 60) || null;
  if (name.length < 3) throw new JourneyError("Say what this is (a name)", 422);
  if (reason.length < 10) throw new JourneyError("Give a reason (at least a few words)", 422);
  if (req.kind === "part" && actor.manage !== "all") throw new JourneyError("Only a data steward can hold a part", 403);
  if (req.kind === "certification" && actor.manage !== "all") throw new JourneyError("Only a data steward can hold a certification", 403);
  const lat = Number(hold.latitude), lng = Number(hold.longitude);
  let customer: { id: string } | null = null;
  if (req.kind === "address") {
    customer = await customerFor(c, actor, req.customerId);
    if (hold.latitude == null || hold.longitude == null || !(lat >= 49 && lat <= 61 && lng >= -8 && lng <= 2)) throw new JourneyError("Drop a map pin in the UK or Ireland", 422);
  }
  if ((await c.query("SELECT 1 FROM fm.registry_exceptions WHERE kind = $1 AND lower(proposed_name) = lower($2) AND status = 'pending'", [req.kind, name])).rowCount) {
    throw new JourneyError("This is already waiting for a decision", 409);
  }
  await c.query("SELECT pg_advisory_xact_lock(hashtext('fm.registry_exception_reference'))");
  const n = (await c.query("SELECT coalesce(max(substr(reference, 5)::int), 0) + 1 AS n FROM fm.registry_exceptions")).rows[0].n as number;
  const reference = `EXC-${String(n).padStart(6, "0")}`;
  const id = randomUUID();
  const pinned = req.kind === "address";
  const words = pinned ? await freeWords(c, lat, lng) : null;
  const details: Record<string, unknown> = pinned ? { site_type: clean(hold.siteType ?? req.siteType, 60) || "Commercial premises" }
    : req.kind === "company" ? { role: req.role ?? "supplier" } : req.kind === "certification" ? { cert_type: req.certType, engineer_id: req.engineerId } : {};
  await c.query(
    `INSERT INTO fm.registry_exceptions (id, reference, kind, proposed_name, expected_key, reason, customer_id, latitude, longitude, three_word_label, details, raised_by, raised_device)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [id, reference, req.kind, name, expected, reason, customer?.id ?? null, pinned ? lat.toFixed(6) : null, pinned ? lng.toFixed(6) : null, words, JSON.stringify(details), actor.id, actor.device]);
  let recordId: string | null = null;
  if (pinned && customer) {
    recordId = await insertSite(c, actor, { customerId: customer.id, uprn: null, exceptionId: id, name, type: String(details.site_type), lat: lat.toFixed(6), lng: lng.toFixed(6), words: words! });
  } else if (req.kind === "company") {
    recordId = randomUUID();
    await c.query("INSERT INTO fm.registry_organisations (id, company_number, name, exception_id, created_by, created_device) VALUES ($1, NULL, $2, $3, $4, $5)", [recordId, name, id, actor.id, actor.device]);
    await ensureRole(c, actor, { id: recordId, name }, req.role ?? "supplier");
  }
  await logEvent(c, actor, { type: "exception_raised", kind: req.kind, subject: name, record: recordId, exception: id, lat: pinned ? lat.toFixed(6) : null, lng: pinned ? lng.toFixed(6) : null, payload: { reference, reason, ...(expected ? { expected_key: expected } : {}) } });
  return { outcome: "held", kind: req.kind, recordId, label: name, exception: reference };
}

/** Find by key, create from the lookup, or (when asked) hold as an exception. Runs inside the caller's transaction. */
export async function resolve(c: pg.PoolClient, actor: RegistryActor, req: ResolveRequest): Promise<Resolved> {
  if (!KINDS.includes(req.kind)) throw new JourneyError("Choose what to look up", 400);
  const key = clean(req.key, 60);
  if (req.kind === "company" && req.role && req.role !== "customer" && req.role !== "supplier") throw new JourneyError("Choose customer or supplier", 422);
  const mayCreate = () => {
    if (actor.manage === "all" || (req.kind === "address" && actor.manage === "own") || (req.kind === "company" && req.role === "supplier" && actor.requestSupplier)) return;
    throw new JourneyError("You cannot add this record", 403);
  };

  if (req.kind === "address" && key) {
    const found = (await c.query("SELECT id, name FROM fm.sites WHERE uprn = $1", [key])).rows[0];
    if (found) return { outcome: "found", kind: "address", recordId: found.id as string, label: found.name as string, exception: null };
    const l = (await c.query("SELECT * FROM fm.site_address_lookup WHERE uprn = $1", [key])).rows[0];
    if (l) {
      mayCreate();
      const customer = await customerFor(c, actor, req.customerId);
      const name = clean(req.siteName, 120) || (l.building_name as string | null) || `${l.street}, ${l.town}`;
      const id = await insertSite(c, actor, { customerId: customer.id, uprn: key, exceptionId: null, name, type: clean(req.siteType, 60) || "Commercial premises", lat: l.latitude as string, lng: l.longitude as string, words: await freeWords(c, Number(l.latitude), Number(l.longitude)) });
      await logEvent(c, actor, { type: "record_created", kind: "address", subject: name, record: id, lat: l.latitude as string, lng: l.longitude as string, payload: { uprn: key, customer: customer.organisation_name } });
      return { outcome: "created", kind: "address", recordId: id, label: name, exception: null };
    }
  }

  if (req.kind === "company" && key) {
    const found = (await c.query("SELECT id, name FROM fm.registry_organisations WHERE company_number = $1", [key])).rows[0] as { id: string; name: string } | undefined;
    if (found) {
      if (req.role && !(await c.query("SELECT 1 FROM fm.organisation_roles WHERE organisation_id = $1 AND role = $2", [found.id, req.role])).rowCount) {
        mayCreate();
        await ensureRole(c, actor, found, req.role);
      }
      return { outcome: "found", kind: "company", recordId: found.id, label: found.name, exception: null };
    }
    const l = (await c.query("SELECT * FROM fm.registry_companies WHERE company_number = $1", [key])).rows[0];
    if (l) {
      mayCreate();
      if (l.status !== "active") throw new JourneyError(`${l.name} is dissolved on the company register`, 409);
      const id = randomUUID();
      await c.query("INSERT INTO fm.registry_organisations (id, company_number, name, created_by, created_device) VALUES ($1, $2, $3, $4, $5)", [id, key, l.name, actor.id, actor.device]);
      await logEvent(c, actor, { type: "organisation_created", kind: "company", subject: l.name as string, record: id, payload: { company_number: key } });
      await ensureRole(c, actor, { id, name: l.name as string }, req.role ?? "supplier");
      return { outcome: "created", kind: "company", recordId: id, label: l.name as string, exception: null };
    }
  }

  if (req.kind === "part" && key) {
    const found = (await c.query("SELECT id, description FROM fm.parts WHERE catalogue_code = $1", [key])).rows[0];
    if (found) return { outcome: "found", kind: "part", recordId: found.id as string, label: found.description as string, exception: null };
    const l = (await c.query("SELECT * FROM fm.registry_parts WHERE catalogue_code = $1", [key])).rows[0];
    if (l) {
      mayCreate();
      const id = randomUUID();
      await c.query("INSERT INTO fm.parts (id, catalogue_code, description, category, unit_cost) VALUES ($1, $2, $3, $4, $5)", [id, key, l.description, l.category, l.unit_cost]);
      await logEvent(c, actor, { type: "record_created", kind: "part", subject: l.description as string, record: id, payload: { catalogue_code: key } });
      return { outcome: "created", kind: "part", recordId: id, label: l.description as string, exception: null };
    }
  }

  if (req.kind === "certification" && key) {
    const eng = /^[0-9a-f-]{36}$/.test(String(req.engineerId ?? "")) ? (await c.query("SELECT e.id, e.employee_number, u.display_name FROM fm.engineers e JOIN fm.users u ON u.id = e.user_id WHERE e.id = $1", [req.engineerId])).rows[0] : null;
    if (!eng) throw new JourneyError("Choose the engineer who holds the certification", 422);
    const type = clean(req.certType, 40);
    const label = `${type} ${key}, ${eng.display_name}`;
    const found = (await c.query("SELECT id FROM fm.engineer_certifications WHERE engineer_id = $1 AND cert_type = $2 AND reference = $3 ORDER BY issued_on DESC LIMIT 1", [eng.id, type, key])).rows[0];
    if (found) return { outcome: "found", kind: "certification", recordId: found.id as string, label, exception: null };
    const l = (await c.query("SELECT * FROM fm.registry_certifications WHERE cert_type = $1 AND reference = $2 AND employee_number = $3", [type, key, eng.employee_number])).rows[0];
    if (l) {
      mayCreate();
      const id = randomUUID();
      await c.query("INSERT INTO fm.engineer_certifications (id, engineer_id, cert_type, reference, issued_on, expires_on) VALUES ($1, $2, $3, $4, $5, $6)", [id, eng.id, type, key, l.issued_on, l.expires_on]);
      await logEvent(c, actor, { type: "record_created", kind: "certification", subject: label, record: id, payload: { cert_type: type, reference: key } });
      return { outcome: "created", kind: "certification", recordId: id, label, exception: null };
    }
  }

  if (req.hold) return holdAsException(c, actor, req, req.hold);
  throw new JourneyError("Not in the registry. Check the key, or hold it as an exception with a reason.", 404);
}
