// People and access (part 1 of the finance, data, users and master data work): the roles and capabilities matrix,
// who holds what, and access changes made by one Superuser and approved by another. Every request, decision, grant
// and removal is written to the append-only, hash-chained access log in the same transaction. The database checks
// the Superuser rules too (role_request_rules, the six-holder limit, nobody acting on their own access).
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";

export interface AccessActor { id: string; name: string; device: string }

/** The person acting on the access screen must hold the Superuser capability. */
export async function superuserActor(db: pg.Pool | pg.PoolClient, userId: unknown, device: string): Promise<AccessActor> {
  if (typeof userId !== "string" || !/^[0-9a-f-]{36}$/.test(userId)) throw new JourneyError("Choose which Superuser is acting", 400);
  const r = (await db.query("SELECT id, display_name, fm.is_superuser(id) AS su FROM fm.users WHERE id = $1", [userId])).rows[0];
  if (!r?.su) throw new JourneyError("Only a Superuser can change access", 403);
  return { id: r.id as string, name: r.display_name as string, device };
}

async function logEvent(c: pg.PoolClient, a: { type: string; request: string | null; subject: string; role: string | null; actor: AccessActor; payload?: Record<string, unknown> }) {
  await c.query(
    `INSERT INTO fm.access_events (event_type, request_id, subject_user_id, role_code, occurred_at, user_id, device_id, idempotency_key, payload)
     VALUES ($1, $2, $3, $4, now(), $5, $6, $7, $8)`,
    [a.type, a.request, a.subject, a.role, a.actor.id, a.actor.device, `${a.actor.device}:${randomUUID()}`, JSON.stringify(a.payload ?? {})]);
}

/** Everything the screen shows: the matrix, people and their roles, Superusers, requests and the latest log. */
export async function accessOverview(db: pg.Pool) {
  const [roles, caps, matrix, people, supers, requests, log] = await Promise.all([
    db.query("SELECT code, name, who, hard_limit FROM fm.roles ORDER BY sort"),
    db.query("SELECT code, area, label FROM fm.capabilities ORDER BY sort"),
    db.query("SELECT role_code, capability_code, level, scope, second_person FROM fm.role_capabilities_current WHERE level <> '-'"),
    db.query(
      `SELECT u.id, u.display_name, u.role AS main_role, e.code AS entity_code, fm.is_superuser(u.id) AS superuser,
              coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'role', p.role_code, 'from', p.starts_at, 'to', p.ends_at, 'entity', pe.code) ORDER BY p.starts_at)
                          FROM fm.person_roles p LEFT JOIN fm.legal_entities pe ON pe.id = p.entity_id
                         WHERE p.user_id = u.id AND (p.ends_at IS NULL OR p.ends_at >= now() - interval '60 days')), '[]') AS roles
         FROM fm.users u LEFT JOIN fm.legal_entities e ON e.id = u.entity_id
        WHERE u.role <> 'engineer' AND u.is_active ORDER BY u.display_name`),
    db.query("SELECT s.user_id, u.display_name, s.since FROM fm.superusers s JOIN fm.users u ON u.id = s.user_id WHERE s.until IS NULL ORDER BY s.since, u.display_name"),
    db.query(
      `SELECT r.*, su.display_name AS subject, rb.display_name AS requested_by_name, db.display_name AS decided_by_name, ro.name AS role_name, e.code AS entity_code
         FROM fm.role_requests r JOIN fm.users su ON su.id = r.user_id JOIN fm.users rb ON rb.id = r.requested_by
         LEFT JOIN fm.users db ON db.id = r.decided_by LEFT JOIN fm.roles ro ON ro.code = r.role_code LEFT JOIN fm.legal_entities e ON e.id = r.entity_id
        ORDER BY (r.status = 'pending') DESC, r.requested_at DESC LIMIT 30`),
    db.query(
      `SELECT a.seq, a.event_type, a.occurred_at, a.role_code, a.device_id, a.hash, a.payload, s.display_name AS subject, u.display_name AS who, r.reference
         FROM fm.access_events a JOIN fm.users s ON s.id = a.subject_user_id JOIN fm.users u ON u.id = a.user_id LEFT JOIN fm.role_requests r ON r.id = a.request_id
        WHERE a.event_type <> 'granted' OR a.request_id IS NOT NULL ORDER BY a.seq DESC LIMIT 30`),
  ]);
  const engineers = (await db.query("SELECT count(*)::int n FROM fm.users WHERE role = 'engineer' AND is_active")).rows[0].n as number;
  return {
    roles: roles.rows.map((r) => ({ code: r.code as string, name: r.name as string, who: r.who as string, limit: r.hard_limit as string })),
    capabilities: caps.rows.map((c) => ({ code: c.code as string, area: c.area as string, label: c.label as string })),
    matrix: matrix.rows.map((m) => ({ role: m.role_code as string, capability: m.capability_code as string, level: m.level as string, scope: m.scope as string, secondPerson: m.second_person as boolean })),
    people: people.rows.map((p) => ({
      id: p.id as string, name: p.display_name as string, mainRole: p.main_role as string, entityCode: (p.entity_code as string | null) ?? null, superuser: p.superuser as boolean,
      roles: p.roles as { id: string; role: string; from: string; to: string | null; entity: string | null }[],
    })),
    engineers,
    superusers: supers.rows.map((s) => ({ id: s.user_id as string, name: s.display_name as string, since: (s.since as Date).toISOString() })),
    maxSuperusers: 6,
    requests: requests.rows.map((r) => ({
      id: r.id as string, reference: r.reference as string, kind: r.kind as string, subject: r.subject as string, subjectId: r.user_id as string, role: (r.role_code as string | null) ?? null,
      roleName: (r.role_name as string | null) ?? null, entityCode: (r.entity_code as string | null) ?? null, endsOn: r.ends_on ? String(r.ends_on instanceof Date ? r.ends_on.toISOString().slice(0, 10) : r.ends_on) : null,
      reason: r.reason as string, requestedBy: r.requested_by_name as string, requestedById: r.requested_by as string, requestedAt: (r.requested_at as Date).toISOString(),
      status: r.status as string, decidedBy: (r.decided_by_name as string | null) ?? null, decidedAt: r.decided_at ? (r.decided_at as Date).toISOString() : null, note: (r.decision_note as string | null) ?? null,
    })),
    log: log.rows.map((e) => ({ seq: Number(e.seq), type: e.event_type as string, at: (e.occurred_at as Date).toISOString(), role: (e.role_code as string | null) ?? null, subject: e.subject as string, who: e.who as string, device: e.device_id as string, reference: (e.reference as string | null) ?? null, hash: e.hash as string })),
  };
}

