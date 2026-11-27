// Data IO seed step (Prompt 13): a fuel card for every van (a made-up provider per company, last four digits only),
// six months of monthly fuel card statements already imported (uploaded by the helpdesk, approved and loaded by
// finance: the file, the import log and one ledger posting per statement), and the existing exchange rates recorded
// as one past import. Own random stream: existing data is unchanged except that fx_rates rows gain the import id.
//
// Seeded (historical) imports keep their file and log; their per-row staging records are not kept (download the
// file to see every row). Imports made in the app keep every row and its checks.

import { createHash } from "node:crypto";
import { PROVIDERS, toCsv, FUEL_IE_LAYOUT, FUEL_UK_LAYOUT } from "../dataio/types.js";
import { finaliseHistory } from "./core.js";
import { ENTITY } from "./ireland.js";
import { dayFromIso, isoFromDay, londonInstant, money, must, round2, Rng, type Day } from "./util.js";
import type { Row, SeedContext } from "./model.js";

const UK_STATIONS = ["Ring Road Service Station", "Retail Park Fuels", "Bypass Service Station", "Trading Estate Fuels", "Motorway Services Truckstop"];
const IE_STATIONS = ["Naas Road Service Station", "Ballycoolin Road Fuels", "Swords Main Street Forecourt", "Clondalkin Fuel Stop"];

