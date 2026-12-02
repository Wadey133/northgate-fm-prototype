// Nominal segments API. Part of the always-on base (not a switchable module): the ledger is coded with them.
// The acting person comes from the x-acting-user header until sign-in exists.
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { addValue, changeValue, checkCode, segmentActor, segmentsOverview, segmentValues, type AddInput } from "./service.js";
import { addRule, listRules, previewRule, retireRule, type RuleInput } from "./rules.js";

function device(req: FastifyRequest): string {
  const d = req.headers["x-device-id"];
  if (typeof d !== "string" || !/^[a-zA-Z0-9._-]{6,64}$/.test(d)) throw new JourneyError("x-device-id header is required", 400);
  return d;
}
function handle(reply: FastifyReply, err: unknown) {
  if (err instanceof JourneyError) return reply.code(err.status).send({ error: err.message });
  throw err;
}
function slotOf(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 8) throw new JourneyError("Unknown segment", 404);
  return n;
}

export function segmentRoutes(app: FastifyInstance, read: pg.Pool, write: pg.Pool) {
  const actor = (req: FastifyRequest) => segmentActor(write, req.headers["x-acting-user"], device(req));

  app.get("/api/segments", async () => segmentsOverview(read));
  app.get<{ Querystring: { code?: string } }>("/api/segments/check", async (req) => checkCode(read, String(req.query.code ?? "")));

  app.get<{ Params: { slot: string }; Querystring: { q?: string; type?: string } }>("/api/segments/:slot/values", async (req, reply) => {
    try {
      return await segmentValues(read, slotOf(req.params.slot), String(req.query.q ?? ""), String(req.query.type ?? ""));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Params: { slot: string }; Body: AddInput }>("/api/segments/:slot/values", async (req, reply) => {
    try {
      const a = await actor(req);
      return reply.code(201).send(await addValue(write, a, slotOf(req.params.slot), req.body ?? {}));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Params: { slot: string; code: string }; Body: { name?: string; reason?: string } }>("/api/segments/:slot/values/:code/rename", async (req, reply) => {
    try {
      return await changeValue(write, await actor(req), slotOf(req.params.slot), req.params.code, { name: req.body?.name });
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Params: { slot: string; code: string }; Body: { reason?: string } }>("/api/segments/:slot/values/:code/retire", async (req, reply) => {
    try {
      return await changeValue(write, await actor(req), slotOf(req.params.slot), req.params.code, { retire: true, reason: req.body?.reason });
    } catch (err) {
      return handle(reply, err);
    }
  });

  // Left and right rules between neighbouring segments (Prompt 20c).
  app.get("/api/segments/rules", async () => ({ rules: await listRules(read) }));
  app.post<{ Body: RuleInput }>("/api/segments/rules/preview", async (req) => previewRule(read, req.body ?? {}));
  app.post<{ Body: RuleInput }>("/api/segments/rules", async (req, reply) => {
    try {
      return reply.code(201).send(await addRule(write, await actor(req), req.body ?? {}));
    } catch (err) {
      return handle(reply, err);
    }
  });
  app.post<{ Params: { number: string }; Body: { reason?: string } }>("/api/segments/rules/:number/retire", async (req, reply) => {
    try {
      return await retireRule(write, await actor(req), req.params.number, String(req.body?.reason ?? ""));
    } catch (err) {
      return handle(reply, err);
    }
  });
}
