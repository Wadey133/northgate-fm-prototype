// People and access API. Part of the always-on base (not a switchable module): access control can't be switched off.
// The acting Superuser comes from the x-acting-user header until sign-in exists.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { accessOverview, decideChange, requestChange, superuserActor } from "./service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function device(req: FastifyRequest): string {
  const d = req.headers["x-device-id"];
  if (typeof d !== "string" || !/^[a-zA-Z0-9._-]{6,64}$/.test(d)) throw new JourneyError("x-device-id header is required", 400);
  return d;
}
const acting = (req: FastifyRequest) => (typeof req.headers["x-acting-user"] === "string" ? req.headers["x-acting-user"] : undefined);
function handle(reply: FastifyReply, err: unknown) {
  if (err instanceof JourneyError) return reply.code(err.status).send({ error: err.message });
  throw err;
}

type Body = Record<string, unknown>;

export function accessRoutes(app: FastifyInstance, read: pg.Pool, write: pg.Pool) {
  app.get("/api/access", async () => accessOverview(read));

  app.post<{ Body: Body }>("/api/access/requests", async (req, reply) => {
    try {
      const actor = await superuserActor(write, acting(req), device(req));
      const b = req.body ?? {};
      return reply.code(201).send(await requestChange(write, actor, {
        kind: String(b.kind ?? ""), userId: String(b.userId ?? ""), role: (b.role as string | null) ?? null, entityCode: (b.entityCode as string | null) ?? null,
        endsOn: (b.endsOn as string | null) ?? null, personRoleId: (b.personRoleId as string | null) ?? null, reason: String(b.reason ?? ""),
      }));
    } catch (err) {
      return handle(reply, err);
    }
  });

  for (const decision of ["approve", "reject"] as const) {
    app.post<{ Params: { id: string }; Body: Body }>(`/api/access/requests/:id/${decision}`, async (req, reply) => {
      if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Request not found" });
      try {
        const actor = await superuserActor(write, acting(req), device(req));
        return await decideChange(write, actor, req.params.id, decision, String(req.body?.note ?? ""));
      } catch (err) {
        return handle(reply, err);
      }
    });
  }
}
