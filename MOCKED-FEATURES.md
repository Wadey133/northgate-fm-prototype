# What is mocked in the Northgate FM demo

This prototype is built to be shown honestly. This page lists everything you see in the demo that is **simulated, assumed or scripted**, how each one works today, and what replaces it in production. It also lists what is **real**, so nothing is overstated.

All data is synthetic. Northgate FM, its customers, sites, people and addresses are invented. No real companies, people or addresses are used.

Update this file in the same commit as any change that adds, removes or replaces a mock.

---

## What is real

These parts are working software, not mock-ups:

- **One PostgreSQL system of record.** Jobs, assets, stock, invoices, the ledger and compliance documents live in one relational database, with keys, constraints and transactions.
- **Append-only, tamper-evident history.** Job events, ledger entries, stock movements and van events cannot be edited or deleted: the database rejects it with triggers and role permissions. Each row carries a SHA-256 hash chained to the previous row, and "Verify integrity" recomputes the whole chain.
- **Live updates between devices.** The phone and laptop update within about a second through Postgres `LISTEN/NOTIFY` and Server-Sent Events, with no polling and no refresh.
- **Billing from evidence.** Sign-off builds the draft invoice and the certificate from recorded events. Approval rules (£5,000 single-approver limit, schedulers cannot approve their own jobs) are enforced on the server. Approval posts a balanced double-entry ledger.
- **Board questions in plain English.** Claude translates the question into read-only SQL over approved reporting views. A separate SELECT-only database role, a read-only transaction, a time limit and a single-SELECT parser guard all apply. The query is shown under "Show working". This needs an Anthropic API key in `.env`.
- **Fraud checks.** Four rules run against live activity and raise alerts with their evidence.
- **Auditor tools.** As-at reconstruction, ledger filters with evidence links, random sampling with evidence packs, and CSV export are real queries over the real records.
- **Installable app.** The app installs to a phone's home screen and opens full screen, with its own icon and splash screen.

---

## Master data registry

| What you see | What is simulated | How it works today | In production |
|---|---|---|---|
| The four sources (address gazetteer, company register, parts catalogue, certification registers) | Invented entries, held as local copies. | Real tables with versions; the resolver and the database rules are real. | Licensed or official sources, with the licence terms checked. |
| Refresh source | The "published" entries were prepared by the seed. | The refresh, the re-match and their log entries are real; only the feed is prepared. Each source has one prepared set until the demo is reset. | A scheduled job per source, with an owner. |
| Suppliers' company numbers | Generated at random. | One organisation per number. | The company register. |
| "Acting as" on the registry | No sign-in. | The server and database check the chosen person's capabilities. | SSO. |
| Map pin for an exception | Typed, or this device's location; no map to click. | Stored on the exception and in the log. | A map. |

## Van view

| What you see | What is simulated | How it works today | In production |
|---|---|---|---|
| The 3D van | A made-up shape in four sizes, not a manufacturer's model. | Drawn in code with three.js. | The maker's own drawings, if licensed. |
| Live readings on the parts | The tablet readings, inspections and door events are the fleet module's simulated ones. | Read from the same records as the rest of the van's page. | Real telemetry. |
| Damage marks | The records hold six areas, so a mark sits in the middle of a panel. | From the latest inspection, the latest handover and open defects. | Exact positions, from a scanner or photo. |

## Segments

| What you see | What is simulated | How it works today | In production |
|---|---|---|---|
| Chart of accounts and account rules | The colleagues' illustrative chart, not reviewed by an accountant. | Real tables; the rules are checked by the database function behind "Check an account code". | A chart agreed with the finance director and auditors. |
| Cost centres, locations and service lines | The document's lists, with locations extended to our made-up depots. | Real lists the data steward can change. | The client's own lists. |
| "Acting as" on Segments | No sign-in. | The server checks the chosen person's capability. | SSO. |

## The segmented ledger

