# Claude Code Prototype Prompt Pack

Adapted from the AI Studio Prototype Prompt Pack (Nov 20, 2026, Neil McGoohan).

## How to use this pack

Put `CLAUDE.md` in the project folder once, then run the prompts in order. Test each one in the browser before moving on. Prompts 1 to 7 build the two-device investor demo: an engineer completes a job on a phone and the laptop updates live. Prompts 8 to 12 were added as the build went on (modules, brand, fleet, the Irish company, fleet servicing), and Prompts 13 and 14 are the agreed next steps. Each new piece of work adds its prompt here when it is built, so the pack always describes how to rebuild the current prototype and what comes next.

`CLAUDE.md` replaces AI Studio's System Instructions box. Claude Code reads it automatically at the start of every session in that folder, so you never paste it again. If a standard changes, edit the file.

### What is different from AI Studio

| AI Studio | Claude Code |
|---|---|
| System Instructions box | `CLAUDE.md` in the project folder |
| Build mode preview panel | Claude runs the app on your laptop and opens it in the built-in browser pane |
| "Enable the database" button | Claude sets up PostgreSQL locally in Docker |
| Settings > GitHub > push | Ask Claude to "commit and push"; it writes the commit message |
| Gemini for the Board "Ask" screen | Claude (Anthropic API) for the Board "Ask" screen |
| One-click deploy | Not needed yet: the laptop runs the app and your phone connects over Wi-Fi. Hosting is decided later |
| Code tab > download zip | The code is already a normal folder on your laptop |

## Setup (once, on the laptop)

1. **Claude Code**: use the Claude desktop app (Code tab) or the `claude` command in a terminal, with a Pro, Max, Team or Enterprise plan.
2. **Install the tools**: Node.js (LTS), Git and Docker Desktop. If you're unsure, ask Claude: *"Check whether Node, Git and Docker are installed and tell me what's missing."* Do the installs yourself.
3. **Make a project folder**, e.g. `Documents\northgate-fm-prototype`, and put `CLAUDE.md` in it. Open that folder in Claude Code.
4. **GitHub**: create a free account at github.com (Sign up, pick the free plan, confirm the emailed code). Then install the GitHub CLI and sign in yourself by typing `gh auth login` in a terminal. Claude can then create the repo and push.
5. **Anthropic API key** (needed from Prompt 4): create one at console.anthropic.com, then paste it into the project's `.env` file yourself as `ANTHROPIC_API_KEY=...`. This is separate from your Claude subscription and is billed per use; the demo uses very little.
6. **Hosting** is not needed for now. The demo runs on your laptop, and your phone connects to it over Wi-Fi or the laptop's mobile hotspot. Choose a host (a simple service such as Render or Railway, or AWS, Azure or Google Cloud) only when you need a link that works without your laptop.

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
| 8 | Product modules with on/off switches | Both |
| 9 | Brand: logo, app icons, colours | Both |
| 10 | Fleet F1: fleet record, compliance, van pairing, defects | Both |
| 11 | Two companies and euros (module map slice 8: finance and ledger) | Laptop |
| 12 | Fleet F2: van telemetry and servicing | Both |
| 13 | Data IO: importing files | Laptop |
| 14 | Fleet F3a: misuse checks | Both |
| 15 | Fleet F3b: inspections and driving style | Both |
| 16 | People and access: roles and capabilities (finance, data, users and master data, part 1) | Laptop |
| 17 | Master data registry (finance, data, users and master data, part 2) | Laptop |
| 18a | Segments, values and account rules (finance, data, users and master data, part 3a) | Laptop |
| 18b | The segmented ledger (finance, data, users and master data, part 3b) | Laptop |
| 22 | Fleet van view, the wireframe display (built before 19 to 21 for the sponsor) | Both |
| 19 to 21 | Data IO version 3; balances, sunburst charts and segment rules (20a to 20c, built); fleet F3c AI damage detection and recovery (21a and 21b built) | Both |

Prompt numbers are the order of building. The module map's "slice" numbers (slices 2 to 12) are a separate list of product areas; where a prompt delivers one, its heading says which.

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
Set up the project and a PostgreSQL database (local Postgres 16 in Docker via docker-compose, with migrations, ready to point at a hosted PostgreSQL later). Create the data model and seed it with realistic synthetic UK data for Northgate FM. Follow CLAUDE.md.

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

**Once Prompt 3 works, rehearse the two-device demo** on your own laptop and phone: run `npm run demo`, open the printed phone address on your phone, complete a job, and watch the invoice appear on the laptop. There is no hosting step for now. When you need a link that works without your laptop, ask Claude to compare hosting options first.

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

## Prompts added during the build

These were run after Prompt 7. They are written so the same result can be rebuilt from scratch, and they record the decisions made along the way.

## Prompt 8: Product modules and switches

Makes the product modular, so each part can be built, shown or hidden on its own.

```text
Restructure the app into product modules without changing any behaviour or data.

- One list of modules in server/src/modules.ts: Jobs and field service (engineer), Client manager and invoicing (manager), Board Ask (board), Fraud, audit and integrity (assurance), Building record and sensors (building). Each entry has its API path prefixes, its screens and the function that registers its routes. The shared base (data browser, records, live stream, documents) is not a module and is always on.
- Split the seed into one step per module (core, jobs, invoicing, building), sharing one context. Prove the split changed nothing: add npm run seed:fingerprint, which prints a SHA-256 of every table for a fixed day, and a test that fails if the fingerprint changes. New modules must take their own random stream so adding them never changes existing data.
- Module switches: a new table module_switches (migration) recording who, when and which device changed each one. In the settings panel (gear icon), a Modules section with on/off switches. Switching a module off hides its role tab, screens and links on every open screen (live), and its API answers 404 "switched off". Its data stays. A demo reset keeps the switches.
- Screens that never needed a live connection (the engineer's phone) must not open one because of this.

Test switching Board and Building off and on at 390px and 1440px, with a second open screen updating without a refresh.
```

## Prompt 9: Brand

Gives the product its identity. Attach the brand sheets (the group mark, and the Ireland subsidiary mark) to the prompt.

```text
Apply the attached brand sheets to the whole app.

- The mark is a single-arch stone bridge on a Bridge Navy tile, with teal deck and water lines. Draw it once, as SVG geometry in web/src/brand/mark.ts, and use that one drawing everywhere: the app header, the app icons and iPhone splash screens (npm run icons), and the PDF certificates. Small sizes use a simplified version.
- Header: the mark and NORTHGATE FM wordmark (FM in teal) on tablet and laptop, the mark alone on phones.
- Palette: Bridge Navy #0E2A3B, Electric Teal #2DD4BF (accent on dark), Deep Teal #0E7C70 (accent and text on light), Sandstone #F4F7F8, Night Slate #0B1720 (dark background), Liffey Green #15803D and Liffey Mist #E6F4EC (Ireland). Rebuild the light and dark design tokens on it, keeping text contrast at least 4.5:1.
- Countries: each country adds an endorsement tag to the same mark (IRELAND in Liffey Green, "Éire · Dublin"). Build the Ireland version now even though it is used later.
- A brand page at /brand (Settings > Brand) showing both marks on light and dark, the icon sizes and the palette.
```

## Prompt 10: Fleet F1, fleet record and compliance

The first of three fleet slices in docs/fleet-module-plan.pdf. Read that plan first.

