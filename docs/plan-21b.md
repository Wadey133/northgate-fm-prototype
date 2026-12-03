# Plan for Prompt 21b: recovery and the gate provider connection point

Written 3 December 2026, while the full test run for 21a was going. The user asked for 21b to be planned and built
while they were out, so this was not waited on for approval.

## 1. Recovery of confirmed new damage

- **Who had the van:** for each confirmed new mark (photo check, handover or gate), the drivers who had the van between
  the previous photo of that side and the one showing the damage, from `van_assignments`. With one driver it is named;
  with more the fleet manager picks one. With no earlier photo, the last 30 days.
- **The decision (Fleet manager):** internal recharge (to the depot's budget, not the driver's pay), insurance claim,
  third party, or no recovery (wear and tear), with an estimate in the van's company currency and a reason. Later
  steps: recovered (amount and claim reference) and closed (reason).
- **Evidence pack:** JSON, like the auditor's: the mark, the van and its company, both photos with their SHA-256,
  who took them and when, on which device, what the AI or the provider suggested against what the person decided, the
  drivers with their dates, the van events in between with their hashes, the recovery log, and whether both hash chains
  verify. Each download is logged.
- **Schema:** `recovery_events`, append-only and hash-chained (the tenth chain): decided, pack_downloaded, recovered,
  closed. A case's state is its latest event; a new decision is a new event with a reason. No ledger posting: repair
  costs already post through work orders.
- **Access:** capabilities `damage_recovery.review` (Fleet manager writes, internal auditor reads) and
  `van_damage.confirm` (engineers, own van), checked with `fm.can`.

## 2. The gate provider connection point

- **`POST /api/fleet/gate/results`**, signed: `x-gate-signature: sha256=HMAC(GATE_WEBHOOK_SECRET, timestamp + "." + body)`,
  `x-gate-timestamp`, at most 5 minutes old. No secret set: refused (503). Replays of the same event id: 200, nothing new.
- **Payload:** provider, event id, lane, number plate as read, direction (in or out), capture time, 1 to 12 angle
  images, and optionally the lane's tread and weight and the provider's own damage findings.
- **Matching:** the plate is matched to a van ignoring spaces and case; no match is held as an exception (listed on
  Fleet home), never guessed.
- **Storage:** `gate_passes` (write-once); the images go in `van_photos` (view `gate`, with the angle); tread and weight
  make an inspection exactly as today.
- **Review on the laptop:** a gate pass page shows the angles; the provider's findings, or the AI's on request (the 21a
  analyser), are agreed, changed or rejected by the fleet manager, then saved as findings (source `provider` or `ai`).
- **Demo:** the **Inspection lane** button now builds a signed gate payload (eight angles, the nearside scrape, tread and
  weight) and goes through the same receiving code, so its result is unchanged.
- **Docs:** `docs/gate-provider-interface.md`, with an example and the signing steps.

## 3. Seed, tests, docs

- **Seed:** its own step and stream: decisions on the seeded photo-check marks (one recharge recovered, one insurance
  claim, one third party, one no recovery, two still to decide) and one recent gate pass at Leeds whose plate matched no van.
- **Tests:** recovery (drivers, decisions, evidence pack, chain, capability) and gate (signature, time, replay, unknown
  plate, provider findings reviewed, the demo lane still raising its alert and work order).
- **Browser check:** the fleet manager decides the recovery for Sam's scrape and downloads the pack.
- **Docs:** README, MOCKED-FEATURES, PROMPT-PACK, and CLAUDE.md (the tenth chain in the data rules and check 2).
