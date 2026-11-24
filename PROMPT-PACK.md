# Claude Code Prototype Prompt Pack

Adapted from the AI Studio Prototype Prompt Pack (Nov 20, 2026, Neil McGoohan).

## How to use this pack

Put `CLAUDE.md` in the project folder once, then run the seven prompts in order. Test each one in the browser before moving on. Together they build a two-device investor demo: an engineer completes a job on a phone and the laptop updates live.

`CLAUDE.md` replaces AI Studio's System Instructions box. Claude Code reads it automatically at the start of every session in that folder, so you never paste it again. If a standard changes, edit the file.

### What is different from AI Studio

| AI Studio | Claude Code |
|---|---|
| System Instructions box | `CLAUDE.md` in the project folder |
| Build mode preview panel | Claude runs the app on your laptop and opens it in the built-in browser pane |
| "Enable the database" button | Claude sets up PostgreSQL locally in Docker; Cloud SQL is used when you deploy |
| Settings > GitHub > push | Ask Claude to "commit and push"; it writes the commit message |
| Gemini for the Board "Ask" screen | Claude (Anthropic API) for the Board "Ask" screen |
| One-click deploy to Cloud Run | Claude runs the `gcloud` commands for you after you sign in once |
| Code tab > download zip | The code is already a normal folder on your laptop |

## Setup (once, on the laptop)

1. **Claude Code**: use the Claude desktop app (Code tab) or the `claude` command in a terminal, with a Pro, Max, Team or Enterprise plan.
2. **Install the tools**: Node.js (LTS), Git, Docker Desktop and the Google Cloud CLI (`gcloud`). If you're unsure, ask Claude: *"Check whether Node, Git, Docker and gcloud are installed and tell me what's missing."* Do the installs yourself.
3. **Make a project folder**, e.g. `Documents\northgate-fm-prototype`, and put `CLAUDE.md` in it. Open that folder in Claude Code.
4. **GitHub**: create a free account at github.com (Sign up, pick the free plan, confirm the emailed code). Then install the GitHub CLI and sign in yourself by typing `gh auth login` in a terminal. Claude can then create the repo and push.
5. **Anthropic API key** (needed from Prompt 4): create one at console.anthropic.com, then paste it into the project's `.env` file yourself as `ANTHROPIC_API_KEY=...`. This is separate from your Claude subscription and is billed per use; the demo uses very little.
6. **Google Cloud** (needed from Prompt 3): use a personal Google account, create a project with billing enabled, then run `gcloud auth login` yourself. Claude does the rest.

**Tip:** for each prompt, switch to **Plan mode** first (the mode picker by the message box). Claude explains what it will build and which tables change, and you approve before any code is written.

The fictional demo company is Northgate FM, with invented customers, sites and engineers. You can change the name, but keep all the data made up.

| Prompt | Delivers | Main device |
|---|---|---|
| 1 | Database, data model, synthetic data | n/a |
| 2 | Engineer journey | Phone |
| 3 | Client manager invoicing, first deploy | Laptop |
| 4 | Board questions in plain English | Laptop |
| 5 | Fraud alert and audit proof | Laptop |
| 6 | Plant-room schematic and building health score | Both |
| 7 | Polish, responsive check, demo mode | Both |

## Saving to GitHub

GitHub is a free online store for your code. Saving there means you own the code, keep every version, and can go back if a prompt breaks something.

**Once Prompt 1 works**, ask Claude:

> Initialise git, add a .gitignore that excludes .env and node_modules, create a **private** GitHub repository called northgate-fm-prototype with a short description, and push. Give me the link.

Bookmark the link.

**After every prompt that works**, say *"commit and push"*. To undo a bad prompt, say *"go back to the last commit"*. Claude will show you what would be lost and ask before discarding anything.

---

## Prompt 1: Foundation

Builds the database and the realistic data that every later screen depends on.

