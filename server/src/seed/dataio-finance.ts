// Data IO finance seed (Prompt 19c, module "dataio_finance"): a purchase invoice file, staged by Maya Thornton (AP clerk) and
// approved by Helen Ackroyd, with one failed invoice excluded, waiting for Daniel Ibbotson to load; and a journal file,
// staged by Leanne Garside (GL clerk), waiting for approval, with one journal that does not balance. Nothing is posted, so
// the ledger is unchanged. Own random stream; it only adds rows to the import tables.

import { createHash } from "node:crypto";
import { toCsv } from "../dataio/types.js";
import { ENTITY } from "./ireland.js";
import { isoFromDay, londonInstant, must, Rng, type Day } from "./util.js";
import type { Row, SeedContext } from "./model.js";

export const PURCHASE_LOAD_REFERENCE = "SUPPLIERS-WEEK";
export const JOURNAL_LOAD_REFERENCE = "MONTH-END";

interface Seeded { raw: Record<string, string>; mapped: Record<string, unknown> | null; error: string | null; excluded?: string }

export function seedDataIoFinance(ctx: SeedContext) {
  const { t, today } = ctx;
  const rng = new Rng(ctx.seed ^ 0x10ad1c);
  const user = (name: string) => must(t.users.find((u) => u.display_name === name), name);
  const org = (name: string) => must(t.registry_organisations.find((o) => o.name === name), name);
  let upDay: Day = today - 1;
  while ([0, 6].includes(new Date(upDay * 86_400_000).getUTCDay())) upDay--;

  const file = (o: { type: "purchase_invoices" | "journals"; reference: string; name: string; headers: string[]; rows: Seeded[]; by: Row; byDevice: string; upMinute: number; approved?: { by: Row; device: string; minute: number } }) => {
    const bytes = Buffer.from(toCsv(o.headers, o.rows.map((r) => o.headers.map((h) => r.raw[h] ?? ""))), "utf8");
    const sha = createHash("sha256").update(bytes).digest("hex");
    const id = rng.uuid();
    const n = Math.max(...t.import_batches.map((b) => Number(String(b.reference).slice(4)))) + 1;
    const fileName = `${o.name}-${isoFromDay(upDay)}.csv`;
    const good = o.rows.filter((r) => r.mapped).length, bad = o.rows.length - good;
    const upAt = londonInstant(upDay, o.upMinute), apAt = o.approved ? londonInstant(upDay, o.approved.minute) : null, exAt = apAt ? new Date(apAt.getTime() - 4 * 60_000) : null;
    t.import_batches.push({ id, reference: `IMP-${String(n).padStart(6, "0")}`, import_type: o.type, entity_id: ENTITY.UK, file_name: fileName, file_sha256: sha, status: o.approved ? "approved" : "staged",
      row_count: o.rows.length, ok_rows: good, warning_rows: 0, error_rows: bad, loaded_rows: null,
      uploaded_by: o.by.id, uploaded_at: upAt, uploaded_device: o.byDevice, decided_by: o.approved?.by.id ?? null, decided_at: apAt, decided_device: o.approved?.device ?? null, decision_note: null,
      load_reference: o.reference, loaded_by: null, loaded_at: null, loaded_device: null });
    t.import_files.push({ batch_id: id, mime_type: "text/csv", size_bytes: bytes.length, sha256: sha, content: bytes, created_at: upAt });
    o.rows.forEach((r, i) => t.import_rows.push({ batch_id: id, row_no: i + 1, raw: JSON.stringify(r.raw), mapped: r.mapped ? JSON.stringify(r.mapped) : null, outcome: r.error ? "error" : "ok", messages: JSON.stringify(r.error ? [r.error] : []), loaded: false,
      excluded_by: r.excluded && o.approved ? o.approved.by.id : null, excluded_at: r.excluded ? exAt : null, excluded_reason: r.excluded ?? null }));
    const ev = (type: string, at: Date, who: Row, device: string, payload: Record<string, unknown>) =>
      t.import_events.push({ id: rng.uuid(), batch_id: id, event_type: type, occurred_at: at, user_id: who.id, device_id: device, idempotency_key: `${device}:${rng.uuid()}`, payload: JSON.stringify(payload) });
    ev("uploaded", upAt, o.by, o.byDevice, { file_name: fileName, file_sha256: sha, rows: o.rows.length, ok: good, warnings: 0, errors: bad, load_reference: o.reference });
    if (o.approved && apAt && exAt) {
      const out = o.rows.flatMap((r, i) => (r.excluded ? [i + 1] : []));
      ev("row_excluded", exAt, o.approved.by, o.approved.device, { rows: out, reason: o.rows[out[0]! - 1]!.excluded });
      ev("approved", apAt, o.approved.by, o.approved.device, { rows: good, excluded: bad });
    }
  };

  // ------------------------------------------------------------ purchase invoices
  const segments = ["Cost centre", "Location", "Service line", "Sub-analysis", "Contract or job"];
  const on = isoFromDay(upDay - 4), due = isoFromDay(upDay + 26);
  const line = (supplier: string, ref: string, what: string, account: string, seg: (string | null)[], net: number, rate: number, wrong?: { vat: number; error: string; excluded: string }): Seeded => {
    const o = org(supplier), vat = wrong ? wrong.vat : Math.round(net * rate) / 100;
    const s = [...seg, null, null, null, null, null].slice(0, 5);
    const raw: Record<string, string> = { Company: "NGFM-UK", "Supplier number": String(o.company_number), "Invoice number": ref, "Invoice date": on, "Due date": due, Description: what, Account: account, Net: net.toFixed(2), "VAT rate": String(rate), VAT: vat.toFixed(2), Total: (net + vat).toFixed(2) };
    segments.forEach((h, i) => { raw[h] = s[i] ?? ""; });
    return {
      raw, error: wrong?.error ?? null, excluded: wrong?.excluded,
      mapped: wrong ? null : { doc: `${String(o.company_number)}|${ref.toLowerCase()}`, label: `${supplier} ${ref}`, effect: "posted", record_type: "purchase_invoice", organisation_id: o.id, supplier_ref: ref, invoice_date: on, due_date: due, currency: "GBP",
        description: what, account, seg3: s[0], seg4: s[1], seg5: s[2], seg6: s[3], seg7: s[4], supplier_sub: false, net: net.toFixed(2), vat_rate: rate, vat: vat.toFixed(2), gross: (net + vat).toFixed(2) },
    };
  };
  file({
    type: "purchase_invoices", reference: PURCHASE_LOAD_REFERENCE, name: "purchase-invoices",
    headers: ["Company", "Supplier number", "Invoice number", "Invoice date", "Due date", "Description", "Account", ...segments, "Net", "VAT rate", "VAT", "Total"],
    by: user("Maya Thornton"), byDevice: "desktop-finance-03", upMinute: 11 * 60 + 5, approved: { by: user("Helen Ackroyd"), device: "laptop-ha-01", minute: 15 * 60 + 2 },
    rows: [
      line("Calder Logistics Group plc", "CLG-20871", "Overflow parts storage, Leeds", "7210", ["2500", "LE01"], 780, 20),
      line("Calder Logistics Group plc", "CLG-20871", "Goods in store insurance", "7210", ["2500", "LE01"], 62.5, 0),
      line("Wharncliffe Bridge Glazing Ltd", "WBG-1184", "Office window repairs", "7210", ["2100", "LE01"], 415, 20),
      line("Hallowmere Trade Supplies Ltd", "HTS-55230", "Pipe freezing kits for the tool store", "1120", [], 1240, 20),
      line("Hallowmere Trade Supplies Ltd", "HTS-55231", "Replacement drills", "1120", [], 360, 20, { vat: 36, error: "VAT 36.00 is not 20% of 360.00", excluded: "VAT is wrong: a corrected invoice requested" }),
    ],
  });

  // ------------------------------------------------------------ journals
  const entry = (ref: string, reason: string, account: string, centre: string | null, debit: number, credit: number, error?: string): Seeded => {
    const raw: Record<string, string> = { Company: "NGFM-UK", Journal: ref, Date: isoFromDay(upDay), Reason: reason, Account: account, Debit: debit ? debit.toFixed(2) : "", Credit: credit ? credit.toFixed(2) : "" };
    segments.forEach((h, i) => { raw[h] = i === 0 ? centre ?? "" : ""; });
    return {
      raw, error: error ?? null,
      mapped: error ? null : { doc: ref.toLowerCase(), label: `${ref}: ${reason}`, effect: "posted", record_type: "journal", reference: ref, journal_date: isoFromDay(upDay), reason, currency: "GBP",
        account, seg3: centre, seg4: null, seg5: null, seg6: null, seg7: null, debit: debit.toFixed(2), credit: credit.toFixed(2) },
    };
  };
  const off = "This journal does not balance: debits 300.00, credits 250.00";
  file({
    type: "journals", reference: JOURNAL_LOAD_REFERENCE, name: "journals",
    headers: ["Company", "Journal", "Date", "Reason", "Account", ...segments, "Debit", "Credit"],
    by: user("Leanne Garside"), byDevice: "desktop-finance-05", upMinute: 16 * 60 + 10,
    rows: [
      entry("ACC-AUDIT", "Accrue this month's share of the audit fee", "7410", "2100", 950, 0),
      entry("ACC-AUDIT", "Accrue this month's share of the audit fee", "3210", null, 0, 950),
      entry("PRE-SOFT", "Move the prepaid part of the software licences", "2410", null, 300, 0, off),
      entry("PRE-SOFT", "Move the prepaid part of the software licences", "7310", "2300", 0, 250, off),
    ],
  });
  t.import_events.sort((a, b) => (a.occurred_at as Date).getTime() - (b.occurred_at as Date).getTime());
}
