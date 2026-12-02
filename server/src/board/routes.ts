import type { FastifyInstance, FastifyRequest } from "fastify";
import type pg from "pg";
import { invoiceDetail } from "../billing/manager.js";
import { JourneyError } from "../engineer/service.js";
import { range } from "../ledger/balances.js";
import { isKind, sunburst } from "../ledger/sunburst.js";
import { ask, BoardError, headlines, history, scopeNote, type BoardDeps } from "./service.js";

const DEMO_BOARD_MEMBER = process.env.DEMO_BOARD_MEMBER ?? "Fiona Ashworth";
const REF = /^[A-Z]{2,4}-[0-9]{6}$/;

function device(req: FastifyRequest): string {
  const d = req.headers["x-device-id"];
  return typeof d === "string" && /^[a-zA-Z0-9._-]{6,64}$/.test(d) ? d : "web-unknown";
}

// A small per-process limit so a stuck key or a loop cannot run up a large API bill.
const recent: number[] = [];
function rateLimited(): boolean {
  const now = Date.now();
  while (recent.length && now - recent[0]! > 60_000) recent.shift();
  if (recent.length >= 20) return true;
  recent.push(now);
  return false;
}

export function boardRoutes(app: FastifyInstance, deps: BoardDeps) {
  const member = async () => {
    const r = await deps.read.query("SELECT id, display_name FROM fm.users WHERE display_name = $1 AND role = 'board'", [DEMO_BOARD_MEMBER]);
    if (!r.rows[0]) throw new BoardError("Board member not found", 500);
    return { id: r.rows[0].id as string, name: r.rows[0].display_name as string };
  };

  // The company being viewed (header switcher): NGFM-UK, NGFM-IE, or none for the whole group in pounds.
  const entityOf = async (raw: unknown) => {
    if (typeof raw !== "string" || !/^NGFM-[A-Z]{2}$/.test(raw)) return null;
    const r = await deps.read.query("SELECT code, name, currency FROM fm.legal_entities WHERE code = $1", [raw]);
    return (r.rows[0] as { code: string; name: string; currency: string } | undefined) ?? null;
  };

  app.get<{ Querystring: { entity?: string } }>("/api/board/headlines", async (req) => {
    const entity = await entityOf(req.query.entity);
    return { ...(await headlines(deps.board, entity?.code ?? null)), entity, aiConfigured: !!deps.translator, me: await member() };
  });

  // One company's sunburst (Prompt 20b): the figures read as northgate_board, the latest twelve months (as Balances shows by
  // default). The group is the two companies side by side, each in its own currency: the page asks for each.
  app.get<{ Querystring: { entity?: string; kind?: string; slot?: string } }>("/api/board/sunburst", async (req, reply) => {
    const entity = await entityOf(req.query.entity);
    if (!entity) return reply.code(422).send({ error: "Choose a company: pounds and euros are never added together" });
    if (!isKind(req.query.kind)) return reply.code(422).send({ error: "Choose income, costs, assets or liabilities" });
    const latest = (await deps.board.query("SELECT to_char(coalesce(max(month), date_trunc('month', current_date)), 'YYYY-MM') AS m FROM account_balances WHERE entity_code = $1", [entity.code])).rows[0].m as string;
    const { from, to } = range({}, latest);
    try {
      return await sunburst(deps.board, deps.read, { company: entity, kind: req.query.kind, slot: /^[2-8]$/.test(req.query.slot ?? "") ? Number(req.query.slot) : 2, from, to, type: null });
    } catch (err) {
      if (err instanceof JourneyError) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  });

  app.get("/api/board/history", async () => ({ questions: await history(deps.read) }));

  app.post<{ Body: { question?: string; entity?: string } }>("/api/board/ask", async (req, reply) => {
    if (rateLimited()) return reply.code(429).send({ error: "Too many questions in the last minute. Please wait a moment." });
    try {
      const me = await member();
      return await ask(deps, String(req.body?.question ?? ""), { id: me.id, device: device(req) }, scopeNote(await entityOf(req.body?.entity)));
    } catch (err) {
      if (err instanceof BoardError) return reply.code(err.status).send({ error: err.message });
      throw err;
    }
  });

  // Read-only records behind board answers (also for the auditor role later).
  app.get<{ Params: { ref: string } }>("/api/records/jobs/:ref", async (req, reply) => {
    if (!REF.test(req.params.ref)) return reply.code(404).send({ error: "Not found" });
    const r = await jobRecord(deps.read, req.params.ref);
    return r ?? reply.code(404).send({ error: "Job not found" });
  });

  app.get<{ Params: { number: string } }>("/api/records/invoices/:number", async (req, reply) => {
    if (!REF.test(req.params.number)) return reply.code(404).send({ error: "Not found" });
    const id = (await deps.read.query("SELECT id FROM fm.invoices WHERE invoice_number = $1", [req.params.number])).rows[0]?.id as string | undefined;
    if (!id) return reply.code(404).send({ error: "Invoice not found" });
    // Finance scope for reading only; this route never offers or performs any action.
    const detail = await invoiceDetail(deps.read, id, { id: "00000000-0000-0000-0000-000000000000", name: "Read-only viewer", role: "finance", approveScope: null, approveSecond: false, device: "", entityId: null, entityCode: null, currency: null });
    const { approval: _approval, me: _me, ...record } = detail;
    return record;
  });
}

async function jobRecord(read: pg.Pool, ref: string) {
  const j = (await read.query(
    `SELECT bj.*, a.make, a.model, a.name AS asset_name, a.condition_grade, l.building_name, l.street, l.town, l.postcode
       FROM board.jobs bj JOIN fm.assets a ON a.id = bj.asset_id JOIN fm.sites s ON s.id = bj.site_id LEFT JOIN fm.site_address_lookup l ON l.uprn = s.uprn
      WHERE bj.job_reference = $1`, [ref])).rows[0];
  if (!j) return null;
  const [events, attachments, documents, invoices, movements] = await Promise.all([
    read.query("SELECT id, seq, event_type, occurred_at, latitude, longitude, location_accuracy_m, device_id, payload, hash, prev_hash FROM fm.job_events WHERE job_id = $1 ORDER BY seq", [j.job_id]),
    read.query("SELECT id, kind, sha256 FROM fm.job_attachments WHERE job_id = $1 ORDER BY created_at", [j.job_id]),
    read.query("SELECT id, reference, title, sha256 FROM fm.documents WHERE job_id = $1 ORDER BY created_at", [j.job_id]),
    read.query("SELECT DISTINCT i.invoice_number, i.status, i.net_total FROM fm.invoices i JOIN fm.invoice_lines l ON l.invoice_id = i.id WHERE l.job_id = $1", [j.job_id]),
    read.query("SELECT m.seq, p.catalogue_code, p.description, m.quantity, m.unit_cost, m.from_type, m.to_type, m.occurred_at, m.hash FROM fm.stock_movements m JOIN fm.parts p ON p.id = m.part_id WHERE m.job_id = $1 ORDER BY m.seq", [j.job_id]),
  ]);
  return {
    job: {
      reference: j.job_reference, title: j.title, jobType: j.job_type, priority: j.priority, status: j.status,
      site: j.site_name, customer: j.customer_name, address: [j.building_name, j.street, j.town, j.postcode].filter(Boolean).join(", "),
      asset: `${j.asset_tag} · ${j.asset_name}`, assetDetail: `${j.make} ${j.model} · grade ${j.condition_grade}`, engineer: j.engineer_name,
      reportedAt: j.reported_at, arrivedAt: j.arrived_at, completedAt: j.completed_at, workHours: j.work_hours === null ? null : Number(j.work_hours),
      partsCost: Number(j.parts_cost), invoicedNet: Number(j.invoiced_net), currency: j.currency as string,
    },
    events: events.rows.map((e) => ({ id: e.id, seq: e.seq, type: e.event_type, at: e.occurred_at, lat: e.latitude === null ? null : Number(e.latitude), lng: e.longitude === null ? null : Number(e.longitude), accuracy: e.location_accuracy_m === null ? null : Number(e.location_accuracy_m), deviceId: e.device_id, payload: e.payload, hash: e.hash, prevHash: e.prev_hash })),
    attachments: attachments.rows, documents: documents.rows,
    invoices: invoices.rows.map((i) => ({ number: i.invoice_number, status: i.status, net: Number(i.net_total) })),
    movements: movements.rows.map((m) => ({ seq: m.seq, code: m.catalogue_code, description: m.description, quantity: m.quantity, unitCost: Number(m.unit_cost), from: m.from_type, to: m.to_type, at: m.occurred_at, hash: m.hash })),
  };
}