```text
Set up the project and a PostgreSQL database (local Postgres 16 in Docker via docker-compose, with migrations, ready to point at Cloud SQL for PostgreSQL later). Create the data model and seed it with realistic synthetic UK data for Northgate FM. Follow CLAUDE.md.

Tables (with keys and constraints):
- customers (organisation name, Companies House-style number, client manager)
- sites (UPRN-style reference, address from lookup, latitude/longitude, customer)
- access_points (site, label e.g. 'Rear service gate', lat/long, three-word label, instructions, photo placeholder)
- assets (site, type e.g. boiler, chiller, pump, AHU, water heater; make, model, serial, install date, condition grade A-D, QR code value)
- asset_connections (from_asset, to_asset, medium e.g. heating flow, chilled water) for schematics
- engineers (name, skills, home location, van id, certifications with expiry dates e.g. Gas Safe)
- vans and van_stock (part, quantity, min, max)
- parts (catalogue code, description, unit cost)
- jobs (site, asset, type reactive/planned, priority, status, scheduled engineer and time)
- job_events (append-only: job, event type e.g. travel_start, arrived, checklist_done, work_start, work_end, photo_added, signed_off, departed; timestamp, lat/long, user; hash and previous hash)
- checklist_templates and checklist_responses
- ledger_entries (append-only double-entry style: account, debit, credit, job, invoice, reason; hash and previous hash)
- invoices and invoice_lines (draft/approved/sent; each line linked to job events or stock movements as evidence)
- stock_movements (append-only: part, from, to, quantity, job)
- sensor_readings (asset, metric, value, timestamp)
- alerts (type, severity, evidence, status)

Enforce append-only with database triggers that reject UPDATE and DELETE on job_events, ledger_entries and stock_movements.

Seed data (a repeatable seed script I can re-run):
- 6 customers, 15 sites across Yorkshire and the North East, 120 assets
- 8 engineers with vans, stock and certifications (one certification expiring soon)
- 12 months of job history, ledger entries, invoices and sensor readings with realistic patterns, with valid hash chains
- Today's schedule: 5 jobs for engineer 'Sam Patel', starting with a boiler fault at 'Riverside Medical Centre'
- Two hidden anomalies for later: one engineer claiming time with no matching arrival location, and one invoice just under an approval limit

Show me the schema and a summary of the seeded data. No screens yet beyond a simple data browser. Start the app and open the data browser in the browser pane.
```

## Prompt 2: Engineer journey (phone)

The heart of the demo: one job from preparation to customer signature, on a phone.

```text
Build the Engineer role, optimised for phone (test at 390px wide in the browser pane) but responsive.

Home screen 'Today': Sam Patel's jobs in time order as large cards (site, asset, issue, time window, distance). One primary button: 'Start next job'.

Job flow, shown as a simple horizontal progress line inspired by Tesla's service mode: Prepare > Travel > Arrive > Checklist > Work > Sign off > Leave. The current step glows teal.

1. Prepare: parts needed vs van stock (green tick or amber 'collect from trade counter'), tools, and Sam's certifications valid for this job. Pre-journey checklist.
2. Travel: tap to start; show map placeholder and ETA; the customer would see 'Sam is on the way'.
3. Arrive: confirm arrival using device location (with a simulated location fallback for desktop demos); show the access point with its three-word label, instructions and photo.
4. Checklist: pre-task safety checklist built from the template for this asset type (dynamic risk assessment, isolation, asbestos register viewed). Next step stays locked until complete.
5. Work: asset panel showing make, model, service history and a 'Library' card with the relevant procedure; record readings, parts used (decrements van stock via a stock_movement), notes and before/after photos.
6. Sign off: post-task checklist, customer name and finger signature.
7. Leave: confirm departure.

Every step writes an append-only job_event with timestamp, location and hash, on the server. Time on site is derived from events, never typed.

Add a small 'event trail' drawer showing each event and its hash, to show integrity.

Make the dev server reachable from my phone on the same Wi-Fi and tell me the address to open.
```

## Prompt 3: Client manager invoicing (laptop)

