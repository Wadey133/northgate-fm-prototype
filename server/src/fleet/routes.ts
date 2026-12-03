import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { vanParts } from "./parts.js";
import type pg from "pg";
import { demoEngineer, JourneyError } from "../engineer/service.js";
import { bookWorkOrder, completeWorkOrder } from "./servicing.js";
import { addCoachingNote, coachingList, handoverStatus, inspectionStatus, myDriving, submitHandover, vanInspections, vanPhotoContent } from "./inspections.js";
import { analysePhotos, photoCheckStatus, recentNewDamage, samplePhotos, savePhotoCheck, vanDamage, type Added, type DamageAnalyser, type Decision } from "./damage.js";
import { clipMedia, submitVanCheck, vanCheckForm, vanCheckStatus, vanMisuse } from "./misuse.js";
import { clearDefect, fleetHome, fleetManager, myRecord, myVan, pairVan, reportDefect, searchVans, vanDetail, vanPhoto, type Fix } from "./service.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Until sign-in exists: the engineer is the demo engineer, and the fleet manager is Bethany Croft. */
const DEMO_ENGINEER = process.env.DEMO_ENGINEER ?? "Sam Patel";
const DEMO_FLEET_MANAGER = process.env.DEMO_FLEET_MANAGER ?? "Bethany Croft";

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

function fixOf(raw: unknown): Fix | null {
  if (!raw || typeof raw !== "object") return null;
  const l = raw as Record<string, unknown>;
  return { lat: Number(l.lat), lng: Number(l.lng), accuracy: l.accuracy === undefined ? undefined : Number(l.accuracy), method: l.method === "gps" ? "gps" : "simulated" };
}

type Body = Record<string, unknown>;

