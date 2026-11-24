import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type pg from "pg";
import { JOURNEY_EVENT_TYPES, type JourneyEventType } from "./journey.js";
import { attachment, demoEngineer, JourneyError, jobDetail, recordEvent, today, type EventInput } from "./service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Until sign-in exists, the engineer role is the demo engineer (Sam Patel). */
const DEMO_ENGINEER = process.env.DEMO_ENGINEER ?? "Sam Patel";

function deviceIdOf(req: FastifyRequest): string {
  const raw = req.headers["x-device-id"];
  const id = typeof raw === "string" ? raw : "";
  if (!/^[a-zA-Z0-9._-]{6,64}$/.test(id)) throw new JourneyError("x-device-id header is required", 400);
  return id;
}

function handle(reply: FastifyReply, err: unknown) {
  if (err instanceof JourneyError) return reply.code(err.status).send({ error: err.message, ...err.details });
  throw err;
}

export function engineerRoutes(app: FastifyInstance, read: pg.Pool, write: pg.Pool) {
  app.get("/api/engineer/today", async (_req, reply) => {
    try {
      return await today(read, await demoEngineer(read, DEMO_ENGINEER));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>("/api/engineer/jobs/:id", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Job not found" });
    try {
      return await jobDetail(read, await demoEngineer(read, DEMO_ENGINEER), req.params.id);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Partial<EventInput> }>("/api/engineer/jobs/:id/events", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Job not found" });
    try {
      const body = req.body ?? {};
      if (!JOURNEY_EVENT_TYPES.includes(body.type as JourneyEventType)) throw new JourneyError("Unknown event type", 400);
      const loc = body.location;
      const input: EventInput = {
        type: body.type as JourneyEventType,
        idempotencyKey: String(body.idempotencyKey ?? ""),
        location: loc && typeof loc === "object"
          ? { lat: Number(loc.lat), lng: Number(loc.lng), accuracy: loc.accuracy === undefined ? undefined : Number(loc.accuracy), method: loc.method === "gps" ? "gps" : "simulated" }
          : null,
        deviceTime: typeof body.deviceTime === "string" ? body.deviceTime.slice(0, 40) : undefined,
        data: body.data && typeof body.data === "object" ? body.data : {},
      };
      const actor = await demoEngineer(write, DEMO_ENGINEER);
      const result = await recordEvent(write, actor, req.params.id, deviceIdOf(req), input);
      return reply.code(result.replayed ? 200 : 201).send(result);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>("/api/attachments/:id", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Not found" });
    const a = await attachment(read, req.params.id);
    if (!a) return reply.code(404).send({ error: "Not found" });
    return reply.header("content-type", a.mime_type).header("x-content-sha256", a.sha256).header("cache-control", "private, max-age=31536000, immutable").send(a.content);
  });
}
