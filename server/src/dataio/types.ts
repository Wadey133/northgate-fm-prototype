// Data IO import types: how each provider's file maps to our columns, and the checks on every row.
//  * error: the row is not loaded (missing or malformed fields, unknown card, duplicate, totals that don't add up)
//  * warning: the row is loaded and the warning kept (for example the registration typed at the pump doesn't match
//    the card's van, or the mileage typed goes backwards)
// Fuel providers and their formats are made up. Card numbers arrive masked; only the last four digits are used.
import type pg from "pg";
import { financeTypes, type FinanceCode, type LoadContext, type Loaded, type LoadRow } from "./finance.js";
import { reversalType } from "./reversal.js";
import { masterTypes, type Applied, type MasterCode, type MasterWho } from "./master.js";

export type Outcome = "ok" | "warning" | "error";
export interface StagedRow { rowNo: number; raw: Record<string, string>; mapped: Record<string, unknown> | null; outcome: Outcome; messages: string[] }

export interface ImportType {
  code: "fuel_card_uk" | "fuel_card_ie" | "fx_rates" | MasterCode | FinanceCode | "reversal";
  /** made by the app, never uploaded */
  internal?: boolean;
  /** which half of the access matrix stages, approves and loads it */
  subject: "transaction" | "master";
  label: string;
  description: string;
  entityCode: string | null;
  provider: string | null;
  headers: string[];
  stage(db: pg.Pool | pg.PoolClient, rows: Record<string, string>[], who?: MasterWho): Promise<StagedRow[]>;
  /** finance: what a clerk needs as well as batch.stage_transaction (a Data IO operator stages any) */
  stageNeeds?: "purchase_invoice.enter" | "journal.post";
  /** finance: what its rows make, in the singular */
  documents?: "invoice" | "journal" | "reversal";
  /** finance: the company the file itself names */
  entityOf?(db: pg.Pool | pg.PoolClient, rows: Record<string, string>[]): Promise<string>;
  /** finance: number and post every document, inside the load's transaction */
  load?(c: pg.PoolClient, ctx: LoadContext, rows: LoadRow[]): Promise<Loaded>;
  /** master data: carry out one row, inside the load's transaction */
  apply?(c: pg.PoolClient, who: MasterWho, raw: Record<string, string>): Promise<Applied>;
  /** master data: a made-up file from the live data */
  sample?(db: pg.Pool): Promise<string>;
}

// ------------------------------------------------------------------ CSV
/** RFC 4180-style CSV: quoted fields, doubled quotes, CRLF or LF. Returns the header row and records keyed by it. */
export function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const out: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((x) => x.trim() !== "")) out.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) { row.push(field); if (row.some((x) => x.trim() !== "")) out.push(row); }
  const headers = (out.shift() ?? []).map((h) => h.trim());
  return { headers, rows: out.map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? "").trim()]))) };
}