export function seedDataIo(ctx: SeedContext) {
  const { t, today, now } = ctx;
  const rng = new Rng(ctx.seed ^ 0xda7a10);
  const user = (name: string) => must(t.users.find((u) => u.display_name === name), name);
  const people = {
    UK: { uploader: user("Joanne Kettlewell"), approver: user("Gareth Milburn"), upDevice: "desktop-helpdesk-02", apDevice: "laptop-gm-01" },
    IE: { uploader: user("Ciara Dunne"), approver: user("Declan Moran"), upDevice: "desktop-helpdesk-ie1", apDevice: "laptop-dm-01" },
  };
  t.ledger_accounts.push({ code: "5300", name: "Fuel and charging", account_type: "expense" });

  // ------------------------------------------------------------ fuel cards
  const batchEntity = new Map(t.fleet_batches.map((b) => [String(b.id), String(b.entity_id)]));
  const modelOf = new Map(t.vehicle_models.map((m) => [String(m.id), m]));
  const lastOdo = new Map<string, number>();
  for (const r of t.van_readings) if (r.metric === "odometer_miles") lastOdo.set(String(r.van_id), Number(r.value));
  interface Card { id: string; vanId: string; last4: string; ie: boolean; reg: string; electric: boolean; spare: boolean; perDay: number; firstReg: Day }
  const cards: Card[] = [];
  const used = { true: new Set<string>(["0000"]), false: new Set<string>(["0000"]) };
  for (const v of t.vans) {
    if (v.status === "disposed") continue;
    const ie = batchEntity.get(String(v.batch_id)) === ENTITY.IE;
    let last4 = "";
    do last4 = String(rng.int(1000, 9999)); while (used[String(ie) as "true" | "false"].has(last4));
    used[String(ie) as "true" | "false"].add(last4);
    const firstReg = dayFromIso(String(v.first_registered));
    const odo = lastOdo.get(String(v.id)) ?? 0;
    const card: Card = { id: rng.uuid(), vanId: String(v.id), last4, ie, reg: String(v.registration), electric: modelOf.get(String(v.model_id))?.powertrain === "electric", spare: v.status === "spare", perDay: odo / Math.max(30, today - 1 - firstReg), firstReg };
    cards.push(card);
    t.fuel_cards.push({ id: card.id, provider: ie ? PROVIDERS.ie : PROVIDERS.uk, entity_id: ie ? ENTITY.IE : ENTITY.UK, card_last4: last4, van_id: card.vanId, status: "active", issued_on: isoFromDay(Math.max(firstReg, today - 900)), created_at: londonInstant(Math.max(firstReg, today - 900), 9 * 60) });
  }

  // ------------------------------------------------------------ six months of monthly statements
  const firstOfMonth = (d: Day) => dayFromIso(`${isoFromDay(d).slice(0, 8)}01`);
  const thisMonth = firstOfMonth(today);
  const months: { start: Day; end: Day }[] = [];
  let m = thisMonth;
  for (let i = 0; i < 6; i++) {
    const prevEnd = m - 1;
    const prevStart = firstOfMonth(prevEnd);
    months.unshift({ start: prevStart, end: prevEnd });
    m = prevStart;
  }
  const refN = { uk: 400000, ie: 700000 };
  let batchN = 1;
  const events: Row[] = [];
  const ev = (batchId: string, type: string, at: Date, who: Row, device: string, payload: Record<string, unknown>) =>
    events.push({ id: rng.uuid(), batch_id: batchId, event_type: type, occurred_at: at, user_id: who.id, device_id: device, idempotency_key: `${device}:${rng.uuid()}`, payload: JSON.stringify(payload) });

  // Each card's next fill-up day, carried from month to month.
  const nextFill = new Map(cards.map((c) => [c.id, Math.max(months[0]!.start, c.firstReg) + rng.int(0, 6)]));
  for (const mo of months) {
    for (const ie of [false, true]) {
      const L = ie ? FUEL_IE_LAYOUT : FUEL_UK_LAYOUT;
      const provider = ie ? PROVIDERS.ie : PROVIDERS.uk;
      const ppl = ie ? people.IE : people.UK;
      const vatRate = ie ? 0.23 : 0.2;
      const lines: { row: Row; csv: (string | number)[] }[] = [];
      for (const c of cards.filter((x) => x.ie === ie)) {
        let day = nextFill.get(c.id) ?? mo.start;
        const gap = c.spare ? 21 : c.electric ? 12 : 7;
        while (day <= mo.end) {
          if (day >= c.firstReg && (!c.electric || rng.chance(0.6))) {
            const minute = rng.chance(0.9) ? rng.int(7 * 60, 18 * 60 + 30) : rng.int(19 * 60, 21 * 60 + 30);
            const at = londonInstant(day, minute);
            const product = c.electric ? "electricity" : "diesel";
            const qty = c.electric ? round2(rng.int(1800, 4500) / 100) : Math.min(78, Math.max(22, round2((c.perDay * gap) / 8.4 + rng.normal(0, 3))));
            const price = c.electric ? (ie ? 0.62 : 0.69) : round2((ie ? rng.float(1.69, 1.82) : rng.float(1.42, 1.52)) * 1000) / 1000;
            const gross = round2(qty * price);
            const net = round2(gross / (1 + vatRate));
            const vat = round2(gross - net);
            const odo = Math.round(c.perDay * (day - c.firstReg) + 12 + rng.int(-15, 15));
            const typo = rng.chance(0.01);
            const reg = typo ? c.reg.replace(/[A-Z](?=[^A-Z]*$)/, "X") : c.reg;
            const ref = ie ? `LIR-${refN.ie++}` : `NWF-${refN.uk++}`;
            const station = rng.pick(ie ? IE_STATIONS : UK_STATIONS);
            const d = isoFromDay(day);
            const hm = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
            lines.push({
              row: { id: rng.uuid(), provider, provider_ref: ref, card_id: c.id, van_id: c.vanId, entity_id: ie ? ENTITY.IE : ENTITY.UK, currency: ie ? "EUR" : "GBP", transacted_at: at, site_name: station, site_postcode: null,
                product, quantity: qty.toFixed(2), unit: c.electric ? "kWh" : "litre", unit_price: price.toFixed(3), net: money(net), vat: money(vat), gross: money(gross), entered_registration: reg, entered_odometer: odo, import_batch_id: "", row_no: 0, created_at: at },
              csv: [`************${c.last4}`, ie ? d : `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`, hm, station, "", c.electric ? "Electricity" : "Diesel", qty.toFixed(2), price.toFixed(3), money(net), money(vat), money(gross), reg, odo, ref],
            });
          }
          day += gap + rng.int(-1, 2);
        }
        nextFill.set(c.id, day);
      }
      if (!lines.length) continue;
      lines.sort((a, b) => (a.row.transacted_at as Date).getTime() - (b.row.transacted_at as Date).getTime());
      const headers = [L.card, L.date, L.time, L.site, L.postcode, L.product, L.quantity, L.unitPrice, L.net, L.vat, L.gross, L.reg, L.odometer, L.ref];
      const bytes = Buffer.from(toCsv(headers, lines.map((l) => l.csv)), "utf8");
      const sha = createHash("sha256").update(bytes).digest("hex");
      let upDay = mo.end + 3;
      while ([0, 6].includes(new Date(upDay * 86_400_000).getUTCDay())) upDay++;
      const upAt = londonInstant(upDay, 9 * 60 + rng.int(0, 60));
      const apAt = londonInstant(upDay, 14 * 60 + rng.int(0, 90));
      if (apAt >= now) continue;
      const batchId = rng.uuid();
      const reference = `IMP-${String(batchN++).padStart(6, "0")}`;
      const warnings = lines.filter((l) => l.row.entered_registration !== cards.find((c) => c.id === l.row.card_id)?.reg).length;
      lines.forEach((l, i) => Object.assign(l.row, { import_batch_id: batchId, row_no: i + 1, created_at: apAt }));
      t.import_batches.push({ id: batchId, reference, import_type: ie ? "fuel_card_ie" : "fuel_card_uk", entity_id: ie ? ENTITY.IE : ENTITY.UK, file_name: `${ie ? "lirra" : "northway"}-statement-${isoFromDay(mo.start).slice(0, 7)}.csv`,
        file_sha256: sha, status: "loaded", row_count: lines.length, ok_rows: lines.length - warnings, warning_rows: warnings, error_rows: 0, loaded_rows: lines.length,
        uploaded_by: ppl.uploader.id, uploaded_at: upAt, uploaded_device: ppl.upDevice, decided_by: ppl.approver.id, decided_at: apAt, decided_device: ppl.apDevice, decision_note: null });
      t.import_files.push({ batch_id: batchId, mime_type: "text/csv", size_bytes: bytes.length, sha256: sha, content: bytes, created_at: upAt });
      t.fuel_card_transactions.push(...lines.map((l) => l.row));
      const net = round2(lines.reduce((s, l) => s + Number(l.row.net), 0));
      const vat = round2(lines.reduce((s, l) => s + Number(l.row.vat), 0));
      const gross = round2(net + vat);
      ev(batchId, "uploaded", upAt, ppl.uploader, ppl.upDevice, { file_name: `${ie ? "lirra" : "northway"}-statement-${isoFromDay(mo.start).slice(0, 7)}.csv`, file_sha256: sha, rows: lines.length, ok: lines.length - warnings, warnings, errors: 0 });
      ev(batchId, "approved", apAt, ppl.approver, ppl.apDevice, {});
      ev(batchId, "loaded", apAt, ppl.approver, ppl.apDevice, { loaded: lines.length, rejected: 0, net, vat, gross });
      const group = rng.uuid();
      for (const [account, debit, credit] of [["5300", net, 0], ["1400", vat, 0], ["2100", 0, gross]] as const) {
        ctx.ledger.push({ id: rng.uuid(), entry_group: group, account_code: account, debit: money(debit), credit: money(credit), job_id: null, invoice_id: null,
          reason: `Fuel card statement ${reference} (${provider}, ${lines.length} transactions)`, posted_at: apAt, user_id: ppl.approver.id, device_id: ppl.apDevice, idempotency_key: `${ppl.apDevice}:${rng.uuid()}`, entity_id: ie ? ENTITY.IE : ENTITY.UK });
      }
      // The provider is paid on the 20th of the month the statement arrives.
      const payAt = londonInstant(dayFromIso(`${isoFromDay(upDay).slice(0, 8)}20`), 11 * 60);
      if (payAt < now && payAt > apAt) {
        const g2 = rng.uuid();
        for (const [account, debit, credit] of [["2100", gross, 0], ["1200", 0, gross]] as const) {
          ctx.ledger.push({ id: rng.uuid(), entry_group: g2, account_code: account, debit: money(debit), credit: money(credit), job_id: null, invoice_id: null,
            reason: `${provider} paid: statement ${reference}`, posted_at: payAt, user_id: ppl.approver.id, device_id: ppl.apDevice, idempotency_key: `${ppl.apDevice}:${rng.uuid()}`, entity_id: ie ? ENTITY.IE : ENTITY.UK });
        }
      }
    }
  }

  // ------------------------------------------------------------ the exchange rates, as one past import
  const fxCsv = Buffer.from(toCsv(["Date", "Base", "Quote", "Rate"], t.fx_rates.map((r) => [String(r.rate_date), "EUR", "GBP", String(r.rate)])), "utf8");
  const fxSha = createHash("sha256").update(fxCsv).digest("hex");
  const fxId = rng.uuid();
  const fxAt = londonInstant(today - 1, 9 * 60); // the rates up to yesterday, loaded yesterday morning
  const fxApproved = new Date(fxAt.getTime() + 3 * 3_600_000);
  t.import_batches.unshift({ id: fxId, reference: "IMP-000000", import_type: "fx_rates", entity_id: null, file_name: "reference-rates-history.csv", file_sha256: fxSha, status: "loaded",
    row_count: t.fx_rates.length, ok_rows: t.fx_rates.length, warning_rows: 0, error_rows: 0, loaded_rows: t.fx_rates.length,
    uploaded_by: people.UK.approver.id, uploaded_at: fxAt, uploaded_device: people.UK.apDevice, decided_by: people.IE.approver.id, decided_at: fxApproved, decided_device: people.IE.apDevice, decision_note: null });
  t.import_files.unshift({ batch_id: fxId, mime_type: "text/csv", size_bytes: fxCsv.length, sha256: fxSha, content: fxCsv, created_at: fxAt });
  for (const r of t.fx_rates) { r.import_batch_id = fxId; r.source = "Import IMP-000000 (synthetic reference rates)"; }
  ev(fxId, "uploaded", fxAt, people.UK.approver, people.UK.apDevice, { file_name: "reference-rates-history.csv", file_sha256: fxSha, rows: t.fx_rates.length, ok: t.fx_rates.length, warnings: 0, errors: 0 });
  ev(fxId, "approved", fxApproved, people.IE.approver, people.IE.apDevice, {});
  ev(fxId, "loaded", fxApproved, people.IE.approver, people.IE.apDevice, { loaded: t.fx_rates.length, rejected: 0 });

  t.import_events = events.sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());
  finaliseHistory(ctx); // fuel statements joined the ledger: back into time (hash-chain) order
}
