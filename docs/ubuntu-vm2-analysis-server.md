# Ubuntu VM 2: Analysis Server integration contract

The Ubuntu VM 2 Analysis Server source is not present in this repository. This document describes the backend contract implemented here; it does not claim that a VM 2 forwarder has been installed or validated. Adapt the protocol to that project's existing queue and retry design, then verify the payload hashes across Python and Node before production use.

## Register the Analysis Server

1. Sign in as an Admin and open **System monitoring → Analysis Server**.
2. Register a stable `serverId`, display name, IP address, and the Agent IDs this server may report for.
3. Copy the `analysis_server_token` shown once into a protected secret store on VM 2. Rotating the credential invalidates the previous credential.
4. Configure TLS verification and restrict outbound access to the backend API. Never put credentials in logs or source control.

The backend requires MongoDB for durable records, idempotency receipts, credentials, and the notification outbox. In-memory mode is only suitable for a disposable local demonstration.

## Authenticate and send a heartbeat

Exchange the static credential for a short-lived bearer token:

```http
POST /api/analysis-server/auth
Content-Type: application/json

{"server_id":"analysis-vm2","credential":"<64-character-token>"}
```

Use the returned `access_token` as `Authorization: Bearer <token>`. Send a heartbeat periodically (the default offline timeout is 90 seconds):

```http
POST /api/analysis-server/heartbeat
Authorization: Bearer <access-token>
Content-Type: application/json

{
  "pendingQueue": 0,
  "retryQueue": 0,
  "sentMessages": 42,
  "lastForwardedAt": "2026-01-01T00:00:00.000Z",
  "lastError": ""
}
```

Queue counters must be non-negative integers. `lastForwardedAt` must be a valid ISO-8601 timestamp.

## Ingest analysis entities

Send one to 100 entities per request:

```http
POST /api/analysis-server/ingest
Authorization: Bearer <access-token>
Content-Type: application/json
```

```json
{
  "messageId": "stable-forward-batch-id",
  "entities": [
    {
      "type": "log_analysis",
      "entityId": "stable-analysis-record-id",
      "timestamp": "2026-01-01T00:00:00.000Z",
      "payload": {
        "agentId": "ubuntu-agent-001",
        "hostname": "app-host",
        "service": "web",
        "severity": "ERROR",
        "summary": "Example analysis result"
      },
      "payloadHash": "sha256-of-canonical-payload"
    }
  ]
}
```

Supported `type` values are `raw_log`, `log_analysis`, `log_correlation`, `log_anomaly`, `root_cause`, and `system_incident`. The timestamp may be on the entity or in the payload as `timestamp`, `occurredAt`, or `lastSeenAt` (camelCase or snake_case). Entity IDs must be stable and unique within a batch. The payload must be a JSON object no larger than 256 KB.

For `system_incident`, include a short `title`, a `rootCause`, an `evidence` array describing observed signals, and a `recommendations` array with actionable next steps. The dashboard displays these fields as an incident summary rather than exposing the raw Log message.

The backend calculates SHA-256 over recursively key-sorted, compact JSON (`JSON.stringify` after sorting object keys; array order is preserved; UTF-8 bytes are hashed) and requires an exact `payloadHash` match. For a Python sender, a starting point is:

```python
import hashlib
import json

def canonical_payload(payload):
    return json.dumps(
        payload,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode("utf-8")

payload_hash = hashlib.sha256(canonical_payload(payload)).hexdigest()
```

The sender must compare this output against a Node-generated fixture before enabling forwarding. JavaScript and Python can serialize some floating-point values differently; use integer counters and decimal strings for precision-sensitive values unless cross-language fixtures confirm the exact representation.

The response is `202` only after every entity in the request has been stored and its ingestion receipt recorded. It contains per-entity `stored`, `updated`, or `stale` results. A failed request can have partially completed work; retry the same `messageId`, `entityId`, and identical payload/hash. Reusing an entity ID with changed content is not a valid update; send a newer timestamp and a hash for the new payload. Keep the sender's pending queue until a successful acknowledgement.

The payload's `agentId` must be in the Analysis Server's **Allowed Agent IDs** list, and any `targetId` must be linked to that Agent. Raw Log entities also require Log monitoring to be enabled for the Agent.

## Admin API and dashboard

The Admin UI exposes server registration, allowed Agent IDs, credential rotation, queue/heartbeat status, resources, and system incidents. The authenticated Admin endpoints include:

- `GET/POST /api/analysis-servers`
- `PATCH/DELETE /api/analysis-servers/:id`
- `POST /api/analysis-servers/:id/credentials/rotate`
- `GET /api/log-analysis`, `/api/log-correlations`, `/api/anomalies`, `/api/root-causes`
- `GET/PATCH /api/system-incidents`
- `GET /api/dashboard/system-summary`

The system summary does not fabricate resource values when no Agent sample exists. System incident email notifications use the configured SMTP recipients and are deduplicated through the MongoDB notification outbox.