| What you see | What is simulated | How it works today | In production |
|---|---|---|---|
| A year of coded postings | Seeded postings, re-coded from the earlier accounts. Account totals are unchanged; monthly fleet and fuel postings are split by depot and supplier in proportion. | Real rows, filled and checked by the database. | Postings coded as they happen. |
| Service line | Every job is Mechanical and electrical (MEC). | Set by the database for jobs. | From the job's discipline. |
| Parts merchant and fuel card providers | Made-up organisations, one of each per company. | `posting_suppliers`. | Procurement chooses the supplier. |
| Contract-only customers, payroll, subcontractors, overheads and VAT returns | Seeded postings for a year (the books seed step), sized to a company of about 480 engineers. Payroll is posted as monthly totals from made-up salaries and simplified tax rates; there is no payroll, purchase ledger or VAT module. | Real invoices and ledger rows, coded and checked by the database. | Payroll, purchase invoices and VAT returns from their own systems or modules, posted through the ledger. |
| Opening balances | One seeded journal on the first day of the history; customers' unpaid fees from before it are paid on account. | A real ledger posting group. | Balances brought forward from the old system at go-live. |
| Fuel before July | Monthly totals by depot, at the level of the imported statements, for the months before fuel cards came through Data IO. No card transactions behind them. | Ledger postings only, so the fleet misuse checks are unchanged. | The fuel card provider's statements. |

## People and access

| What you see | What is mocked | How it works in the demo | In production |
|---|---|---|---|
| "Acting as Superuser" on People and access | No sign-in: the picker chooses which Superuser is acting. | The server checks the chosen person holds the Superuser capability, and the database checks every request and decision. | Single sign-on with step-up authentication for access changes. |
| The new finance, data and audit people | Made up (for example Helen Ackroyd, Finance supervisor; Oliver Pemberton of Calderbrook Audit LLP, External auditor). | Seeded with their roles; only invoice approvals, Data IO and alert reviewers check capabilities so far. | Real staff, with roles granted through the two-Superuser process. |
| External auditor's sample | Not built: the role, its end date and its read levels are held, but nothing yet limits what they see to a sample. | Listed as planned. | The Internal auditor draws the sample; the auditor's screens show only it, inside the time window. |
| Service mode, training gate, row-level security | Not built. | Listed as planned in the matrix's rules. | Time-boxed service mode with step-up sign-in; an expired certification suspending the related capability; database row-level security on every table. |

## Identity and sign-in

| What you see | What is mocked | How it works in the demo | In production |
|---|---|---|---|
| Role switcher in the header | There is no sign-in; anyone can switch roles. | The header switches between Engineer, Client manager, Board, Auditor and Data. | SSO or passkeys; each person sees only their role's screens. |
| Engineer | Always Sam Patel. | `DEMO_ENGINEER` (default "Sam Patel"). Each browser gets a random device id, recorded on every event. | Per-user and per-device identity on every request. |
| Client manager | "Acting as" picker. | Sends `x-acting-user`, defaulting to Hannah Lowther (`DEMO_MANAGER`). The approval rules are still enforced for whoever is chosen. | The approver is the signed-in user. |
| Board member | Always Fiona Ashworth. | `DEMO_BOARD_MEMBER`. | Questions logged against the signed-in director. |
| Auditor and alert reviewers | Fixed people. | The Auditor screen shows Owen Bradshaw; alert actions use the "Acting as" person or the board member. | SSO, with auditors limited to read-only access for the audit period. |

## Presenting the demo (demo mode only)

These controls exist only when `DEMO_MODE=true`. They sit behind the settings icon (⚙) in the header and do not exist in production builds.

