// Sunburst charts (Prompt 20b): every company, kind and offered segment adds up to the Balances page to the penny; no
// negative slices, wrong-side amounts listed and counted in the total; headings equal their slices; at most 12 under a
// heading and 8 in the first ring; colours by heading code; segments a kind never uses refused; pounds and euros never
// added; the Board's figures read as its read-only role, and the view kept out of Board Ask.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../server/src/app.js";
import { dictionary, resetDictionaryCache } from "../server/src/board/service.js";
import { checkSql } from "../server/src/board/sqlGuard.js";
import { freshDatabase, TODAY_FIXED } from "./helpers.js";

process.env.LOG_LEVEL = "silent";
process.env.DEMO_MODE = "true";

let db: Awaited<ReturnType<typeof freshDatabase>>;
let server: FastifyInstance;
const people: Record<string, string> = {};
let UK = "";
const q = async (sql: string, params: unknown[] = []) => (await db.owner.query(sql, params)).rows;

beforeAll(async () => {
  db = await freshDatabase("northgate_test_sunburst", TODAY_FIXED);
  server = buildApp({ read: db.read, write: db.app, demoOwner: db.owner, board: { pool: db.board, translator: null } });
  for (const u of await q("SELECT id, display_name FROM fm.users")) people[u.display_name] = u.id;
  UK = (await q("SELECT id FROM legal_entities WHERE code = 'NGFM-UK'"))[0].id;
});
afterAll(async () => {
  await server?.close();
  await db?.close();
});

interface Slice { code: string | null; name: string; kind: string; amount: number; count?: number; colour?: number; children?: Slice[] }
interface Chart { company: { code: string; currency: string }; total: number; drawn: number; notDrawn: { code: string | null; amount: number }[]; root: Slice; segments: { slot: number }[]; from: string; to: string; measure: string }
const H = { "x-device-id": "laptop-test-01" };
const get = (url: string) => server.inject({ method: "GET", url, headers: H });
const OWEN = () => people["Owen Bradshaw"]!; // ledger.read for both companies
const chart = (kind: string, slot: number, entity = "NGFM-UK", extra: Record<string, string> = {}) =>
  get(`/api/balances/sunburst?${new URLSearchParams({ actingUserId: OWEN(), entity, kind, slot: String(slot), ...extra })}`);
const KINDS: [string, string, number][] = [["income", "income", -1], ["costs", "expense", 1], ["assets", "asset", 1], ["liabilities", "liability", -1]];
const cents = (v: number) => Math.round(v * 100);

/** The same kind's figure from the Balances page: the movements for income and costs, the closing balance otherwise. */
async function fromBalances(entity: string, type: string, sign: number, extra: Record<string, string> = {}) {
  const b = (await get(`/api/balances?${new URLSearchParams({ actingUserId: OWEN(), entity, ...extra })}`)).json() as { accounts: { type: string; debit: number; credit: number; closing: number }[] };
  const of = b.accounts.filter((a) => a.type === type);
  return sign * of.reduce((t, a) => t + (type === "income" || type === "expense" ? cents(a.debit) - cents(a.credit) : cents(a.closing)), 0);
}
/** Every slice positive, every heading the sum of its slices, to the penny. Returns the deepest number of slices under one heading. */
function walk(s: Slice, depth = 0): number {
  expect(s.amount, s.name).toBeGreaterThan(0);
  if (!s.children) return 0;
  expect(cents(s.amount), s.name).toBe(s.children.reduce((t, c) => t + cents(c.amount), 0));
  if (depth > 0) expect(s.children.length, s.name).toBeLessThanOrEqual(12);
  return Math.max(s.children.length, ...s.children.map((c) => walk(c, depth + 1)));
}