Creates the lean-forward moment: the phone finishes a job and the laptop updates within seconds.

```text
Build the Client Manager role, optimised for laptop (1440px) but responsive.

Home screen: the client manager's customers with three live panels: 'Ready to bill', 'Awaiting my approval', 'Overdue payments'. Plus a live activity feed of jobs in progress, updating in real time without refresh (SSE or WebSockets fed by Postgres LISTEN/NOTIFY).

When an engineer signs off a job, within seconds:
- the job moves to complete in the activity feed with a subtle highlight
- a draft invoice appears in 'Ready to bill', built automatically: labour from job_events time, parts from stock_movements, rates from the customer contract
- the certificate (e.g. boiler service record) is generated and filed to the site's record

Invoice screen: each line shows its evidence on click (time events, photos, signature, parts). The client manager can adjust a line only with a recorded reason, choose full or partial billing, and approve. Approval writes balanced ledger_entries in one transaction; corrections are new entries, never edits.

Apply approval limits: invoices above £5,000 need a second approver, and the person who scheduled the work cannot approve it.

Make the phone and laptop views work together so I can demo them side by side on two devices using the role switcher. Prove it by opening an engineer tab at 390px and a client manager tab at 1440px in the browser pane, completing a job in one and showing the invoice appear in the other.
```

**Once Prompt 3 works, deploy** so you always have a shareable link. Ask Claude:

```text
Deploy this to Google Cloud: create a Cloud SQL for PostgreSQL instance (smallest tier), run the migrations and seed, store the database password and API keys in Secret Manager, and deploy the app to Cloud Run. Tell me each step before running it, and give me the public URL at the end. Add the redeploy steps to the README.
```

After later prompts, say *"redeploy"*.

## Prompt 4: Board questions (laptop)

Shows that the board needs no dashboards: it asks in plain English and gets answers grounded in the records.

```text
Build the Board Member role, laptop-first.

A single, elegant 'Ask' screen with one large question box and a few suggested questions:
- 'Which sites cost us most in repeat visits this quarter?'
- 'What is our first-time fix rate by engineer this month?'
- 'Which customers have invoices overdue more than 30 days?'
- 'Which assets are most likely to fail in the next 90 days?'

Use Claude via the Anthropic TypeScript SDK (use the claude-api skill, key from ANTHROPIC_API_KEY in .env, called only from the backend) to translate the question into a read-only SQL query against approved views (not raw tables). Run it and show:
1. A one-sentence answer in plain English
2. A simple chart or table where helpful
3. A 'Show working' toggle revealing the SQL and the records used, with links to the underlying jobs or invoices

The model must never write to the database: run its SQL as a separate Postgres role that can only SELECT from the approved views, inside a read-only transaction with a statement timeout, and reject anything that is not a single SELECT. If a question cannot be answered from the data, say so plainly.

Also add three headline figures across the top: revenue this month, jobs completed today, first-time fix rate. These update live.
```

## Prompt 5: Fraud alert and audit proof

Shows integrity built in: problems caught as they happen, and records provably unaltered.

```text
Add fraud detection and an Auditor role.

Fraud detection (runs continuously on new events):
- Flag time claimed on a job with no arrival event within 200m of the site
- Flag invoices within 5% below an approval limit
- Flag the same person scheduling and approving the same work
- Flag parts used with no matching job
Alerts appear as a calm but noticeable card on the Client Manager and Board screens, with severity, the evidence (map, events, amounts) and buttons: 'Assign reviewer', 'Mark as explained'. Trigger the two seeded anomalies so alerts appear in the demo.

Auditor role (read-only, laptop):
- Period selector to view records as at any date
- Ledger listing with filters, each entry linked to its evidence
- 'Verify integrity' button: recompute the hash chain for job_events and ledger_entries and show a clear result: 'All 48,213 records verified: complete and unaltered' (using the real count) with a green seal, or highlight any break
- 'Sample' tool: pick 10 random invoices and auto-assemble an evidence pack for each
- Export to CSV

Add a hidden demo control that simulates a direct database tamper on one ledger row, so I can show the verification catching it, then restore it. This is the only code allowed to bypass the append-only trigger: keep it isolated, clearly labelled, and disabled unless demo mode is on.
```

