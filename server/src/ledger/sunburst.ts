// Sunburst charts (Prompt 20b): one company, one kind of account and one segment, from the monthly balances (025), read
// through board.account_balances (026) so the Board's charts run as its read-only role. Each company in its own currency:
// pounds and euros are never added. Income and costs are the movements between two months; assets and liabilities the
// closing balance at the last. Every amount is in pence (or cent) as integers, so the total agrees with Balances to the penny.
//  * No negative slices: a value on the wrong side (an overdrawn bank, a credit on a cost) is listed as not drawn, and the
//    slices plus those equal the total.
//  * Values sit under their headings (parent values), so the inner ring is headings and the outer rings values; a job's
//    heading is its contract. A line without the segment is the "Not analysed" slice.
//  * At most 12 slices under any heading, the rest as "Others"; at most 8 headings in the first ring (the chart's colours).
import type pg from "pg";
import { JourneyError } from "../engineer/service.js";

export const KINDS = {
  income: { accountType: "income", label: "Income", measure: "movement", sign: -1 },
  costs: { accountType: "expense", label: "Costs", measure: "movement", sign: 1 },
  assets: { accountType: "asset", label: "Assets", measure: "closing", sign: 1 },
  liabilities: { accountType: "liability", label: "Liabilities", measure: "closing", sign: -1 },
} as const;
export type Kind = keyof typeof KINDS;
export const isKind = (k: unknown): k is Kind => typeof k === "string" && Object.hasOwn(KINDS, k);

const MAX_CHILDREN = 12, MAX_HEADINGS = 8;

export interface Slice {
  code: string | null;  // null for "Not analysed" and "Others"
  name: string;
  kind: "heading" | "value" | "others" | "none";
  amount: number;       // in the company's currency, two places
  count?: number;       // values folded into "Others"
  colour?: number;      // 1 to 8 for the first ring's headings, from their code order; none for "Others" and "Not analysed"
  children?: Slice[];
}
export interface NotDrawn { code: string | null; name: string; heading: string | null; amount: number }
export interface Sunburst {
  company: { code: string; name: string; currency: string };
  kind: Kind; label: string; measure: "movement" | "closing"; slot: number; segment: string;
  from: string; to: string; type: string | null;
  total: number; drawn: number; notDrawn: NotDrawn[];
  root: Slice;          // its children are the first ring
  path: string[];       // headings above the first ring, when only one heading was used (e.g. Revenue > Hard FM revenue)
  segments: { slot: number; name: string }[];
}

/** The segments a kind of account can carry: the natural account always, and any other the account rules do not rule out. */
export async function segmentsFor(read: pg.Pool, kind: Kind) {
  const r = await read.query(
    `SELECT d.slot, d.name FROM fm.segment_definitions d
      WHERE d.slot = 2 OR (d.slot >= 3 AND EXISTS (SELECT 1 FROM fm.account_rules r JOIN fm.seg2_values v ON v.code = r.account_code
                                                    WHERE v.account_type = $1 AND v.posting AND r.slot = d.slot AND r.rule <> 'not_used'))
      ORDER BY d.slot`, [KINDS[kind].accountType]);
  return r.rows.map((x) => ({ slot: Number(x.slot), name: x.name as string }));
}

interface Node { code: string; name: string; parent: string | null; own: number; children: Node[]; sum: number }

/**
 * figures: the pool that reads board.account_balances (the Board's role, or the app's). names: the app's read pool, for the
 * segment values' names and headings (reference data, not figures). from is null for a closing balance.
 */
