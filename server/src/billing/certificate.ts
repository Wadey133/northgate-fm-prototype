// Generates the visit certificate (PDF) from the job's recorded events and files it to the site's record,
// in the same transaction as the sign-off. The PDF's SHA-256 is stored with it.
import { createHash, randomUUID } from "node:crypto";
import PDFDocument from "pdfkit";
import type pg from "pg";
import { BRAND, MARK_SHAPES, MARK_TILE_RADIUS } from "../../../web/src/brand/mark.js";

const DOC_TYPES: Record<string, { type: string; title: string }> = {
  boiler: { type: "boiler_service_record", title: "Boiler service and repair record" },
  water_heater: { type: "legionella_record", title: "Hot water and legionella control record" },
  chiller: { type: "fgas_record", title: "Refrigeration and F-Gas record" },
};
const DEFAULT_TYPE = { type: "service_record", title: "Plant service record" };

const METRIC_LABEL: Record<string, string> = {
  flow_temp_c: "Flow temperature", return_temp_c: "Return temperature", system_pressure_bar: "System pressure",
  chw_flow_temp_c: "Chilled water flow", vibration_mm_s: "Vibration", supply_air_temp_c: "Supply air",
  filter_dp_pa: "Filter pressure drop", stored_temp_c: "Stored temperature",
};

const INK = BRAND.nightSlate;
const TEAL = BRAND.deepTeal;
const MUTED = "#5b6676";

/** The brand mark (web/src/brand/mark.ts), drawn as vectors at (x, y), size points square. */
function drawMark(doc: PDFKit.PDFDocument, x: number, y: number, size: number) {
  doc.save().translate(x, y).scale(size / 100);
  doc.roundedRect(0, 0, 100, 100, MARK_TILE_RADIUS).fill(BRAND.navy);
  for (const s of MARK_SHAPES) {
    doc.fillOpacity(s.opacity ?? 1).strokeOpacity(s.opacity ?? 1);
    if (s.kind === "rect") doc.roundedRect(s.x, s.y, s.w, s.h, s.r).fill(BRAND[s.fill]);
    else if (s.stroke) doc.path(s.d).lineWidth(s.width ?? 1).lineCap("round").stroke(BRAND[s.stroke]);
    else doc.path(s.d).fill(BRAND[s.fill ?? "sandstone"]);
  }
  doc.fillOpacity(1).strokeOpacity(1).restore();
}

const fmt = (d: Date | string | null | undefined) =>
  d ? new Date(d).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "–";

