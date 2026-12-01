// Data IO load step seed (Prompt 19a, module "dataio_load"): one batch that has been staged and approved and is waiting
// for a loader: an interim UK fuel card statement with two failed rows, each excluded with a reason. Staged by Joanne
// Kettlewell, approved by Helen Ackroyd; Daniel Ibbotson (the Transaction loader) loads it in the demo by its batch
// number or its load reference. Own random stream; it only adds rows.

import { createHash } from "node:crypto";
import { FUEL_UK_LAYOUT as L, PROVIDERS, toCsv } from "../dataio/types.js";
import { ENTITY } from "./ireland.js";
import { isoFromDay, londonInstant, must, round2, Rng, type Day } from "./util.js";
import type { Row, SeedContext } from "./model.js";

export const WAITING_LOAD_REFERENCE = "NORTHWAY-INTERIM";

export function seedDataIoLoad(ctx: SeedContext) {
  const { t, today } = ctx;
  const rng = new Rng(ctx.seed ^ 0x10ad19);
  const user = (name: string) => must(t.users.find((u) => u.display_name === name), name);
  const joanne = user("Joanne Kettlewell"), helen = user("Helen Ackroyd");

  let upDay: Day = today - 1;
  while ([0, 6].includes(new Date(upDay * 86_400_000).getUTCDay())) upDay--;
  const upAt = londonInstant(upDay, 10 * 60 + 12), exAt = londonInstant(upDay, 14 * 60 + 31), apAt = londonInstant(upDay, 14 * 60 + 36);

  // Diesel vans in use with a UK card, each at a forecourt by its depot.
  const modelOf = new Map(t.vehicle_models.map((m) => [String(m.id), m]));
  const vanOf = new Map(t.vans.map((v) => [String(v.id), v]));
  const lastOdo = new Map<string, number>();
  for (const f of t.fuel_card_transactions) lastOdo.set(String(f.card_id), Math.max(lastOdo.get(String(f.card_id)) ?? 0, Number(f.entered_odometer ?? 0)));
  const cards = t.fuel_cards.filter((c) => {
    const v = vanOf.get(String(c.van_id));
    return c.provider === PROVIDERS.uk && c.status === "active" && v?.status === "in_use" && modelOf.get(String(v.model_id))?.powertrain !== "electric";
  });
  const start = rng.int(0, cards.length - 1);
  const headers = [L.card, L.date, L.time, L.site, L.postcode, L.product, L.quantity, L.unitPrice, L.net, L.vat, L.gross, L.reg, L.odometer, L.ref];
  const lines: { raw: Record<string, string>; mapped: Row | null; error: string | null }[] = [];
  for (let i = 0; i < 14; i++) {
    const card = cards[(start + i * 17) % cards.length]!;
    const van = must(vanOf.get(String(card.van_id)), "van");
    const st = must(t.fuel_stations.find((s) => s.provider === PROVIDERS.uk && String(s.name).endsWith(`, ${String(van.depot)}`)), "forecourt");
    const day = upDay - 5 + Math.floor(i / 3);
    const minute = rng.int(7 * 60, 17 * 60);
    const qty = round2(rng.int(3600, 6400) / 100), price = rng.int(1435, 1505) / 1000;
    const gross = round2(qty * price), net = round2(gross / 1.2), vat = round2(gross - net);
    const odo = (lastOdo.get(String(card.id)) || 18_000) + rng.int(180, 420);
    const ref = `NWF-${880_001 + i}`;
    const d = isoFromDay(day);
    const raw = Object.fromEntries(headers.map((h, k) => [h, [`************${String(card.card_last4)}`, `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`, `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`,
      String(st.name), String(st.postcode), "Diesel", qty.toFixed(2), price.toFixed(3), net.toFixed(2), vat.toFixed(2), gross.toFixed(2), String(van.registration), String(odo), ref][k]!]));
    lines.push({ raw, error: null, mapped: { provider: PROVIDERS.uk, provider_ref: ref, card_id: card.id, van_id: card.van_id, currency: "GBP", transacted_at: londonInstant(day, minute).toISOString(), site_name: st.name, site_postcode: st.postcode,
      product: "diesel", unit: "litre", quantity: qty, unit_price: price, net, vat, gross, entered_registration: van.registration, entered_odometer: odo } });
  }
  // The two failed rows: the sixth purchase again, and one with no number for its total.
  lines.push({ raw: { ...lines[5]!.raw }, mapped: null, error: `Transaction ${lines[5]!.raw[L.ref]} appears twice in this file` });
  lines.push({ raw: { ...lines[8]!.raw, [L.gross]: "n/a", [L.ref]: "NWF-880015" }, mapped: null, error: `${L.gross} is not a number` });

  const bytes = Buffer.from(toCsv(headers, lines.map((l) => headers.map((h) => l.raw[h]!))), "utf8");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const id = rng.uuid();
  const n = Math.max(...t.import_batches.map((b) => Number(String(b.reference).slice(4)))) + 1;
  const fileName = `northway-interim-${isoFromDay(upDay)}.csv`;
  const good = lines.filter((l) => !l.error).length, bad = lines.length - good;
  t.import_batches.push({ id, reference: `IMP-${String(n).padStart(6, "0")}`, import_type: "fuel_card_uk", entity_id: ENTITY.UK, file_name: fileName, file_sha256: sha, status: "approved",
    row_count: lines.length, ok_rows: good, warning_rows: 0, error_rows: bad, loaded_rows: null,
    uploaded_by: joanne.id, uploaded_at: upAt, uploaded_device: "desktop-helpdesk-02", decided_by: helen.id, decided_at: apAt, decided_device: "laptop-ha-01", decision_note: null,
    load_reference: WAITING_LOAD_REFERENCE, loaded_by: null, loaded_at: null, loaded_device: null });
  t.import_files.push({ batch_id: id, mime_type: "text/csv", size_bytes: bytes.length, sha256: sha, content: bytes, created_at: upAt });
  const reasons = ["Charged twice by the provider: credit requested", "No total on the statement: to come on the monthly file"];
  let x = 0;
  const excluded: number[] = [];
  lines.forEach((l, i) => {
    if (l.error) excluded.push(i + 1);
    t.import_rows.push({ batch_id: id, row_no: i + 1, raw: JSON.stringify(l.raw), mapped: l.mapped ? JSON.stringify(l.mapped) : null, outcome: l.error ? "error" : "ok", messages: JSON.stringify(l.error ? [l.error] : []), loaded: false,
      excluded_by: l.error ? helen.id : null, excluded_at: l.error ? exAt : null, excluded_reason: l.error ? reasons[x++]! : null });
  });
  const ev = (type: string, at: Date, who: Row, device: string, payload: Record<string, unknown>) =>
    t.import_events.push({ id: rng.uuid(), batch_id: id, event_type: type, occurred_at: at, user_id: who.id, device_id: device, idempotency_key: `${device}:${rng.uuid()}`, payload: JSON.stringify(payload) });
  ev("uploaded", upAt, joanne, "desktop-helpdesk-02", { file_name: fileName, file_sha256: sha, rows: lines.length, ok: good, warnings: 0, errors: bad, load_reference: WAITING_LOAD_REFERENCE });
  excluded.forEach((row, i) => ev("row_excluded", new Date(exAt.getTime() + i), helen, "laptop-ha-01", { rows: [row], reason: reasons[i] }));
  ev("approved", apAt, helen, "laptop-ha-01", { rows: good, excluded: bad });
  t.import_events.sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());
}
