// Fraud alerts for the Client Manager and Board screens: list (scoped), assign a reviewer, mark as explained.
// Every action is also written to the append-only alert_actions log.
import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { resolveActor } from "../billing/manager.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DEMO_BOARD_MEMBER = process.env.DEMO_BOARD_MEMBER ?? "Fiona Ashworth";
const DEMO_FLEET_MANAGER = process.env.DEMO_FLEET_MANAGER ?? "Bethany Croft";
/** Reviewers come from the access matrix: anyone holding alert.review (Fraud reviewer, client managers, the fleet manager). */
const IS_REVIEWER = "fm.can(u.id, 'alert.review') IS NOT NULL";

interface Viewer { id: string; name: string; role: string; device: string; customerScope: string | null; fleet: boolean }

class AlertError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
  }
}

function device(req: FastifyRequest): string {
  const d = req.headers["x-device-id"];
  return typeof d === "string" && /^[a-zA-Z0-9._-]{6,64}$/.test(d) ? d : "web-unknown";
}

/**
 * Board screen acts as the demo board member (all customers); the manager screen as the "Acting as" person; the Fleet
 * screen as the fleet manager. Van misuse alerts (fraud_van_*) show on the Fleet screen only, kept apart from the
 * client managers and the Board.
 */
async function viewer(read: pg.Pool, req: FastifyRequest, scope: string): Promise<Viewer> {
  if (scope === "board") {
    const r = await read.query("SELECT id, display_name FROM fm.users WHERE display_name = $1 AND role = 'board'", [DEMO_BOARD_MEMBER]);
    if (!r.rows[0]) throw new AlertError("Board member not found", 500);
    return { id: r.rows[0].id, name: r.rows[0].display_name, role: "board", device: device(req), customerScope: null, fleet: false };
  }
  if (scope === "fleet") {
    const r = await read.query("SELECT id, display_name FROM fm.users WHERE display_name = $1 AND role = 'fleet_manager'", [DEMO_FLEET_MANAGER]);
    if (!r.rows[0]) throw new AlertError("Fleet manager not found", 500);
    return { id: r.rows[0].id, name: r.rows[0].display_name, role: "fleet_manager", device: device(req), customerScope: null, fleet: true };
  }
  const header = req.headers["x-acting-user"];
  const a = await resolveActor(read, typeof header === "string" ? header : undefined, device(req));
  return { id: a.id, name: a.name, role: a.role, device: a.device, customerScope: a.role === "finance" ? null : a.id, fleet: false };
}

const LIST_SQL = `
  SELECT a.id, a.alert_type, a.severity, a.status, a.title, a.summary, a.evidence, a.raised_at, a.resolution, a.resolution_note, a.resolved_at,
         a.assigned_at, ua.display_name AS assigned_to, ur.display_name AS resolved_by, j.reference AS job_reference, i.invoice_number,
         c.organisation_name AS customer, v.registration AS van_registration, a.van_id,
         (SELECT jsonb_agg(jsonb_build_object('action', x.action, 'note', x.note, 'by', u.display_name, 'reviewer', rv.display_name, 'at', x.created_at) ORDER BY x.created_at)
            FROM fm.alert_actions x JOIN fm.users u ON u.id = x.user_id LEFT JOIN fm.users rv ON rv.id = x.reviewer_id WHERE x.alert_id = a.id) AS history
    FROM fm.alerts a
    LEFT JOIN fm.users ua ON ua.id = a.assigned_to LEFT JOIN fm.users ur ON ur.id = a.resolved_by
    LEFT JOIN fm.jobs j ON j.id = a.job_id LEFT JOIN fm.invoices i ON i.id = a.invoice_id LEFT JOIN fm.customers c ON c.id = a.customer_id
    LEFT JOIN fm.vans v ON v.id = a.van_id
   WHERE a.alert_type LIKE 'fraud%' AND (a.alert_type LIKE 'fraud_van_%') = $2
     AND ($1::uuid IS NULL OR c.client_manager_id = $1::uuid)
     AND (a.status IN ('open','acknowledged') OR a.resolved_at > now() - interval '7 days')
   ORDER BY (a.status IN ('open','acknowledged')) DESC, CASE a.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, a.raised_at DESC`;

