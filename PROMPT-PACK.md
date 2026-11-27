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
| 13 | Data IO: importing files (next) | Laptop |
| 14 | Fleet F3: misuse and inspections (next) | Both |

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

## Next prompts

Next: Prompt 14 (fleet F3). Before it, ask Claude for a short plan and approve it.

## Prompt 14: Fleet F3, misuse and inspections

The checks from the "Vans and van misuse" paper, plus the review points from colleagues. See F3 in docs/fleet-module-plan.pdf. Uses the fuel card transactions loaded by Data IO (Prompt 13).

```text
Build fleet slice F3 from docs/fleet-module-plan.pdf.

- Private use: allowed up to 1,000 miles a year. Work out private miles from the tablet's mileage readings before and after working hours (never from tracking where the van went), and flag miles over the allowance for a person to review. Note on screen that regular private use is likely to bring the van benefit charge (to be confirmed with a tax adviser).
- Fuel cards: transactions arrive through the Data IO module. Match each to where the van was at the time and the fuel the van takes; flag fuel bought away from the van, the wrong fuel, or non-fuel purchases.
- Theft of tools and stock: a camera facing the van's load area, not the driver, records only when a load-area door opens outside working hours or the alarm goes off; clips are kept for a set time (a setting) unless attached to an incident. The tablet reports the door or alarm event, the clip is attached to it, and the next stock count or tool check shows what went missing: the three go to a reviewer as one alert.
- Tool register: tools worth £100 or more (a setting) get QR tags, like assets.
- Weekly stock counts on the phone: any difference from the van's recorded stock becomes a write-off through stock movements, and a gap is flagged.
- Condition when a van changes hands: photos at handover, so damage has a date and a driver.
- Monthly inspection: a task on the engineer's Today list to drive through an inspection scanner (photos of the whole van, tyre tread) and over a weighbridge (weight against the van's legal maximum). Results are recorded; damage never reported and overloading are flagged.
- A daily driving-style score from a made-up in-van device (Lightfoot is a real company, so use a made-up equivalent).
- Every alert uses the existing review process (assign reviewer, mark as explained), and the engineer can see what is recorded about them.

Give me a short plan first, with the tables you will add, and confirm the privacy approach (tracking hours, camera) is unchanged.
```

---

## Checks after each prompt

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
