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
npm run dev                   # API on :3001, web on https://localhost:5173 (self-signed certificate)
```

Open https://localhost:5173 and accept the certificate warning once. The header has a role switcher: **Engineer** (Sam Patel's day) and **Data** (a read-only data browser with a live hash-chain check). The other roles are built in later prompts.

### Testing on your phone

The dev server listens on your network over HTTPS. Phones only allow GPS and the camera on secure pages, so plain HTTP won't do.

1. Find your PC's Wi-Fi address (`ipconfig`), for example `192.168.0.219`. Open `https://<that address>:5173` on a phone on the same Wi-Fi, and accept the certificate warning.
2. If the page doesn't load, Windows Firewall is blocking it. From an **administrator** PowerShell, run:
   `New-NetFirewallRule -DisplayName "Northgate FM dev 5173" -Direction Inbound -Protocol TCP -LocalPort 5173 -Action Allow -Profile Private,Public`
   Remove it later with `Remove-NetFirewallRule -DisplayName "Northgate FM dev 5173"`.
3. Set `DEV_HTTPS=false` to serve plain HTTP instead (desktop only; GPS falls back to a simulated location).

## Engineer journey

`/engineer` shows today's jobs as large cards, with one action: **Start next job**. A job then runs through **Prepare › Travel › Arrive › Checklist › Work › Sign off › Leave**:

- Every step is one `POST /api/engineer/jobs/:id/events`. It carries an idempotency key (retries never duplicate), the device id and the location, including whether it came from GPS or was simulated.
- The **server** enforces the order: no travel before the pre-journey check, no work before the safety checklist, no finishing without before and after photos, no sign-off without the post-task check.
- Writes that go together happen in one transaction:
  - **Parts used** decrement van stock and write a `stock_movement`.
  - **Photos and signatures** are stored in `job_attachments` with a SHA-256 that is also in the event's hash-chained payload.
  - **Arrival** is checked against a 150 m geofence. An arrival outside it needs an explicit "Record anyway", and is flagged.
- Time on site comes only from events (the `job_time_on_site` view). The **Event trail** drawer shows each event's hash and previous hash, and can verify the whole chain.
- Completing a job changes the demo state. `npm run seed` resets it.

## Client manager and invoicing

`/manager` is designed for laptop (1440 px) and also works on a phone. An **Acting as** picker stands in for sign-in. It opens as Hannah Lowther, who manages Aire Valley Health and Calder Logistics; Gareth Milburn (Finance) is the second approver.

- **Live:** the API holds one Postgres `LISTEN fm_live` connection, fed by `pg_notify` triggers on job events, jobs, invoices and documents. It pushes to browsers over Server-Sent Events (`/api/stream`), so there's no polling and no refresh.
- **Home:** customers, then **Ready to bill**, **Awaiting my approval** and **Overdue payments**, plus today's jobs updating as engineers work.
- **At sign-off**, in the same transaction as the `signed_off` event:
  - A **draft invoice** is built: call-out from the arrival event (reactive jobs only), labour from work start to work end (quarter hours, 30 minutes minimum), and parts from the job's stock movements at cost plus markup. All rates come from the customer's contract.
  - A **PDF certificate** (boiler service record, legionella record, F-Gas record or service record) is generated and filed to the site. It is stored in `documents` with its SHA-256.
- **Invoice screen:**
  - Click any line to see its evidence (events with GPS and hash, or the stock movement). Photos, the signature, checklists and the certificate sit alongside.
  - **Adjust** a line only with a reason. The change is kept permanently in `invoice_adjustments`.
  - **Full or partial billing:** with partial, the unticked lines move to a follow-on draft invoice.
  - **Approve** posts balanced entries in one transaction: debtors, sales and VAT.
  - **Withdraw approval** (with a reason) posts reversing entries. Nothing is edited.
- **Rules,** enforced by database triggers as well as the API:
  - Above £5,000 net, an invoice needs two *different* approvers. The ledger is posted at the second approval.
  - Whoever scheduled the work cannot approve it. Sam's 11:45 job was scheduled by Hannah, so its invoice goes to Finance.
  - Lines are frozen once an invoice leaves draft.

## Board questions

`/board` is designed for laptop. It has three live headline figures (revenue this month, jobs completed today, first-time fix rate) and one question box.

