// Access seed step (module "access"; part 1 of the finance, data, users and master data work): the roles and
// capabilities matrix, every person's roles, the Superusers, a few past access changes and one waiting for a second
// Superuser. Own random stream; it only adds rows (users, and the new access tables).
//
// Existing people keep their main role and gain matching roles: engineers, schedulers (also Data IO operators, as they
// stage the fuel card files), client managers, Finance directors (Gareth Milburn in the UK, Declan Moran in Ireland),
// the Board, the Internal auditor, the fleet manager and the platform's System identity. New, made-up people fill the
// other roles. Superusers: the two Board members, who approve nothing.

import { CAPABILITIES, MATRIX, ROLES } from "../access/matrix.js";
import { ENTITY } from "./ireland.js";
import { londonInstant, must, isoFromDay, Rng, type Day } from "./util.js";
import type { Row, SeedContext } from "./model.js";

const MAIN_TO_ROLES: Record<string, string[]> = {
  engineer: ["engineer"], scheduler: ["scheduler", "dataio_operator"], client_manager: ["client_manager"], finance: ["finance_director"],
  board: ["board"], auditor: ["internal_auditor"], admin: ["system"], fleet_manager: ["fleet_manager"],
};

/** Made-up people for the roles nobody held before. */
const NEW_PEOPLE: { name: string; role: string; email: string; entity: "UK" | "IE" | null; device: string }[] = [
  { name: "Maya Thornton", role: "ap_clerk", email: "maya.thornton", entity: "UK", device: "desktop-finance-03" },
  { name: "Jordan Pennington", role: "ar_clerk", email: "jordan.pennington", entity: "UK", device: "desktop-finance-04" },
  { name: "Leanne Garside", role: "gl_clerk", email: "leanne.garside", entity: "UK", device: "desktop-finance-05" },
  { name: "Imran Sadiq", role: "reporting", email: "imran.sadiq", entity: "UK", device: "laptop-is-01" },
  { name: "Helen Ackroyd", role: "finance_supervisor", email: "helen.ackroyd", entity: "UK", device: "laptop-ha-01" },
  { name: "Sinéad Kavanagh", role: "finance_supervisor", email: "sinead.kavanagh", entity: "IE", device: "laptop-sk-01" },
  { name: "Paul Ormerod", role: "data_steward", email: "paul.ormerod", entity: null, device: "laptop-po-01" },
  { name: "Rebecca Lund", role: "master_data_loader", email: "rebecca.lund", entity: null, device: "desktop-data-01" },
  { name: "Daniel Ibbotson", role: "transaction_loader", email: "daniel.ibbotson", entity: null, device: "desktop-data-02" },
  { name: "Nadia Qureshi", role: "fraud_reviewer", email: "nadia.qureshi", entity: null, device: "laptop-nq-01" },
  { name: "Craig Moorhouse", role: "platform_admin", email: "craig.moorhouse", entity: null, device: "laptop-cm-01" },
  { name: "Oliver Pemberton", role: "external_auditor", email: "oliver.pemberton", entity: null, device: "laptop-calderbrook-01" },
];

