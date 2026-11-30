// Data IO: upload, stage and check, then a second person approves (the good rows are loaded) or rejects. Every step
// is in the append-only, hash-chained import log (import_events). The file is kept exactly as received.
import { ACCOUNT, COST_CENTRE, post, supplierCode } from "../ledger/post.js";
import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";
import { importType, IMPORT_TYPES, parseCsv, PROVIDERS, toCsv, FUEL_IE_LAYOUT, FUEL_UK_LAYOUT, type ImportType, type StagedRow } from "./types.js";

export interface ImportActor { id: string; name: string; role: string; entityId: string | null; device: string; canStage: boolean; canApprove: boolean }

// From the access matrix: who stages a transaction file (Data IO operator, AP, AR and GL clerks) and who approves it
// (Finance supervisor or director). The loader roles and the separate load step come with Data IO version 3.
const CAPS = "fm.can(u.id, 'batch.stage_transaction') IS NOT NULL AS can_stage, fm.can(u.id, 'batch.approve_transaction') IS NOT NULL AS can_approve";

/** People who may stage or approve imports (the demo picker). */
export async function importPeople(db: pg.Pool) {
  const r = await db.query(
    `SELECT * FROM (SELECT u.id, u.display_name, u.role, e.code AS entity_code, ${CAPS} FROM fm.users u LEFT JOIN fm.legal_entities e ON e.id = u.entity_id WHERE u.is_active) x
      WHERE can_stage OR can_approve ORDER BY entity_code DESC NULLS LAST, can_approve, display_name`);
  return r.rows.map((u) => ({ id: u.id as string, name: u.display_name as string, role: u.role as string, entityCode: (u.entity_code as string | null) ?? null, canStage: u.can_stage as boolean, canApprove: u.can_approve as boolean }));
}

export async function importActor(db: pg.Pool | pg.PoolClient, userId: unknown, device: string): Promise<ImportActor> {
  if (typeof userId !== "string" || !/^[0-9a-f-]{36}$/.test(userId)) throw new JourneyError("Choose who is acting", 400);
  const r = (await db.query(`SELECT u.id, u.display_name, u.role, u.entity_id, ${CAPS} FROM fm.users u WHERE u.id = $1`, [userId])).rows[0];
  if (!r || (!r.can_stage && !r.can_approve)) throw new JourneyError("Only people who stage or approve transaction batches can use imports", 403);
  return { id: r.id, name: r.display_name, role: r.role, entityId: r.entity_id, device, canStage: r.can_stage, canApprove: r.can_approve };
}

async function logEvent(c: pg.PoolClient, batchId: string, type: string, actor: ImportActor, payload: Record<string, unknown>) {
  await c.query(
    `INSERT INTO fm.import_events (batch_id, event_type, occurred_at, user_id, device_id, idempotency_key, payload) VALUES ($1, $2, now(), $3, $4, $5, $6)`,
    [batchId, type, actor.id, actor.device, `${actor.device}:${randomUUID()}`, JSON.stringify(payload)]);
}

async function entityOf(c: pg.Pool | pg.PoolClient, t: ImportType): Promise<string | null> {
  return t.entityCode ? ((await c.query("SELECT id FROM fm.legal_entities WHERE code = $1", [t.entityCode])).rows[0]?.id ?? null) : null;
}

function checkCompany(actor: ImportActor, entityId: string | null) {
  if (entityId && actor.entityId && actor.entityId !== entityId) throw new JourneyError("This file belongs to the other company: someone from that company must handle it", 403);
}