1. **Claude writes the query.** Claude Opus 5.5, called only from the server through `@anthropic-ai/sdk`, turns the question into one SQL `SELECT` (structured output). The data dictionary it sees is generated from the comments on the approved `board.*` views, and cached between questions.
2. **The query is checked.** Postgres's own parser (`libpg-query`) must find exactly one plain `SELECT` that reads only `board.*` views. Writes, multiple statements, `SELECT INTO`, `FOR UPDATE`, `pg_*` functions and data-changing CTEs are rejected.
3. **The query runs locked down.** It runs as **`northgate_board`**, a database role that can read the board views and nothing else. It runs in a `READ ONLY` transaction that is always rolled back, with a 3-second statement timeout and a 500-row cap. If the SQL fails, Claude gets one retry with the error.
4. **Claude writes the answer.** A second call phrases a one-sentence answer from the returned rows only. A chart or table is shown, and **Show working** reveals the SQL and the rows, with links to read-only job and invoice records (`/records/...`).
5. **Every question is logged** in `fm.board_questions` (append-only): the question, SQL, outcome, model, tokens and timing.

**Setup:** board questions need `ANTHROPIC_API_KEY` in `.env`. Restart `npm run demo` after adding it. Without a key, the headline figures still work and the question box says what's missing. A per-process limit of 20 questions a minute guards against runaway costs.

## Fraud detection

A detector in the server re-runs four rules at start-up and shortly after every new job event, invoice change or stock movement. It uses the same Postgres `LISTEN/NOTIFY` feed as the live screens. The rules are in `server/src/fraud/rules.ts`:

| Rule | Fires when |
|---|---|
| Time claimed without an arrival | Work time is recorded, but no arrival event is within 200 m of any of the site's access points |
| Just under the approval limit | An approved or sent invoice's net total is within 5% below the single-approver limit (£4,750 to £5,000) |
| Same person scheduled and approved | Whoever scheduled a job also approved its invoice. The database already blocks this; the rule is the detective control |
| Parts with no matching job | A part consumed on site has no part-used event, came from another engineer's van, or was used outside the on-site window |

