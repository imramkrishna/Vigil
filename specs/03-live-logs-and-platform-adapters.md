# Spec 03: Live Logs API & Evidence Drawer

**Status:** Implemented for GCP (Cloud Run and GCP VM), with known gaps (section 8).
**Related:** [Spec 12](./12-multi-cloud-integrations-and-live-logs.md) (connections, credentials and data model), [Spec 14](./14-log-monitoring-and-auto-incidents.md) (background monitoring), [Spec 07](./07-security-and-threat-model.md) (untrusted log text).

> **History.** The first version of this spec described a multi-platform `packages/core/src/ops/logs.ts` with Render, Vercel, AWS and custom `logUrl` adapters, a `live=true` query parameter, and a "derived logs" fallback built from deploy data. On 2026-11-30 that code was replaced by a single GCP adapter. Migration 0006 dropped `ops_services.log_url`. Other platforms are deferred ([Spec 12, section 8](./12-multi-cloud-integrations-and-live-logs.md)).

## 1. Overview

Operators and the incident agent read a registered service's logs from Google Cloud Logging, on demand. There are three entry points:
- the **Evidence Drawer** in the chat
- the **Test connection** button in the Add Service dialog
- the agent's three log tools

All three go through one core function, `queryServiceLogs`, and one adapter, `queryGcpLogs`. Vigil doesn't store log lines.

---

## 2. Log Flow

```mermaid
flowchart LR
    Modal["ServicePlatformModal.tsx<br/>platform, GCP target, connection, Test connection"] --> Upsert["POST /api/ops/services<br/>save platform + platformConfig"]
    Modal --> TestAPI["POST /api/ops/services/test-logs"]
    Drawer["EvidenceDrawer.tsx (Logs tab)<br/>Live (every 6 s), 15m, 1h, 6h"] --> LogsAPI["GET /api/ops/logs"]
    Agent["Agent tools<br/>fetch_live_logs · fetch_logs · get_logs_by_timestamp"] --> Core
    LogsAPI --> Core["queryServiceLogs<br/>packages/core/src/logs/index.ts"]
    TestAPI --> CoreTest["testServiceConnection"]
    Core --> Adapter["queryGcpLogs<br/>packages/core/src/logs/adapters/gcp-adapter.ts"]
    CoreTest --> Adapter
    Adapter --> GCL["Cloud Logging<br/>entries:list"]
```

---

## 3. Backend

### 3.1 Endpoints (`apps/api/src/controllers/ops.controller.ts`)

| Method & path | Controller | Role | Behavior |
| :--- | :--- | :--- | :--- |
| **`GET /api/ops/logs`** | `getLogsController` | `viewer+` | Returns `{ logs }`, newest first. Query parameters:<br/>- `service` (required): exact name, case-insensitive<br/>- `startTime`, `endTime`: ISO-8601<br/>- `level`: a minimum, one of `debug`, `info`, `warn`, `error`, `fatal`<br/>- `keyword`: searched in text payloads, JSON payloads and request URLs<br/>- `limit`: 1–100, default 50<br/><br/>Without `startTime`, the window is the 5 minutes before `endTime` (default: now). That is the "live tail". |
| **`POST /api/ops/services/test-logs`** | `testServiceLogsController` | `responder+` | Body: `platform`, `platformConfig`, optional `integrationId`. Reads one log line from the last hour, for settings that may not be saved yet. Returns `{ ok, message }`:<br/>- "Connected. Found recent logs for this service."<br/>- "Connected, but there are no logs in the last hour. Check the service name and region." (instance name and zone for VMs)<br/>- or Google's error. |

GCP connections have their own endpoints (list, create, test, delete). See [Spec 12, section 7](./12-multi-cloud-integrations-and-live-logs.md).

### 3.2 Core

| Function | File | What it does |
| :--- | :--- | :--- |
| `queryServiceLogs(query)` | `packages/core/src/logs/index.ts` | 1. Finds the service by exact name; if none matches, the error lists similar names.<br/>2. Validates its GCP target with `parseGcpTarget`.<br/>3. Loads and decrypts the key of the service's connection, or of the org's default connection (connected first, then newest).<br/>4. Clamps the limit and calls `queryGcpLogs`. |
| `testServiceConnection(orgId, integrationId, target)` | same | The check behind **Test connection**. |
| `queryGcpLogs(keyJson, target, query)` | `packages/core/src/logs/adapters/gcp-adapter.ts` | Builds the Logging filter from the resource, the time window, the minimum severity and the keyword. Makes one `entries:list` call (first page only, 8-second timeout, newest first) and normalizes each line. |

**Normalized line (`LogEntry`):**
- `id`: Google's `insertId`.
- `timestamp`.
- `service`: the Cloud Run service or VM instance name.
- `platform`.
- `level`: Google's nine severities mapped to Vigil's five. An `info` line for a failed request is raised: HTTP 5xx becomes `error`, 4xx becomes `warn`.
- `message`: the request summary, for example "HTTP 502 POST /checkout (1.2s)", plus the payload text.
- `traceId`.
- `metadata`: the JSON payload and the resource labels.