## Prompt 6: Plant-room schematic and building health

The Tesla service-mode moment, plus a building health score that sells the long-term relationship.

```text
Add a Building view for each site, available to Client Manager and Engineer.

1. Live schematic: draw the site's heating system as an SVG diagram generated from assets and asset_connections (boiler > pumps > valves > heating zones; hot water cylinder > outlets). Animate flow along pipes, colour by temperature (blue to amber), and label live readings from sensor_readings. Simulate readings updating every few seconds (a server-side simulator writing to sensor_readings). When a value goes out of range, the component pulses red and a 'Raise job' button appears, which creates a job with the readings attached.

Make the Riverside Medical Centre boiler show a fault, linked to Sam Patel's first job, so the schematic, the job and the phone all tell the same story.

2. Building health score: a score out of 100 for the site, broken down by system (heating, water hygiene, electrical, fire, fabric). Inputs: asset condition grades A-D, planned maintenance completed on time, repeat reactive visits, compliance certificates in date, sensor anomalies. Show a 12-month trend line, the top three risks, prioritised actions with estimated costs, and a five-year spend forecast.

On phone, the schematic should be pinch-zoomable and the health score shown as a compact card.
```

## Prompt 7: Polish and demo mode

Makes it feel like a finished product and makes the pitch repeatable.

```text
Polish the whole app for an investor demo.

Responsive check: review every screen in the browser pane at 390px (phone), 820px (tablet) and 1440px (laptop), taking screenshots. Fix any overflow, cramped tables or tiny touch targets. Tables become cards on phone.

Visual polish: consistent spacing, typography and the teal accent; smooth transitions between steps; skeleton loaders instead of spinners; empty states with helpful text; a refined light and dark mode.

Make the app installable as a Progressive Web App with an icon and splash screen, so it opens from a phone home screen like a native app.

Demo mode (hidden behind a small settings icon):
- 'Reset demo' restores the seeded data and Sam Patel's schedule to the start of the day
- 'Fast forward' advances the engineer journey one step, for presenting without walking through every screen
- 'Trigger fault' fires the Riverside boiler sensor fault
- 'Trigger fraud alert' fires the seeded anomalies

Finally, write MOCKED-FEATURES.md listing every feature that is mocked or simulated rather than real (e.g. maps, location fallback, sensor feed, three-word labels), so I can describe them accurately to investors.
```

---

## Checks after each prompt

`CLAUDE.md` tells Claude to run these itself. Still, read its report and check these before moving on. If one fails, tell Claude what failed and re-test.

- [ ] The database is still PostgreSQL (Cloud SQL when deployed), not Firestore
- [ ] Event and ledger tables have no UPDATE or DELETE in the code; corrections create new rows; the database trigger still blocks edits
- [ ] New screens work at phone and laptop widths (try it on your real phone too)
- [ ] Earlier features still work (re-run the engineer journey end to end)
- [ ] No real names, companies or addresses have crept in
- [ ] The working version is committed and pushed to GitHub (and redeployed, after Prompt 3)

A quick way to ask for all of this: *"Run the checks in CLAUDE.md and report the results."*

## Before showing investors

- [ ] Rehearse the two-device script: the phone completes a job, the laptop shows the invoice and certificate, the board asks a question, the fraud alert fires, the integrity check runs, the schematic shows the fault
- [ ] On demo days, set a minimum of one instance in Cloud Run (and make sure Cloud SQL is running) so the first screen loads instantly. Ask Claude to set it back to zero afterwards to save cost
- [ ] Record a backup video of the full demo
- [ ] Be clear that this is a prototype: vibe-coded to show the experience, with the production platform built properly under the full method once customers commit