**How alerts work:**
- **Recorded once:** each rule is a single `INSERT … SELECT … ON CONFLICT DO NOTHING` with a duplicate-prevention key, so an alert is raised once and keeps the evidence as it was when it fired.
- **Where they appear:** in a card on the Client manager screen (scoped to that manager's customers) and on the Board screen (all customers).
- **Actions:** **Assign reviewer** and **Mark as explained** (a written explanation is required). Both are logged in the append-only `alert_actions`.
- **Seeded anomalies:** the two seeded anomalies are flagged as soon as the app starts.

## Auditor

`/auditor` is designed for laptop. Every request runs on a read-only database connection, so the database refuses any write.

- **Records as at:** the trial balance, ledger and invoice statuses as they stood at the end of any date. Statuses are rebuilt from the approval log.
- **Ledger:** filter by account, dates, text or amount. Every entry links to its invoice or job evidence, and **Export CSV** exports the filtered rows.
- **Verify integrity:** recomputes the SHA-256 chain over every job event and ledger entry. The result is either *"All N records verified: complete and unaltered"*, or the first broken record with its stored and recomputed hashes.
- **Sample:** draws 10 random approved or sent invoices. The same seed always gives the same sample. Each gets an evidence pack with 10 checks, printable or savable as PDF; the sample exports to CSV.

### Demo tamper control (demo mode only)

With `DEMO_MODE=true` in `.env`, press **Shift+D** on the Auditor screen to show **Tamper with a row** and **Restore**:
- **Tamper** adds £1,000 to one sales posting directly in the database.
- **Verify integrity** then shows the break at that row.
- **Restore** puts the original back.

This is the only code allowed to bypass the append-only trigger: `server/src/demo/tamper.ts`. It uses the owner role inside one transaction, keeps the original in an owner-only backup table, and isn't loaded at all when demo mode is off.

## Building view

`/sites/:id` is for the client manager (linked from each customer card on their home screen) and the engineer (**Building** on any job). It works on laptop and phone.

- **Live schematic:** generated from the site's assets and `asset_connections` (`server/src/building/layout.ts`), with no per-site drawing.
  - **Layout:** columns by role (heat sources › pumps › valves and cylinder › zones, air handling and outlets) and lanes by circuit (heating, chilled water, hot water).
  - **Pipes:** coloured blue to amber by water temperature, animated while flowing; returns are dashed.
  - **Readings:** each component is labelled with its latest values.
  - **Phone:** pinch or drag to zoom.
- **Sensor simulator** (`server/src/building/simulator.ts`, simulation only): writes `sensor_readings` every 5 s for sites someone has open, and every 15 minutes for the rest.
  - Faults in `sensor_faults` hold a reading at its fault level until a job on the cause component records *work end*. The fault then clears, its sensor alert resolves, and readings recover.
  - Riverside Medical Centre's Boiler 1 starts in a low-pressure lockout linked to Sam Patel's 08:00 job. When he finishes the work, the schematic recovers live.
- **Out of range:** the reading rules are in `server/src/building/thresholds.ts`, for example pressure below 0.8 bar, stored hot water below 60 °C, or vibration above 4.5 mm/s.
  - A component in alarm pulses red.
  - **Raise job** creates a reactive job with the readings attached (`job_source_readings`).
  - A component that already has a job, or whose problem is caused by one that does (shared pressure, cool rooms), links to that job instead.
- **Building health score** (`server/src/building/health.ts`, a transparent heuristic): out of 100, from five systems.
  - **System weights:** heating 30%, water hygiene 25%, fire 20%, electrical 15%, fabric 10%.
  - **Inputs per system:** condition grades, planned maintenance on time, repeat reactive visits, certificates in date, and sensor anomalies.
  - **Also shown:** a 12-month trend, the top three risks, prioritised actions with estimated costs, and a five-year spend forecast (planned, reactive, replacements, certificates; 3% a year inflation).

### Two-device demo

Open `https://<your PC's IP>:5173/engineer` on a phone and `https://localhost:5173/manager` on the laptop. When Sam signs a job off on the phone, the draft invoice appears in Ready to bill in about a second. `npm run e2e:side-by-side` proves this automatically: an engineer tab at 390 px and a manager tab at 1440 px, timing how long the invoice takes to appear. It saves side-by-side images to `e2e-output/side-by-side/`.

See `docs/mocked-features.md` for what is simulated.

## Scripts

| Command | What it does |
|---|---|
| `npm run db:up` / `db:down` | Start or stop the local Postgres container (data persists in the `pgdata` volume) |
| `npm run db:migrate` | Apply any new numbered migrations in `db/migrations/` |
| `npm run seed` | **Reset** and reseed. It is re-runnable and deterministic for a given day. `SEED_TODAY=YYYY-MM-DD` pins "today". It refuses to run when `NODE_ENV=production` |
| `npm run dev` | API and web dev servers with reload |
| `npm run typecheck` | Strict type check of server, web and tests |
| `npm run build` | Type check, then build the web app to `dist/web` (the API serves it when present) |
| `npm test` | Integration tests (database rules and the engineer API) against separate test databases. The dev data is untouched |
| `npm run e2e:side-by-side` | Builds, then runs the two-device demo in headless Chrome: the phone completes a job while the laptop watches live, then the invoice is opened, its evidence checked and it is approved. It uses `northgate_e2e` and saves screenshots to `e2e-output/side-by-side/` |
| `npm run e2e:building` | Builds, then shows Riverside's schematic in fault on the laptop while Sam completes the job on a 390 px phone; the laptop recovers by itself. Then raises a job from a fault at another site and pinch-zooms on the phone. Screenshots go to `e2e-output/building/` |
| `npm run e2e:audit` | Builds, then walks the fraud alert card (evidence, assign, explain) and the Auditor screen: the seal, the tamper caught and restored, as-at dates, sample, evidence pack and CSV exports. Screenshots go to `e2e-output/audit/` |
| `npm run e2e:board` | Builds, then asks the four suggested board questions at 1440 px, opens Show working and a record link, and checks the headline figures update live. Uses the real model if `ANTHROPIC_API_KEY` is set (a few pence), or replays known-good SQL otherwise. Screenshots go to `e2e-output/board/` |
| `npm run e2e:engineer` | Builds, then drives Sam's first job end to end in headless Chrome at 390 px (GPS, photos, signature), checks the database, and saves screenshots to `e2e-output/`. It uses its own `northgate_e2e` database. Needs Chrome, or set `CHROME_PATH` |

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
| `006_billing_live.sql` | Invoice status `pending_second_approval`, `billing_mode` and `parent_invoice_id`; `invoice_adjustments` (append-only, a reason is required); `documents` (append-only certificates with SHA-256); approval-rule and frozen-line triggers; `pg_notify` triggers for live updates |
| `009_building.sql` | Assets gain `system`, `asset_class`, `expected_life_years` and `replacement_cost`, plus new types (valves, heating zones, hot water outlets, electrical, fire, fabric). New tables: `compliance_certificates` (append-only), `job_source_readings` (append-only) and the simulator's `sensor_faults`. `board.assets` is limited to plant |
| `008_fraud_audit.sql` | Fraud alert types; a duplicate-prevention key, reviewer and explained resolution on `alerts`; the append-only `alert_actions`; `fm.distance_m()`; and the owner-only `demo_tamper_backups` |
| `007_board_views.sql` | The `board` schema of approved, commented reporting views; the `northgate_board` role (SELECT on `board.*` only); and the append-only `board_questions` log |
| `005_engineer_journey.sql` | `job_attachments` (photos and signatures, append-only, SHA-256 checked by constraint), `library_documents` (Library procedures), and the `part_collected` event type |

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

- 6 customers and 15 sites across West, North and South Yorkshire, the East Riding, Tyne and Wear, County Durham and Teesside, with 120 plant assets and plant-room pipework. Each site also has 12 building components (zone valves, heating zones, hot water outlets, and electrical, fire and fabric items), compliance certificates with 18 months of renewal history, and simulated sensor faults for the Building view.
- 8 engineers with vans, van stock and certifications. Tom Hebden's Gas Safe registration expires in 18 days.
- 12 months of history: planned maintenance plus seasonal reactive faults (boilers in winter, chillers in summer, more faults on older kit), with full event trails, checklists, stock movements, invoices, payments and a balanced ledger.
- Sensor readings every 4 hours for 12 months, with weather-driven heating and cooling, filter fouling that resets at each filter change, and fault signatures before reactive jobs.
- **Today:** five jobs for Sam Patel, starting at 08:00 with a P1 boiler fault (low system pressure) at Riverside Medical Centre. The sensor data shows the pressure falling for 12 days beforehand, and one of today's needed parts (a pump seal kit) is not on his van.
- **Two hidden anomalies,** left for later prompts to detect. No alert is raised for either.
  - One job where the engineer's "arrived" location is about 5 km from the site, but work time was claimed and billed.
  - One invoice at £4,985.00 net, just under the £5,000 second-approver limit, carrying a compressor priced above catalogue.

Town names are real, for realism. Every company, person, street, UPRN, company number, registration and three-word label is invented.

## Running the demo

The demo runs on your laptop. The phone connects to it over the local network; nothing is hosted.

**Once, on this laptop:** allow the phone through Windows Firewall. From an **administrator** PowerShell, run:
`New-NetFirewallRule -DisplayName "Northgate FM dev 5173" -Direction Inbound -Protocol TCP -LocalPort 5173 -Action Allow -Profile Private,Public`

**On demo day:**

1. Start Docker Desktop.
2. Run `npm run seed` that morning. This resets everything and builds Sam Patel's schedule for *today*.
3. Run `npm run demo`. It starts the database and app, and prints the two addresses:
   - laptop: `https://localhost:5173/manager`
   - phone: `https://<laptop IP>:5173/engineer`
4. Open both before the meeting and accept the certificate warning once on each device.
5. **At a venue:** guest Wi-Fi usually stops devices reaching each other. Turn on the laptop's **Mobile hotspot** (Windows Settings › Network › Mobile hotspot), join it from the phone, and use the hotspot address that `npm run demo` prints (usually `192.168.137.1`).

**To reset between run-throughs,** run `npm run seed` again (about 20 seconds).

## Hosting (not decided)

There is no hosted copy yet: the demo runs locally. The app is cloud-neutral, so it can move anywhere that runs Node and PostgreSQL 16:

- **Connections:** set `DATABASE_OWNER_URL` (migrations and seed) and `DATABASE_URL` (the restricted app role). Set `DATABASE_SSL=true` if the database needs it.
- **Database setup:** run `npm run db:migrate`, then `ALLOW_DESTRUCTIVE_SEED=yes npm run seed` for demo data.
- **App:** run `npm run build`, then `npm start`. It serves the web app and `/api` on `PORT`.
- **Before exposing a public link,** add sign-in or at least a shared demo password: there is no sign-in yet.