export async function sunburst(figures: pg.Pool, names: pg.Pool, o: {
  company: { code: string; name: string; currency: string }; kind: Kind; slot: number; from: string; to: string; type: string | null;
}): Promise<Sunburst> {
  const k = KINDS[o.kind];
  const segments = await segmentsFor(names, o.kind);
  const segment = segments.find((s) => s.slot === o.slot);
  if (!segment) {
    const all = (await names.query("SELECT name FROM fm.segment_definitions WHERE slot = $1", [o.slot])).rows[0]?.name as string | undefined;
    throw new JourneyError(all ? `${k.label} accounts never use ${all.toLowerCase()}` : "Segment not recognised", 422);
  }
  const col = `seg${o.slot}`; // 2 to 8, checked above
  const rows = (await figures.query(
    `SELECT ${col} AS code, sum(debit - credit)::text AS net FROM board.account_balances
      WHERE entity_code = $1 AND account_type = $2 AND month <= $3::date AND ($4::date IS NULL OR month >= $4::date) AND ($5::text IS NULL OR journal_type = $5)
      GROUP BY 1`, [o.company.code, k.accountType, o.to, k.measure === "movement" ? o.from : null, o.type])).rows;
  const cents = (s: string) => Math.round(Number(s) * 100) * k.sign; // numeric(14,2) sums: exact to the penny
  const amounts = rows.map((r) => ({ code: r.code as string | null, c: cents(r.net as string) })).filter((r) => r.c !== 0);

  // Every value used, and every heading above it.
  const codes = amounts.flatMap((a) => (a.code ? [a.code] : []));
  const found = (await names.query(
    `WITH RECURSIVE up AS (SELECT code, name, parent_code FROM fm.${col}_values WHERE code = ANY($1)
                           UNION SELECT v.code, v.name, v.parent_code FROM fm.${col}_values v JOIN up ON v.code = up.parent_code)
     SELECT * FROM up`, [codes])).rows as { code: string; name: string; parent_code: string | null }[];
  const nodes = new Map<string, Node>(found.map((v) => [v.code, { code: v.code, name: v.name, parent: v.parent_code, own: 0, children: [], sum: 0 }]));
  const top = (code: string) => { let n = nodes.get(code)!; while (n.parent && nodes.has(n.parent)) n = nodes.get(n.parent)!; return n; };

  const notDrawn: NotDrawn[] = [];
  let notAnalysed = 0;
  for (const a of amounts) {
    if (a.c < 0) {
      const n = a.code ? nodes.get(a.code) : undefined;
      notDrawn.push({ code: a.code, name: n?.name ?? "Not analysed", heading: a.code && n?.parent ? top(a.code).name : null, amount: a.c / 100 });
    } else if (a.code === null) notAnalysed += a.c;
    else nodes.get(a.code)!.own += a.c;
  }
  // Link and add up only what is drawn.
  const roots: Node[] = [];
  for (const n of nodes.values()) {
    if (n.parent && nodes.has(n.parent)) nodes.get(n.parent)!.children.push(n);
    else roots.push(n);
  }
  const add = (n: Node): number => (n.sum = n.own + n.children.reduce((s, c) => s + add(c), 0));
  roots.forEach(add);

  const byCode = (a: { code: string | null }, b: { code: string | null }) => (a.code ?? "").localeCompare(b.code ?? "");
  const shape = (n: Node): Slice => {
    const kids = n.children.filter((c) => c.sum > 0).map(shape);
    // A value posted to directly that also has values under it: its own amount as a slice of its own.
    if (n.own > 0 && kids.length) kids.push({ code: n.code, name: `${n.name}, posted directly`, kind: "value", amount: n.own / 100 });
    return kids.length ? { code: n.code, name: n.name, kind: "heading", amount: n.sum / 100, children: fold(kids, MAX_CHILDREN) } : { code: n.code, name: n.name, kind: "value", amount: n.sum / 100 };
  };
  /** The largest `max` slices, the rest as one "Others". Biggest first. */
  function fold(s: Slice[], max: number): Slice[] {
    s.sort((a, b) => b.amount - a.amount || byCode(a, b));
    if (s.length <= max) return s;
    const rest = s.slice(max - 1);
    return [...s.slice(0, max - 1), { code: null, name: "Others", kind: "others", count: rest.length, amount: rest.reduce((t, x) => t + Math.round(x.amount * 100), 0) / 100 }];
  }

  // Skip down through a single heading (e.g. Revenue, then Hard FM revenue), so the first ring says something.
  let ring = roots.filter((r) => r.sum > 0);
  const path: string[] = [];
  while (ring.length === 1 && notAnalysed === 0 && ring[0]!.children.some((c) => c.sum > 0) && ring[0]!.own === 0) {
    path.push(ring[0]!.name);
    ring = ring[0]!.children.filter((c) => c.sum > 0);
  }
  const first = fold(ring.map(shape), notAnalysed > 0 ? MAX_HEADINGS - 1 : MAX_HEADINGS);
  // Colours follow the heading (code order), not its size, so a heading keeps its colour as figures change.
  first.filter((s) => s.kind !== "others").sort(byCode).forEach((s, i) => { s.colour = i + 1; });
  if (notAnalysed > 0) first.push({ code: null, name: "Not analysed", kind: "none", amount: notAnalysed / 100 });

  const drawnCents = first.reduce((t, s) => t + Math.round(s.amount * 100), 0);
  const ndCents = notDrawn.reduce((t, x) => t + Math.round(x.amount * 100), 0);
  notDrawn.sort((a, b) => a.amount - b.amount || byCode(a, b));
  return {
    company: o.company, kind: o.kind, label: k.label, measure: k.measure, slot: o.slot, segment: segment.name,
    from: o.from.slice(0, 7), to: o.to.slice(0, 7), type: o.type,
    total: (drawnCents + ndCents) / 100, drawn: drawnCents / 100, notDrawn,
    root: { code: null, name: path.at(-1) ?? k.label, kind: "heading", amount: drawnCents / 100, children: first },
    path, segments,
  };
}