describe("the charts add up", () => {
  it("to the Balances page for every company, kind and segment offered, with nothing negative drawn", async () => {
    for (const entity of ["NGFM-UK", "NGFM-IE"]) for (const [kind, type, sign] of KINDS) {
      const expected = await fromBalances(entity, type, sign);
      const first = (await chart(kind, 2, entity)).json() as Chart;
      expect(first.segments.map((s) => s.slot)[0]).toBe(2);
      for (const { slot } of first.segments) {
        const r = await chart(kind, slot, entity);
        expect(r.statusCode, `${entity} ${kind} ${slot}`).toBe(200);
        const d = r.json() as Chart;
        expect(d.company.code).toBe(entity);
        expect(cents(d.total), `${entity} ${kind} by ${slot}`).toBe(expected);
        expect(cents(d.drawn) + d.notDrawn.reduce((t, x) => t + cents(x.amount), 0)).toBe(cents(d.total));
        for (const x of d.notDrawn) expect(x.amount).toBeLessThan(0);
        if (d.root.children?.length) {
          expect(cents(d.root.amount)).toBe(cents(d.drawn));
          walk(d.root);
          expect(d.root.children.length).toBeLessThanOrEqual(8);
        }
      }
    }
  });

  it("follows the page's months and kind of posting", async () => {
    const extra = { from: "2026-03", to: "2026-08", type: "FUE" };
    const d = (await chart("costs", 4, "NGFM-UK", extra)).json() as Chart;
    expect([d.from, d.to]).toEqual(["2026-03", "2026-08"]);
    expect(cents(d.total)).toBe(await fromBalances("NGFM-UK", "expense", 1, extra));
    expect(cents(d.total)).toBeGreaterThan(0);
  });

  it("shows assets and liabilities at the closing balance, whatever the first month", async () => {
    const a = (await chart("assets", 2, "NGFM-UK", { from: "2026-11", to: "2026-11" })).json() as Chart;
    const b = (await chart("assets", 2, "NGFM-UK", { from: "2025-01", to: "2026-11" })).json() as Chart;
    expect(a.measure).toBe("closing");
    expect(a.total).toBe(b.total);
  });
});

describe("what is drawn", () => {
  it("has a Not analysed slice for lines without the segment", async () => {
    const [{ n }] = await q("SELECT count(*)::int n FROM account_balances b JOIN seg2_values v ON v.code = b.seg2 WHERE v.account_type = 'liability' AND b.seg6 IS NULL AND b.entity_id = $1", [UK]);
    expect(n).toBeGreaterThan(0);
    const d = (await chart("liabilities", 6)).json() as Chart;
    const none = d.root.children!.find((s) => s.kind === "none");
    expect(none?.name).toBe("Not analysed");
    expect(none?.colour).toBeUndefined();
  });

  it("puts jobs under their contracts, at most 12 to a heading with the rest as Others", async () => {
    // In Ireland: in the UK the fee contracts (23b), which have no jobs, are now the largest headings.
    const d = (await chart("income", 7, "NGFM-IE")).json() as Chart;
    const contracts = d.root.children!.filter((s) => s.kind === "heading");
    expect(contracts.length).toBeGreaterThan(0);
    for (const c of contracts) expect(c.name).toMatch(/^NGC-IE-\d{4}, /);
    const crowded = contracts.find((c) => c.children!.some((x) => x.kind === "others"))!;
    expect(crowded.children).toHaveLength(12);
    const others = crowded.children!.at(-1)!;
    expect(others).toMatchObject({ name: "Others", code: null });
    expect(others.count).toBeGreaterThan(1);
    for (const job of crowded.children!.slice(0, -1)) expect(job.name).toMatch(/^NG-\d{6}, /);
  });

  it("colours headings by their code, not their size", async () => {
    const d = (await chart("costs", 4)).json() as Chart;
    const coloured = d.root.children!.filter((s) => s.colour !== undefined);
    const byCode = [...coloured].sort((a, b) => a.code!.localeCompare(b.code!));
    expect(byCode.map((s) => s.colour)).toEqual(byCode.map((_, i) => i + 1));
  });

  it("lists a wrong-side amount instead of drawing it, and still agrees with Balances", async () => {
    // Credit an asset and debit a liability, each by more than it holds: both on the wrong side.
    const g = randomUUID(), c = await db.owner.connect();
    await c.query("BEGIN");
    for (const [acc, dr, cr] of [["3210", 5_000_000, 0], ["2410", 0, 5_000_000]] as const) {
      await c.query(
        `INSERT INTO fm.ledger_entries (entry_group, seg2, debit, credit, reason, posted_at, user_id, device_id, idempotency_key, entity_id, journal_type)
         VALUES ($1, $2, $3, $4, 'Journal to test wrong-side balances', now(), $5, 'x', gen_random_uuid()::text, $6, 'JNL')`, [g, acc, dr, cr, people["Gareth Milburn"], UK]);
    }
    await c.query("COMMIT");
    c.release();
    for (const [kind, type, sign, acc] of [["assets", "asset", 1, "2410"], ["liabilities", "liability", -1, "3210"]] as const) {
      const d = (await chart(kind, 2)).json() as Chart;
      const nd = d.notDrawn.find((x) => x.code === acc);
      expect(nd?.amount, kind).toBeLessThan(-4_000_000);
      expect(cents(d.total)).toBe(await fromBalances("NGFM-UK", type, sign));
      expect(JSON.stringify(d.root)).not.toContain(`"code":"${acc}"`);
    }
    // The debit had no sub-analysis: "Not analysed" is now on the wrong side too, so it is listed, not drawn.
    const bySub = (await chart("liabilities", 6)).json() as Chart;
    expect(bySub.notDrawn.find((x) => x.code === null)?.amount).toBeLessThan(0);
    expect(bySub.root.children!.some((x) => x.kind === "none")).toBe(false);
    expect(cents(bySub.total)).toBe(await fromBalances("NGFM-UK", "liability", -1));
  });
});

