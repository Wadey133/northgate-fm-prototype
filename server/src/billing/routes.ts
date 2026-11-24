import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import type { LiveHub } from "../live.js";
import { adjustLine, approve, approvers, dashboard, invoiceDetail, ManagerError, resolveActor, send, siteRecord, withdraw } from "./manager.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function header(req: FastifyRequest, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === "string" ? v : undefined;
}

function device(req: FastifyRequest): string {
  const d = header(req, "x-device-id") ?? "";
  return /^[a-zA-Z0-9._-]{6,64}$/.test(d) ? d : "web-unknown";
}

function fail(reply: FastifyReply, err: unknown) {
  if (err instanceof ManagerError) return reply.code(err.status).send({ error: err.message });
  throw err;
}

export function managerRoutes(app: FastifyInstance, read: pg.Pool, write: pg.Pool, live?: LiveHub) {
  const actor = (req: FastifyRequest) => resolveActor(read, header(req, "x-acting-user"), device(req));

  app.get("/api/manager/approvers", async () => ({ approvers: await approvers(read) }));

  app.get("/api/manager/dashboard", async (req, reply) => {
    try {
      return await dashboard(read, await actor(req));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>("/api/manager/invoices/:id", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Invoice not found" });
    try {
      return await invoiceDetail(read, req.params.id, await actor(req));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string; lineId: string }; Body: { quantity?: number; unitPrice?: number; reason?: string } }>(
    "/api/manager/invoices/:id/lines/:lineId/adjust", async (req, reply) => {
      if (!UUID.test(req.params.id) || !UUID.test(req.params.lineId)) return reply.code(404).send({ error: "Not found" });
      try {
        return await adjustLine(write, await actor(req), req.params.id, req.params.lineId, req.body ?? {});
      } catch (err) {
        return fail(reply, err);
      }
    });

  app.post<{ Params: { id: string }; Body: { deferLineIds?: string[]; deferReason?: string } }>("/api/manager/invoices/:id/approve", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Invoice not found" });
    try {
      return await approve(write, await actor(req), req.params.id, req.body ?? {});
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>("/api/manager/invoices/:id/send", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Invoice not found" });
    try {
      return await send(write, await actor(req), req.params.id);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: { reason?: string } }>("/api/manager/invoices/:id/withdraw", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Invoice not found" });
    try {
      return await withdraw(write, await actor(req), req.params.id, req.body ?? {});
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>("/api/manager/sites/:id", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Site not found" });
    try {
      return await siteRecord(read, req.params.id, await actor(req));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>("/api/documents/:id", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Not found" });
    const r = await read.query("SELECT reference, mime_type, content, sha256 FROM fm.documents WHERE id = $1", [req.params.id]);
    const d = r.rows[0];
    if (!d) return reply.code(404).send({ error: "Not found" });
    return reply.header("content-type", d.mime_type).header("content-disposition", `inline; filename="${d.reference}.pdf"`)
      .header("x-content-sha256", d.sha256).send(d.content);
  });

  app.get("/api/stream", (req, reply) => {
    if (!live) return reply.code(503).send({ error: "Live updates unavailable" });
    reply.hijack();
    live.attach(reply.raw, (cb) => req.raw.on("close", cb));
  });
}
