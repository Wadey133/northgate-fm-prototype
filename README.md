# Northgate FM: investor prototype

A single, AI-native facilities management platform for a fictional UK firm, **Northgate FM**. One PostgreSQL system of record covers jobs, assets, stock, invoicing, the ledger and sensors. All data is synthetic.

Stack: TypeScript (strict), Fastify on Node, React and Tailwind via Vite, and PostgreSQL 16.

## Prerequisites

- Node.js 22 or later, and Docker Desktop

## First run

```bash
cp .env.example .env          # then change both passwords
npm install
npm run db:up                 # Postgres 16 in Docker, waits until healthy
npm run seed                  # drops the fm schema, runs all migrations, loads synthetic data (~20 s)
npm run dev                   # API on :3001, web on http://localhost:5173
```

Open http://localhost:5173 for the data browser. It's read-only and shows every table, row counts, Sam Patel's schedule for today and a live hash-chain check.

## Scripts

| Command | What it does |
|---|---|
| `npm run db:up` / `db:down` | Start or stop the local Postgres container (data persists in the `pgdata` volume) |
| `npm run db:migrate` | Apply any new numbered migrations in `db/migrations/` |
| `npm run seed` | **Reset** and reseed. It is re-runnable and deterministic for a given day. `SEED_TODAY=YYYY-MM-DD` pins "today". It refuses to run when `NODE_ENV=production` |
| `npm run dev` | API and web dev servers with reload |
| `npm run typecheck` | Strict type check of server, web and tests |
| `npm run build` | Type check, then build the web app to `dist/web` (the API serves it when present) |
| `npm test` | Integration tests against a separate `northgate_test` database (the dev data is untouched) |

## Database design

Everything lives in the `fm` schema. There are two roles:

- **`northgate_owner`** runs migrations and the seed only.
- **`northgate_app`** is used by the running app. It has SELECT on everything, INSERT/UPDATE on operational tables, and only INSERT on history tables. The data browser connects as this role with every transaction forced read-only.

Migrations (numbered SQL, each checksummed; an edited migration is refused):

| File | Contents |
|---|---|
| `001_core.sql` | `users`, `settings`, `customers`, `contracts`, `site_address_lookup` (UPRN gazetteer), `sites`, `access_points`, `assets`, `asset_connections`, `parts`, `vans`, `van_stock`, `engineers`, `engineer_certifications` |
| `002_jobs_finance_sensors.sql` | `jobs`, `job_parts_required`, `job_events`, `checklist_templates`, `checklist_responses`, `stock_movements`, `ledger_accounts`, `invoices`, `invoice_lines`, `ledger_entries`, `sensor_readings`, `alerts` |
| `003_append_only_and_hash_chain.sql` | Append-only triggers, the SHA-256 hash chain, `verify_chain()` and the ledger balance check |
| `004_app_role_and_views.sql` | App-role grants, plus the views `job_time_on_site`, `invoice_balances` and `van_stock_reconciliation` |

### Integrity rules enforced by the database

- **Append-only.** `job_events`, `ledger_entries` and `stock_movements` reject UPDATE, DELETE and TRUNCATE by trigger for every role, including the owner. The app role also has no UPDATE or DELETE privilege on them. A correction is a new row: `job_events.event_type = 'correction'` with `corrects_event_id` and a reason.
- **Hash chain.** On insert, the database assigns `seq` and `prev_hash`, and sets `hash` to the SHA-256 of the row's canonical JSON. Hashes are never taken from the app. A locked chain-head row serialises inserts, so chain order is the commit order. `SELECT * FROM fm.verify_chain('job_events')` recomputes the chain from the first row and reports the first altered, missing or truncated row.
- **Double entry.** Rows in `ledger_entries` that share an `entry_group` must balance. This is checked at commit by a deferred constraint trigger.
- **Evidence.** Every `invoice_lines` row must cite a `job_event` (time or call-out) or a `stock_movement` (parts).
- **Lookups, not free text.** A site can only be created from a UPRN in `site_address_lookup`, and its coordinates are copied from the lookup by trigger. Access points carry lat/long plus a made-up three-word label. Duplicates are blocked by unique keys (company number, UPRN, serial, QR code, idempotency keys).
- **Who, when, device and where.** History rows carry `user_id`, `device_id`, `occurred_at`, lat/long and `idempotency_key`. Mutable tables are stamped with `updated_at`, `updated_by` and `updated_device` from the `app.user_id` and `app.device_id` session settings.
- **Asset on site.** Composite foreign keys make sure a job's asset, and both ends of a pipe connection, belong to the same site.

Note: the row hash covers every column. A future migration that adds a column to a hash-chained table must not give old rows a new value (add it as nullable, with no default), or historical hashes will no longer verify.

## Seed data

The seed is fixed-seed and deterministic: re-running it on the same day produces identical data. Its contents:

- 6 customers and 15 sites across West, North and South Yorkshire, the East Riding, Tyne and Wear, County Durham and Teesside, with 120 assets and plant-room pipework.
- 8 engineers with vans, van stock and certifications. Tom Hebden's Gas Safe registration expires in 18 days.
- 12 months of history: planned maintenance plus seasonal reactive faults (boilers in winter, chillers in summer, more faults on older kit), with full event trails, checklists, stock movements, invoices, payments and a balanced ledger.
- Sensor readings every 4 hours for 12 months, with weather-driven heating and cooling, filter fouling that resets at each filter change, and fault signatures before reactive jobs.
- **Today:** five jobs for Sam Patel, starting at 08:00 with a P1 boiler fault (low system pressure) at Riverside Medical Centre. The sensor data shows the pressure falling for 12 days beforehand, and one of today's needed parts (a pump seal kit) is not on his van.
- **Two hidden anomalies,** left for later prompts to detect. No alert is raised for either.
  - One job where the engineer's "arrived" location is about 5 km from the site, but work time was claimed and billed.
  - One invoice at £4,985.00 net, just under the £5,000 second-approver limit, carrying a compressor priced above catalogue.

Town names are real, for realism. Every company, person, street, UPRN, company number, registration and three-word label is invented.

## Deploying (later)

The app is cloud-neutral and containerisable. To point at Cloud SQL for PostgreSQL 16:

1. Set `DATABASE_OWNER_URL` and `DATABASE_URL` to the instance, for example through the Cloud SQL Auth Proxy on localhost. Set `DATABASE_SSL=true` if connecting directly.
2. Run `npm run db:migrate`, then `ALLOW_DESTRUCTIVE_SEED=yes npm run seed` once for the demo data.
3. Run `npm run build`, then start `tsx server/src/index.ts`. It serves `dist/web` and `/api` on `PORT`.

The full Cloud Run steps will be added when the first deploy is done (after Prompt 3).