| Control | What it does | Honest note |
|---|---|---|
| Reset demo | Rebuilds all data from the seed (about 20 seconds) and reloads every open screen, phone included. | It wipes the demo database: a deliberate, demo-only operation. |
| Fast forward | Completes the next step of Sam's current job: prepare, travel, arrive, checklist, work, sign off, leave. | It writes the same hashed events the phone would, marked with device `demo-fast-forward`, simulated locations, generated photos and a generated signature. |
| Trigger fault | Puts Riverside Medical Centre's Boiler 1 into a low-pressure lockout, with a critical alert. | A scripted sensor fault (see Sensor readings). |
| Trigger fraud alert | Runs the fraud checks over the seeded history, which contains two planted anomalies. | In demo mode the detector stays quiet about seeded history until this is pressed, so the alert appears on cue. New activity is still checked live. In production every check runs continuously. |
| Database tamper (Shift+D on the Auditor screen) | Changes one ledger amount directly in the database, then restores it. | A simulated attack to show "Verify integrity" catching it. Real protection would also anchor the chain head outside the database, for example in a timestamping service or write-once store. |

## The engineer's day

| What you see | What is mocked | How it works in the demo | In production |
|---|---|---|---|
| Today's jobs | Generated by the seed for "today". | `npm run seed` (or Reset demo) builds the day; `SEED_TODAY` pins the date. | Real scheduling. |
| Location on a laptop | Laptops have no GPS. | A "Use simulated" toggle, and an automatic fallback when location is unavailable, snap to the access point. Every event records whether its location was `gps` or `simulated`. | Device GPS only, with simulated locations disabled. |
| Map and ETA | There is no map or routing. | A drawn route placeholder. ETA = straight-line distance at 38 km/h plus 6 minutes. | A mapping and routing API. |
| "Sam is on the way" | No message is sent. | Shown on screen as what the customer would see. | SMS, email or portal notification from the `travel_start` event. |
| Access point photos | No real site photos. | An illustrated placeholder. | Photos captured on site. |
| Three-word labels | Made up, in the style of what3words. | Stored with each access point. | A licensed what3words integration, or similar. |
| Address lookup | 22 invented addresses in a UPRN-style gazetteer. | The `site_address_lookup` table is seeded. | Licensed address data such as OS AddressBase. |
| Engineer readings | Typed in. | Recorded as `reading_recorded` events. | Bluetooth instruments (analyser, manometer) where possible. |
| Trade counter collection | No supplier system. | "Collected" writes a supplier-to-van stock movement and a ledger entry at catalogue cost. | A supplier account or EDI feed, with goods-received matching. |
| Photo and signature storage | Kept in PostgreSQL. | `job_attachments` (bytea) with SHA-256, linked to the recording event; append-only. | Object storage, with the same metadata and checksum kept in PostgreSQL. |

## Billing, certificates and finance

| What you see | What is mocked | How it works in the demo | In production |
|---|---|---|---|
| Sending invoices | No email or e-invoicing. | "Send to customer" sets the status to sent and records who and when. | Email, PDF invoices and e-invoicing (for example Peppol). |
| Invoice PDFs | None yet. | Invoices are shown on screen only. | A generated PDF, filed like certificates. |
| Credit notes | Not built. | The screen explains a credit note is needed for sent invoices; unsent approved invoices can be withdrawn by reversal. | Credit notes with reversing ledger entries. |
| Certificates | Prototype templates, not statutory forms (such as a Gas Safe CP12). | A PDF built from the job's events, checklists, readings and signature, filed with its SHA-256. | Statutory templates per regime, countersigned where required. |
| Evidence for seeded history | Photo files, signatures and certificates exist only for jobs completed in the demo. | Seeded events carry placeholder references, so evidence packs mark these "Note", not "Fail". | All evidence captured at source. |

## Buildings and sensors

| What you see | What is mocked | How it works in the demo | In production |
|---|---|---|---|
| Live sensor readings | No building management system (BMS) connection. | 12 months of generated history every 4 hours. Live readings come from a simulator every 5 seconds for open sites (every 15 minutes otherwise). | A BMS or IoT gateway. |
| Faults | Scripted. | Rows in `sensor_faults` hold a reading out of range until a job on the cause component records work end. | Faults come from the plant itself. |
| Schematic | Generated by rule. | Columns by component type and lanes by circuit. No CAD or as-built drawing. | The same generated view, checked against as-built drawings. |
| Building components and certificates | Synthetic. | 12 components per site and certificates from invented providers. | A condition survey and the customer's compliance records. |
| Building health score | A transparent heuristic, not a trained model. | Weights and inputs are in `server/src/building/health.ts` and the README. Condition grades are as recorded today across the trend. | A model calibrated against real outcomes. |
| Lifecycle costs and five-year forecast | Assumptions. | Fixed expected lives, replacement costs and certificate prices, with 3% a year inflation; spend projected from the last 12 months. | Costs from the asset register, supplier quotes and the contract. |