/** damage: Claude's vision when ANTHROPIC_API_KEY is set (server/src/index.ts), a stand-in in tests, or null: photo checks then work by hand. */
export function fleetRoutes(app: FastifyInstance, read: pg.Pool, write: pg.Pool, damage: DamageAnalyser | null = null) {
  // ------------------------------------------------------------ fleet manager (laptop)
  app.get("/api/fleet/home", async (_req, reply) => {
    try {
      return await fleetHome(read, await fleetManager(read, DEMO_FLEET_MANAGER));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get<{ Querystring: { q?: string } }>("/api/fleet/vans", async (req) => searchVans(read, String(req.query.q ?? "")));

  app.get<{ Params: { id: string } }>("/api/fleet/vans/:id", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Van not found" });
    try {
      return await vanDetail(read, req.params.id);
    } catch (err) {
      return handle(reply, err);
    }
  });

  // The van view: what each part shows (Prompt 22).
  app.get<{ Params: { id: string } }>("/api/fleet/vans/:id/parts", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Van not found" });
    try {
      return await vanParts(read, req.params.id, "fleet");
    } catch (err) {
      return handle(reply, err);
    }
  });

  // F3a: private miles, fuel purchases, tools, van checks and camera clips for one van.
  app.get<{ Params: { id: string } }>("/api/fleet/vans/:id/misuse", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Van not found" });
    return vanMisuse(read, req.params.id);
  });

  // F3b: inspections and handovers for one van, their photos, and driving style for coaching.
  app.get<{ Params: { id: string } }>("/api/fleet/vans/:id/inspections", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Van not found" });
    return vanInspections(read, req.params.id);
  });

  // F3c (Prompt 21a): the van's damage register and its photo checks, and new damage across the fleet.
  app.get<{ Params: { id: string } }>("/api/fleet/vans/:id/damage", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Van not found" });
    return vanDamage(read, req.params.id);
  });

  app.get("/api/fleet/damage/recent", async () => ({ findings: await recentNewDamage(read) }));

  app.get<{ Params: { id: string } }>("/api/fleet/van-photos/:id", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Not found" });
    const p = await vanPhotoContent(read, req.params.id);
    if (!p) return reply.code(404).send({ error: "Not found" });
    return reply.header("content-type", p.mime_type).header("x-content-sha256", p.sha256).header("cache-control", "private, max-age=31536000, immutable").send(p.content);
  });

  app.get("/api/fleet/coaching", async () => ({ engineers: await coachingList(read) }));

  app.post<{ Body: Body }>("/api/fleet/coaching", async (req, reply) => {
    try {
      const me = await fleetManager(write, DEMO_FLEET_MANAGER);
      const id = String(req.body?.engineerId ?? "");
      if (!UUID.test(id)) return reply.code(404).send({ error: "Engineer not found" });
      return reply.code(201).send(await addCoachingNote(write, me, deviceIdOf(req), id, String(req.body?.note ?? "")));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>("/api/fleet/clips/:id", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Not found" });
    const m = await clipMedia(read, req.params.id);
    if (!m) return reply.code(404).send({ error: "This footage is no longer kept (past its keep-until date); its record and fingerprint remain" });
    return reply.header("content-type", m.mime_type).header("x-content-sha256", m.sha256).header("cache-control", "private, max-age=3600").send(m.content);
  });

  app.post<{ Params: { id: string; eventId: string }; Body: Body }>("/api/fleet/vans/:id/defects/:eventId/clear", async (req, reply) => {
    if (!UUID.test(req.params.id) || !UUID.test(req.params.eventId)) return reply.code(404).send({ error: "Defect not found" });
    try {
      const me = await fleetManager(write, DEMO_FLEET_MANAGER);
      const r = await clearDefect(write, me, deviceIdOf(req), req.params.id, req.params.eventId, { idempotencyKey: String(req.body?.idempotencyKey ?? ""), note: String(req.body?.note ?? "") });
      return reply.code(r.replayed ? 200 : 201).send(r);
    } catch (err) {
      return handle(reply, err);
    }
  });

  // F2: the fleet manager books a proposed work order (the suggested option unless another is chosen), and records it done.
  app.post<{ Params: { id: string }; Body: Body }>("/api/fleet/work-orders/:id/book", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Work order not found" });
    try {
      const me = await fleetManager(write, DEMO_FLEET_MANAGER);
      const option = typeof req.body?.option === "string" ? req.body.option : undefined;
      return await bookWorkOrder(write, { id: me.id, device: deviceIdOf(req) }, req.params.id, option);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Body }>("/api/fleet/work-orders/:id/complete", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Work order not found" });
    try {
      const me = await fleetManager(write, DEMO_FLEET_MANAGER);
      const cost = req.body?.cost === undefined || req.body?.cost === "" ? undefined : Number(req.body.cost);
      return await completeWorkOrder(write, { id: me.id, device: deviceIdOf(req) }, req.params.id, cost);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>("/api/fleet/photos/:id", async (req, reply) => {
    if (!UUID.test(req.params.id)) return reply.code(404).send({ error: "Not found" });
    const p = await vanPhoto(read, req.params.id);
    if (!p) return reply.code(404).send({ error: "Not found" });
    return reply.header("content-type", p.mime_type).header("x-content-sha256", p.sha256).header("cache-control", "private, max-age=31536000, immutable").send(p.content);
  });

  // ------------------------------------------------------------ engineer (phone)
  app.get("/api/fleet/my-van", async (_req, reply) => {
    try {
      return await myVan(read, await demoEngineer(read, DEMO_ENGINEER));
    } catch (err) {
      return handle(reply, err);
    }
  });

  // The engineer's own van only, with only what My van already shows.
  app.get("/api/fleet/my-van/parts", async (_req, reply) => {
    try {
      return await vanParts(read, (await demoEngineer(read, DEMO_ENGINEER)).vanId, "engineer");
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get("/api/fleet/my-van/record", async (_req, reply) => {
    try {
      return await myRecord(read, await demoEngineer(read, DEMO_ENGINEER));
    } catch (err) {
      return handle(reply, err);
    }
  });

  // F3a: the weekly van check (parts and tagged tools), due weekly or after an out-of-hours door or alarm.
  app.get("/api/fleet/my-van/check-status", async (_req, reply) => {
    try {
      return await vanCheckStatus(read, await demoEngineer(read, DEMO_ENGINEER));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get("/api/fleet/my-van/check", async (_req, reply) => {
    try {
      return await vanCheckForm(read, await demoEngineer(read, DEMO_ENGINEER));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Body: Body }>("/api/fleet/my-van/check", async (req, reply) => {
    try {
      const actor = await demoEngineer(write, DEMO_ENGINEER);
      const b = req.body ?? {};
      const r = await submitVanCheck(write, actor, deviceIdOf(req), {
        idempotencyKey: String(b.idempotencyKey ?? ""), location: fixOf(b.location),
        parts: Array.isArray(b.parts) ? (b.parts as { partId: string; counted: number }[]) : [],
        tools: Array.isArray(b.tools) ? (b.tools as { toolId: string; present: boolean }[]) : [],
      });
      return reply.code(r.replayed ? 200 : 201).send(r);
    } catch (err) {
      return handle(reply, err);
    }
  });

  // F3b: the monthly inspection, handover photos and the engineer's own driving scores.
  app.get("/api/fleet/my-van/inspection-status", async (_req, reply) => {
    try {
      return await inspectionStatus(read, await demoEngineer(read, DEMO_ENGINEER));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get("/api/fleet/my-van/handover", async (_req, reply) => {
    try {
      return { ...(await handoverStatus(read, await demoEngineer(read, DEMO_ENGINEER))), aiAvailable: !!damage };
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Body: Body }>("/api/fleet/my-van/handover", async (req, reply) => {
    try {
      const actor = await demoEngineer(write, DEMO_ENGINEER);
      const b = req.body ?? {};
      const r = await submitHandover(write, actor, deviceIdOf(req), {
        idempotencyKey: String(b.idempotencyKey ?? ""), photos: (b.photos ?? {}) as Record<string, unknown>,
        damage: Array.isArray(b.damage) ? (b.damage as { panel: string; note?: string }[]) : [],
        analysisId: typeof b.analysisId === "string" ? b.analysisId : null,
        decisions: Array.isArray(b.decisions) ? (b.decisions as Decision[]) : [], added: Array.isArray(b.added) ? (b.added as Added[]) : [],
      });
      return reply.code(r.replayed ? 200 : 201).send(r);
    } catch (err) {
      return handle(reply, err);
    }
  });

  // F3c (Prompt 21a): the photo check. The AI only suggests; nothing is saved until the engineer decides.
  app.get("/api/fleet/my-van/photo-check", async (_req, reply) => {
    try {
      return await photoCheckStatus(read, await demoEngineer(read, DEMO_ENGINEER), !!damage);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Body: Body }>("/api/fleet/my-van/damage-check", async (req, reply) => {
    try {
      const actor = await demoEngineer(read, DEMO_ENGINEER);
      return await analysePhotos(read, damage, actor.vanId, (req.body?.photos ?? {}) as Record<string, unknown>);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Body: Body }>("/api/fleet/my-van/photo-check", async (req, reply) => {
    try {
      const actor = await demoEngineer(write, DEMO_ENGINEER);
      const b = req.body ?? {};
      const r = await savePhotoCheck(write, actor, deviceIdOf(req), {
        idempotencyKey: String(b.idempotencyKey ?? ""), photos: (b.photos ?? {}) as Record<string, unknown>, aiAvailable: !!damage,
        analysisId: typeof b.analysisId === "string" ? b.analysisId : null,
        decisions: Array.isArray(b.decisions) ? (b.decisions as Decision[]) : [], added: Array.isArray(b.added) ? (b.added as Added[]) : [],
      });
      return reply.code(r.replayed ? 200 : 201).send(r);
    } catch (err) {
      return handle(reply, err);
    }
  });

  // DEMO ONLY: sample photos of Sam's van, one with a fresh scrape, for showing the check without a real van.
  app.get("/api/fleet/my-van/sample-photos", async (_req, reply) => {
    try {
      return await samplePhotos(read, await demoEngineer(read, DEMO_ENGINEER));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.get("/api/fleet/my-van/driving", async (_req, reply) => {
    try {
      return await myDriving(read, await demoEngineer(read, DEMO_ENGINEER));
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Body: Body }>("/api/fleet/my-van/pair", async (req, reply) => {
    try {
      const actor = await demoEngineer(write, DEMO_ENGINEER);
      const r = await pairVan(write, actor, deviceIdOf(req), { idempotencyKey: String(req.body?.idempotencyKey ?? ""), location: fixOf(req.body?.location) });
      return reply.code(r.replayed ? 200 : 201).send(r);
    } catch (err) {
      return handle(reply, err);
    }
  });

  app.post<{ Body: Body }>("/api/fleet/my-van/defects", async (req, reply) => {
    try {
      const actor = await demoEngineer(write, DEMO_ENGINEER);
      const b = req.body ?? {};
      const r = await reportDefect(write, actor, deviceIdOf(req), {
        idempotencyKey: String(b.idempotencyKey ?? ""), location: fixOf(b.location),
        category: String(b.category ?? ""), description: String(b.description ?? ""), photo: typeof b.photo === "string" ? b.photo : null,
      });
      return reply.code(r.replayed ? 200 : 201).send(r);
    } catch (err) {
      return handle(reply, err);
    }
  });
}
