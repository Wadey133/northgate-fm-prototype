// Ledger coding seed step (module "ledger"; part 3b of the finance, data, users and master data work). Runs last. The
// earlier steps post to the old four-digit accounts; this step re-codes every row to its natural account (seg2) and adds
// the segments nothing else says: a depot, a supplier, a cost centre. The database fills the rest (company, customer, job,
// location, service line) as the rows load, and refuses any that break their account's rules.
//
// Monthly postings that covered many suppliers or depots in one line are split: creditors by supplier, vehicle maintenance
// and fuel by depot. Every group still balances, and every account's total per company is exactly what it was.
// Own random stream (for the ids of the extra rows).
import { ENTITY } from "./ireland.js";
import { isoFromDay, money, must, Rng } from "./util.js";
import type { Row, SeedContext } from "./model.js";

/** As ledger_account_map in migration 020. */
const ACCOUNT: Record<string, string> = { "1100": "2210", "1200": "2510", "1300": "2110", "1400": "2420", "2100": "3110", "2200": "3310", "4000": "5120", "4010": "5110", "5100": "6210", "5200": "6430", "5300": "6410" };
const FLEET_COST_CENTRE = "2400";
/** As seg4_values in migration 019. */
export const DEPOT: Record<string, string> = {
  Leeds: "LE01", Wakefield: "WA01", York: "YO01", Hull: "HU01", Sheffield: "SH01", Newcastle: "NE01", Teesside: "TE01", Manchester: "MA01", Liverpool: "LI01", Birmingham: "BI01", Nottingham: "NO01",
  Leicester: "LC01", "London North": "LO01", "London South": "LO02", Bristol: "BR01", Southampton: "SO01", Norwich: "NR01", Glasgow: "GL01", Edinburgh: "ED01", Cardiff: "CA01", Dublin: "DU01",
};
/** The journal type of a seeded posting. Live postings are given theirs by whatever makes them (ledger/post.ts). */
function journalType(reason: string): string {
  if (reason.startsWith("Invoice ")) return "SAL";
  if (reason.startsWith("Payment received for ")) return "REC";
  if (reason.startsWith("Fuel card statement ")) return "FUE";
  if (/^Supplier payment|^Fleet suppliers paid| paid: statement IMP-/.test(reason)) return "PAY";
  if (reason.startsWith("Fleet repairs and servicing ")) return "FLT";
  if (/^(Materials used on job|Weekly restock,|Opening stock for |Trade counter collection,|Top-up,)/.test(reason)) return "STK";
  throw new Error(`No journal type for a seeded posting: ${reason}`);
}
const pence = (v: unknown) => Math.round(Number(v) * 100);
const pounds = (p: number) => money(p / 100);

/** Split a total across keys in proportion to their shares, to the penny: what rounding leaves goes to the largest. */
export function split(total: number, shares: Map<string, number>): [string, number][] {
  const sum = [...shares.values()].reduce((a, b) => a + b, 0);
  const out = [...shares].map(([k, v]) => [k, Math.round((total * v) / sum)] as [string, number]);
  out.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  out[0]![1] += total - out.reduce((a, [, v]) => a + v, 0);
  return out.filter(([, v]) => v !== 0);
}