## Fleet

| What you see | What is mocked | How it works in the demo | In production |
|---|---|---|---|
| The van's dashboard tablet, its mileage readings and "Pair with van" | There is no tablet or telemetry. | Mileage readings are generated: one each month-end and one last night, at the van's usual yearly mileage. Pairing reads the last reading plus the usual daily miles. The engineer's phone "pairs" by tapping a button. | A tablet mounted in each van's dashboard, reading the van's telemetry (mileage, warnings, tyre pressures, battery), paired with the engineer's phone over Bluetooth or NFC, sending readings to the platform. |
| Van location, kept only 07:00 to 19:00 | The location comes from the phone (GPS when allowed, otherwise simulated near the engineer's home). | The server stores a location only inside the tracking hours (a setting); outside them it stores the mileage alone. | The tablet's GPS, with the same rule enforced on the server, after legal advice and a data protection impact assessment. |
| 500 vans, 11 batches, leasing companies, VINs and registrations | All made up: makes, models, leasing companies, VINs, plates and the 477 extra engineers. | The fleet seed step (`server/src/seed/fleet.ts`) builds them deterministically. Only the 8 demo engineers' vans carry tracked parts stock. | The real fleet register, lease agreements and HR records. |
| MOT, tax, insurance and service due dates | No government or insurer look-up. | Dates are generated from first registration, service intervals and mileage. One van failed its MOT six days ago. | DVSA MOT history and DVLA vehicle enquiry look-ups, the fleet insurance policy and the service schedule from the telemetry. |
| Lease mileage forecasts and swap suggestions | Real calculations on made-up mileage. | Each lease's mileage so far is projected to the end of its term against the shared allowance. Swaps pair a high-mileage driver in a lease heading over with a low-mileage driver at the same depot. | The same, on real readings; a swap would also record the handover and condition photos (slice F3). |
| Faults, repairs and suppliers (fleet F2) | The tablet readings, fault codes, suppliers, their rates and availability are made up; nothing is really booked. | Readings come from a simulator every two minutes for the demo engineers' vans (14 days of evening readings for all vans are seeded). The booking finder assumes suppliers are free at the times it proposes. "Mark done" stands in for the supplier's job sheet. | Real telematics fault codes, supplier booking systems (or a fleet-maintenance network) with real availability, and supplier invoices matched to work orders. |
| Moving jobs when a van is off the road | Simple rule: the nearest engineer of the same company with the skill. | No check of that engineer's own day or travel; a spare van is not issued. | The resource-scheduling engine, which weighs everyone's day and spare vans. |
| Private miles (fleet F3a) | The daily split of each van's mileage (inside and outside the tracking hours, and the commute) is generated, not read from a tablet. | Seeded from the start of the tax year for every van; seven engineers are planted over the allowance and one business-only van is used privately. New days are not added while the demo runs. | The tablet's mileage at the start and end of the tracking hours each day, and the commute worked out from home and the first and last job. |
| Fuel card checks: forecourts and the planted cases | The card providers' forecourt lists (names, postcodes, map pins) are made up; eleven odd purchases are planted in the statements. | Each purchase is matched to the van's fuel, tank size (80 litres for every model) and the forecourt's location. | The providers' real site lists, each model's tank size, and the engineer's actual position from the tablet in working hours. |
| Load-area camera, door and alarm events | There is no camera or alarm. A "clip" is one generated still frame. | The demo control **Van break-in** (and the seed) write the tablet's door and alarm events and a still. Footage is removed after 30 days unless an alert holds it. | A load-area camera wired to the van's alarm and door sensors, uploading clips through the tablet, after legal advice and a data protection impact assessment, with signs in the van. |
| Inspection lanes, scanner and weighbridge (fleet F3b) | The lanes are made up and there is no scanner or weighbridge. The scanner "photo" is one generated image; damage, tread and weight are generated. | A year of monthly results is seeded per van; the demo control **Inspection lane** sends Sam's. Four unreported damages and one overloaded van are planted. | Drive-through inspection lanes (automated vehicle scanning with tread measurement) and weighbridges at or near the depots, sending results through an API. |
| Handover photos | Seeded handover photos are generated pictures. | Taken on the phone in the app; seeded for vans that changed hands in the last year and the demo engineers' vans. | The same, on the engineer's phone. |
| AI damage detection on photos (fleet F3c, Prompt 21a) | Real: Claude's vision through the official SDK, when `ANTHROPIC_API_KEY` is set. Mocked: the **Use sample photos (demo)** button (the van's own generated photos, with a scrape drawn on the nearside), and the seeded photo checks (18, eight with findings, recorded as looked at by Claude, with made-up confidences). Tests and browser checks use a stand-in analyser (`StandInDamageAnalyser`: any side whose photo differs from the last one gets a scrape), never the real model. | The engineer takes real photos (or the sample ones); the AI's suggestions are held in memory for 30 minutes and only saved with the engineer's decision. Without a key the check is by hand. | The same, on real photos, with an evaluation of how often the AI finds and misses damage before relying on it; a gate provider's AI results can come in beside it (Prompt 21b). |
| Camera gate provider (fleet F3c, Prompt 21b) | Real: the signed endpoint, its checks (HMAC-SHA256, 5-minute window, resends), plate matching and the exception queue. Mocked: there is no real gate. The demo **Inspection lane** button builds a pass as a provider would (made-up provider "lanecam", generated angle images, a scrape the "gate" found at 91%) and signs it with `GATE_WEBHOOK_SECRET`, or with a random in-process secret when none is set. The seeded unmatched pass is made up. | The fleet manager matches held plates and reviews findings for real. | A real provider posts to the documented endpoint with the shared secret; nothing else changes. |
| Damage recovery (fleet F3c, Prompt 21b) | Real: the cases, the drivers from the assignments, the decisions and the hash-chained log, the evidence pack. Mocked: the guide prices per kind of damage, and the seeded decisions. No money moves and nothing posts to the ledger; an insurer or third party is not contacted. | The fleet manager decides and records what was recovered. | Recharges could post to the depot's budget line, and the pack could be sent to the insurer through an integration. |
| Driving style | There is no in-van device: the daily scores are generated (four engineers planted with a drop). | Scores are seeded for 90 days; nothing is added while the demo runs. | A telematics driving-behaviour device or the van's own telematics (a made-up "driving coach" here; Lightfoot is a real company and is not used), after consultation with the workforce. |
| Tool register and van checks | The tools, their values and QR tags are made up. Counts are entered by tapping on the phone. | Weekly counts are seeded for the demo engineers' vans (a theft on Aisha Rahman's van and a gap on an Irish van are planted). Parts found short are written off and restocked. | QR labels on the real tools, scanned at each check; a restock order raised from the write-off. |

