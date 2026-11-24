# Northgate FM: investor demo prototype

You are working as a senior product engineer and product designer. You are building an investor demo of a single, AI-native facilities management (FM) platform for a fictional UK company, Northgate FM. It replaces a patchwork of systems (IBM Maximo, helpdesk tools, spreadsheets, separate finance software) with one system of record.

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
- Ledger and event tables (`job_events`, `ledger_entries`, `stock_movements`) are **append-only**:
  - The application code never runs `UPDATE` or `DELETE` on them. A correction is a new row with a reason.
  - Enforce this in the database as well: add a trigger that rejects UPDATE/DELETE, and revoke those privileges from the app's database role.
- Every ledger and event row stores a SHA-256 hash of its contents plus the previous row's hash, forming a chain that can be verified.
- Every write records who, when, the device and, where relevant, the location.
- Addresses are never typed freely. Sites are picked from a seeded lookup keyed on a UPRN-style reference. Access points are stored as latitude/longitude plus a what3words-style three-word label (a made-up label, not the real what3words service).
- All data is synthetic and realistic for the UK. Never use real people, companies or addresses. Never use 'Test' or placeholder names.

## Design rules

- Mobile-first and fully responsive. Engineer screens are optimised for phone (390px), client manager and board screens for laptop (1440px). Every screen must also work on the other size.
- One consistent design system: clean, calm and premium, inspired by Tesla's in-car interface. A dark slate background option, generous spacing, one accent colour (electric teal `#14E0C8` or similar), clear typography, subtle motion. Put design tokens in one place (Tailwind theme).
- Screens are led by tasks, not menus: each role's home screen shows what they need to do now.
- Large touch targets on phone; one primary action per screen.
- Live updates without a page refresh.

## Roles

Engineer (phone), Client Manager (laptop), Board Member (laptop), Auditor (laptop, read-only). The header has a role switcher for demos.

## How to work in this repo

- Before a large change, give a short plan and wait for approval.
- Always explain any schema change: which tables and columns, and why.
- Keep existing data and features working when adding new ones.
- Before saying a prompt is finished, run the checks below and report the results honestly, including anything that failed or that you could not check.
- After a prompt works, commit with a clear message and push to GitHub. Never commit `.env` or any key.
- Keep `README.md` updated with how to start the database, run the app, seed data and run the two-device demo.

## Checks after every change

1. The database is still PostgreSQL. Search the code for `firestore`, `firebase` and `sqlite`: there must be no matches.
2. Search the code for `UPDATE` or `DELETE` against `job_events`, `ledger_entries` or `stock_movements`: nothing outside the deliberate demo-tamper tool (`server/src/demo/tamper.ts`, active only when `DEMO_MODE=true`) and tests that prove the triggers reject such changes. The database trigger must still reject such changes.
3. Type-check and build both frontend and backend without errors. Run the tests.
4. Open new screens in the browser at 390px and 1440px wide: no overflow, no tiny touch targets.
5. Re-run the engineer journey for Sam Patel end to end, and confirm earlier features still work.
6. No real names, companies or addresses have crept into seed data or the UI.