export function toCsv(headers: string[], rows: (string | number)[][]): string {
  const esc = (v: string | number) => { const s = String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [headers.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\r\n") + "\r\n";
}

// ------------------------------------------------------------------ helpers
const num = (v: string | undefined) => (v === undefined || v.trim() === "" || !/^-?\d+(\.\d+)?$/.test(v.trim()) ? null : Number(v));
const r2 = (n: number) => Math.round(n * 100) / 100;

/** A London wall-clock date and time as an instant. */
export function londonInstant(isoDate: string, hm: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate) || !/^\d{1,2}:\d{2}$/.test(hm)) return null;
  const [h, m] = hm.split(":").map(Number) as [number, number];
  if (h > 23 || m > 59) return null;
  const guess = new Date(`${isoDate}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
  if (Number.isNaN(guess.getTime()) || guess.toISOString().slice(0, 10) !== isoDate) return null;
  const local = Number(guess.toLocaleString("en-GB", { timeZone: "Europe/London", hour: "2-digit", hour12: false }));
  return new Date(guess.getTime() - (((local - guess.getUTCHours()) + 24) % 24) * 3_600_000);
}
const ukDate = (s: string) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(s); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const isoDate = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);

const PRODUCTS: Record<string, { product: string; unit: string }> = {
  diesel: { product: "diesel", unit: "litre" }, petrol: { product: "petrol", unit: "litre" }, adblue: { product: "adblue", unit: "litre" },
  electricity: { product: "electricity", unit: "kWh" }, "ev charge": { product: "electricity", unit: "kWh" }, shop: { product: "shop", unit: "item" },
};

// ------------------------------------------------------------------ fuel cards
interface FuelLayout {
  card: string; date: string; dateFormat: "uk" | "iso"; time: string; site: string; postcode: string; product: string; quantity: string;
  unitPrice: string; net: string; vat: string; gross: string; reg: string; odometer: string; ref: string;
}

function fuelType(code: "fuel_card_uk" | "fuel_card_ie", label: string, provider: string, entityCode: string, currency: string, L: FuelLayout, description: string): ImportType {
  const headers = [L.card, L.date, L.time, L.site, L.postcode, L.product, L.quantity, L.unitPrice, L.net, L.vat, L.gross, L.reg, L.odometer, L.ref];
  return {
    code, label, description, subject: "transaction", entityCode, provider, headers,
    async stage(db, rows) {
      const cards = new Map((await db.query(
        `SELECT c.id, c.card_last4, c.status, c.van_id, v.registration FROM fm.fuel_cards c JOIN fm.vans v ON v.id = c.van_id WHERE c.provider = $1`, [provider])).rows
        .map((c) => [c.card_last4 as string, c]));
      const refs = rows.map((r) => r[L.ref] ?? "").filter(Boolean);
      const loaded = new Set((await db.query("SELECT provider_ref FROM fm.fuel_card_live WHERE provider = $1 AND provider_ref = ANY($2::text[])", [provider, refs])).rows.map((r) => r.provider_ref as string));
      // The latest mileage typed at the pump for each card, from what is already loaded.
      const lastOdo = new Map((await db.query(
        `SELECT DISTINCT ON (card_id) card_id, transacted_at, entered_odometer FROM fm.fuel_card_live
          WHERE provider = $1 AND entered_odometer IS NOT NULL ORDER BY card_id, transacted_at DESC`, [provider])).rows.map((r) => [r.card_id as string, r]));
      const seen = new Set<string>();
      const staged: StagedRow[] = rows.map((raw, i) => {
        const errors: string[] = [];
        const warnings: string[] = [];
        const missing = [L.card, L.date, L.time, L.site, L.product, L.quantity, L.net, L.vat, L.gross, L.ref].filter((h) => !raw[h]);
        if (missing.length) errors.push(`Missing ${missing.join(", ")}`);
        const last4 = /(\d{4})\s*$/.exec(raw[L.card] ?? "")?.[1] ?? "";
        const card = cards.get(last4);
        if (raw[L.card] && !card) errors.push(`Unknown fuel card ending ${last4 || "?"}`);
        else if (card?.status === "stopped") errors.push(`Fuel card ending ${last4} is stopped`);
        const date = L.dateFormat === "uk" ? ukDate(raw[L.date] ?? "") : isoDate(raw[L.date] ?? "");
        const at = date ? londonInstant(date, raw[L.time] ?? "") : null;
        if (raw[L.date] && raw[L.time] && !at) errors.push(`Date or time not understood (${raw[L.date]} ${raw[L.time]}; expected ${L.dateFormat === "uk" ? "dd/mm/yyyy" : "yyyy-mm-dd"} and hh:mm)`);
        else if (at && at.getTime() > Date.now() + 60_000) errors.push("Date is in the future");
        const p = PRODUCTS[(raw[L.product] ?? "").toLowerCase()];
        if (raw[L.product] && !p) errors.push(`Product "${raw[L.product]}" not recognised`);
        const qty = num(raw[L.quantity]), price = num(raw[L.unitPrice]), net = num(raw[L.net]), vat = num(raw[L.vat]), gross = num(raw[L.gross]);
        for (const [h, v] of [[L.quantity, qty], [L.net, net], [L.vat, vat], [L.gross, gross]] as const) if (raw[h] && v === null) errors.push(`${h} is not a number`);
        if (qty !== null && qty <= 0) errors.push(`${L.quantity} must be more than 0`);
        if (net !== null && vat !== null && gross !== null && Math.abs(net + vat - gross) > 0.01) errors.push(`Net ${net} + VAT ${vat} does not equal the total ${gross}`);
        const ref = raw[L.ref] ?? "";
        if (ref && loaded.has(ref)) errors.push(`Transaction ${ref} is already loaded (duplicate)`);
        else if (ref && seen.has(ref)) errors.push(`Transaction ${ref} appears twice in this file`);
        seen.add(ref);
        // Warnings: loaded, but kept for the checks in fleet slice F3.
        const reg = (raw[L.reg] ?? "").toUpperCase().replace(/\s+/g, " ").trim();
        if (card && reg && reg.replace(/[\s-]/g, "") !== String(card.registration).replace(/[\s-]/g, "")) warnings.push(`Registration typed at the pump (${reg}) is not the card's van (${card.registration})`);
        const odo = num(raw[L.odometer]);
        const prev = card ? lastOdo.get(card.id) : undefined;
        if (card && odo !== null && prev && at && new Date(prev.transacted_at) < at && odo < Number(prev.entered_odometer)) warnings.push(`Mileage typed (${odo}) is lower than last time (${prev.entered_odometer})`);
        if (card && at && odo !== null) lastOdo.set(card.id, { card_id: card.id, transacted_at: at, entered_odometer: odo });
        const ok = errors.length === 0;
        return {
          rowNo: i + 1, raw, outcome: ok ? (warnings.length ? "warning" : "ok") : "error", messages: [...errors, ...warnings],
          mapped: ok && card && at && p ? {
            provider, provider_ref: ref, card_id: card.id, van_id: card.van_id, currency, transacted_at: at.toISOString(), site_name: raw[L.site], site_postcode: raw[L.postcode] || null,
            product: p.product, unit: p.unit, quantity: qty, unit_price: price ?? (qty ? r2((gross ?? 0) / qty) : 0), net, vat, gross,
            entered_registration: reg || null, entered_odometer: odo === null ? null : Math.round(odo),
          } : null,
        };
      });
      return staged;
    },
  };
}