export interface RequestInput { kind: string; userId: string; role?: string | null; entityCode?: string | null; endsOn?: string | null; personRoleId?: string | null; reason: string }

/** A Superuser asks for an access change. It waits for a second Superuser. */
export async function requestChange(db: pg.Pool, actor: AccessActor, input: RequestInput) {
  const kind = String(input.kind);
  if (!["grant", "remove", "superuser_add", "superuser_remove"].includes(kind)) throw new JourneyError("Choose what to change", 400);
  const reason = String(input.reason ?? "").trim();
  if (reason.length < 5) throw new JourneyError("Give a reason (a few words)", 422);
  if (input.userId === actor.id) throw new JourneyError("Nobody can change their own access: another Superuser must ask", 409);
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const subject = (await c.query("SELECT id, display_name, fm.is_superuser(id) AS su FROM fm.users WHERE id = $1", [input.userId])).rows[0];
    if (!subject) throw new JourneyError("Person not found", 404);
    let role: string | null = null, entityId: string | null = null, endsOn: string | null = null, personRoleId: string | null = null;
    if (kind === "grant") {
      role = String(input.role ?? "");
      if (!(await c.query("SELECT 1 FROM fm.roles WHERE code = $1", [role])).rowCount) throw new JourneyError("Choose a role", 422);
      if (role === "system") throw new JourneyError("The System role is never given to a person", 422);
      if (input.entityCode) entityId = (await c.query("SELECT id FROM fm.legal_entities WHERE code = $1", [input.entityCode])).rows[0]?.id ?? null;
      endsOn = input.endsOn ? String(input.endsOn) : null;
      if (endsOn && !/^\d{4}-\d{2}-\d{2}$/.test(endsOn)) throw new JourneyError("End date must be a date", 422);
      if (role === "external_auditor" && !endsOn) throw new JourneyError("An External auditor's access must have an end date", 422);
      if ((await c.query("SELECT 1 FROM fm.person_roles WHERE user_id = $1 AND role_code = $2 AND ends_at IS NULL", [subject.id, role])).rowCount) throw new JourneyError(`${subject.display_name} already holds this role`, 409);
    }
    if (kind === "remove") {
      const pr = (await c.query("SELECT id, role_code FROM fm.person_roles WHERE id = $1 AND user_id = $2 AND (ends_at IS NULL OR ends_at > now())", [input.personRoleId, subject.id])).rows[0];
      if (!pr) throw new JourneyError("That role is not held", 404);
      role = pr.role_code;
      personRoleId = pr.id;
    }
    if (kind === "superuser_add" && subject.su) throw new JourneyError(`${subject.display_name} is already a Superuser`, 409);
    if (kind === "superuser_remove" && !subject.su) throw new JourneyError(`${subject.display_name} is not a Superuser`, 409);
    if ((await c.query("SELECT 1 FROM fm.role_requests WHERE user_id = $1 AND status = 'pending' AND kind = $2 AND role_code IS NOT DISTINCT FROM $3", [subject.id, kind, role])).rowCount) {
      throw new JourneyError("The same change is already waiting for approval", 409);
    }
    await c.query("SELECT pg_advisory_xact_lock(hashtext('fm.access_reference'))");
    const n = (await c.query("SELECT coalesce(max(substr(reference, 5)::int), 0) + 1 AS n FROM fm.role_requests")).rows[0].n as number;
    const reference = `ACC-${String(n).padStart(6, "0")}`;
    const id = randomUUID();
    await c.query(
      `INSERT INTO fm.role_requests (id, reference, kind, user_id, role_code, entity_id, person_role_id, ends_on, reason, requested_by, requested_device)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, reference, kind, subject.id, role, entityId, personRoleId, endsOn, reason.slice(0, 500), actor.id, actor.device]);
    await logEvent(c, { type: "requested", request: id, subject: subject.id, role, actor, payload: { kind, reason: reason.slice(0, 500), ...(endsOn ? { ends_on: endsOn } : {}) } });
    await c.query("COMMIT");
    return { id, reference };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** A second Superuser approves (the change is applied at once) or rejects with a reason. */
export async function decideChange(db: pg.Pool, actor: AccessActor, requestId: string, decision: "approve" | "reject", note?: string) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const r = (await c.query("SELECT * FROM fm.role_requests WHERE id = $1 FOR UPDATE", [requestId])).rows[0];
    if (!r) throw new JourneyError("Request not found", 404);
    if (r.status !== "pending") throw new JourneyError(`${r.reference} has already been ${r.status}`, 409);
    if (r.requested_by === actor.id) throw new JourneyError("You asked for this change, so another Superuser must decide it", 409);
    if (r.user_id === actor.id) throw new JourneyError("Nobody decides a change to their own access", 409);
    if (decision === "reject") {
      const text = String(note ?? "").trim();
      if (text.length < 5) throw new JourneyError("Say why the change is rejected", 422);
      await c.query("UPDATE fm.role_requests SET status = 'rejected', decided_by = $2, decided_at = now(), decided_device = $3, decision_note = $4 WHERE id = $1", [requestId, actor.id, actor.device, text.slice(0, 500)]);
      await logEvent(c, { type: "rejected", request: requestId, subject: r.user_id, role: r.role_code, actor, payload: { reason: text.slice(0, 500) } });
      await c.query("COMMIT");
      return { reference: r.reference as string, status: "rejected" };
    }
    await c.query("UPDATE fm.role_requests SET status = 'approved', decided_by = $2, decided_at = now(), decided_device = $3 WHERE id = $1", [requestId, actor.id, actor.device]);
    await logEvent(c, { type: "approved", request: requestId, subject: r.user_id, role: r.role_code, actor });
    if (r.kind === "grant") {
      await c.query(
        `INSERT INTO fm.person_roles (user_id, role_code, entity_id, starts_at, ends_at, request_id, granted_by, approved_by)
         VALUES ($1, $2, $3, now(), ($4::date + 1)::timestamp AT TIME ZONE 'Europe/London', $5, $6, $7)`, [r.user_id, r.role_code, r.entity_id, r.ends_on, requestId, r.requested_by, actor.id]);
      await logEvent(c, { type: "granted", request: requestId, subject: r.user_id, role: r.role_code, actor, payload: r.ends_on ? { ends_on: r.ends_on } : {} });
    } else if (r.kind === "remove") {
      await c.query("UPDATE fm.person_roles SET ends_at = greatest(starts_at, now()) WHERE id = $1", [r.person_role_id]);
      await logEvent(c, { type: "removed", request: requestId, subject: r.user_id, role: r.role_code, actor });
    } else if (r.kind === "superuser_add") {
      await c.query("INSERT INTO fm.superusers (user_id, since, request_id, granted_by, approved_by) VALUES ($1, now(), $2, $3, $4)", [r.user_id, requestId, r.requested_by, actor.id]);
      await logEvent(c, { type: "superuser_added", request: requestId, subject: r.user_id, role: null, actor });
    } else {
      const left = (await c.query("SELECT count(*)::int n FROM fm.superusers WHERE until IS NULL AND user_id <> $1", [r.user_id])).rows[0].n as number;
      if (left < 2) throw new JourneyError("At least two Superusers are needed, so one can approve the other", 409);
      await c.query("UPDATE fm.superusers SET until = now() WHERE user_id = $1 AND until IS NULL", [r.user_id]);
      await logEvent(c, { type: "superuser_removed", request: requestId, subject: r.user_id, role: null, actor });
    }
    await c.query("COMMIT"); // the six-Superuser limit is checked here (deferred)
    return { reference: r.reference as string, status: "approved" };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    if ((err as { code?: string }).code === "23514" && /six/.test((err as Error).message)) throw new JourneyError("At most six people may hold the Superuser capability", 409);
    throw err;
  } finally {
    c.release();
  }
}