export function seedLedger(ctx: SeedContext) {
  const { t } = ctx;
  const rng = new Rng(ctx.seed ^ 0x1ed6e4);

  // The database numbers suppliers in the order their roles load.
  const supplier = new Map<string, string>();
  for (const r of t.organisation_roles) if (r.role === "supplier") supplier.set(String(r.organisation_id), `S${String(supplier.size + 1).padStart(8, "0")}`);
  const codeOf = (org: unknown) => must(supplier.get(String(org)), `supplier code for ${String(org)}`);
  const purpose = (p: string, entity: unknown) => codeOf(must(t.posting_suppliers.find((x) => x.purpose === p && x.entity_id === entity), `${p} supplier`).organisation_id);

  const depotOfVan = new Map(t.vans.map((v) => [String(v.id), must(DEPOT[String(v.depot)], `location of ${String(v.depot)}`)]));
  const depotOfRegistration = new Map(t.vans.map((v) => [String(v.registration), must(depotOfVan.get(String(v.id)), "depot")]));
  const orgOfFleetSupplier = new Map(t.fleet_suppliers.map((f) => [String(f.id), f.organisation_id]));

  // What each month's repairs cost by depot and by supplier, and each fuel statement by depot.
  const add = (m: Map<string, Map<string, number>>, key: string, part: string, v: number) => {
    const inner = m.get(key) ?? new Map<string, number>();
    inner.set(part, (inner.get(part) ?? 0) + v);
    m.set(key, inner);
  };
  const repairsByDepot = new Map<string, Map<string, number>>(), repairsBySupplier = new Map<string, Map<string, number>>(), fuelByDepot = new Map<string, Map<string, number>>();
  for (const w of t.fleet_work_orders) {
    if (w.status !== "done") continue;
    const key = `${String(w.entity_id)}|${isoFromDay(Math.floor((w.completed_at as Date).getTime() / 86_400_000)).slice(0, 7)}`;
    add(repairsByDepot, key, must(depotOfVan.get(String(w.van_id)), "van"), pence(w.actual_cost));
    add(repairsBySupplier, key, codeOf(orgOfFleetSupplier.get(String(w.supplier_id))), pence(w.actual_cost));
  }
  for (const f of t.fuel_card_transactions) add(fuelByDepot, String(f.import_batch_id), must(depotOfVan.get(String(f.van_id)), "van"), pence(f.net));
  const batchOf = new Map(t.import_batches.map((b) => [String(b.reference), String(b.id)]));

  const coded: Row[] = [];
  const put = (r: Row, seg: { seg3?: string; seg4?: string; seg6?: string } = {}, amount?: number) => {
    const { account_code, ...rest } = r;
    const eur = r.entity_id === ENTITY.IE;
    const seg2 = account_code === "1200" && eur ? "2520" : must(ACCOUNT[String(account_code)], `account ${String(account_code)}`);
    const side = pence(r.debit) > 0 ? "debit" : "credit";
    const row: Row = { ...rest, seg2, seg3: seg.seg3 ?? null, seg4: seg.seg4 ?? null, seg6: seg.seg6 ?? null, journal_type: journalType(String(r.reason)) };
    if (amount !== undefined) Object.assign(row, { debit: "0.00", credit: "0.00", [side]: pounds(amount) });
    coded.push(row);
  };
  const putSplit = (r: Row, shares: Map<string, number>, seg: (k: string) => { seg3?: string; seg4?: string; seg6?: string }) => {
    split(pence(r.debit) + pence(r.credit), shares).forEach(([k, v], i) =>
      put(i === 0 ? r : { ...r, id: rng.uuid(), idempotency_key: `${String(r.device_id)}:${rng.uuid()}` }, seg(k), v));
  };

  for (const r of t.ledger_entries) {
    const reason = String(r.reason);
    const account = String(r.account_code);
    // Cash, VAT, debtors, income and materials: the job or invoice says everything, or nothing more is needed.
    if (r.job_id || !["1300", "2100", "5200", "5300"].includes(account)) { put(r); continue; }
    const parts = /^(Opening stock for|Weekly restock,|Trade counter collection,|Top-up,) ?(?:van )(.+)$/.exec(reason);
    const month = /^(?:Fleet repairs and servicing|Fleet suppliers paid: work in) (\d{4}-\d{2})/.exec(reason);
    const statement = /^Fuel card statement (IMP-\d{6})/.exec(reason);
    if (account === "1300") put(r, { seg4: must(depotOfRegistration.get(must(parts, reason)[2]!), reason) });
    else if (account === "2100" && (parts || reason.startsWith("Supplier payment: parts purchased"))) put(r, { seg6: purpose("parts", r.entity_id) });
    else if (account === "2100" && (statement || / paid: statement IMP-/.test(reason))) put(r, { seg6: purpose("fuel", r.entity_id) });
    else if (account === "2100") putSplit(r, must(repairsBySupplier.get(`${String(r.entity_id)}|${must(month, reason)[1]}`), reason), (k) => ({ seg6: k }));
    else if (account === "5200") putSplit(r, must(repairsByDepot.get(`${String(r.entity_id)}|${must(month, reason)[1]}`), reason), (k) => ({ seg3: FLEET_COST_CENTRE, seg4: k }));
    else putSplit(r, must(fuelByDepot.get(must(batchOf.get(must(statement, reason)[1]!), reason)), reason), (k) => ({ seg3: FLEET_COST_CENTRE, seg4: k }));
  }
  t.ledger_entries = coded;
}