```text
Build fleet slice F1 from docs/fleet-module-plan.pdf as a new switchable module, Fleet, with a Fleet manager role (laptop).

Data (one migration, explained table by table): vehicle_models (make, model, diesel or electric, payload, gross weight, battery and range, service interval), fleet_batches (purchase or lease; a lease has a shared mileage allowance across the batch and an excess charge), new van columns (model, batch, VIN, first registered, status in use / spare / off the road, with a reason), van_assignments (driver history, private-use allowance), van_due_dates (MOT, tax, insurance, service), van_events (append-only and hash-chained like job_events: pairing, mileage readings, defects, services, MOTs, status changes) and van_attachments (write-once defect photos).

Decisions already made:
- Each van has a tablet in its dashboard that reads the van's telemetry (mileage, warnings) and tracks it. The engineer's phone pairs with the tablet at the start of the day. In the demo the tablet and its readings are simulated.
- Location is kept only in working hours (07:00 to 19:00, a setting). Outside them only the mileage is kept, never the route. Enforce this on the server.
- Private use is allowed up to 1,000 miles a year (a setting). Hold it per assignment.
- Use made-up makes and models only (no real manufacturers), including for the demo engineers' existing vans.

Demo data in its own seed step with its own random stream: 500 vans in batches, about a third electric, drivers at depots across the UK, due dates spread so some are due soon and a few overdue, one van that failed its MOT, a few off the road, some open defects, and the demo engineers' daily pairings. Existing data must not change (the fingerprint test proves it).

Screens:
- Fleet manager home: needs action now (off the road, overdue, safety defects), due in the next 30 days, each lease's mileage against its allowance with a forecast to the end of the term, suggested van swaps between high- and low-mileage drivers at the same depot (with the saving), the latest from the vans (live), and search.
- Van page: details, mileage, due dates, open defects (mark fixed, as a new event), driver and policy, and the sealed history.
- Engineer's phone: the van card on Today with "Pair with van"; a van screen to report a walk-round defect with a photo, and "What we record about me" (tracking hours, allowance, every record tied to them).
```

## Prompt 11: Two companies and euros (module map slice 8: finance and ledger)

Adds Northgate FM Ireland Ltd, a Dublin subsidiary trading in euro, alongside the UK company.

```text
Add legal entities and euros. The euro entity is an Irish subsidiary: Northgate FM Ireland Ltd, Dublin, with Irish VAT and euro books.

Data (one migration, explained):
- legal_entities: Northgate FM Ltd (UK, GBP, VAT 20%, approval limit £5,000) and Northgate FM Ireland Ltd (EUR, 13.5% Irish rate for repair and maintenance of buildings, limit €5,750). Move the VAT rate and approval limit out of settings onto the company.
- fx_rates: daily EUR to GBP rates (synthetic in the demo).
- entity_id on customers, contracts, invoices, ledger_entries, users and fleet_batches; currency on contracts and invoices, which must be their company's currency.
- Database rules: an invoice takes its contract's company and currency; a ledger posting takes its company from its invoice or job and is refused if they differ; one posting group may not mix companies (each company's books balance on their own); approvers must belong to the invoice's company; each company's own approval limit applies.
- Irish formats alongside UK ones: Eircodes, Irish company (CRO) numbers, Irish van registrations, RGII gas registration.
- Adding entity_id to ledger_entries changes what each row's hash covers. Version the fingerprint (hash_version) so rows written before the migration still verify without being rewritten. Prove it on the running database.
- Board views gain the company, the currency and pounds conversions at each day's rate.

Demo data: Irish staff (client manager, finance, helpdesk), two made-up Irish customers with four sites around Dublin, three engineers and their vans, and a year of history built by the same job and invoice generators as the UK (refactor them into reusable parts; the UK data must stay byte-identical), in euro, with its own random stream. One Irish invoice over the limit waits for the client manager's second approval after finance's first. Each company numbers its own invoices (UK from INV-100001, Ireland from INV-500001).

Screens: a company switcher in the header (UK £ / Ireland € / Group £ + €), with the Ireland tag beside the logo when Ireland is chosen. The Board, Auditor and client manager screens follow it; "Acting as" follows too. Money always shows in its own currency; group figures are in pounds, converting each posting at its day's rate, and pounds and euros are never added together. The Board's question answering must respect the chosen company.
```

## Prompt 12: Fleet F2, telemetry and servicing

Turns van data into booked, costed repairs that fit around engineers' jobs. See F2 in docs/fleet-module-plan.pdf. Built 27 November 2026.

```text
Build fleet slice F2 from docs/fleet-module-plan.pdf.

- Simulated van telemetry from each van's dashboard tablet: mileage, fuel or battery level, tyre pressures and fault codes, written as readings, like the building sensor simulator.
- Fault rules: each fault code or reading with its urgency. Safety-critical (for example brake warning, a tyre well under pressure, a headlight out) takes the van off the road and moves its jobs to a spare van or another engineer, recorded in the job history. Urgent means fixed within 48 hours. Routine joins the next planned visit. Due items are combined (if the MOT and service are close, book both).
- Booking around the engineer's day: first choice a mobile fitter at the site while the engineer works there, then a mobile fitter at home overnight, then a garage slot in a gap in the day. Compare the cost of each option including the engineer's lost hours.
- Work orders with status changes kept as events; made-up suppliers (mobile fitters, garages) with a map pin and three-word label.
- Costs posted to the ledger per van, in the van's company and currency (UK in pounds, Irish vans in euro), so the Board can ask about cost per mile by batch, make and model, and electric against diesel.
- Demo moment, with a demo-mode control: "low tyre pressure on Sam's van". The fleet manager's screen shows it live with a suggested booking (a mobile fitter at Calder Bank Surgery during Sam's 14:00 job); on approval, Sam's phone shows "A tyre fitter will meet you on site".

Decisions made when it was built: safety-critical faults take the van off the road automatically (the fleet manager is told); every booking waits for the fleet manager's approval; repair costs are booked net with the VAT reclaimable (accounts 5200 repairs, 1400 VAT input, 2100 suppliers); a walk-round defect becomes a work order too; the seeded year of repairs is posted monthly per company, like suppliers' statements.

Give me a short plan first, with the tables you will add.
```

---

## Prompt 13: Data IO, importing files

Fuel cards (Prompt 14) and exchange rates arrive as files from outside providers. This builds the one safe way in. Built 27 November 2026.

```text
Add a Data IO module (laptop, /data/imports) for importing files from outside providers, safely and with a full record.

- Upload a CSV and choose its type. Three types: UK fuel card statements (made-up provider Northway Fuel Services: dd/mm/yyyy dates, pounds, 20% VAT), Irish fuel card statements (made-up Lirra Fuel Cards: ISO dates, euro, 23% VAT, Eircodes) and daily EUR to GBP exchange rates. Each type maps the provider's columns to ours; a file missing a column is refused.
- Every import is staged, never written straight to the live tables. Keep the file exactly as received (write-once, SHA-256). Check every row: errors (missing fields, unknown or stopped card, bad or future date, unknown product, net + VAT not equal to the total, a transaction already imported or repeated in the file) stop the row; warnings (registration not the card's van, mileage lower than last time) are loaded and kept with it.
- Two people: someone else approves (the good rows are loaded) or rejects with a reason. The uploader can't decide on their own file, enforced in the database too. A company's fuel file is handled by that company's staff. Up to 5 MB and 20,000 rows a file.
- An approved fuel import posts its total to the company's books: 5300 Fuel and charging, 1400 VAT input, 2100 owed to the provider.
- An append-only, hash-chained import log (import_events: uploaded, approved, loaded, rejected) with who, when and device, shown with the other chains on the Data page.
- Fuel cards: one active card per van, only the last four digits stored. Loaded fuel transactions are write-once; a correction comes in as a new import.
- Seed (own step and random stream): a card for every van, six monthly statements per provider already loaded and posted, and the existing exchange rates recorded as import IMP-000000. A "Download a sample" link builds a file from the live cards with bad rows to show the checks.

Give me a short plan first, with the tables you will add.
```

