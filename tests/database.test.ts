// Integration tests against a real PostgreSQL 16 (docker compose). Uses a separate database, northgate_test,
// so running tests never resets the development data.
import "dotenv/config";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seed } from "../server/src/seed/index.js";
import { generate } from "../server/src/seed/generate.js";
import { dayFromIso } from "../server/src/seed/util.js";
import { buildApp } from "../server/src/app.js";
import { makePool, withDb } from "./helpers.js";

process.env.LOG_LEVEL = "silent";
const TODAY = "2026-11-24";
const TEST_DB = "northgate_test";

const pool = makePool;

let owner: pg.Pool;
let app: pg.Pool;
let facts: Awaited<ReturnType<typeof seed>>;

beforeAll(async () => {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  const appUrl = process.env.DATABASE_URL;
  if (!ownerUrl || !appUrl) throw new Error("Set DATABASE_OWNER_URL and DATABASE_URL in .env (see .env.example)");
  const admin = new pg.Client({ connectionString: ownerUrl });
  await admin.connect();
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [TEST_DB]);
  if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${TEST_DB}`);
  await admin.end();
  owner = pool(withDb(ownerUrl, TEST_DB));
  app = pool(withDb(appUrl, TEST_DB));
  facts = await seed(owner, { today: TODAY, log: () => undefined });
});

afterAll(async () => {
  await owner?.end();
  await app?.end();
});

const one = async <T = Record<string, unknown>>(p: pg.Pool, sql: string, params: unknown[] = []): Promise<T> => {
  const r = await p.query(sql, params);
  return r.rows[0] as T;
};

describe("seed data", () => {
  it("has the requested volumes", async () => {
    const r = await one<Record<string, number>>(owner, `SELECT
      (SELECT count(*)::int FROM customers) customers, (SELECT count(*)::int FROM sites) sites,
      (SELECT count(*)::int FROM assets WHERE asset_class = 'plant') assets, (SELECT count(*)::int FROM engineers) engineers,
      (SELECT count(*)::int FROM vans) vans, (SELECT count(*)::int FROM engineers WHERE van_id IS NULL) no_van,
      (SELECT count(DISTINCT van_id)::int FROM van_stock) vans_with_stock,
      (SELECT count(*)::int FROM jobs WHERE status = 'completed') completed,
      (SELECT min(reported_at)::date - $1::date FROM jobs) earliest_offset`, [TODAY]);
    // UK: 6 customers, 15 sites and one held by a registry exception, 8 demo engineers. Ireland: 2 customers, 4 sites, 3 engineers. The Fleet module's
    // drivers make 500 vans in all (15 spare, so 485 engineers); only the demo engineers' vans carry tracked stock. The books step (23b) adds
    // 31 contract-only customers with 56 sites.
    expect(r).toMatchObject({ customers: 39, sites: 76, engineers: 485, vans: 500, no_van: 0, vans_with_stock: 11 });
    expect(r.completed).toBeGreaterThan(300);
    expect(r.earliest_offset).toBeLessThanOrEqual(-330);
  });

  it("places every job customer's UK site in Yorkshire or the North East, and every Irish site around Dublin", async () => {
    // The contract-only customers (23b) have sites across Great Britain; those are checked in books.test.ts.
    const r = await one<{ uk: number; ie: number; irish: number }>(owner, `SELECT
      count(*) FILTER (WHERE l.country_code = 'GB' AND (s.latitude NOT BETWEEN 53.3 AND 55.1 OR s.longitude NOT BETWEEN -2.2 AND -0.1))::int uk,
      count(*) FILTER (WHERE l.country_code = 'IE' AND (s.latitude NOT BETWEEN 53.1 AND 53.6 OR s.longitude NOT BETWEEN -6.8 AND -6.0))::int ie,
      count(*) FILTER (WHERE l.country_code = 'IE')::int irish
      FROM sites s JOIN site_address_lookup l ON l.uprn = s.uprn
     WHERE NOT EXISTS (SELECT 1 FROM contracts k WHERE k.customer_id = s.customer_id AND k.monthly_fee > 0)`);
    expect(r).toEqual({ uk: 0, ie: 0, irish: 4 });
  });

  it("gives Sam Patel five jobs today, starting with the boiler fault at Riverside Medical Centre", async () => {
    const r = await owner.query(`SELECT j.title, s.name site, a.asset_type, to_char(j.scheduled_start, 'HH24:MI') t
      FROM jobs j JOIN engineers e ON e.id = j.scheduled_engineer_id JOIN users u ON u.id = e.user_id
      JOIN sites s ON s.id = j.site_id JOIN assets a ON a.id = j.asset_id
      WHERE u.display_name = 'Sam Patel' AND j.scheduled_start::date = $1 ORDER BY j.scheduled_start`, [TODAY]);
    expect(r.rows).toHaveLength(5);
    expect(r.rows[0]).toMatchObject({ site: "Riverside Medical Centre", asset_type: "boiler", t: "08:00" });
  });

  it("has exactly one certification expiring in the next 60 days", async () => {
    const r = await owner.query("SELECT cert_type FROM engineer_certifications WHERE expires_on BETWEEN $1::date AND $1::date + 60", [TODAY]);
    expect(r.rows).toEqual([{ cert_type: "gas_safe" }]);
  });

  it("is deterministic for the same day", () => {
    const a = generate(dayFromIso(TODAY));
    const b = generate(dayFromIso(TODAY));
    expect(JSON.stringify(a.tables.invoice_lines)).toBe(JSON.stringify(b.tables.invoice_lines));
    expect(a.facts).toEqual(b.facts);
  });

  it("reconciles van stock to the stock movement history", async () => {
    const r = await one<{ n: number }>(owner, "SELECT count(*)::int n FROM van_stock_reconciliation WHERE recorded_quantity <> movement_quantity");
    expect(r.n).toBe(0);
  });

  it("links every invoice line to evidence, and invoice totals add up", async () => {
    const r = await one<{ bad_totals: number; no_evidence: number }>(owner, `SELECT
      (SELECT count(*)::int FROM invoices i WHERE net_total <> (SELECT sum(line_total) FROM invoice_lines l WHERE l.invoice_id = i.id)) bad_totals,
      (SELECT count(*)::int FROM invoice_lines WHERE job_event_id IS NULL AND stock_movement_id IS NULL AND (contract_id IS NULL OR period_month IS NULL)) no_evidence`);
    expect(r).toEqual({ bad_totals: 0, no_evidence: 0 });
  });

  it("keeps the ledger balanced overall and per entry group", async () => {
    const r = await one<{ diff: string; bad_groups: number }>(owner, `SELECT (SELECT sum(debit) - sum(credit) FROM ledger_entries)::text diff,
      (SELECT count(*)::int FROM (SELECT entry_group FROM ledger_entries GROUP BY 1 HAVING sum(debit) <> sum(credit)) g) bad_groups`);
    expect(r).toEqual({ diff: "0.00", bad_groups: 0 });
  });

  it("requires a second approver on every approved invoice above the limit", async () => {
    const r = await one<{ over_limit: number; missing: number }>(owner, `SELECT count(*)::int over_limit, count(*) FILTER (WHERE second_approved_by IS NULL)::int missing
      FROM invoices WHERE status IN ('approved','sent') AND net_total > 5000`);
    expect(r.over_limit).toBeGreaterThan(0);
    expect(r.missing).toBe(0);
  });
});

describe("hidden anomalies", () => {
  it("has exactly one job whose arrival is far from the site but still claims work time", async () => {
    const r = await owner.query(`SELECT j.reference FROM job_events e JOIN jobs j ON j.id = e.job_id
      JOIN access_points ap ON ap.site_id = j.site_id AND ap.is_primary
      WHERE e.event_type = 'arrived'
        AND 6371000 * 2 * asin(sqrt(power(sin(radians(ap.latitude - e.latitude) / 2), 2)
            + cos(radians(e.latitude)) * cos(radians(ap.latitude)) * power(sin(radians(ap.longitude - e.longitude) / 2), 2))) > 150
        AND EXISTS (SELECT 1 FROM job_events w WHERE w.job_id = j.id AND w.event_type = 'work_end')`);
    expect(r.rows.map((x) => x.reference)).toEqual([facts.timeClaimAnomalyJob]);
  });

  it("has exactly one invoice just under the GBP 5,000 approval limit, approved by one person", async () => {
    const r = await owner.query("SELECT invoice_number, net_total, second_approved_by FROM invoices WHERE net_total BETWEEN 4900 AND 5000");
    expect(r.rows).toEqual([{ invoice_number: facts.approvalLimitAnomalyInvoice, net_total: "4985.00", second_approved_by: null }]);
  });

  it("does not pre-flag either anomaly as an alert", async () => {
    const r = await one<{ n: number }>(owner, "SELECT count(*)::int n FROM alerts WHERE alert_type LIKE 'fraud%' AND alert_type NOT LIKE 'fraud_van_%'");
    expect(r.n).toBe(0);
  });
});

describe("append-only history tables", () => {
  const tables = ["job_events", "ledger_entries", "stock_movements", "van_events"];

  for (const table of tables) {
    it(`rejects UPDATE, DELETE and TRUNCATE on ${table}, even for the owner`, async () => {
      await expect(owner.query(`UPDATE ${table} SET device_id = 'tampered' WHERE seq = 1`)).rejects.toThrow(/append-only/);
      await expect(owner.query(`DELETE FROM ${table} WHERE seq = 1`)).rejects.toThrow(/append-only/);
      await expect(owner.query(`TRUNCATE ${table} CASCADE`)).rejects.toThrow(/append-only/);
    });

    it(`denies UPDATE and DELETE privileges on ${table} to the app role`, async () => {
      await expect(app.query(`UPDATE ${table} SET device_id = 'tampered' WHERE seq = 1`)).rejects.toThrow(/permission denied/);
      await expect(app.query(`DELETE FROM ${table} WHERE seq = 1`)).rejects.toThrow(/permission denied/);
    });
  }

  it("has a valid hash chain on all four tables", async () => {
    const r = await owner.query("SELECT * FROM verify_chain('job_events') UNION ALL SELECT * FROM verify_chain('ledger_entries') UNION ALL SELECT * FROM verify_chain('stock_movements') UNION ALL SELECT * FROM verify_chain('van_events')");
    expect(r.rows.map((x) => x.valid)).toEqual([true, true, true, true]);
  });

  it("detects an altered row and a deleted row (simulated tamper with triggers disabled, rolled back)", async () => {
    const c = await owner.connect();
    try {
      await c.query("BEGIN");
      await c.query("ALTER TABLE job_events DISABLE TRIGGER append_only");
      await c.query("UPDATE job_events SET occurred_at = occurred_at + interval '2 hours' WHERE seq = 100");
      const altered = (await c.query("SELECT * FROM verify_chain('job_events')")).rows[0];
      expect(altered).toMatchObject({ valid: false, first_bad_seq: 100 });
      await c.query("ROLLBACK");

      await c.query("BEGIN");
      await c.query("ALTER TABLE ledger_entries DISABLE TRIGGER append_only");
      await c.query("DELETE FROM ledger_entries WHERE seq = 50");
      const deleted = (await c.query("SELECT * FROM verify_chain('ledger_entries')")).rows[0];
      expect(deleted).toMatchObject({ valid: false, first_bad_seq: 50 });
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("computes the hash in the database and ignores any hash the app supplies", async () => {
    const c = await app.connect();
    try {
      await c.query("BEGIN");
      const job = (await c.query("SELECT j.id, e.user_id FROM jobs j JOIN engineers e ON e.id = j.scheduled_engineer_id WHERE j.status = 'scheduled' LIMIT 1")).rows[0];
      const ins = await c.query(`INSERT INTO job_events (job_id, event_type, occurred_at, user_id, device_id, idempotency_key, hash, prev_hash, seq)
        VALUES ($1, 'note_added', now(), $2, 'test-device', 'test:' || gen_random_uuid(), 'forged', 'forged', 1) RETURNING seq, hash, prev_hash`, [job.id, job.user_id]);
      const row = ins.rows[0];
      expect(row.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.prev_hash).not.toBe("forged");
      expect(row.seq).toBeGreaterThan(1);
      const v = (await c.query("SELECT * FROM verify_chain('job_events')")).rows[0];
      expect(v.valid).toBe(true);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("rejects duplicate submissions with the same idempotency key", async () => {
    const key = (await one<{ k: string }>(owner, "SELECT idempotency_key k FROM job_events WHERE seq = 1")).k;
    await expect(app.query(`INSERT INTO job_events (job_id, event_type, occurred_at, user_id, device_id, idempotency_key)
      SELECT job_id, event_type, occurred_at, user_id, device_id, idempotency_key FROM job_events WHERE seq = 1`)).rejects.toThrow(/duplicate key/);
    expect(key).toBeTruthy();
  });
});

describe("other constraints", () => {
  it("rejects an unbalanced ledger entry group at commit", async () => {
    const c = await app.connect();
    try {
      const user = (await c.query("SELECT id FROM users LIMIT 1")).rows[0].id;
      await c.query("BEGIN");
      await c.query(`INSERT INTO ledger_entries (entry_group, seg2, debit, reason, posted_at, user_id, device_id, idempotency_key, journal_type, entity_id)
        VALUES (gen_random_uuid(), '2510', 100, 'test', now(), $1, 'test-device', 'test:' || gen_random_uuid(), 'JNL', (SELECT id FROM legal_entities WHERE code = 'NGFM-UK'))`, [user]);
      await expect(c.query("COMMIT")).rejects.toThrow(/does not balance/);
    } finally {
      await c.query("ROLLBACK").catch(() => undefined);
      c.release();
    }
  });

  it("will not create a site without a UPRN from the address lookup", async () => {
    const cust = (await one<{ id: string }>(owner, "SELECT id FROM customers LIMIT 1")).id;
    await expect(app.query("INSERT INTO sites (uprn, customer_id, name, site_type, latitude, longitude) VALUES ('999999999999', $1, 'Unlisted', 'Office', 54, -1.5)", [cust]))
      .rejects.toThrow();
  });

  it("blocks duplicate company numbers", async () => {
    await expect(app.query("INSERT INTO customers (organisation_name, company_number, sector, client_manager_id, billing_email, entity_id, organisation_id) SELECT 'Another name', company_number, sector, client_manager_id, billing_email, entity_id, (SELECT organisation_id FROM fleet_suppliers LIMIT 1) FROM customers LIMIT 1"))
      .rejects.toThrow(/customers_company_number_key/);
  });
});

describe("data browser API", () => {
  it("lists tables and serves rows and integrity read-only", async () => {
    const url = process.env.DATABASE_URL as string;
    const ro = pool(withDb(url, TEST_DB), true);
    const server = buildApp({ read: ro, write: app });
    try {
      const tables = await server.inject({ method: "GET", url: "/api/tables" });
      expect(tables.statusCode).toBe(200);
      const names = (tables.json().groups as { tables: { name: string }[] }[]).flatMap((g) => g.tables.map((t) => t.name));
      expect(names).toContain("job_events");
      expect(names).not.toContain("chain_heads");

      const rows = await server.inject({ method: "GET", url: "/api/tables/job_events?limit=5" });
      expect(rows.json().rows).toHaveLength(5);
      expect(rows.json().rows[0].seq).toBe(1);

      const bad = await server.inject({ method: "GET", url: "/api/tables/pg_authid" });
      expect(bad.statusCode).toBe(404);

      const integrity = await server.inject({ method: "GET", url: "/api/integrity" });
      expect((integrity.json().chains as { valid: boolean }[]).every((c) => c.valid)).toBe(true);

      await expect(ro.query("INSERT INTO settings (key, value, description) VALUES ('x', '1', 'x')")).rejects.toThrow(/read-only/);
    } finally {
      await server.close();
      await ro.end();
    }
  });
});