/** Upload: keep the file, map and check every row, and stage it for a second person to approve. */
export async function stageImport(pool: pg.Pool, actor: ImportActor, input: { type: string; fileName: string; content: string }) {
  if (!actor.canStage) throw new JourneyError("Staging a file needs the Data IO operator role (or an AP, AR or GL clerk)", 403);
  const t = importType(input.type);
  if (!t) throw new JourneyError("Choose what kind of file this is", 400);
  const fileName = String(input.fileName ?? "").trim().slice(0, 200) || "upload.csv";
  const bytes = Buffer.from(String(input.content ?? ""), "utf8");
  if (bytes.length === 0) throw new JourneyError("The file is empty", 400);
  if (bytes.length > 5_000_000) throw new JourneyError("Files up to 5 MB, please", 400);
  const { headers, rows } = parseCsv(bytes.toString("utf8"));
  const missing = t.headers.filter((h) => !headers.includes(h));
  if (missing.length) throw new JourneyError(`This doesn't look like a "${t.label}" file: missing column${missing.length > 1 ? "s" : ""} ${missing.join(", ")}`, 422);
  if (!rows.length) throw new JourneyError("The file has a header but no rows", 422);
  if (rows.length > 20_000) throw new JourneyError("Up to 20,000 rows per file, please", 422);
  const entityId = await entityOf(pool, t);
  checkCompany(actor, entityId);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(hashtext('fm.import_reference'))");
    const staged = await t.stage(c, rows);
    const count = (o: StagedRow["outcome"]) => staged.filter((r) => r.outcome === o).length;
    const n = (await c.query("SELECT coalesce(max(substr(reference, 5)::int), 0) + 1 AS n FROM fm.import_batches")).rows[0].n as number;
    const reference = `IMP-${String(n).padStart(6, "0")}`;
    const id = randomUUID();
    await c.query(
      `INSERT INTO fm.import_batches (id, reference, import_type, entity_id, file_name, file_sha256, status, row_count, ok_rows, warning_rows, error_rows, uploaded_by, uploaded_device)
       VALUES ($1, $2, $3, $4, $5, $6, 'staged', $7, $8, $9, $10, $11, $12)`,
      [id, reference, t.code, entityId, fileName, sha, staged.length, count("ok"), count("warning"), count("error"), actor.id, actor.device]);
    await c.query("INSERT INTO fm.import_files (batch_id, mime_type, size_bytes, sha256, content) VALUES ($1, 'text/csv', $2, $3, $4)", [id, bytes.length, sha, bytes]);
    for (let i = 0; i < staged.length; i += 1000) {
      const chunk = staged.slice(i, i + 1000);
      await c.query(
        `INSERT INTO fm.import_rows (batch_id, row_no, raw, mapped, outcome, messages)
         SELECT $1, * FROM unnest($2::int[], $3::jsonb[], $4::jsonb[], $5::text[], $6::jsonb[])`,
        [id, chunk.map((r) => r.rowNo), chunk.map((r) => JSON.stringify(r.raw)), chunk.map((r) => (r.mapped ? JSON.stringify(r.mapped) : null)), chunk.map((r) => r.outcome), chunk.map((r) => JSON.stringify(r.messages))]);
    }
    await logEvent(c, id, "uploaded", actor, { file_name: fileName, file_sha256: sha, rows: staged.length, ok: count("ok"), warnings: count("warning"), errors: count("error") });
    await c.query("COMMIT");
    return { id, reference, rows: staged.length, ok: count("ok"), warnings: count("warning"), errors: count("error") };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** A second person approves: the rows without errors are loaded, the totals posted, and the log updated. */
export async function approveImport(pool: pg.Pool, actor: ImportActor, batchId: string) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const b = (await c.query("SELECT * FROM fm.import_batches WHERE id = $1 FOR UPDATE", [batchId])).rows[0];
    if (!b) throw new JourneyError("Import not found", 404);
    if (b.status !== "staged") throw new JourneyError(`${b.reference} has already been ${b.status}`, 409);
    if (b.uploaded_by === actor.id) throw new JourneyError("You uploaded this file, so someone else must approve it", 409);
    if (!actor.canApprove) throw new JourneyError("Approving a batch needs a Finance supervisor or director", 403);
    checkCompany(actor, b.entity_id);
    const rows = (await c.query("SELECT row_no, mapped FROM fm.import_rows WHERE batch_id = $1 AND outcome <> 'error' ORDER BY row_no", [batchId])).rows;
    let net = 0, vat = 0, gross = 0;
    if (b.import_type === "fx_rates") {
      for (const r of rows) {
        await c.query("INSERT INTO fm.fx_rates (rate_date, from_currency, to_currency, rate, source, import_batch_id) VALUES ($1, $2, $3, $4, $5, $6)",
          [r.mapped.rate_date, r.mapped.from_currency, r.mapped.to_currency, r.mapped.rate, `Import ${b.reference}`, batchId]);
      }
    } else {
      for (const r of rows) {
        const m = r.mapped;
        await c.query(
          `INSERT INTO fm.fuel_card_transactions (provider, provider_ref, card_id, van_id, entity_id, currency, transacted_at, site_name, site_postcode, product, quantity, unit, unit_price, net, vat, gross,
                                                  entered_registration, entered_odometer, import_batch_id, row_no)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
          [m.provider, m.provider_ref, m.card_id, m.van_id, b.entity_id, m.currency, m.transacted_at, m.site_name, m.site_postcode, m.product, m.quantity, m.unit, m.unit_price, m.net, m.vat, m.gross,
            m.entered_registration, m.entered_odometer, batchId, r.row_no]);
        net += Number(m.net); vat += Number(m.vat); gross += Number(m.gross);
      }
      if (rows.length) {
        const t = importType(b.import_type);
        // Fuel is a cost of each van's depot; the whole statement is owed to the card provider.
        const supplier = await supplierCode(c, { purpose: "fuel", entityId: b.entity_id as string });
        if (!supplier) throw new JourneyError("The fuel card provider is not linked to an organisation in the registry", 409);
        const byDepot = (await c.query(
          "SELECT fm.depot_location(v.depot) AS location, sum(f.net) AS net FROM fm.fuel_card_transactions f JOIN fm.vans v ON v.id = f.van_id WHERE f.import_batch_id = $1 GROUP BY 1 ORDER BY 1", [batchId])).rows;
        await post(c, {
          reason: `Fuel card statement ${b.reference} (${t?.provider ?? "provider"}, ${rows.length} transactions)`, userId: actor.id, deviceId: actor.device, entityId: b.entity_id as string,
          lines: [
            ...byDepot.map((x) => ({ account: ACCOUNT.fuel, debit: x.net as string, costCentre: COST_CENTRE.fleet, location: x.location as string })),
            { account: ACCOUNT.vatInput, debit: vat },
            { account: ACCOUNT.creditors, credit: gross, subAnalysis: supplier },
          ],
        });
      }
    }
    await c.query("UPDATE fm.import_rows SET loaded = true WHERE batch_id = $1 AND outcome <> 'error'", [batchId]);
    await c.query("UPDATE fm.import_batches SET status = 'loaded', loaded_rows = $2, decided_by = $3, decided_at = now(), decided_device = $4 WHERE id = $1", [batchId, rows.length, actor.id, actor.device]);
    await logEvent(c, batchId, "approved", actor, {});
    await logEvent(c, batchId, "loaded", actor, { loaded: rows.length, rejected: Number(b.error_rows), ...(b.import_type === "fx_rates" ? {} : { net: Math.round(net * 100) / 100, vat: Math.round(vat * 100) / 100, gross: Math.round(gross * 100) / 100 }) });
    await c.query("COMMIT");
    return { reference: b.reference as string, loaded: rows.length, rejected: Number(b.error_rows) };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

/** A second person rejects the whole import, with a reason. Nothing is loaded; the file and rows stay on record. */
export async function rejectImport(pool: pg.Pool, actor: ImportActor, batchId: string, note: string) {
  const reason = String(note ?? "").trim();
  if (reason.length < 5) throw new JourneyError("Say why the import is rejected (a few words)", 422);
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const b = (await c.query("SELECT * FROM fm.import_batches WHERE id = $1 FOR UPDATE", [batchId])).rows[0];
    if (!b) throw new JourneyError("Import not found", 404);
    if (b.status !== "staged") throw new JourneyError(`${b.reference} has already been ${b.status}`, 409);
    if (b.uploaded_by === actor.id) throw new JourneyError("You uploaded this file, so someone else must decide on it", 409);
    if (!actor.canApprove) throw new JourneyError("Rejecting a batch needs a Finance supervisor or director", 403);
    checkCompany(actor, b.entity_id);
    await c.query("UPDATE fm.import_batches SET status = 'rejected', decided_by = $2, decided_at = now(), decided_device = $3, decision_note = $4 WHERE id = $1", [batchId, actor.id, actor.device, reason.slice(0, 500)]);
    await logEvent(c, batchId, "rejected", actor, { reason: reason.slice(0, 500) });
    await c.query("COMMIT");
    return { reference: b.reference as string };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
}

const BATCH_SELECT = `
  SELECT b.*, ub.display_name AS uploaded_by_name, db.display_name AS decided_by_name, e.code AS entity_code
    FROM fm.import_batches b JOIN fm.users ub ON ub.id = b.uploaded_by LEFT JOIN fm.users db ON db.id = b.decided_by
    LEFT JOIN fm.legal_entities e ON e.id = b.entity_id`;

const shapeBatch = (b: Record<string, unknown>) => ({
  id: b.id as string, reference: b.reference as string, type: b.import_type as string, typeLabel: importType(String(b.import_type))?.label ?? String(b.import_type),
  entityCode: (b.entity_code as string | null) ?? null, fileName: b.file_name as string, fileSha256: b.file_sha256 as string, status: b.status as string,
  rows: Number(b.row_count), ok: Number(b.ok_rows), warnings: Number(b.warning_rows), errors: Number(b.error_rows), loaded: b.loaded_rows === null ? null : Number(b.loaded_rows),
  uploadedBy: b.uploaded_by_name as string, uploadedById: b.uploaded_by as string, uploadedAt: (b.uploaded_at as Date).toISOString(),
  decidedBy: (b.decided_by_name as string | null) ?? null, decidedAt: b.decided_at ? (b.decided_at as Date).toISOString() : null, decisionNote: (b.decision_note as string | null) ?? null,
});

export async function listImports(db: pg.Pool) {
  const r = await db.query(`${BATCH_SELECT} ORDER BY b.uploaded_at DESC LIMIT 60`);
  return { imports: r.rows.map(shapeBatch), types: IMPORT_TYPES.map((t) => ({ code: t.code, label: t.label, description: t.description, headers: t.headers, entityCode: t.entityCode })) };
}

export async function importDetail(db: pg.Pool, id: string, filter: string, offset: number) {
  const b = (await db.query(`${BATCH_SELECT} WHERE b.id = $1`, [id])).rows[0];
  if (!b) throw new JourneyError("Import not found", 404);
  const where = filter === "error" || filter === "warning" || filter === "ok" ? "AND outcome = $2" : "";
  const params: unknown[] = where ? [id, filter] : [id];
  const [rows, total, events] = await Promise.all([
    db.query(`SELECT row_no, raw, outcome, messages, loaded FROM fm.import_rows WHERE batch_id = $1 ${where} ORDER BY CASE outcome WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, row_no LIMIT 50 OFFSET ${Math.max(0, offset | 0)}`, params),
    db.query(`SELECT count(*)::int n FROM fm.import_rows WHERE batch_id = $1 ${where}`, params),
    db.query(`SELECT e.seq, e.event_type, e.occurred_at, e.payload, e.hash, e.device_id, u.display_name AS who FROM fm.import_events e JOIN fm.users u ON u.id = e.user_id WHERE e.batch_id = $1 ORDER BY e.seq`, [id]),
  ]);
  const t = importType(String(b.import_type));
  return {
    import: shapeBatch(b), headers: t?.headers ?? [],
    rows: rows.rows.map((r) => ({ rowNo: r.row_no as number, raw: r.raw as Record<string, string>, outcome: r.outcome as string, messages: r.messages as string[], loaded: r.loaded as boolean })),
    totalRows: total.rows[0].n as number,
    log: events.rows.map((e) => ({ seq: Number(e.seq), type: e.event_type as string, at: (e.occurred_at as Date).toISOString(), who: e.who as string, device: e.device_id as string, payload: e.payload, hash: e.hash as string })),
  };
}

export async function importFile(db: pg.Pool, id: string) {
  return (await db.query("SELECT f.content, f.sha256, b.file_name FROM fm.import_files f JOIN fm.import_batches b ON b.id = f.batch_id WHERE f.batch_id = $1", [id])).rows[0] as { content: Buffer; sha256: string; file_name: string } | undefined;
}

// ------------------------------------------------------------------ sample files (made from the live data)

const londonParts = (d: Date) => {
  const iso = d.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const hm = d.toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });
  return { iso, hm, uk: `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` };
};

/**
 * A sample file to try an import with: this week's transactions for some real cards (so the card numbers and dates
 * match the data), plus a few bad rows to show the checks: an unknown card, a duplicate, a bad date, totals that don't
 * add up, a registration typed wrongly and a mileage that goes backwards.
 */
export async function sampleFile(db: pg.Pool, type: string): Promise<{ fileName: string; csv: string }> {
  const t = importType(type);
  if (!t) throw new JourneyError("Unknown import type", 404);
  const now = new Date();
  if (t.code === "fx_rates") {
    const last = (await db.query("SELECT max(rate_date)::text d, (SELECT rate FROM fm.fx_rates ORDER BY rate_date DESC LIMIT 1) r FROM fm.fx_rates")).rows[0];
    const rows: (string | number)[][] = [];
    let rate = Number(last.r ?? 0.85);
    for (let i = 1; i <= 5; i++) {
      const d = new Date(Date.parse(`${last.d}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
      rate = Math.round((rate + (Math.random() - 0.5) * 0.004) * 1e6) / 1e6;
      rows.push([d, "EUR", "GBP", rate.toFixed(6)]);
    }
    rows.push([String(last.d), "EUR", "GBP", Number(last.r).toFixed(6)]); // already loaded
    rows.push(["2026-13-01", "EUR", "GBP", "0.851000"]); // bad date
    return { fileName: `reference-rates-${londonParts(now).iso}.csv`, csv: toCsv(t.headers, rows) };
  }
  const ie = t.code === "fuel_card_ie";
  const L = ie ? FUEL_IE_LAYOUT : FUEL_UK_LAYOUT;
  const provider = ie ? PROVIDERS.ie : PROVIDERS.uk;
  const cards = (await db.query(
    `SELECT c.card_last4, v.registration, m.powertrain,
            (SELECT max(entered_odometer) FROM fm.fuel_card_transactions x WHERE x.card_id = c.id) AS odo,
            (SELECT max(provider_ref) FROM fm.fuel_card_transactions x WHERE x.provider = c.provider) AS last_ref,
            (SELECT jsonb_build_object('name', s.name, 'postcode', s.postcode) FROM fm.fuel_stations s
              WHERE s.provider = c.provider AND (m.powertrain <> 'electric' OR 'electricity' = ANY(s.sells))
              ORDER BY fm.distance_m(s.latitude, s.longitude, e.home_latitude, e.home_longitude) LIMIT 1) AS station
       FROM fm.fuel_cards c JOIN fm.vans v ON v.id = c.van_id LEFT JOIN fm.vehicle_models m ON m.id = v.model_id
       JOIN fm.van_assignments a ON a.van_id = v.id AND a.ends_on IS NULL JOIN fm.engineers e ON e.id = a.engineer_id
      WHERE c.provider = $1 AND c.status = 'active' AND v.status = 'in_use' ORDER BY c.card_last4 LIMIT ${ie ? 3 : 24}`, [provider])).rows;
  const vatRate = ie ? 0.23 : 0.2;
  const rows: (string | number)[][] = [];
  const refBase = Date.now() % 1_000_000;
  const at = (k: number) => new Date(now.getTime() - (k % 5) * 86_400_000 - (k % 7) * 3_600_000 - 2 * 3_600_000);
  // Each purchase at the forecourt nearest the engineer's home (from the provider's list in fuel_stations).
  const stationOf = (card: Record<string, unknown>) => (card.station as { name: string; postcode: string } | null) ?? { name: ie ? "Naas Road Service Station" : "Ring Road Service Station, Leeds", postcode: "" };
  cards.forEach((card, k) => {
    const p = londonParts(at(k));
    const electric = card.powertrain === "electric";
    const qty = electric ? 24 + (k % 9) : 48 + (k % 17);
    const price = electric ? (ie ? 0.62 : 0.69) : ie ? 1.749 : 1.459;
    const gross = Math.round(qty * price * 100) / 100;
    const net = Math.round((gross / (1 + vatRate)) * 100) / 100;
    const vat = Math.round((gross - net) * 100) / 100;
    const odo = Number(card.odo ?? 20000) + 300 + k * 7;
    const st = stationOf(card);
    rows.push([`************${card.card_last4}`, ie ? p.iso : p.uk, p.hm, st.name, st.postcode, electric ? "Electricity" : "Diesel",
      qty.toFixed(2), price.toFixed(3), net.toFixed(2), vat.toFixed(2), gross.toFixed(2), String(card.registration), odo, `${ie ? "LIR" : "NWF"}-S${refBase + k}`]);
  });
  // Rows that show the checks.
  const first = rows[0];
  if (first) {
    rows.push(["************0000", first[1]!, first[2]!, String(first[3]), "", "Diesel", "40.00", "1.459", "48.63", "9.73", "58.36", "", "", `${ie ? "LIR" : "NWF"}-S${refBase + 900}`]);      // unknown card
    rows.push([...first]);                                                                                                                                                                 // duplicate in the file
    rows.push([first[0]!, "31/02/2026", "09:00", String(first[3]), "", "Diesel", "45.00", "1.459", "54.71", "10.94", "65.65", "", "", `${ie ? "LIR" : "NWF"}-S${refBase + 901}`]);             // bad date
    rows.push([first[0]!, first[1]!, first[2]!, String(first[3]), "", "AdBlue", "10.00", "0.899", "7.49", "1.50", "9.99", "", "", `${ie ? "LIR" : "NWF"}-S${refBase + 902}`]);                  // totals don't add up
    const second = rows[1];
    if (second) rows.push([second[0]!, second[1]!, second[2]!, String(second[3]), "", "Diesel", "30.00", "1.459", "36.48", "7.30", "43.78", "XX99 ZZZ", Number(second[12]) - 5000, `${ie ? "LIR" : "NWF"}-S${refBase + 903}`]); // wrong reg, mileage backwards
  }
  if (ie) rows.forEach((r) => { if (r[1] === "31/02/2026") r[1] = "2026-02-31"; });
  return { fileName: `${ie ? "lirra" : "northway"}-statement-${londonParts(now).iso}.csv`, csv: toCsv(t.headers, rows) };
}