Decisions made when it was built: samples are generated from the live data (so card numbers and dates match) rather than kept in a folder; the person acting is chosen with an "Acting as" picker (helpdesk, finance or fleet manager), as there is no sign-in yet; historical imports keep their files but not their row-by-row checks; fuel matching against where the van was is left to Prompt 14.

---

## Prompt 14: Fleet F3a, misuse checks

The first half of fleet slice F3 (see F3 in docs/fleet-module-plan.pdf): private miles, fuel cards, van checks and break-ins. Built 27 November 2026.

```text
Build fleet slice F3a from docs/fleet-module-plan.pdf: the misuse checks. Every alert goes through the existing review process (assign a reviewer, mark as explained), on the Fleet screen only (never the engineer's line manager or the Board), and the engineer sees what is recorded about them. The privacy approach is unchanged: location kept only in the tracking hours, the camera faces the load area only.

- Private miles: allowed up to 1,000 miles a year. Keep each van's mileage per day at the start and end of the tracking hours (van_mileage_days); private miles are the miles outside the hours less the commute (home to the first job, the last job to home), never worked out from where the van went. Flag anyone on course to pass the allowance this tax year (from 6 April), and any private use of a business-only van. Note on screen that regular private use is likely to bring the van benefit charge (to be confirmed with a tax adviser).
- Fuel cards: the transactions loaded by Data IO. Add the card providers' forecourt lists (made up, with map pins and three-word labels). Flag: the wrong fuel for the van, more litres than the tank holds (80), shop items, and a purchase more than 40 km from anywhere the van was known to be that day (its jobs and van records) in the tracking hours, or from the engineer's home outside them.
- Van checks on the phone: count every part on the van and tick off each tagged tool, weekly and at once after an out-of-hours load-door opening or alarm. Parts found short are written off through stock movements (a new destination, written_off) and tools marked missing. Counts and their lines are write-once.
- Theft: the van's tablet reports a load door opened or the alarm out of hours (no location); a load-area camera (never facing the driver) saves a clip. The next van check's gaps, the door and alarm events and the clip go to a reviewer as one alert. Footage is kept 30 days (a setting) unless an alert holds it; the clip's record and SHA-256 stay for good.
- Tool register: tools worth £100 or more (a setting) carry QR tags.
- Demo control "Van break-in": door and alarm on Sam's van at 02:14 last night with a clip; Sam's Today screen asks for a van check; marking items missing raises one possible-theft alert with the camera still on the Fleet screen.
- Seed (own step and random stream; existing data unchanged): tools for every van, the mileage split since the tax year began, weekly checks for the demo engineers' vans, ordinary early and late door openings, and planted cases: seven engineers over the allowance (one Irish), one business-only van used privately, eleven odd fuel purchases (planted in the Data IO statements), a past break-in on Aisha Rahman's van (explained) and a part short on an Irish van.

Give me a short plan first, with the tables you will add, and confirm the privacy approach (tracking hours, camera) is unchanged.
```

Decisions made when it was built: F3 was split in two (F3a misuse checks, F3b inspections) to keep each slice demoable; the misuse checks run with the fraud checks and reuse their alerts and review, under alert types fraud_van_*, shown only on the Fleet screen (the fleet manager joins the reviewers); the seeded alerts are raised by running the checks over the seeded history, so they match what the checks find; parts written off at a seeded check are restocked the next day, so van stock quantities are unchanged; a "clip" in the demo is one generated still frame; the daily mileage split is seeded, not built from live readings.

---

## Prompt 15: Fleet F3b, inspections and driving style

The second half of fleet slice F3 (see F3 in docs/fleet-module-plan.pdf). Built 27 November 2026.

```text
Build fleet slice F3b from docs/fleet-module-plan.pdf.

- Condition when a van changes hands: photos of each side, the load area and the dashboard (mileage) at handover, on the phone, so damage has a date and a driver. Write-once, with SHA-256, like defect photos.
- Monthly inspection: a task on the engineer's Today list to drive through an inspection scanner (photos of the whole van, tyre tread depths) and over a weighbridge (weight against the van's legal maximum). Results are recorded per van. Flag damage the scanner finds that was never reported (no defect and not in the last handover photos), tread close to the limit (raise a work order, as F2 does), and overloading.
- A daily driving-style score from a made-up in-van device (Lightfoot is a real company, so use a made-up equivalent): harsh braking, harsh acceleration, speeding and idling, scored per engineer per day. A falling trend or a very low day is flagged for a supportive conversation, not as misuse.
- Every alert uses the existing review process on the Fleet screen, and the engineer can see what is recorded about them.
- Seed (own step and random stream): handover photos for recent changes of van, a year of monthly inspections with a few unreported damages and one overloaded van, and driving scores for the demo engineers.

Give me a short plan first, with the tables you will add, and confirm the privacy approach is unchanged.
```

Decisions made when it was built: driving style is coaching, not misuse, so it raises no alert: Fleet home lists engineers whose average dropped by 12 points or more (two weeks against the six before) or who had a day under 50, and the fleet manager records the conversation (kept); scores count working hours only. Damage counts as known if it was found at the previous inspection, ticked at the last handover, or reported as a bodywork, mirror or windscreen defect since; tread under 3 mm (legal limit 1.6 mm) raises a tyre work order rather than an alert; handover and scanner photos are kept in their own write-once table (van_photos), leaving defect photos as they were; the demo control Inspection lane runs Sam's monthly inspection, due today.


---

## Prompt 16: People and access, roles and capabilities

Part 1 of the colleagues' document *Finance, Data, Users and Master Data* (Part 3 of it: user roles and capabilities). Built 27 November 2026. The document was written against an earlier build (migrations 0001 to 0009, a `people` table); its design was merged into this one.

```text
Hold who may do what as data, from the document's user matrix.

- Roles: its 20 roles (Engineer, Scheduler, Client manager, AP clerk, AR clerk, GL clerk, Reporting, Finance supervisor, Finance director, Buyer, Data steward, Data IO operator, Master data loader, Transaction loader, Board, Internal auditor, External auditor, Fraud reviewer, Platform admin, System) plus Fleet manager. Capabilities: its 52, named subject.verb (such as invoice.approve), plus fleet.manage. role_capabilities is the matrix: level (R read, W create or edit, A approve, X run or load, V approved views), scope (own, all, sample) and whether a second person approves; effective-dated and never edited.
- person_roles: a person may hold several roles, from and to a moment (a removal takes effect at once), optionally for one company. An External auditor's grant must end. Grants are never edited or deleted, only ended.
- Superuser is a capability, not a role: at most six people, enforced by the database. One Superuser asks for a change with a reason (give or remove a role, add or remove a Superuser); a second approves or rejects. Nobody changes their own access or decides their own request; the database checks these too.
- access_events: append-only, hash-chained log of every request, decision, grant and removal, with who, when and device; added to the integrity check.
- fm.can(user, capability) and fm.can_at(user, capability, at) in the database. Enforce now: invoice approvals in the database (first approval needs invoice.approve, own customers only for a client manager; the second needs invoice.approve_second, the Finance director); Data IO staging (Data IO operator or a clerk) and approval (Finance supervisor or director); who can be named reviewer on an alert (alert.review).
- Screen /data/access (always on): who holds which roles, the matrix as in the document, the requests waiting for a second Superuser, a form to ask for a change, and the sealed access log. "Acting as" lists the Superusers.
- Seed (own step, run last): map today's people (engineers, schedulers also Data IO operators, client managers, Finance directors Gareth Milburn and Declan Moran, Board, Internal auditor, fleet manager, System) and add made-up people for the other roles, including an External auditor with a 30-day window. Superusers: the two Board members. A few past changes and one waiting.

Give me a short plan first, with the tables you will add.
```