export async function fileCertificate(client: pg.PoolClient, jobId: string, sourceEventId: string, userId: string, deviceId: string) {
  const j = (await client.query(
    `SELECT j.id, j.reference, j.title, j.job_type, j.site_id, j.asset_id, s.name AS site_name, c.organisation_name AS customer,
            l.building_name, l.street, l.locality, l.town, l.postcode, l.uprn,
            a.tag, a.name AS asset_name, a.asset_type, a.make, a.model, a.serial_number, a.install_date, a.condition_grade, a.location AS asset_location,
            u.display_name AS engineer, e.id AS engineer_id
       FROM fm.jobs j JOIN fm.sites s ON s.id = j.site_id JOIN fm.customers c ON c.id = s.customer_id
       LEFT JOIN fm.site_address_lookup l ON l.uprn = s.uprn JOIN fm.assets a ON a.id = j.asset_id
       JOIN fm.engineers e ON e.id = j.scheduled_engineer_id JOIN fm.users u ON u.id = e.user_id
      WHERE j.id = $1`, [jobId])).rows[0];
  if (!j) throw new Error("Job not found for certificate");
  const docType = DOC_TYPES[j.asset_type as string] ?? DEFAULT_TYPE;

  // One connection inside the sign-off transaction: queries run one after another, not in parallel.
  const events = await client.query("SELECT seq, event_type, occurred_at, payload, hash FROM fm.job_events WHERE job_id = $1 ORDER BY seq", [jobId]);
  const certs = await client.query("SELECT cert_type, reference, expires_on FROM fm.engineer_certifications WHERE engineer_id = $1 AND expires_on >= current_date", [j.engineer_id]);
  const checklists = await client.query(
    `SELECT t.phase, t.name, t.items, r.answers FROM fm.checklist_responses r JOIN fm.checklist_templates t ON t.id = r.template_id
      WHERE r.job_id = $1 ORDER BY r.completed_at`, [jobId]);
  const signature = await client.query("SELECT content FROM fm.job_attachments WHERE job_id = $1 AND kind = 'signature' ORDER BY created_at DESC LIMIT 1", [jobId]);
  const ev = events.rows as { seq: number; event_type: string; occurred_at: Date; payload: Record<string, unknown>; hash: string }[];
  const first = (t: string) => ev.find((e) => e.event_type === t);
  const signed = ev.find((e) => e.event_type === "signed_off");
  const certFor = (t: string) => certs.rows.find((c) => c.cert_type === t);
  const reference = `CERT-${j.reference}-V1`;

  const pdf = await renderPdf((doc) => {
    // Header band
    doc.rect(0, 0, doc.page.width, 78).fill(INK);
    drawMark(doc, 36, 19, 40);
    doc.font("Helvetica-Bold").fontSize(15).fillColor("#ffffff").text("NORTHGATE ", 86, 26, { continued: true, characterSpacing: 0.4 }).fillColor(BRAND.teal).text("FM");
    doc.font("Helvetica-Bold").fontSize(6.5).fillColor("#93a4b5").text("FACILITIES MANAGEMENT", 86, 45, { characterSpacing: 1.6 });
    doc.font("Helvetica").fontSize(9).fillColor("#b6c2d1").text(reference, 300, 26, { width: 255, align: "right" });
    doc.font("Helvetica-Bold").fontSize(12).fillColor("#ffffff").text(docType.title, 300, 40, { width: 255, align: "right" });
    doc.y = 100;

    const section = (title: string) => {
      doc.moveDown(0.6).font("Helvetica-Bold").fontSize(8.5).fillColor(TEAL).text(title.toUpperCase(), 40, doc.y, { characterSpacing: 0.8 });
      doc.moveTo(40, doc.y + 3).lineTo(555, doc.y + 3).lineWidth(0.5).strokeColor("#d7dde5").stroke();
      doc.moveDown(0.5);
    };
    const rows = (pairs: [string, string][]) => {
      for (const [k, v] of pairs) {
        const y = doc.y;
        doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(k, 40, y, { width: 140 });
        doc.font("Helvetica").fontSize(9.5).fillColor(INK).text(v || "–", 185, y, { width: 370 });
        doc.moveDown(0.25);
      }
    };

    section("Site");
    rows([
      ["Site", j.site_name], ["Customer", j.customer],
      ["Address", [j.building_name, j.street, j.locality, j.town, j.postcode].filter(Boolean).join(", ") || "Not verified yet (recorded by map pin)"], ["UPRN", j.uprn ?? "Not verified yet"],
    ]);
    section("Asset");
    rows([
      ["Asset", `${j.tag} · ${j.asset_name}`], ["Make and model", `${j.make} ${j.model}`], ["Serial number", j.serial_number],
      ["Location", j.asset_location], ["Installed", new Date(j.install_date).getFullYear().toString()], ["Condition grade", j.condition_grade],
    ]);
    section("Visit");
    const gas = certFor("gas_safe");
    const fgas = certFor("f_gas_cat1");
    const leg = certFor("legionella_control");
    rows([
      ["Job", `${j.reference} · ${j.title} (${j.job_type})`],
      ["Engineer", j.engineer],
      ...(j.asset_type === "boiler" && gas ? [["Gas Safe registration", `${gas.reference} (valid to ${new Date(gas.expires_on).toLocaleDateString("en-GB")})`] as [string, string]] : []),
      ...(j.asset_type === "chiller" && fgas ? [["F-Gas certificate", fgas.reference] as [string, string]] : []),
      ...(j.asset_type === "water_heater" && leg ? [["Legionella control", leg.reference] as [string, string]] : []),
      ["Arrived", fmt(first("arrived")?.occurred_at)],
      ["Work", `${fmt(first("work_start")?.occurred_at)} to ${fmt(first("work_end")?.occurred_at)}`],
    ]);

    section("Safety and completion checks");
    for (const c of checklists.rows) {
      if (c.phase === "pre_journey") continue;
      doc.font("Helvetica-Bold").fontSize(9).fillColor(INK).text(c.name, 40, doc.y);
      for (const item of c.items as { key: string; label: string }[]) {
        const ok = (c.answers as Record<string, boolean>)[item.key] === true;
        const y = doc.y;
        doc.font("Helvetica").fontSize(9).fillColor(INK).text(item.label, 52, y, { width: 420 });
        doc.font("Helvetica-Bold").fillColor(ok ? TEAL : "#c2334a").text(ok ? "PASS" : "NOT DONE", 480, y, { width: 75, align: "right" });
      }
      doc.moveDown(0.3);
    }

    const readings = ev.filter((e) => e.event_type === "reading_recorded");
    if (readings.length) {
      section("Readings");
      rows(readings.map((r) => [METRIC_LABEL[String(r.payload.metric)] ?? String(r.payload.metric), `${String(r.payload.value)} ${String(r.payload.unit ?? "")}  (${fmt(r.occurred_at)})`]));
    }
    const parts = ev.filter((e) => e.event_type === "part_used");
    section("Parts fitted");
    rows(parts.length ? parts.map((p) => [String(p.payload.catalogue_code), `Quantity ${String(p.payload.quantity)}`]) : [["Parts", "None"]]);
    const notes = ev.filter((e) => e.event_type === "note_added" || (e.event_type === "work_end" && e.payload.notes));
    if (notes.length) {
      section("Engineer's notes");
      for (const n of notes) doc.font("Helvetica").fontSize(9.5).fillColor(INK).text(String(n.payload.text ?? n.payload.notes), 40, doc.y, { width: 515 }).moveDown(0.3);
    }

    section("Customer sign-off");
    rows([["Signed by", String(signed?.payload.customer_name ?? "")], ["Signed at", fmt(signed?.occurred_at)]]);
    const sig = signature.rows[0]?.content as Buffer | undefined;
    if (sig) {
      try {
        // Signatures are stored in dark ink on a transparent background; a light frame keeps older light-ink ones visible too.
        const y = doc.y + 2;
        doc.roundedRect(185, y, 220, 70, 6).lineWidth(0.5).fillAndStroke("#f4f6f8", "#d7dde5");
        doc.image(sig, 195, y + 5, { fit: [200, 60], align: "center", valign: "center" });
        doc.y = y + 76;
      } catch {
        /* unreadable image: the record still stands without the picture */
      }
    }

    section("Integrity");
    doc.font("Helvetica").fontSize(8.5).fillColor(MUTED).text(
      `Generated automatically from the job's event trail. Sign-off event #${signed?.seq ?? "?"}, hash ${signed?.hash ?? "?"}. ` +
      "The SHA-256 of this PDF is stored with the site record, so any change to the file can be detected.", 40, doc.y, { width: 515 });
    doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text("Northgate FM investor prototype. All data is synthetic.", 40, doc.page.height - 50, { width: 515, align: "center" });
  });

  const sha256 = createHash("sha256").update(pdf).digest("hex");
  const id = randomUUID();
  await client.query(
    `INSERT INTO fm.documents (id, site_id, job_id, asset_id, doc_type, reference, title, version, mime_type, size_bytes, sha256, content, source_event_id, user_id, device_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 1, 'application/pdf', $8, $9, $10, $11, $12, $13)`,
    [id, j.site_id, jobId, j.asset_id, docType.type, reference, `${docType.title}: ${j.site_name} ${j.tag}`, pdf.length, sha256, pdf, sourceEventId, userId, deviceId]);
  return { documentId: id, reference, sha256 };
}

function renderPdf(draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 40, info: { Title: "Northgate FM certificate", Author: "Northgate FM platform", Creator: "Northgate FM" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    draw(doc);
    doc.end();
  });
}