describe("choices and who may look", () => {
  it("offers only segments the kind can carry, and refuses the others", async () => {
    const d = (await chart("liabilities", 2)).json() as Chart;
    expect(d.segments.map((s) => s.slot)).not.toContain(3);
    const r = await chart("liabilities", 3);
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toMatch(/never use cost centre/);
    expect((await chart("equity", 2)).statusCode).toBe(422);
  });

  it("keeps to the Balances page's rules on who sees which company", async () => {
    const r = await get(`/api/balances/sunburst?${new URLSearchParams({ actingUserId: people["Imran Sadiq"]!, entity: "NGFM-IE", kind: "income", slot: "2" })}`);
    expect(r.statusCode).toBe(403);
    expect((await get(`/api/balances/sunburst?${new URLSearchParams({ actingUserId: people["Sam Patel"]!, kind: "income", slot: "2" })}`)).statusCode).toBe(403);
  });
});

describe("the Board", () => {
  it("shows one company in its own currency, the same as Balances, and never the two added", async () => {
    for (const [entity, currency] of [["NGFM-UK", "GBP"], ["NGFM-IE", "EUR"]]) {
      const r = await get(`/api/board/sunburst?entity=${entity}&kind=income&slot=5`);
      expect(r.statusCode).toBe(200);
      const d = r.json() as Chart;
      expect(d.company.currency).toBe(currency);
      expect(cents(d.total)).toBe(await fromBalances(entity!, "income", -1));
    }
    const group = await get("/api/board/sunburst?kind=income&slot=2");
    expect(group.statusCode).toBe(422);
    expect(group.json().error).toMatch(/never added together/);
  });

  it("reads the figures as its read-only role, which sees no ledger table", async () => {
    await expect(db.board.query("SELECT count(*) FROM board.account_balances")).resolves.toBeTruthy();
    await expect(db.board.query("SELECT count(*) FROM fm.account_balances")).rejects.toThrow(/permission denied/);
  });

  it("keeps the balances view out of Board Ask", async () => {
    resetDictionaryCache();
    const dict = await dictionary(db.read);
    expect(dict.views.has("account_balances")).toBe(false);
    expect(dict.text).not.toContain("board.account_balances");
    expect(dict.views.has("ledger_by_month")).toBe(true);
    const guard = await checkSql("SELECT seg2, sum(debit) FROM board.account_balances GROUP BY 1", dict.views);
    expect(guard.ok).toBe(false);
  });
});