Decisions made when it was built: the matrix is generated from the document's table into `server/src/access/matrix.ts`; `users.role` stays as each person's main role for the "Acting as" pickers; approvals follow the matrix, so the client manager approves first and the Finance director second (the seeded waiting invoices were the other way round, a deliberate data change recorded with the seed fingerprint); the Superusers are the two Board members, who approve nothing (a Platform admin may not grant roles); grants run from and to a moment, not a date, so a removal is immediate; the Board's alert buttons are unchanged for now, although the matrix gives the Board read-only access (to settle when alerts are reworked); the external auditor's sample, service mode, the training gate and row-level security are planned, not built.

## Prompt 17: Master data registry

Part 2 of *Finance, Data, Users and Master Data* (Part 4 of it, Option 2). Built 30 November 2026.

```text
Build one registry for reference data, in the core schema, always on.

- Sources: address gazetteer (the existing site_address_lookup), company register, parts catalogue, certification registers. registry_sources holds each copy's version; registry_source_updates the entries a source has published that we have not taken.
- Organisations: registry_organisations, one per company number, and organisation_roles (customer, supplier). customers and fleet_suppliers link to it. Give the suppliers made-up numbers; the inspection lanes are branches of one operator per country; Calder Logistics is both.
- One resolver used by every module: find by key, create from a lookup, or hold as an exception. Use the capabilities master_record.manage (a client manager's own customers), supplier.request and exception.decide (W raises, A decides). A dissolved company is refused.
- Exceptions (EXC-000001 on): reason, expected key if known, and for an address a customer and map pin. An address exception creates the site at once, unverified (sites.uprn empty, exception_id set, location from the pin). The database checks who raises and who decides, that nobody decides their own, that a decision stands, and refuses to approve an invoice for an unverified site until it is approved or matched.
- Refresh a source: take the published entries, then match exceptions by exact key only; a key already in use stays open for a person. A data steward can link by hand. A renamed company updates its organisation and is logged with both names.
- registry_events: append-only, hash-chained (the seventh chain), in Verify integrity.
- Screen /data/registry: acting as, exceptions waiting, find or create, hold, sources with Refresh, organisations, past exceptions, the sealed log.
- Seed: own step and stream, run last; one exception matched, one waiting (a new Calder Logistics unit), and published entries for each source.

Give me a short plan first, with the tables you will add.
```