export function alertRoutes(app: FastifyInstance, read: pg.Pool, write: pg.Pool) {
  const fail = (reply: { code: (n: number) => { send: (b: unknown) => unknown } }, err: unknown) => {
    if (err instanceof AlertError) return reply.code(err.status).send({ error: err.message });
    throw err;
  };

  app.get<{ Querystring: { scope?: string } }>("/api/alerts", async (req, reply) => {
    try {
      const v = await viewer(read, req, req.query.scope ?? "manager");
      const r = await read.query(LIST_SQL, [v.customerScope, v.fleet]);
      return {
        viewer: { name: v.name, role: v.role },
        alerts: r.rows.map((a) => ({
          id: a.id, type: a.alert_type, severity: a.severity, status: a.status, title: a.title, summary: a.summary, evidence: a.evidence,
          raisedAt: a.raised_at, assignedTo: a.assigned_to, assignedAt: a.assigned_at, resolution: a.resolution, resolutionNote: a.resolution_note,
          resolvedAt: a.resolved_at, resolvedBy: a.resolved_by, jobReference: a.job_reference, invoiceNumber: a.invoice_number, customer: a.customer, vanId: a.van_id, vanRegistration: a.van_registration,
          history: a.history ?? [],
        })),
      };
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get("/api/alerts/reviewers", async () => {
    const r = await read.query(`SELECT u.id, u.display_name, u.role FROM fm.users u WHERE ${IS_REVIEWER} AND u.is_active ORDER BY CASE u.role WHEN 'fraud_reviewer' THEN 0 WHEN 'fleet_manager' THEN 1 ELSE 2 END, u.display_name`);
    return { reviewers: r.rows.map((u) => ({ id: u.id, name: u.display_name, role: u.role })) };
  });

  const act = async (req: FastifyRequest<{ Params: { id: string }; Body: { scope?: string; reviewerId?: string; note?: string } }>, kind: "assigned" | "explained") => {
    if (!UUID.test(req.params.id)) throw new AlertError("Alert not found", 404);
    const body = req.body ?? {};
    const v = await viewer(read, req, body.scope ?? "manager");
    const c = await write.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.user_id', $1, true), set_config('app.device_id', $2, true)", [v.id, v.device]);
      const a = (await c.query(
        `SELECT a.id, a.status, cu.client_manager_id FROM fm.alerts a LEFT JOIN fm.customers cu ON cu.id = a.customer_id
          WHERE a.id = $1 AND a.alert_type LIKE 'fraud%' AND (a.alert_type LIKE 'fraud_van_%') = $2 FOR UPDATE OF a`, [req.params.id, v.fleet])).rows[0];
      if (!a) throw new AlertError("Alert not found", 404);
      if (v.customerScope && a.client_manager_id !== v.customerScope) throw new AlertError("This alert is for another client manager's customer", 403);
      if (a.status === "resolved" || a.status === "dismissed") throw new AlertError("This alert is already closed");
      if (kind === "assigned") {
        const reviewer = typeof body.reviewerId === "string" && UUID.test(body.reviewerId)
          ? (await c.query(`SELECT u.id, u.display_name FROM fm.users u WHERE u.id = $1 AND ${IS_REVIEWER}`, [body.reviewerId])).rows[0]
          : null;
        if (!reviewer) throw new AlertError("Choose a reviewer", 422);
        await c.query("UPDATE fm.alerts SET status = 'acknowledged', assigned_to = $2, assigned_at = now() WHERE id = $1", [a.id, reviewer.id]);
        await c.query("INSERT INTO fm.alert_actions (alert_id, action, reviewer_id, note, user_id, device_id) VALUES ($1, 'assigned', $2, $3, $4, $5)",
          [a.id, reviewer.id, body.note?.trim() || null, v.id, v.device]);
      } else {
        const note = typeof body.note === "string" ? body.note.trim() : "";
        if (note.length < 10) throw new AlertError("Write an explanation of at least 10 characters", 422);
        await c.query(
          `UPDATE fm.alerts SET status = 'resolved', resolution = 'explained', resolution_note = $2, resolved_at = now(), resolved_by = $3 WHERE id = $1`,
          [a.id, note.slice(0, 2000), v.id]);
        await c.query("INSERT INTO fm.alert_actions (alert_id, action, note, user_id, device_id) VALUES ($1, 'explained', $2, $3, $4)", [a.id, note.slice(0, 2000), v.id, v.device]);
      }
      await c.query("COMMIT");
      return { ok: true };
    } catch (err) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  };

  app.post<{ Params: { id: string }; Body: { scope?: string; reviewerId?: string; note?: string } }>("/api/alerts/:id/assign", async (req, reply) => {
    try {
      return await act(req, "assigned");
    } catch (err) {
      return fail(reply, err);
    }
  });
  app.post<{ Params: { id: string }; Body: { scope?: string; note?: string } }>("/api/alerts/:id/explain", async (req, reply) => {
    try {
      return await act(req, "explained");
    } catch (err) {
      return fail(reply, err);
    }
  });
}
