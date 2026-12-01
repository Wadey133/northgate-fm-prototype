import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { financeRecord } from "./finance.js";
import { approveImport, excludeRows, importActor, importDetail, importFile, importPeople, listImports, loadBatch, lookupBatch, rejectImport, sampleFile, stageImport } from "./service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Body = Record<string, unknown>;

function deviceIdOf(req: FastifyRequest): string {
  const raw = req.headers["x-device-id"];
  const id = typeof raw === "string" ? raw : "";
  if (!/^[a-zA-Z0-9._-]{6,64}$/.test(id)) throw new JourneyError("x-device-id header is required", 400);
  return id;
}
function handle(reply: FastifyReply, err: unknown) {
  if (err instanceof JourneyError) return reply.code(err.status).send({ error: err.message });
  throw err;
}

export function dataIoRoutes(app: FastifyInstance, read: pg.Pool, write: pg.Pool) {
  app.get<{ Querystring: { q?: string } }>("/api/imports", async (req) => ({ ...(await listImports(read, String(req.query.q ?? ""))), people: await importPeople(read) }));

  // The documents a finance batch made (read-only).
  for (const [url, kind, re] of [["purchase-invoices", "purchase_invoices", /^NGP-\d{6}$/], ["journals", "journals", /^JNL-\d{6}$/]] as const) {
    app.get<{ Params: { number: string } }>(`/api/records/${url}/:number`, async (req, reply) => {
      if (!re.test(req.params.number)) return reply.code(404).send({ error: "Not found" });
      try {
        return await financeRecord(read, kind, req.params.number);
      } catch (err) {
        return handle(reply, err);
      }
    });
  }

  // Load: look a batch up by its batch number or load reference, then confirm. (Before /:id, so the word is not an id.)
  app.get<{ Querystring: { term?: string } }>("/api/imports/lookup", async (req, reply) => {
    try {
      return await lookupBatch(read, String(req.query.term ?? ""));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Body: Body }>("/api/imports/load", async (req, reply) => {
    try {
      return await loadBatch(write, await importActor(write, req.body?.actingUserId, deviceIdOf(req)), String(req.body?.term ?? ""));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Body }>("/api/imports/:id/exclude", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Import not found" });
    const rows = req.body?.rows;
    const list = Array.isArray(rows) && rows.length && rows.every((n) => Number.isInteger(n)) ? (rows as number[]) : rows === "all" ? "all" : null;
    if (!list) return reply.code(422).send({ error: "Choose the rows to exclude" });
    try {
      return await excludeRows(write, await importActor(write, req.body?.actingUserId, deviceIdOf(req)), req.params.id, list, String(req.body?.reason ?? ""));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Body: Body }>("/api/imports", async (req, reply) => {
    try {
      const actor = await importActor(write, req.body?.actingUserId, deviceIdOf(req));
      const r = await stageImport(write, actor, { type: String(req.body?.type ?? ""), fileName: String(req.body?.fileName ?? ""), content: String(req.body?.content ?? ""), loadReference: String(req.body?.loadReference ?? "") });
      return reply.code(201).send(r);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get<{ Params: { type: string } }>("/api/imports/samples/:type", async (req, reply) => {
    try {
      const s = await sampleFile(read, req.params.type);
      return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${s.fileName}"`).send(s.csv);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { filter?: string; offset?: string } }>("/api/imports/:id", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Import not found" });
    try {
      return await importDetail(read, req.params.id, String(req.query.filter ?? ""), Number(req.query.offset ?? 0) || 0);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>("/api/imports/:id/file", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Not found" });
    const f = await importFile(read, req.params.id);
    if (!f) return reply.code(404).send({ error: "Not found" });
    return reply.header("content-type", "text/csv; charset=utf-8").header("x-content-sha256", f.sha256).header("content-disposition", `attachment; filename="${f.file_name.replace(/"/g, "")}"`).send(f.content);
  });

  app.post<{ Params: { id: string }; Body: Body }>("/api/imports/:id/approve", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Import not found" });
    try {
      return await approveImport(write, await importActor(write, req.body?.actingUserId, deviceIdOf(req)), req.params.id);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Body }>("/api/imports/:id/reject", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Import not found" });
    try {
      return await rejectImport(write, await importActor(write, req.body?.actingUserId, deviceIdOf(req)), req.params.id, String(req.body?.note ?? ""));
    } catch (err) {
      return handle(reply, err);
    }
  });
}