Decisions made when it was built: local synthetic copies, not live lookups; suppliers share the company record; no matching by likeness (the document's Option 3 match step stays for legacy loads); the certification key includes the employee number, because made-up references can repeat; approving an exception lifts the invoice block while it still waits for its key; a rejected one stays blocked. The seed fingerprint's earlier tables are unchanged except that customers, fleet suppliers and sites gain the new link columns, and one site, its access point and three spare addresses are added. Part and certification exceptions can be raised through the API but not yet from the screen. No job or invoice is seeded at the unverified site, so the invoice block is shown by the tests rather than in the demo.

## Prompt 18a: Segments, values and account rules

Part 3a of *Finance, Data, Users and Master Data* (Part 1 of it). Built 30 November 2026. Prompt 18 was split in two so that only 18b touches the ledger.

```text
Add the eight nominal segments. Do not change the ledger.

- segment_definitions: seg1 Company, seg2 Natural account, seg3 Cost centre, seg4 Location, seg5 Service line, seg6 Sub-analysis, seg7 Contract or job, seg8 Intercompany.
- seg1_values to seg8_values, one table each (code varchar(50), no dots, capitals): name, parent, posting or summary, retired. Never deleted, re-coded or reused; only renamed or retired, enforced by the database.
- seg2: the document's chart, 64 posting accounts and their summary levels. account_rules: for each, seg3 to seg8 required, optional or not used, with customer (C) or supplier (S) for seg6 (384 rules).
- Cost centres and service lines from the document; locations extended to every depot. Use none of the document's sample company names.
- Codes made by the database with their records: E, S, C, V, P and K plus 8 digits, J- plus 9, each from 1. One C per customer, not per site. A job's parent is its customer's contract. users.employee_no for everyone but System; engineers keep their NG numbers. Names follow their records.
- segment_events: append-only, hash-chained (the eighth chain), for values a person adds, renames or retires.
- fm.account_code() (a blank is an empty slot) and fm.segment_problem() (why a combination cannot be posted).
- Screen /data/segments: check a code, browse each segment, an account's rules, add, rename and retire (segment_value.manage), the sealed log.
- The migration must code existing records when upgrading, and leave every ledger row's hash unchanged.

Give me a short plan first, with the tables you will add.
```

Decisions made when it was built: contracts use K, which the document left without a type code; a new natural account copies its type and rules from an existing one; account rules cannot be changed yet (20c); automatic codes are not written to the segment log, because their records already say who and when; project codes are the only sub-analysis codes a person can add; the seed fingerprint's existing tables are all unchanged.

Fixed straight after (30 November 2026), two faults in the demo data that showed only on some dates: one of the four drivers whose scores drop could be somebody who was not driving a van (the coaching list then had three), and the false time claim's invoice could still be a draft, so the auditor had no evidence to show. Dates that were already right are unchanged (27 November 2026 is identical; on 25 November only driving_scores and coaching_notes differ). The modules test's baseline does not move.

## Prompt 18b: The segmented ledger

Part 3b of *Finance, Data, Users and Master Data* (Part 1 of it). Built 30 November 2026.

```text
Code the ledger with the eight segments.

- ledger_entries and invoice_lines: seg1 to seg8, each a foreign key to its values table; the dotted code is derived. New rows have seg2 and no account_code. Never rewrite an existing row: version the fingerprint (3), and read old rows through ledger_account_map in one view, ledger_lines, used by everything that reads the ledger.
- A trigger fills what the job, invoice and site answer (company, customer, job, location, cost centre, service line) and refuses a line that breaks its account's rules. A reversal names the group it reverses, keeps its segments, and is allowed even if a value has been retired.
- One posting function in the app, replacing the separate inserts (invoice approval and withdrawal, trade counter, materials on a job, fuel statements, van repairs).
- Accounts: 1100 to 2210, 1200 to 2510 or 2520 (euro), 1300 to 2110, 1400 to 2420, 2100 to 3110, 2200 to 3310, 4000 to 5120, 4010 to 5110, 5100 to 6210, 5200 to 6430, 5300 to 6410.
- sites.location_code: the nearest operating area. Creditor lines name a supplier: a made-up parts merchant and the fuel card providers become organisations.
- Seed: own step, run last, re-coding the earlier steps' postings; split monthly creditor lines by supplier and fleet costs by depot.
- Auditor: trial balance by natural account per company, drill-down by any other segment, the dotted code on every posting.
- Prove that every company and account total is the same before and after, in the seed and when upgrading a live database.

Give me a short plan first.
```

Decisions made when it was built: Midlands, South and Wales use cost centre Engineering South, North and Scotland Engineering North, Ireland its own; fleet costs use Fleet management; van stock sits at the depot of the job engineer's van; every job is MEC for now; lines written before the upgrade keep blank segments; after an upgrade without a reset, suppliers must be linked before parts, fuel and repairs can be posted. Found on the way: from January 2027 the demo reset would have crashed adding more than 100,000 mileage rows in one call; fixed. Seed fingerprint: only ledger_entries (re-coded and split, 3,657 rows to 4,684 on 30 November 2026, totals unchanged) and the four new supplier organisations change.

## Prompt 22: Fleet van view, the wireframe display

The sponsor's request, built 30 November 2026 ahead of Prompts 19 to 21. Inspired by the style of a car maker's service screen: inspiration only.

```text
Add a van view: a glowing wireframe of our own made-up van on dark slate, with lines out to live details.

- Server: one read (GET /api/fleet/vans/:id/parts) that gathers ten parts from existing records: four tyres (pressure, tread), battery or fuel, dashboard (mileage, due dates), cab (driver, pairing, private miles), load area (count, tagged tools), rear doors (door and alarm events, camera still) and body (damage by panel). Each has a headline, a tone (ok, amber, rose), detail lines and open repairs. No location, no driving scores, no schema change.
- GET /api/fleet/my-van/parts for the engineer: their own van, with only what My van already shows. Never claim there is no damage in it.
- The shape is lines in code, in four sizes, shared by the 3D scene (three.js, loaded only when a van view opens) and a flat SVG drawing.
- Laptop: labels either side with leader lines that follow the van as it turns. Phone and narrow screens: the drawing with large buttons under it. Drag, or arrow keys, to turn; turns slowly when idle; draws nothing when off screen or hidden; flat drawing if WebGL is missing or lost, or reduced motion is on. Always dark, in both themes.
- Live through the existing feed: Van fault turns the front left tyre amber with its repair beside it.

Give me a short plan first.
```

Decisions made when it was built: damage marks sit in the middle of a panel, because the records hold six areas and no exact spot; a tyre repair or defect that names no tyre shows on all four; handover damage the latest inspection also found on that panel is counted once; the width check uses reduced motion, so it sees the flat drawing, and e2e:van-view covers the 3D. Found and fixed with it: each page's live stream holds one of the browser's six connections to a site, and pages you had left kept theirs, so a few pages or tabs could make the next one wait for ever. The stream is now let go when a page is left or its tab has been hidden for 20 seconds, and reopened, with a refresh, on return (e2e:streams).

## Prompt 19a: Data IO version 3, the load step

Built 1 December 2026, the first of four steps of Data IO version 3 (Part 2 of the document, Option 3).

```text
Make loading its own step in Data IO: stage, approve, then a loader loads by batch number or load reference.

- Staging takes an optional load reference (3 to 50 characters, not starting IMP-, unique among live batches whatever the case; free again once a batch is rejected or failed).
- A batch loads whole or not at all. Before approving, every failed row is excluded by the approver with a reason (one or all), or the batch is rejected and fixed in a new one. Only failed rows can be excluded. The uploader can't exclude, approve or reject. Approving loads nothing.
- Waiting to load lists approved batches, oldest first. Search by batch number, load reference or file name.
- A Transaction loader (batch.load_transaction) enters one term, exact match; none or several loads nothing. Show the batch, rows, exclusions, totals and approver; confirm. Load in one transaction and record what was typed. Check the rows again first: if any now fails, load nothing and mark the batch failed with the reason. Loading twice (even at once) changes nothing. Postings are in the loader's name. One person may approve and load if they hold both roles.
- Schema (explain it first): import_batches (load reference, loader, what they typed, failure reason, statuses approved and failed), import_rows (excluded by, when, why), import_events (row_excluded, failed, lookup_term), with the import log's fingerprint versioned so existing rows verify without being rewritten. Triggers enforce the order of the steps and the capability for each. Batches loaded before show their approver as loader.
- The fuel card and exchange rate files move to it.
- Seed, in its own step and random stream: one approved interim statement waiting to load, with two excluded rows. Prove the upgrade on the running database: hashes and totals the same before and after.

Give me a short plan first.
```

Decisions made when it was built: batch numbers stay IMP-; a batch can be rejected by an approver until it is loaded; a load refused for something fixable (a fuel supplier not linked) leaves the batch waiting, and only rows that no longer pass mark it failed; the loader posts what was approved, the second check only decides whether it may load; screens follow the import log live. Seed fingerprint: only import_batches, import_files, import_rows and import_events change (for 1 December 2026: one more batch and file, 16 rows and 4 log entries; the new loader columns on past batches); every other table is the same. After an upgrade without a reset there is no seeded batch waiting.

Fixed with it, found by a run on 1 December 2026 (the same checks failed on the code before 19a): (1) the planted fuel cases were counted back from last month, whose statement is not imported until the 3rd or later, so early in a month five were missing; they now count back from the latest statement imported. (2) An ordinary driver could by chance pass the private-miles allowance (1,122 on 1 December); only the planted drivers can now. (3) The Board's first-time fix rate was empty on the 1st; until the month's first reactive visit is completed it shows last month's figure, labelled. Seed fingerprint: for 24 November 2026 no table changes; for 25 November only van_mileage_days; for 1 December van_mileage_days, fuel_card_transactions, ledger_entries (same number of rows), the import tables, and fx_rates (the import's id).

## Prompt 19b: Data IO version 3, master data and segment values

Built 1 December 2026, the second of four steps.

```text
Bring master data through the same stage, approve and load steps.

- Five file types: segment values (add, rename, retire; natural account, cost centre, location, service line, project), organisations (company number and role), sites (address reference and customer code), parts (catalogue code), certifications (scheme, reference, engineer).
- Every row goes through the existing resolver or segment code. Files never raise exceptions and never create a record from typed text. A key not in its source is a failed row; something already held is a warning and changes nothing.
- Check a row by doing it inside a savepoint and undoing it, in file order, so a heading can come before its values; checking must use up no codes and write no log entry. Check again at load. At most 500 rows.
- batch.stage_master, approve_master and load_master; group-wide, no company check. The database uses fm.import_subject(), which names every type and refuses an unknown one.
- import_rows records what each row did and the record it made, once, at the load. The registry and segment logs record the loader and name the batch and approver in their payload (no change to a hash-chained table).
- Screens: file types by what the person may stage; what loading would change, before approval and before loading; rows link to what they made.
- Seed, own step and stream: one segment values file waiting for approval, with one failed row.

Give me a short plan first.
```

Decisions made when it was built: registry files only add (changes and closures come from the sources); account rules wait for 20c; organisation files create the shared company record and role, not contracts or bank details; headings can be added by file but not on the screen; the Master data loader needs no registry or segment capability of their own, because the authority is the approved batch. Seed fingerprint: only import_batches, import_files, import_rows and import_events change (one batch and file, six rows, one log entry). There is one data steward, so a file Paul stages himself cannot be approved.

## Prompt 19c: Data IO version 3, purchase invoices and journals

Built 1 December 2026, the third of four steps.

```text
Bring purchase invoices and journals through stage, approve and load. One row per line, one company per file.

- A document stands or falls whole: one bad row fails all its rows, so they are excluded together.
- Purchase invoices: supplier by company number (must hold the supplier role), VAT at a rate used in the company's country, totals that add up, one entry per supplier invoice number. Staged by purchase_invoice.enter or an operator. An invoice above the company's limit needs invoice.approve_second to approve. Refuse accounts other modules post (fuel, parts, stock, vehicle maintenance).
- Journals: each balances and gives a reason. Staged by journal.post or an operator; approved with journal.approve. Refuse control, VAT, bank, intercompany, stock and sales accounts.
- Loading numbers each document (NGP-, JNL-, no gaps), posts through ledger/post.ts in the loader's name on the day of loading, and keeps the document's own date as a record.
- Schema (explain it first): purchase_invoices, purchase_invoice_lines, journals, write-once, made only by loading an approved batch of their kind, checked against lines and posting at commit. ledger_entries does not change.
- Screens: documents and totals before approval and before loading; amounts on rows; a record page for each document.
- Seed, own step and stream: purchase invoices waiting to load, journals waiting for approval. Nothing posted.

Give me a short plan first.
```