## Data IO

| What you see | What is mocked | How it works in the demo | In production |
|---|---|---|---|
| Fuel card providers, their statement layouts and the cards | Made up: Northway Fuel Services (UK) and Lirra Fuel Cards (Ireland), their columns, forecourts, prices and card numbers. | Six months of statements are generated and seeded as loaded imports (loaded by their approver), and one interim statement as approved and waiting to load. The sample download builds a file from the live cards plus bad rows. Files are uploaded by hand. | Each provider's real statement or API feed, fetched on a schedule (SFTP or API), with the provider's own layout mapped once. |
| Irish fuel VAT | One rate (23%) on every Irish fuel line. | Applied when the Irish sample and history are generated. | Rates and reclaim rules per product, set up with an Irish accountant. |
| Purchase invoices and journals | Made up by hand or from the sample download. No payments, orders or credit notes. | Staged, approved, loaded and posted like any batch; the day of posting is the day of loading, as there are no accounting periods yet. | Invoices from a supplier portal or scanning service, matched to orders and receipts, paid through the bank; accounting periods with a close. |
| Exports and downloads | Nothing is mocked, but there is no sign-in: "Acting as" names the person, and the Auditor's CSVs are logged as the demo auditor. | Files are kept in the database with their SHA-256. | Single sign-on; files in secure storage with a retention period; the External auditor limited to their sample. |
| Master data files | Made up by hand or from the sample download; the sources behind them are the registry's synthetic copies. | Staged, approved and loaded like any batch, up to 500 rows. | Files or feeds from the owning systems, checked against the live registers. |
| Exchange rate files | The rates are the synthetic ones from slice 8, recorded as one past import (IMP-000000). | New days can be loaded from the sample file. | A daily reference-rate feed loaded automatically, still checked and logged the same way. |
| "Acting as" on the imports screen | No sign-in. | Picks the person who stages, approves or loads; the database checks their role at each step. | Single sign-on, with import rights by role. |

