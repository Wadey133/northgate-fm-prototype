// Master data registry API. Part of the always-on base (not a switchable module): every module resolves through it.
// The acting person comes from the x-acting-user header until sign-in exists.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { inTx, KINDS, registryActor, resolve, type Kind, type ResolveRequest } from "./resolver.js";
import { decideException, linkException, refreshSource, registryOverview, searchRegistry } from "./service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function device(req: FastifyRequest): string {
  const d = req.headers["x-device-id"];
  if (typeof d !== "string" || !/^[a-zA-Z0-9._-]{6,64}$/.test(d)) throw new JourneyError("x-device-id header is required", 400);
  return d;
}
function handle(reply: FastifyReply, err: unknown) {
  if (err instanceof JourneyError) return reply.code(err.status).send({ error: err.message });
  throw err;
}
const isKind = (k: unknown): k is Kind => KINDS.includes(k as Kind);

export function registryRoutes(app: FastifyInstance, read: pg.Pool, write: pg.Pool) {
  const actor = (req: FastifyRequest) => registryActor(write, req.headers["x-acting-user"], device(req));

  app.get("/api/registry", async () => registryOverview(read));

  app.get<{ Querystring: { kind?: string; q?: string } }>("/api/registry/search", async (req, reply) => {
    if (!isKind(req.query.kind)) return reply.code(400).send({ error: "Choose what to look up" });
    return searchRegistry(read, req.query.kind, req.query.q ?? "");
  });

  app.post<{ Body: ResolveRequest }>("/api/registry/resolve", async (req, reply) => {
    try {
      const a = await actor(req);
      const out = await inTx(write, (c) => resolve(c, a, req.body ?? ({} as ResolveRequest)));
      return reply.code(out.outcome === "found" ? 200 : 201).send(out);
    } catch (err) {
      return handle(reply, err);
    }
  });

  for (const decision of ["approve", "reject"] as const) {
    app.post<{ Params: { id: string }; Body: { note?: string } }>(`/api/registry/exceptions/:id/${decision}`, async (req, reply) => {
      if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Exception not found" });
      try {
        return await decideException(write, await actor(req), req.params.id, decision, req.body?.note);
      } catch (err) {
        return handle(reply, err);
      }
    });
  }

  app.post<{ Params: { id: string }; Body: { key?: string } }>("/api/registry/exceptions/:id/link", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Exception not found" });
    try {
      return await linkException(write, await actor(req), req.params.id, String(req.body?.key ?? ""));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Params: { code: string } }>("/api/registry/sources/:code/refresh", async (req, reply) => {
    if (!isKind(req.params.code)) return reply.code(404).send({ error: "Unknown source" });
    try {
      return await refreshSource(write, await actor(req), req.params.code);
    } catch (err) {
      return handle(reply, err);
    }
  });
}