### 3.3 Agent tools (`packages/graphs/src/tools.ts`)

| Tool | Window | Options |
| :--- | :--- | :--- |
| `fetch_live_logs` | Last 5 minutes | `level`, `lines` (default 20, max 100) |
| `fetch_logs` | Last `sinceMinutes` (default 60, max 1,440) | `level`, `keyword`, `limit` (default 25) |
| `get_logs_by_timestamp` | Exact `[startTime, endTime]` (end defaults to now) | `level`, `keyword`, `limit` (default 50) |

All three are created with the server's `orgId`, so the model can't pick another tenant's services. They wrap their results in an "UNTRUSTED LOG DATA" envelope. A failed read reaches the model as "Tool … failed: <reason>" instead of stopping the graph.

---

## 4. Frontend (`apps/web`)

1. **`components/ops/ServicePlatformModal.tsx`**
   - Fields:
     - platform: Cloud Run or GCP VM
     - GCP target: project ID, plus either a service name with an optional region, or an instance name with an optional zone
     - GCP connection: a saved one, or the org's default
   - **Test connection** calls `POST /api/ops/services/test-logs` and shows the real result.
2. **`components/chat/EvidenceDrawer.tsx`, Logs tab**
   - Filters: a service picker, a range (Live, 15m, 1h, 6h), a minimum level and a keyword.
   - Filter changes are debounced by 300 ms.
   - Live asks for 30 lines and re-queries every 6 seconds (`LIVE_POLL_MS`). Ranges ask for 50.
   - Each line shows its level, timestamp and message, and expands to show the trace ID with a copy button.
   - A failed read shows the error message instead of an empty list.

---

## 5. Security Notes ([Spec 07](./07-security-and-threat-model.md))
- **Log lines are untrusted.** Anyone who can send requests to a service controls what it logs.
  - Done: tool output is wrapped as untrusted data, and the agent prompt says not to follow instructions in logs.
  - Missing: a cap on each line's length, and secret redaction (section 8).
- **Credentials stay server-side.** Service account keys are decrypted in memory for each request and never sent to the browser or the model ([Spec 12](./12-multi-cloud-integrations-and-live-logs.md)).
- **No filter injection.** User values (service names, keywords) are escaped before they go into a Logging filter, so a keyword can't add filter terms of its own.
- **No server-side request forgery surface.** Vigil only calls `logging.googleapis.com`. The custom `logUrl` option, which fetched customer-supplied URLs, was removed.

## 6. Non-goals
- Storing logs in Vigil. Vigil reads from Cloud Logging when needed.
- A full log search UI. The Evidence Drawer shows recent, relevant lines only.
- Metrics and traces.
- Platforms other than Cloud Run and GCP VM (deferred, [Spec 12, section 8](./12-multi-cloud-integrations-and-live-logs.md)).

## 7. Failure Cases

| Failure | Behavior |
| :--- | :--- |
| No GCP connection in the org | `400`: "No GCP connection found. Add a service account key in Settings → Integrations." |
| Unknown service name | `400`: "Service "x" not found. Similar services: …" |
| Service saved without platform settings | `400` from `parseGcpTarget`, for example "Platform must be "cloud_run" or "gcp_vm"." |
| Cloud Logging refuses access | `500` with Google's reason. A `403` adds: "Make sure the service account has the Logs Viewer role (roles/logging.viewer) on project …". The drawer shows the message. |
| Cloud Logging is slow | The request is aborted after 8 seconds and the error is shown. The drawer doesn't hang. |
| `startTime` after `endTime`, or an invalid timestamp | `400`: "startTime and endTime must be valid timestamps, with startTime first." |
| Cloud Logging read quota used up (`429`) | **Gap:** the error is shown, but Live keeps polling every 6 seconds ([Spec 00, Issue 14](./00-repo-review-and-known-issues.md)). |

## 8. Acceptance Criteria
- [x] `GET /api/ops/logs?service=X` returns normalized entries for Cloud Run and GCP VM services.
- [x] `GET /api/ops/logs` supports exact `startTime`/`endTime` windows plus `level`, `keyword` and `limit`.
- [x] The Add Service modal's **Test connection** gives a real success or failure from the backend.
- [x] The Evidence Drawer **Logs** tab shows entries with level, timestamp and trace ID, and polls while Live is selected.
- [x] Log output given to the agent is wrapped as untrusted.
- [ ] Each log line given to the agent or the browser is length-capped, for example at 2,000 characters (covered by a test).
- [ ] Secrets (bearer tokens, API keys, email addresses, card numbers) are redacted before log lines reach the model or the browser (covered by a test).
- [ ] Live pauses while the browser tab is hidden, and backs off for a minute after a `429`.

*Removed criteria: Render and custom `logUrl` support (deferred), and the `logUrl` private-address test (no longer applicable).*
