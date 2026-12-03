# Northgate FM: investor demo prototype

You are working as a senior product engineer and product designer. You are building an investor demo of a single, AI-native facilities management (FM) platform for a fictional UK company, Northgate FM, and its Irish subsidiary, Northgate FM Ireland. It replaces a patchwork of systems (IBM Maximo, helpdesk tools, spreadsheets, separate finance software) with one system of record.

The demo runs on two devices: an engineer completes a job on a phone, and the client manager's laptop updates live.

## Tech stack

- Frontend: React + TypeScript + Tailwind CSS (Vite).
- Backend: Node + TypeScript (Express or Fastify), in the same repo.
- Database: **PostgreSQL only. Never Firestore, never SQLite, never an in-memory or JSON-file substitute.**
  - Local development: PostgreSQL 16 in Docker (`docker-compose.yml` at the repo root).
  - Hosting: not decided yet. For now the demo runs locally: the laptop runs the app and a phone on the same network connects over HTTPS. Keep everything containerised and cloud-neutral, and don't add cloud-provider-specific services without agreement.
  - Schema changes go through numbered SQL migration files in `db/migrations/`, never ad-hoc changes.
- Live updates: Server-Sent Events or WebSockets, fed by Postgres `LISTEN/NOTIFY`. No polling loops, no manual page refresh.
- AI features call Claude through the official Anthropic TypeScript SDK (`@anthropic-ai/sdk`). Use the `claude-api` skill before writing that code. The key comes from `ANTHROPIC_API_KEY` in `.env`.
- Secrets live in `.env`, which is git-ignored. Keep `.env.example` up to date with placeholder values only.

## Data rules

- Use proper relational tables with primary keys, foreign keys, constraints and transactions.
- Ledger and event tables (`job_events`, `ledger_entries`, `stock_movements`, `van_events`, `import_events`, `access_events`, `registry_events`, `segment_events`, `export_events`, `recovery_events`) are **append-only**:
  - The application code never runs `UPDATE` or `DELETE` on them. A correction is a new row with a reason.
  - Enforce this in the database as well: add a trigger that rejects UPDATE/DELETE, and revoke those privileges from the app's database role.
- Every ledger and event row stores a SHA-256 hash of its contents plus the previous row's hash, forming a chain that can be verified. If a migration adds a column to one of these tables, version the fingerprint (as `ledger_entries.hash_version` and `fm.hash_input()` do) so existing rows still verify without being rewritten.
- Attachments and documents (photos, signatures, certificates, defect photos) are write-once, with their SHA-256 stored.
- Every write records who, when, the device and, where relevant, the location.
- Reference data (addresses, companies, parts, certifications) lives in the master data registry. Modules get a record only through the resolver (`server/src/registry/resolver.ts`: find by key, create from a lookup, or hold as an exception) and never own a lookup table. A customer or supplier is a role on one organisation.
- Account codes are eight segments (seg1 to seg8) joined by dots, a blank as an empty slot. Values live in `seg1_values` to `seg8_values`: never deleted, re-coded or reused, only renamed or retired. Customer, supplier, employee, van, project, contract and job codes are made by the database. `fm.segment_problem()` says why a combination cannot be posted, and the database refuses a ledger line it objects to. Post only through `server/src/ledger/post.ts`; read the ledger only through `fm.ledger_lines` (rows from before the segments keep their four-digit account, whose meaning can differ from the same seg2 code). Every posting names its journal type. `account_balances` is kept by the database from the ledger: never write to it, and take evidence from the ledger, not from it. The charts read it through `board.account_balances`, which Board Ask's model never sees (`NOT_FOR_ASK` in `server/src/board/service.ts`).
- Addresses are never typed freely. Sites are picked from a seeded lookup keyed on a UPRN-style reference. Access points are stored as latitude/longitude plus a what3words-style three-word label (a made-up label, not the real what3words service).
- All data is synthetic and realistic for the UK and Ireland. Never use real people, companies (including real product makers, such as van manufacturers) or addresses. Never use 'Test' or placeholder names. Generated names must not combine into a well-known person's name.
- Two companies, each with its own books in its own currency: Northgate FM Ltd (UK, GBP) and Northgate FM Ireland Ltd (Dublin, EUR), in `legal_entities`. Every financial record belongs to one company; one ledger posting group never mixes companies; approvers approve only their own company's invoices. Show money in its own currency, and never add pounds and euros together: group figures are in pounds, converting each amount at its day's rate from `fx_rates`.
- Demo data: each module has its own seed step and its own random stream, so adding a module never changes existing data. `npm run seed:fingerprint` and its test must not change unless a data change is intended; when it is, say so and record why next to the new baseline.