Decisions made when it was built: **imported sales invoices are left out for good** (the owner decided: every sales line must cite a job event or stock movement; history from an old system would come as opening balances); journals to sales accounts are refused for the same reason; one approval, by the right person for the amount, rather than two; no accounting periods yet. Seed fingerprint: only import_batches, import_files, import_rows and import_events change (two batches and files, nine rows, four log entries).

## Prompt 19d: Data IO version 3, reversals, exports and archive

Built 1 December 2026, the last of four steps.

```text
Finish Data IO: undo a loaded batch, send data out with a record of it, and tidy the list.

- Reversals: a reversal batch, made by the app from documents of one loaded batch with a reason, staged, approved and loaded like any other. It posts the exact opposite with the original's segments, through ledger/post.ts. Purchase invoices and journals by document, fuel statements whole; never rates, master data or the past statements. Once each; a reversal is not reversed. AP reverses purchases and fuel, GL journals, operators any (batch.stage_reversal); the same approvals again.
- Afterwards the number can be used again: "only once" becomes "once unless reversed" for supplier invoices, journal references and fuel transactions. Replace the unique constraints with triggers that take a lock first, and test two loads at the same moment for each. Everything that counts fuel leaves reversed fuel out.
- Exports (export.run): CSV, for a purpose, own company or both without adding currencies, kept with its SHA-256; every export and download in export_events, append-only and hash-chained (the ninth chain), in Verify integrity. Log the Auditor's CSVs and a batch's file as received too. No cell may run as a formula. Refuse sample-limited people.
- Archive (new capability batch.archive): hide a settled batch with a reason, restore it, purge nothing.
- Seed, own step and stream: one past export and two archived statements. The ledger does not change.

Give me a short plan first, with the tables you will add.
```

Decisions made when it was built: archiving is an append-only list of actions (`import_archive_actions`) rather than columns on the batch, so a batch never changes after it settles; a fuel statement's posting is recorded on its batch, and found by its batch number for those loaded before; the download of a file as received became a POST, because it is logged; batch.archive came in with the migration as a change to the matrix's design, and its grants take their own random stream so nothing else in the access data moves. Seed fingerprint: capabilities, role_capabilities, import_events and the four new tables change; every other table is the same.

## Prompt 20a: The balances table

Part 1 of *Finance, Data, Users and Master Data*. Built 1 December 2026.

```text
Keep monthly balances in the database and prove them against the ledger.

- ledger_entries.journal_type (SAL, REC, PUR, PAY, FUE, STK, FLT, JNL), given by whatever makes the posting through ledger/post.ts. Version the fingerprint (4): earlier rows are not rewritten, verify without it, and take their type from their wording in the ledger_lines view. Refuse a new line without a type; one type per posting; a reversal takes the original's.
- account_balances: one row per month (London), company, journal type and segment combination, in the company's own currency, no pounds. Kept by a trigger as each line is posted. Nobody writes it, the owner included; the owner may rebuild it.
- fm.verify_balances(): every balance compared with the ledger both ways, in Verify integrity on the Auditor and Data pages, beside the hash chains.
- A Balances page (ledger.read, own company): accounts between two months, one account by month and by any segment, down to its ledger lines; whether they agree. Also an export.
- The trial balance, evidence and Board figures keep reading the ledger.
- Seed: give every posting its type. Prove the upgrade on the running database: every hash the same, balances from old rows agreeing to the penny.

Give me a short plan first.
```

Decisions made when it was built: at today's size the ledger adds up in 4 ms, so the balances are for scale, for the charts (20b) and as a second alarm, not for speed; group figures are not stored, because a rate loaded late would leave stored pounds wrong, so 20b's charts are per company. Found on the way: the Auditor said one record too many verified before an altered one; fixed. Seed fingerprint: only ledger_entries changes (the same rows and amounts, with a type).

---

## Prompt 20b: Sunburst charts

Part 2 of *Finance, Data, Users and Master Data*. Built 2 December 2026.

```text
Add sunburst charts of the balances: one company, one kind of account and one segment at a time.

- Kinds: income and costs as the movements between two months; assets and liabilities as the closing balance at the end of the last. Each company in its own currency; never add pounds and euros. The total must agree with the Balances page to the penny.
- Rings: the segment's headings (parent values) inside, its values outside, zoomable (click, Enter or the table; the centre goes back out). A job sits under its contract. Skip a single heading at the top and show it above the chart. At most 12 slices under a heading, the rest as "Others"; at most 8 headings in the first ring.
- No negative slices: list wrong-side amounts (an overdrawn bank, a credit on a cost) as "not drawn", and make the slices plus those equal the total. Lines without the segment are a "Not analysed" slice.
- Offer the natural account always, and only the segments the account rules allow for that kind.
- On the Balances page (following its company, months and kind of posting) and as a Board panel (the latest twelve months; for the group, both companies side by side).
- Migration 026: one view, board.account_balances, so the Board's figures are read as its read-only role. Keep it out of Board Ask's data dictionary, so the model's SQL cannot use it.
- Own SVG, no chart library. A table beside the chart naming every slice; keyboard access; colours by heading code, validated in both themes; reduced motion respected.
- Demo data unchanged. Left out: a profit chart, comparisons between periods, budgets, picture export.

Give me a short plan first.
```

Decisions made when it was built: amounts are added in pence so the totals agree exactly; a value posted to directly that also has values under it gets its own "posted directly" slice (none in the demo data today); colours come from the dataviz reference palette (series 5 to 8 added to the design tokens), checked with its validator in both themes (light-theme contrast is relieved by the table); the heading names and parents come from the app's read pool (reference data), the figures from the Board's role. Found on the way: Tailwind drops theme colours it does not see named in the source, so the eight colour names are written out in full. The UK demo figures show costs about six times income and an overdrawn bank; the charts are built on the figures as they are, and the figures are to be fixed before an investor sees them.

---

## Prompt 23a: Contract fees

Part 1 of *Books at the company's scale*. Built 2 December 2026.

The demo books did not match the company: 482 UK engineers and 500 vans, but income from a few hundred jobs, no wages or overheads, and an overdrawn bank. The agreed fix, in three parts: 23a contract fees in the data model; 23b a seed step that puts the books at the scale of the company (about 30 contract-only customers, fees, receipts, payroll, subcontractors, overheads, opening balances, fleet costs before July 2026); 23c the fingerprint, tests and a demo reset.

```text
Let an invoice bill a contract's fixed monthly fee, with no job.

- contracts.monthly_fee (0 = bills by the job, as now) and contracts.service_line (seg5; the existing contracts are MEC).
- A 'contract_fee' invoice line: no job, event or stock movement; it cites its contract and month. One fee per contract a month; the fee's contract is its invoice's; an invoice is fees or work, never both. All enforced in the database.
- Code the line like any other: income by the contract's service line (5110 hard FM, 5210 cleaning, 5220 security), cost centre and location from the invoice's site, the customer, the contract in seg7. Approval posts it on those codes, with the usual approval rules.
- A builder for one fee invoice (contract, month), for the seed and later a monthly run.
- Invoice screen, read-only record and evidence pack: the fee line's evidence is the contract and month, with the planned visits completed for the customer that month. The pack's job checks (attendance, sign-off, certificate) become "Planned maintenance delivered".
- No existing data changes.

Give me a short plan first.
```