## Companies and currencies

| What you see | What is mocked | How it works in the demo | In production |
|---|---|---|---|
| Northgate FM Ireland Ltd, its customers, sites, staff and VAT number | All made up, including Eircodes, company (CRO) numbers and VAT numbers. | The Ireland seed step (`server/src/seed/ireland.ts`) builds a year of history with the same generators as the UK. | The real Irish company's records. |
| Accounting periods | None. Balances are by calendar month of posting, and no month is closed. | A posting's month is the London month it was posted in. | Periods with opening and closing, and a year end. |
| EUR to GBP exchange rates | Synthetic: a gentle random walk around 0.85. | One rate a day in `fx_rates`; group figures convert each posting at its day's rate. | A daily reference-rate feed (for example a central bank or the bank's own rates), loaded through Data IO. |
| Irish euro prices for parts | The UK catalogue price × 1.18. | Irish van stock and purchases are costed in euro. | An Irish price list from Irish suppliers. |
| Irish VAT | One rate (13.5%) for all repair and maintenance work. | Stored on the company; applied to every Irish invoice. | Rates by supply type, reverse charge rules and Revenue (ROS) returns, set up with an Irish accountant. |
| Irish gas registration (RGII) and van registrations | Made-up numbers in the Irish formats. | Stored like the UK equivalents. | Real registrations, checked against the registers. |

## Board analytics

| What you see | What is mocked | How it works in the demo | In production |
|---|---|---|---|
| Failure-risk score | A heuristic, not a prediction model. | Points for condition grade, age, recent faults, sensor drift and open alerts, out of 100. The formula is in the view comment, so answers can say "based on a simple risk score". | A model trained on real failure history, with measured accuracy. |
| Cost of repeat visits | Labour cost is assumed. | On-site hours × £38/h (setting `engineer_cost_rate_gbp_per_hour`) plus parts at cost. | Actual labour cost from payroll and fleet data. |
| First-time fix rate | A defined measure. | A reactive visit counts as fixed first time if no further reactive job is reported on the same asset within 30 days. | The same definition, agreed with operations. |

## Running the demo

| What you see | What is mocked | How it works in the demo | In production |
|---|---|---|---|
| Hosting | Runs on the presenter's laptop. | The phone connects over the local network on HTTPS. | Cloud hosting (provider not yet chosen). |
| HTTPS certificate | A local certificate authority. | `npm run certs` creates a CA limited to `localhost` and private network addresses, so it cannot vouch for any public website. The CA is installed once on each device. | A public certificate on a real domain. |
| Installed app (PWA) | No app store build; no offline mode or push notifications. | A web app manifest, icons, splash screens and a service worker. Screens and static files are cached so the app opens quickly; live data is never cached, so it needs the network. | The same installable app, with offline job capture and push notifications added. |
