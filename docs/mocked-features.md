# Mocked features

Everything in the Northgate FM prototype that is **simulated rather than real**, so investors are told accurately what they are seeing. Update this file in the same commit as any feature that adds, removes or replaces a mock.

All data is synthetic. No real clients, sites or people are used.

| Feature | What is mocked | How it is simulated | Production approach |
|---|---|---|---|
| Sign-in and identity | There is no sign-in. The Engineer role is always Sam Patel. | `DEMO_ENGINEER` (default "Sam Patel") is used for every engineer request. Each browser gets a random device id. | SSO or passkeys, with per-user and per-device identity on every request. |
| Client manager identity | There is no sign-in on the manager screens. | An "Acting as" picker sends `x-acting-user`. It defaults to Hannah Lowther (`DEMO_MANAGER`). The approval rules are still enforced for whoever is chosen. | SSO, with the approver taken from the signed-in user. |
| Sending invoices | No email or e-invoicing. | "Send to customer" sets the status to sent and records who and when. | Email, PDF invoices and e-invoicing (for example Peppol), with delivery receipts. |
| Invoice PDFs | Invoices have no PDF yet. | Shown on screen only. | A generated invoice PDF, filed like certificates. |
| Credit notes | Sent invoices can't be corrected yet. | The screen explains that a credit note is needed. Approved-but-unsent invoices can be withdrawn by reversal. | Credit notes as new documents, with reversing ledger entries. |
| Certificates | Templates written for the prototype. They are not statutory forms such as a Gas Safe CP12. | A PDF from the job's events, checklists, readings and signature, filed with its SHA-256. | Statutory templates per regime (Gas Safe, F-Gas, HSG274), countersigned where required. |
| Board identity | There is no sign-in on the board screen. | Every question is asked as Fiona Ashworth (`DEMO_BOARD_MEMBER`). | SSO, with questions logged against the signed-in director. |
| Failure-risk score | A transparent heuristic, not a trained prediction model. | `board.assets.failure_risk_score`, scored out of 100. Points are added for condition grade, age, faults in the last 12 months, adverse sensor drift and open alerts. The formula is in the view comment, which Claude reads, so answers can say "based on a simple risk score". | A model trained on real failure history, with its accuracy measured and shown. |
| Cost of repeat visits | The internal engineer cost is assumed. | On-site hours × £38/h (setting `engineer_cost_rate_gbp_per_hour`) + parts at cost. | Actual labour cost from payroll and fleet data. |
| First-time fix | Defined from job history. | A reactive visit counts as fixed first time if no further reactive job is reported on the same asset within 30 days. Recent visits count as fixed until a repeat arrives. | The same definition, agreed with operations and reported consistently. |
| Simulated database tamper | It is a demo of an attack, not a real one. | Shift+D on the Auditor screen (only with `DEMO_MODE=true`) changes one ledger amount directly in the database, then restores it. | Not present in production. Real protection also anchors the chain head outside the database, for example in a timestamping service or a write-once store. |
| Auditor and reviewer identity | There is no sign-in. | The Auditor screen shows Owen Bradshaw; alert actions are recorded against the "Acting as" person or the demo board member. | SSO, with an auditor role limited to read-only access for the audit period. |
| Evidence for seeded history | Photo files, signature images and certificates exist only for jobs completed on the platform. | Seeded events carry placeholder photo references and signature hashes, so packs mark these as "Note", not "Fail". | All evidence captured at source. |
| Address lookup | The UPRN gazetteer holds 15 invented addresses. | The `site_address_lookup` table is seeded. | Licensed address data such as OS AddressBase, keyed on the real UPRN. |
| Three-word labels | The labels are made up. | Stored with each access point. | A licensed what3words integration, or similar, set from GPS. |
| Location on desktop | Desktops have no GPS. | A "Use simulated" toggle, and an automatic fallback when location is unavailable, snap to the access point (or the starting point before arrival). Every event records whether its location was `gps` or `simulated`. | Device GPS only, with simulated locations disabled outside demo mode. |
| Map and ETA | There is no map or routing. | A drawn route placeholder. ETA = straight-line distance at 38 km/h plus 6 minutes. | A mapping and routing API. |
| "Sam is on the way" | No message is sent to the customer. | Shown on screen as what the customer would see. | SMS, email or a customer portal notification triggered by the `travel_start` event. |
| Access point photos | No real site photos. | An illustrated placeholder. | Photos captured on site and stored as job or site attachments. |
| Photo and signature storage | Stored in PostgreSQL. | `job_attachments` (bytea) with SHA-256 and a link to the event that recorded it. It is append-only. | Object storage, with the same metadata, checksum and event link kept in PostgreSQL. |
| Trade counter | No supplier system is involved. | "Collected" writes a supplier-to-van stock movement and a stock and creditors ledger entry at catalogue cost. | A supplier account or EDI feed, with goods-received matching. |
| Sensor readings | There is no BMS connection. | 12 months of generated readings every 4 hours, with realistic patterns. | A BMS or IoT gateway feeding `sensor_readings`. |
| Engineer readings | Typed into the phone. | Recorded as `reading_recorded` events. | Bluetooth instruments (analyser, manometer) where possible. |
| Today's date | The seed builds "today" when it runs. | `npm run seed` resets all data. `SEED_TODAY` pins the date. | Not applicable: real data. |