Decisions made when it was built: the fee invoice goes to the customer's first site (an invoice needs one); the month is read as text, because a date read into JavaScript at local midnight slips a day in summer time; the planned visits are a note, not a pass or fail, because the fee is due under the contract either way.

---

## Prompt 23b and 23c: Books at the company's scale

Parts 2 and 3 of *Books at the company's scale*, built together because the new data changes tests with fixed totals. Built 2 December 2026.

```text
Put the demo books at the scale of the company (about 480 UK engineers, 500 vans). Targets for the UK over the last
twelve months: about £48m turnover, about 20% gross margin, about 5% operating margin, the bank never overdrawn,
customers paying in about 45 days. Ireland (3 engineers) in proportion, in euro.

- A new seed step with its own random stream, run last, so leaving it out gives exactly the data from before (test it).
- About 30 contract-only customers (UK and Ireland) through the registry, with sites from new lookup addresses. Each
  has one contract with a monthly fee and a service line: hard FM (our engineers), cleaning or security
  (subcontractors). A fee invoice a month (Prompt 23a), approved by the client manager and Finance, sent and paid;
  a few customers pay late. No fee in the band just under an approval limit.
- Payroll: engineers' wages on the hard FM contracts (6110 needs a contract), office salaries by cost centre (7110),
  net pay the same day, payroll taxes and pensions the next month. Subcontractors as purchase invoices on their own
  supplier codes, paid the next month. Van leases, rent and rates, software, audit and legal. Fuel for the months
  before Data IO, so costs have no step. VAT returns. Opening balances on the first day of the history.
- Every cost has a location: head office (staff, rent, software, audit and legal) in Leeds, the southern field managers
  in London North, the Irish office in Dublin. Without it the costs-by-location chart opens on "Not analysed".
- Post on the eight-segment codes directly; work out the customer, supplier and contract codes the database will
  make, and test that they match. Stop the seed if a bank would go overdrawn.
- Then re-baseline: update the tests with fixed totals one by one, record the reason, and reset the demo (ask first).

Give me a short plan first.
```

Decisions made when it was built: the Board's revenue view counted only hard FM income, so migration 028 makes it count every income account (asked and agreed); Ireland needed cleaning and security contracts as well as hard FM to carry its office at a 5% margin, so it has three fee customers and turns over about €1m a year, not €300k; Cork is outside the address table's longitude range, so every Irish site is in Dublin; fee invoices are numbered after the job invoices; customers' unpaid fees from before the history are an opening balance paid on account, not invoices; payroll is posted as monthly totals with simplified tax rates; the fuel for the earlier months is a monthly total by depot with no card transactions, so the fleet misuse checks are unchanged. The seed fingerprint test (`tests/modules.test.ts`) is unchanged: it leaves the later steps out.

---

## Prompt 24: Install package for colleagues

Built 2 December 2026. Colleagues wanted to explore the demo on their own laptops; they all have Docker Desktop.

```text
Make a one-command install package so colleagues can run the demo on their own laptops with only Docker Desktop.

- A Dockerfile (Node; builds the web app; the server serves it) and docker-compose.demo.yml with its own project
  name, volume and port: Postgres 16 (not opened to the laptop), a setup step that migrates and seeds an empty
  database and only migrates one that has data, and the app with demo mode on, answering only on 127.0.0.1:8080.
- demo-package/: Start and Stop scripts for Windows (.cmd, Windows line endings) and Mac (.sh); settings.env (port,
  an optional Anthropic key, blank by default); READ ME FIRST.txt for a non-technical colleague.
- npm run package: the zip, built with git archive from the last commit only, so .env, certs/ and anything
  uncommitted can't get in; a --working-tree option for a trial before committing. A test checks what goes in.
- Laptop only: no phone access, no Board questions without their own key.
- The same Start and Stop scripts also work from GitHub's Download ZIP of the repository: with no app/ beside them
  they use the folder above demo-package/, and settings.env is always beside the script. So colleagues can always
  get the latest from GitHub without a new zip.

Give me a short plan first.
```

Decisions made when it was built: the zip holds the code and builds the image on the colleague's laptop (no image registry); the scripts start Docker Desktop if it isn't running; a newer package whose migrations no longer fit the data rebuilds the demo data for today.

---

## Prompt 20c: Rules between neighbouring segments

Part of *Finance, Data, Users and Master Data* (Part 1 of it). Built 2 December 2026.

```text
Add left and right rules between neighbouring segments, checked at posting and loaded through Data IO.

- A rule: when a segment (seg1 to seg7) holds a value, or any value under a heading, the next segment may take only
  these values (allow) or never these (deny). Either side may name a heading. A blank right-hand segment passes.
- segment_rules (SR-0001 on, numbered by the database with no gaps, so a Data IO check that is undone leaves none) and
  segment_rule_values, fixed when the rule is made. Never edited or deleted: retired with a reason.
- fm.segment_problem() checks the live rules, so the database refuses a ledger or invoice line that breaks one, naming
  the rule. History is never re-checked or rewritten; reversals keep their codes. Built in rather than held as rules:
  a contract or job in seg7 must be the seg6 customer's.
- The segment log (segment_events) records rule_added and rule_retired, with the details in the payload (the row
  fingerprint is unchanged).
- Screen: a Rules section on /data/segments. A data steward checks a new rule against the ledger (how many earlier lines
  it would have refused: they stay as posted), adds it, or retires one.
- Data IO: a Segment rules master data file (When segment, When value, Then, Values, Reason; retire by number).
- Seed: its own step and stream, run last: rules every posted line keeps (each company's own bank account; the three
  engineering cost centres to their regions), after every earlier entry in the segment log.

Give me a short plan first.
```

Decisions made when it was built: the right-hand segment is always the next one (a rule between segments further apart is two rules); several live rules on one value must all be kept; a rule names its right-hand values when it is made and never changes them, so the log says exactly what was in force; the screen and the file both show how many earlier lines a new rule would refuse, as a warning, not a block; changing account rules (required, optional, not used) is left for a later prompt. The seed fingerprint test is unchanged: the new step only adds rows to the new tables and to the end of the segment log.

---

## Prompt 21a: AI damage detection on the engineer's photos

Fleet F3c, part 1. Built 3 December 2026.

```text
Add AI damage detection to the van photos, before and after, with a person deciding on every mark.

- Photo check on the phone (/engineer/van/photos, from My van): at any time the engineer photographs one or more of the
  four sides. "Check for damage" sends them, with the same sides from the van's last handover or photo check and the
  damage already on record, to Claude's vision (official SDK, claude-opus-5-5, structured output, ANTHROPIC_API_KEY).
  It returns each mark: photo, panel, kind (scrape, dent, crack, chip, broken light, other), size, where, confidence
  0 to 1, new or already there, and a short reason.
- The engineer sees each mark with the photos before and after side by side and agrees, changes or rejects it (below
  50% confidence it is greyed out but still decided on), and can add marks it missed. Save stays disabled until every
  mark is decided. The AI never writes to the database: its suggestions are held in memory (30 minutes), and the save
  refuses changed photos or an unknown check.
- Without a key: the screen says so and the engineer marks damage by hand. If the AI call fails or declines, the same.
- The same step on the six handover photos (against the previous handover); confirmed marks count as ticked.
- Schema: van_photo_checks and damage_findings (write-once: the AI's suggestion kept unchanged beside the decision:
  agreed, changed, rejected or added); van_photos gains check_id; van_events takes photo_check (its hash chain covers the
  check). Explain the schema change.
- Laptop: Fleet home "New damage on photo checks" (last 14 days, before and after, live); the van page's damage register
  (each mark once, first seen and how) and its photo checks with the AI's suggestion against the decision.
- The lane's "damage never reported" check counts damage confirmed on a photo check or handover as reported.
- Demo: "Use sample photos (demo)" gives the van's own photos with a fresh scrape drawn on the nearside.
- Seed: its own step and stream: 18 past photo checks on vans that changed hands in the last year (not the demo vans),
  after each van's latest inspection: five agreed scrapes, one corrected, two rejected, the rest clean.
- Tests use a stand-in analyser, never the real model.

Give me a short plan first.
```