export const FUEL_UK_LAYOUT: FuelLayout = { card: "Card Number", date: "Transaction Date", dateFormat: "uk", time: "Time", site: "Site", postcode: "Site Postcode", product: "Product", quantity: "Quantity", unitPrice: "Unit Price", net: "Net", vat: "VAT", gross: "Gross", reg: "Vehicle Reg", odometer: "Odometer", ref: "Transaction Ref" };
export const FUEL_IE_LAYOUT: FuelLayout = { card: "Card", date: "Date", dateFormat: "iso", time: "Time", site: "Station", postcode: "Eircode", product: "Product", quantity: "Litres/Units", unitPrice: "Price", net: "Net (EUR)", vat: "VAT (EUR)", gross: "Total (EUR)", reg: "Reg", odometer: "Odometer", ref: "Reference" };
export const PROVIDERS = { uk: "Northway Fuel Services", ie: "Lirra Fuel Cards" } as const;

// ------------------------------------------------------------------ exchange rates
const fxType: ImportType = {
  code: "fx_rates", label: "Exchange rates (EUR to GBP)", subject: "transaction", entityCode: null, provider: null,
  description: "Daily reference rates, one row per day: Date (yyyy-mm-dd), Base (EUR), Quote (GBP), Rate.",
  headers: ["Date", "Base", "Quote", "Rate"],
  async stage(db, rows) {
    // Only real calendar dates go to the database (2026-13-01 is reported as an error, not looked up).
    const dates = rows.map((r) => r.Date ?? "").filter((d) => isoDate(d) && londonInstant(d, "12:00"));
    const have = new Set((await db.query("SELECT rate_date::text d FROM fm.fx_rates WHERE from_currency = 'EUR' AND to_currency = 'GBP' AND rate_date = ANY($1::date[])", [dates])).rows.map((r) => r.d as string));
    const seen = new Set<string>();
    return rows.map((raw, i) => {
      const errors: string[] = [];
      const d = isoDate(raw.Date ?? "");
      if (!d || !londonInstant(d, "12:00")) errors.push(`Date "${raw.Date ?? ""}" not understood (expected yyyy-mm-dd)`);
      if ((raw.Base ?? "").toUpperCase() !== "EUR" || (raw.Quote ?? "").toUpperCase() !== "GBP") errors.push("Only EUR to GBP rates are imported");
      const rate = num(raw.Rate);
      if (rate === null) errors.push("Rate is not a number");
      else if (rate < 0.5 || rate > 1.5) errors.push(`Rate ${rate} is outside the sensible range (0.5 to 1.5)`);
      if (d && have.has(d)) errors.push(`A rate for ${d} is already loaded`);
      else if (d && seen.has(d)) errors.push(`${d} appears twice in this file`);
      if (d) seen.add(d);
      const ok = errors.length === 0;
      return { rowNo: i + 1, raw, outcome: ok ? "ok" : "error", messages: errors, mapped: ok ? { rate_date: d, from_currency: "EUR", to_currency: "GBP", rate } : null };
    });
  },
};

export const IMPORT_TYPES: ImportType[] = [
  fuelType("fuel_card_uk", "Fuel card transactions (UK)", PROVIDERS.uk, "NGFM-UK", "GBP", FUEL_UK_LAYOUT, `${PROVIDERS.uk} statement, in pounds: one row per transaction. Dates dd/mm/yyyy.`),
  fuelType("fuel_card_ie", "Fuel card transactions (Ireland)", PROVIDERS.ie, "NGFM-IE", "EUR", FUEL_IE_LAYOUT, `${PROVIDERS.ie} statement, in euro: one row per transaction. Dates yyyy-mm-dd.`),
  fxType,
  ...financeTypes(),
  reversalType(),
  ...masterTypes(),
];
export const importType = (code: string) => IMPORT_TYPES.find((t) => t.code === code);
