# Camera gate provider interface

How a drive-through camera gate (number plate reading, several angles of the van, optionally tread depth and weight,
optionally its own damage findings) sends each pass to Northgate FM. Built in Prompt 21b. The demo's **Inspection
lane** button sends its passes through exactly this code.

## The endpoint

`POST /api/fleet/gate/results`, `Content-Type: application/json`, at most 40 MB.

| Header | Value |
| --- | --- |
| `x-gate-timestamp` | When you signed it, in whole seconds since 1970 (UTC). Rejected if more than 5 minutes from our clock. |
| `x-gate-signature` | `sha256=` and the lower-case hex HMAC-SHA256 of `timestamp + "." + body`, keyed with the shared secret. |

The secret is set on our side as `GATE_WEBHOOK_SECRET` in `.env`. With no secret set the endpoint answers 503 and
records nothing. Sign the exact bytes you send: we check the signature before we parse anything.

## The body

```json
{
  "provider": "lanecam",
  "event_id": "LC-2026-12-03-000481",
  "lane_id": "<the lane id we gave you>",
  "plate": "YK73 NGF",
  "direction": "in",
  "captured_at": "2026-12-03T08:14:22Z",
  "images": [
    { "angle": "front", "data": "data:image/jpeg;base64,..." },
    { "angle": "nearside", "data": "data:image/jpeg;base64,..." }
  ],
  "tread_mm": { "fl": 6.1, "fr": 5.8, "rl": 2.1, "rr": 5.9 },
  "weight_kg": 2860,
  "findings": [
    { "angle": "nearside", "panel": "nearside", "kind": "scrape", "size_mm": 240, "location": "sliding door, lower edge", "confidence": 0.91 }
  ]
}
```

- `provider`: your short lower-case name. `event_id`: your own id for the pass. The pair is unique: sending the same
  pass again (after a timeout, say) answers 200 with `"replayed": true` and records nothing new.
- `lane_id`: the id of the lane in our records, which we give you when the gate is set up.
- `plate`: as read. We compare letters and digits only, ignoring case, spaces and hyphens.
- `direction`: `in` or `out`. `captured_at`: ISO 8601, not in the future.
- `images`: 1 to 12, each a JPEG, PNG or WebP data URL of at most 5 MB, at most one per angle. Angles: `front`,
  `rear`, `nearside`, `offside`, `roof`, `front_nearside`, `front_offside`, `rear_nearside`, `rear_offside`.
- `tread_mm` and `weight_kg`: optional, both or neither. With them the pass is also the van's monthly inspection, as
  the lane was before: tread under 3.0 mm raises a tyre work order, and the weight is checked against the van's limit.
- `findings`: optional, at most 20, each on the angle of an image you sent. Panels: `front`, `rear`, `nearside`,
  `offside`, `roof`, `load_area`. Kinds: `scrape`, `dent`, `crack`, `chip`, `broken_light`, `other`. `confidence`
  from 0 to 1 is required; `size_mm` (1 to 3000) and `location` (up to 200 characters) are optional.

## What we answer

| Status | When |
| --- | --- |
| 200 | Received. `{ "passId", "replayed", "matched", "registration", "inspectionId", "workOrder" }` |
| 401 | The timestamp is missing, more than 5 minutes out, or the signature does not match. |
| 409 | The same pass is being received at the same moment: send it again. |
| 422 | The body is not valid (the message says which field). |
| 503 | The connection is not set up on our side. |

## What happens to a pass

- Everything is kept write-once: the pass (with the SHA-256 of the body you sent), each image with its own SHA-256.
- **Plate matches one van:** the images are filed with that van, a `gate_pass` event goes on the van's hash-chained
  log, and tread and weight (if sent) make the monthly inspection. Your findings are kept as you sent them: with tread
  and weight they are the inspection's scanner findings; without, the fleet manager agrees, corrects or rejects each.
- **Plate matches no van:** the pass is held with its images as an exception on Fleet home. Nothing is guessed. The
  fleet manager says which van it was and how they know, and only then is it filed.
- Our own AI can compare the four sides with the van's earlier photos when the fleet manager asks. Nothing the gate
  or the AI suggests becomes a finding until a person decides on it.

## Signing, by example

```sh
TS=$(date +%s)
SIG="sha256=$(printf '%s.%s' "$TS" "$(cat pass.json)" | openssl dgst -sha256 -hmac "$GATE_WEBHOOK_SECRET" -hex | sed 's/^.* //')"
curl -X POST https://<host>/api/fleet/gate/results -H "content-type: application/json" \
  -H "x-gate-timestamp: $TS" -H "x-gate-signature: $SIG" --data-binary @pass.json
```