Decisions made when it was built: the photo check is a new screen because Sam's handover is already on record in the demo; one request carries all the photos, labelled BEFORE and AFTER per side; the decision on each mark is required (no silent drop); rejected marks are kept but stay off the register; the register is read from the findings, the handover ticks and the lane's results rather than kept as its own table; capabilities for confirming and reviewing damage come with the review in 21b. The seed loader now takes every column any row has (a row without one still gets NULL, exactly as before), so the new photo rows can carry check_id. The seed fingerprint test is unchanged: the new step only adds rows (to the new tables and the end of van_photos and van_events).

---

## Prompt 21b: recovery and the camera gate connection point

Fleet F3c, part 2. Built 3 December 2026.

```text
Add the recovery of new van damage, and a documented connection point for a drive-through camera gate.

- Recovery: every mark confirmed as new (photo check, handover or gate; not rejected) is a case. Show who had the van
  between the earlier photo of that side and the photo showing the damage (from van_assignments; with no earlier
  photo, the last 30 days). The fleet manager decides: internal recharge (to the depot's budget for the person who had
  the van, never from pay; with more than one driver they choose), insurance claim, third party, or no recovery; with
  an estimate in the van company's own currency (a guide by kind of damage) and a reason. Then money recovered (an
  insurance claim needs its reference) or closed. A change of mind is a new event with a reason.
- recovery_events: append-only and hash-chained (the tenth chain: chain_heads, verify_chain, the integrity check and
  CLAUDE.md). A trigger refuses a case for a rejected or not-new mark, a van or company that is not the mark's, and
  any step before the decision. Nothing posts to the ledger.
- Evidence pack (JSON): both photos with SHA-256, who took them, when, on which device; the suggestion against the
  decision; the drivers; the van's log in between with hashes; the recovery log; both chains checked. Each download
  is logged with who it was for.
- Capabilities damage_recovery.review (fleet manager W, internal auditor R) and van_damage.confirm (fleet manager; an
  engineer for their own van), checked with fm.can; acting user from x-acting-user until sign-in exists.
- Gate: POST /api/fleet/gate/results, signed x-gate-signature = sha256=HMAC(GATE_WEBHOOK_SECRET, timestamp + "." +
  raw body), x-gate-timestamp within 5 minutes; no secret: 503. Payload: provider, event id (a resend is the same
  pass), lane id, plate as read, direction, time, 1 to 12 angle images (four sides, roof, four corners), optional tread
  and weight, optional provider findings with confidence. Plate matched ignoring spaces, hyphens and case; no match:
  held with its images as an exception until the fleet manager names the van and says how they know.
- gate_passes and gate_pass_matches (write-once); van_photos gains gate_pass_id; damage_findings gains gate_pass_id
  and source 'provider'. Tread and weight make the monthly inspection exactly as the lane did, the provider's findings
  becoming its scanner findings; without them, the fleet manager reviews the provider's findings like the AI's, or asks
  our AI (21a) to compare the four sides with the van's earlier photos.
- The demo Inspection lane button builds a signed pass and sends it through the same code; its result is unchanged.
- Laptop: Fleet home "Damage to recover" and "Camera gate" (with unmatched plates); a case page and a pass page; live.
- docs/gate-provider-interface.md with the payload, answers and signing. GATE_WEBHOOK_SECRET in .env.example.
- Seed: its own step and stream: decisions on the seeded photo-check marks and one recent unmatched pass at Leeds.

Give me a short plan first.
```

Decisions made when it was built: the plan was written and built without waiting for approval, at the user's request; a case is keyed on the finding, so damage found only by the lane's scanner is still handled by the existing misuse alert; the evidence pack can be downloaded only after a decision, because it shows the decision; held images stay on the pass and are copied to the van's photos when it is matched, so the pass itself never changes; a review of a pass that finds nothing records nothing; new capabilities take the matrix's own later stream, so no existing grant changes. The seed fingerprint test is unchanged: the new step only adds rows.

---

## Next prompts

Agreed order for the rest of *Finance, Data, Users and Master Data*. Before each one, ask Claude for a short plan and approve it. Decisions already made: adopt the document's chart of accounts (re-coding existing history, recorded with the seed fingerprint); blank segments leave no trailing dots (`NFMUK.2510`; a blank in the middle keeps its empty slot); ODBC stays planned, not built.

- **After Prompt 21b:** reset the demo (ask first), then rebuild the colleagues' zip with `npm run package`. Add `ANTHROPIC_API_KEY` to `.env` for the real AI, and a `GATE_WEBHOOK_SECRET` to try the gate endpoint.
- **Prompt 20d (optional): changing account rules.** Required, optional or not used for seg3 to seg8 on each natural account, changed by a data steward with a reason and kept as versions (account_rules is append-only), from the screen and by Data IO file.

- **Fleet F3c is built (21a and 21b).** Next for it, when wanted: an evaluation of how often the AI finds and misses damage on real photos; recharges posting to the depot's budget line.

The seven modules from the original module map not yet built (contracts and SLAs, procurement, gross pay and time, HR record, resource scheduling, sales and bids, customer portal) are on hold.

## Checks after each prompt

While building, `npm run test:affected -- --quick` runs only what a change affects. Before asking to commit, run everything once (all tests and every `e2e:` check), with the demo stopped and the docs already written. A new area, test or browser check must be added to `tests/affected.ts`; its test says so if it is not.

`CLAUDE.md` tells Claude to run these itself. Still, read its report and check these before moving on. If one fails, tell Claude what failed and re-test.

- [ ] The database is still PostgreSQL, not Firestore
- [ ] History tables (job events, ledger, stock movements, van events) have no UPDATE or DELETE in the code; corrections create new rows; the database trigger still blocks edits
- [ ] Existing demo data is unchanged unless the change was meant (the seed fingerprint test passes)
- [ ] Money shows in its own currency, and pounds and euros are never added together
- [ ] New screens work at phone and laptop widths (try it on your real phone too)
- [ ] Earlier features still work (re-run the engineer journey end to end)
- [ ] No real names, companies or addresses have crept in
- [ ] This pack, README.md and MOCKED-FEATURES.md are updated for what was built
- [ ] The working version is committed and pushed to GitHub

A quick way to ask for all of this: *"Run the checks in CLAUDE.md and report the results."*

## Before showing investors

- [ ] Rehearse the two-device script: the phone completes a job, the laptop shows the invoice and certificate, the board asks a question, the fraud alert fires, the integrity check runs, the schematic shows the fault
- [ ] On demo day: start Docker Desktop, run `npm run demo`, then reset the demo that morning (gear icon > Reset demo, or `npm run seed`) so Sam's schedule is for today. It takes about a minute and a half. Open the printed addresses on the laptop and phone before the meeting. Venue guest Wi-Fi often blocks devices from reaching each other, so use the laptop's mobile hotspot
- [ ] Record a backup video of the full demo
- [ ] Be clear that this is a prototype: vibe-coded to show the experience, with the production platform built properly under the full method once customers commit