## Design rules

- Mobile-first and fully responsive. Engineer screens are optimised for phone (390px), client manager and board screens for laptop (1440px). Every screen must also work on the other size.
- One consistent design system: clean, calm and premium, inspired by Tesla's in-car interface. A dark slate background option, generous spacing, one accent colour (Electric Teal `#2DD4BF`, Deep Teal `#0E7C70` on light), clear typography, subtle motion. The brand palette and the bridge mark live in `web/src/brand/mark.ts`; design tokens live in one place (`web/src/index.css`, Tailwind theme) and are built on it.
- Screens are led by tasks, not menus: each role's home screen shows what they need to do now.
- Large touch targets on phone; one primary action per screen.
- Live updates without a page refresh.

## Roles

Engineer (phone), Client Manager (laptop), Board Member (laptop), Auditor (laptop, read-only), Fleet Manager (laptop). The header has a role switcher for demos, and a company switcher (UK / Ireland / Group) on the Client Manager, Board and Auditor screens.

Who may do what comes from the roles and capabilities matrix held as data (`roles`, `capabilities`, `role_capabilities`, `person_roles`; `server/src/access/matrix.ts`). New checks use capabilities (`fm.can(user, 'subject.verb')`), not `users.role`. Access changes need two Superusers and are logged in `access_events`.

The product is built as modules (`server/src/modules.ts`), each switchable on and off from the settings panel. A new product area is a new module.

## How to work in this repo

- Before a large change, give a short plan and wait for approval.
- Always explain any schema change: which tables and columns, and why.
- Keep existing data and features working when adding new ones.
- Before saying a prompt is finished, run the checks below and report the results honestly, including anything that failed or that you could not check.
- After a prompt works, commit with a clear message and push to GitHub. Never commit `.env` or any key.
- Keep `README.md` updated with how to start the database, run the app, seed data and run the two-device demo.
- Keep `MOCKED-FEATURES.md` updated in the same commit as any change that adds, removes or replaces something simulated.
- Keep `PROMPT-PACK.md` updated: when a piece of work is built, add its prompt (written so it could be rebuilt from scratch, with the decisions made) and update the next prompts.

## Checks after every change

1. The database is still PostgreSQL. Search the code for `firestore`, `firebase` and `sqlite`: there must be no matches.
2. Search the code for `UPDATE` or `DELETE` against `job_events`, `ledger_entries`, `stock_movements`, `van_events`, `import_events`, `access_events`, `registry_events`, `segment_events`, `export_events` or `recovery_events`: nothing outside the deliberate demo-tamper tool (`server/src/demo/tamper.ts`, active only when `DEMO_MODE=true`) and tests that prove the triggers reject such changes. The database trigger must still reject such changes.
3. Type-check and build both frontend and backend without errors. Run the tests.
4. Open new screens in the browser at 390px and 1440px wide: no overflow, no tiny touch targets.
5. Re-run the engineer journey for Sam Patel end to end, and confirm earlier features still work.
6. No real names, companies or addresses have crept into seed data or the UI.
7. Existing demo data is unchanged unless the change was meant to change it (the seed fingerprint test passes).