export function seedAccess(ctx: SeedContext) {
  const { t, today, now, setupAt } = ctx;
  const rng = new Rng(ctx.seed ^ 0xacce55);
  const user = (name: string) => must(t.users.find((u) => u.display_name === name), name);

  // ------------------------------------------------------------ the matrix
  ROLES.forEach((r, i) => t.roles.push({ code: r.code, name: r.name, who: r.who, hard_limit: r.limit, sort: i + 1 }));
  CAPABILITIES.forEach((c, i) => t.capabilities.push({ code: c.code, area: c.area, label: c.label, sort: i + 1 }));
  const later = new Rng(ctx.seed ^ 0xacce56); // grants added since, so the ids of everything after them stay the same
  for (const g of MATRIX) {
    t.role_capabilities.push({ id: (g.later ? later : rng).uuid(), role_code: g.role, capability_code: g.capability, level: g.level, scope: g.scope, second_person: g.secondPerson, valid_from: setupAt, created_by: null, created_at: setupAt });
  }

  // ------------------------------------------------------------ new people
  const joinedAt = londonInstant(Math.floor(setupAt.getTime() / 86_400_000), 9 * 60);
  for (const p of NEW_PEOPLE) {
    if (t.users.some((u) => u.display_name === p.name)) continue;
    t.users.push({ id: rng.uuid(), display_name: p.name, email: `${p.email.normalize("NFD").replace(/[̀-ͯ]/g, "")}@northgatefm.example`, role: p.role,
      created_at: p.role === "external_auditor" ? londonInstant(today - 12, 9 * 60) : joinedAt, entity_id: p.entity === "UK" ? ENTITY.UK : p.entity === "IE" ? ENTITY.IE : null });
  }

  // ------------------------------------------------------------ Superusers: the two Board members
  const fiona = user("Fiona Ashworth"), nikhil = user("Nikhil Brar");
  for (const s of [fiona, nikhil]) t.superusers.push({ id: rng.uuid(), user_id: s.id, since: setupAt, until: null, request_id: null, granted_by: null, approved_by: null });

  // ------------------------------------------------------------ everyone's roles, each with its access log entry
  const platform = must(t.users.find((u) => u.email === "northgate.platform@northgatefm.example"), "platform");
  const events: Row[] = [];
  const event = (type: string, subject: string, role: string | null, at: Date, by: string, device: string, payload: Record<string, unknown>, request: string | null = null) =>
    events.push({ id: rng.uuid(), event_type: type, request_id: request, subject_user_id: subject, role_code: role, occurred_at: at, user_id: by, device_id: device, idempotency_key: `${device}:${rng.uuid()}`, payload: JSON.stringify(payload) });
  for (const s of [fiona, nikhil]) event("superuser_added", String(s.id), null, setupAt, String(platform.id), "platform-core", { note: "Set up with the platform: the two Board members, who approve nothing" });
  const newRole = new Map(NEW_PEOPLE.map((p) => [p.name, p.role]));
  for (const u of t.users) {
    const roles = newRole.get(String(u.display_name)) ? [newRole.get(String(u.display_name))!] : MAIN_TO_ROLES[String(u.role)] ?? [];
    const created = u.created_at as Date;
    const from = created < setupAt ? setupAt : created;
    for (const role of roles) {
      const external = role === "external_auditor";
      t.person_roles.push({ id: rng.uuid(), user_id: u.id, role_code: role, entity_id: u.entity_id ?? null, starts_at: from,
        ends_at: external ? londonInstant(today + 19, 0) : null, request_id: null, granted_by: null, approved_by: null, created_at: from });
      if (!external) event("granted", String(u.id), role, from, String(platform.id), "platform-core", { note: u.role === "engineer" ? "Engineer role with the van and phone" : "Initial role at set-up" });
    }
  }

  // ------------------------------------------------------------ past access changes, decided by two Superusers
  let n = 1;
  const reqAt = (daysAgo: number, minute: number) => londonInstant(today - daysAgo, minute);
  const decided = (o: { kind: string; who: Row; role: string | null; by: Row; approver: Row; daysAgo: number; reason: string; endsOn?: Day; entity?: string | null }) => {
    const id = rng.uuid();
    const at = reqAt(o.daysAgo, 10 * 60 + rng.int(0, 120));
    const ok = new Date(at.getTime() + rng.int(40, 240) * 60_000);
    t.role_requests.push({ id, reference: `ACC-${String(n++).padStart(6, "0")}`, kind: o.kind, user_id: o.who.id, role_code: o.role, entity_id: o.entity ?? null, person_role_id: null,
      ends_on: o.endsOn === undefined ? null : isoFromDay(o.endsOn), reason: o.reason, requested_by: o.by.id, requested_at: at, requested_device: o.by === fiona ? "laptop-fa-01" : "laptop-nb-01",
      status: "approved", decided_by: o.approver.id, decided_at: ok, decided_device: o.approver === fiona ? "laptop-fa-01" : "laptop-nb-01", decision_note: null });
    event("requested", String(o.who.id), o.role, at, String(o.by.id), o.by === fiona ? "laptop-fa-01" : "laptop-nb-01", { reason: o.reason }, id);
    event("approved", String(o.who.id), o.role, ok, String(o.approver.id), o.approver === fiona ? "laptop-fa-01" : "laptop-nb-01", {}, id);
    return { id, at: ok };
  };
  // The external auditor's time-boxed access (12 days ago, for 30 days).
  const oliver = user("Oliver Pemberton");
  const ext = decided({ kind: "grant", who: oliver, role: "external_auditor", by: nikhil, approver: fiona, daysAgo: 12, reason: "Year-end audit fieldwork, Calderbrook Audit LLP: invoice and ledger sample", endsOn: today + 18 });
  const extRole = must(t.person_roles.find((p) => p.user_id === oliver.id), "external role");
  Object.assign(extRole, { request_id: ext.id, granted_by: nikhil.id, approved_by: fiona.id, created_at: ext.at, starts_at: ext.at });
  event("granted", String(oliver.id), "external_auditor", ext.at, String(fiona.id), "laptop-fa-01", { ends_on: isoFromDay(today + 18) }, ext.id);
  // Helen Ackroyd (Finance supervisor) also loads transaction batches while the loader is on leave: granted, then ended.
  const helen = user("Helen Ackroyd");
  const cover = decided({ kind: "grant", who: helen, role: "transaction_loader", by: fiona, approver: nikhil, daysAgo: 40, reason: "Cover for the transaction loader's annual leave", endsOn: today - 26 });
  t.person_roles.push({ id: rng.uuid(), user_id: helen.id, role_code: "transaction_loader", entity_id: null, starts_at: cover.at, ends_at: londonInstant(today - 25, 0), request_id: cover.id, granted_by: fiona.id, approved_by: nikhil.id, created_at: cover.at });
  event("granted", String(helen.id), "transaction_loader", cover.at, String(nikhil.id), "laptop-nb-01", { ends_on: isoFromDay(today - 26) }, cover.id);
  event("removed", String(helen.id), "transaction_loader", londonInstant(today - 25, 0), String(platform.id), "platform-core", { note: "Ended on its end date" }, cover.id);

  // One waiting for the second Superuser: the demo.
  const jordan = user("Jordan Pennington");
  const waitAt = reqAt(0, 8 * 60 + 50) < now ? reqAt(0, 8 * 60 + 50) : reqAt(1, 16 * 60);
  const waitId = rng.uuid();
  t.role_requests.push({ id: waitId, reference: `ACC-${String(n++).padStart(6, "0")}`, kind: "grant", user_id: jordan.id, role_code: "dataio_operator", entity_id: null, person_role_id: null, ends_on: null,
    reason: "Jordan will stage the monthly customer receipts file from the bank", requested_by: fiona.id, requested_at: waitAt, requested_device: "laptop-fa-01", status: "pending",
    decided_by: null, decided_at: null, decided_device: null, decision_note: null });
  event("requested", String(jordan.id), "dataio_operator", waitAt, String(fiona.id), "laptop-fa-01", { reason: "Jordan will stage the monthly customer receipts file from the bank" }, waitId);

  t.access_events.push(...events.filter((e) => (e.occurred_at as Date) < now).sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime()));
}
