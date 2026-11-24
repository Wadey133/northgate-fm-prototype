// Drives a job through the engineer API (used by several test files).
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";

export const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

export async function completeJob(server: FastifyInstance, jobId: string, opts: { parts?: { code: string; qty: number }[]; device?: string; arriveAt?: { lat: number; lng: number } } = {}) {
  const device = opts.device ?? "test-phone-02";
  const d = (await server.inject({ method: "GET", url: `/api/engineer/jobs/${jobId}` })).json();
  const at = { lat: d.accessPoint.lat, lng: d.accessPoint.lng, accuracy: 6, method: "gps" };
  const answers = (tpl: { items: { key: string }[] }) => Object.fromEntries(tpl.items.map((i) => [i.key, true]));
  const steps: Record<string, unknown>[] = [
    { type: "checklist_done", location: at, data: { phase: "pre_journey", answers: answers(d.checklists.pre_journey) } },
    { type: "travel_start", location: at },
    opts.arriveAt
      ? { type: "arrived", location: { ...opts.arriveAt, accuracy: 8, method: "gps" }, data: { acknowledgeOutsideGeofence: true } }
      : { type: "arrived", location: at },
    { type: "checklist_done", location: at, data: { phase: "pre_task", answers: answers(d.checklists.pre_task) } },
    { type: "work_start", location: at },
    ...(opts.parts ?? []).map((p) => ({ type: "part_used", location: at, data: { catalogueCode: p.code, quantity: p.qty } })),
    { type: "note_added", location: at, data: { text: "Work completed and tested." } },
    { type: "photo_added", location: at, data: { kind: "before", dataUrl: PNG } },
    { type: "photo_added", location: at, data: { kind: "after", dataUrl: PNG } },
    { type: "work_end", location: at },
    { type: "checklist_done", location: at, data: { phase: "post_task", answers: answers(d.checklists.post_task) } },
    { type: "signed_off", location: at, data: { customerName: "Julie Thwaite", signatureDataUrl: PNG } },
    { type: "departed", location: at },
  ];
  for (const s of steps) {
    const res = await server.inject({ method: "POST", url: `/api/engineer/jobs/${jobId}/events`, headers: { "x-device-id": device }, payload: { idempotencyKey: randomUUID(), ...s } });
    if (res.statusCode !== 201) throw new Error(`${String(s.type)} failed: ${res.statusCode} ${res.body}`);
  }
}
