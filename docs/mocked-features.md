# Mocked features

Everything in the Northgate FM prototype that is **simulated rather than real**, so investors are told accurately what they are seeing. Update this file in the same commit as any feature that adds, removes or replaces a mock.

All data is synthetic. No real clients, sites or people are used.

| Feature | What is mocked | How it is simulated | Production approach |
|---|---|---|---|
| Sign-in and identity | There is no sign-in. The Engineer role is always Sam Patel. | `DEMO_ENGINEER` (default "Sam Patel") is used for every engineer request. Each browser gets a random device id. | SSO or passkeys, with per-user and per-device identity on every request. |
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
