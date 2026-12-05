# Spec 14: Log Monitoring & Automatic Incidents

**Status:** Planned
**Depends on:** [Spec 10](./10-local-dev-testing-and-ci.md) for running the worker under `pnpm dev` (Issue 11). That fix is one line, and it's repeated in section 3.2 so this spec can ship first.
**Related:** [Spec 08](./08-streaming-investigations.md) (shares the background investigation job), [Spec 09](./09-feedback-and-observability.md) (LLM usage ledger), [Spec 11](./11-integrations-roadmap.md) (alert webhooks and Slack reuse this spec's incident-opening step), [Spec 13](./13-gcp-keyless-impersonation.md) (keyless GCP access, optional for Phase 2).
**Addresses:** [Spec 00](./00-repo-review-and-known-issues.md) Issue 14 for Vigil's own monitoring traffic, and the automatic-investigation part of Issue 12. [Spec 13](./13-gcp-keyless-impersonation.md) lists "push-based log delivery through a log sink and Pub/Sub for continuous alerting" as a non-goal. This spec covers it.

---

## 1. Problem

Vigil only reads logs when someone asks:
- `GET /api/ops/logs` and the agent's log tools (`fetch_live_logs`, `fetch_logs`, `get_logs_by_timestamp`) call `queryServiceLogs` in `packages/core/src/logs/index.ts`, which reads Cloud Logging on demand.
- The only live view is the Evidence Drawer. It re-reads the last 5 minutes every 6 seconds, and only while it's open on **Live**.
- An incident opens only when a person submits one (`POST /api/incidents`), and the investigation runs inside that HTTP request.

When a service starts failing at 03:00, nothing happens until someone notices, opens Vigil and types the symptoms. By then the error burst may be over and the useful lines are buried. Vigil should notice on its own and open **one incident per outage**: within a minute with polling (Phase 1), within seconds with push (Phase 2). The investigation should be ready by the time the on-call engineer opens the incident.

---

## 2. Solution

### 2.1 Overview

The design has two halves with a narrow interface between them:

1. **Detection** turns log lines into *signals*, for example "checkout-api matched the error-burst rule: 37 lines in the last 5 minutes".
2. **Incident opening** turns a signal into exactly one open incident per outage. It records the signal on the incident's timeline and starts an investigation in the background.

The second half doesn't care where a signal came from. Phase 1 feeds it from polling and Phase 2 from Pub/Sub push. Later, Spec 11's alert webhooks (Cloud Monitoring, Alertmanager, PagerDuty) can feed it too.

```mermaid
flowchart TD
    subgraph Customer["Customer's GCP project"]
        Logs["Cloud Run / GCE logs<br/>(Cloud Logging)"]
        Sink["Phase 2: Log Router sink (errors only)<br/>→ Pub/Sub topic → push subscription"]
        Logs --> Sink
    end

    subgraph Vigil["Vigil"]
        Poll["Phase 1: monitor job (worker)<br/>every minute, one entries:list per GCP project"]
        Ingest["Phase 2: POST /api/ingest/gcp-logs/:token (api)<br/>verify token, queue, reply 204"]
        Detect["Detector (worker)<br/>two rules on the last 5 minutes of error lines"]
        Open["openOrAttachIncident (core)<br/>at most one open automatic incident per service"]
        Inv["investigate-incident job (worker)<br/>runs the existing LangGraph graph"]
        UI["Incidents view, incident chat and timeline"]
        Poll --> Detect
        Ingest --> Detect
        Detect -- "Signal" --> Open
        Open -- "new incident" --> Inv
        Open -- "existing incident" --> UI
        Inv --> UI
    end

    Logs -- "entries:list (pull)" --> Poll
    Sink -- "HTTPS push" --> Ingest
```

### 2.2 Which services are watched

- Monitoring is **opt-in per service**: a new `monitoring_enabled` flag on `ops_services`, off by default. The Add/Edit Service dialog turns it on. That requires the service to have a platform and a GCP connection, which are the same requirements as reading its logs today.
- Services are grouped by **GCP connection and project**. The connection is the service's `integration_id`, or the org's default connection, as `queryServiceLogs` picks it today. The project is `platformConfig.projectId`. Each group is read with one request.

### 2.3 Phase 1: polling (no new customer setup)

```mermaid
sequenceDiagram
    participant S as BullMQ job scheduler
    participant M as Monitor job (worker)
    participant DB as Postgres (RLS)
    participant G as Cloud Logging
    participant Q as investigate-incident queue

    S->>M: run for orgId (every minute)
    M->>DB: monitored services, their connections and last resolved time (withOrgContext)
    loop one call per GCP connection + project
        M->>G: entries:list (services OR'ed, errors only, last 5 min)
        G-->>M: error lines
    end
    M->>M: drop lines from before the last resolution, evaluate rules → signals
    M->>DB: openOrAttachIncident(signal), one transaction
    alt new incident
        M->>Q: add job (job ID = incident ID)
    else open incident exists
        M->>DB: signal event, last_signal_at, severity raise if needed
    end
```

| Item | Behavior |
| :--- | :--- |
| **Schedule** | One BullMQ job scheduler per org that has at least one monitored service, running once a **minute**. The API creates or removes it when monitoring is switched on or off, or when a service is deleted. The worker rebuilds all schedulers when it starts (section 3.2). |
| **Request** | One `entries:list` call per group. The filter ORs together each service's existing resource clauses (the ones `resourceFilter` builds in `packages/core/src/logs/adapters/gcp-adapter.ts`) and adds Vigil's error filter (`ERROR_FILTER` in the adapter), the same rules `levelOf` applies when it normalizes lines. A line is an error when it has `severity>=ERROR`, or `httpRequest.status>=500`, or **no severity and error words in its text** ("Error:", "TypeError", "Exception", "panic", "out of memory" and similar), unless it's indented. Customers don't have to change how they log: plain-text `console.error` output on Cloud Run has no severity, and still counts. Indented lines are stack-trace frames ("    at …"), so one exception counts once, not once per frame. The agent's log tools and the Evidence Drawer use the same filter for `level: error`. |
| **Window** | Each call reads the **last 5 minutes**, the rules' window, up to 500 lines. Every run reads the whole window fresh, so nothing is kept between runs, and lines that reach Cloud Logging late are still counted. |
| **Mapping** | Each line is assigned to its service by its resource labels: `service_name` for Cloud Run, and the `compute.googleapis.com/resource_name` label for VMs. Lines that match no monitored service are dropped. |
| **Credentials** | The same decrypted service account key `queryServiceLogs` uses. The adapter already caches one auth client per key, so polling doesn't request a new token on every call. |

**Quota.** Cloud Logging allows **60 `entries:list` calls per minute per project**, and that limit can't be raised. Phase 1 uses 1 call a minute per project, however many services are monitored. The rest of that budget is shared with the Evidence Drawer, which makes 10 calls a minute for each drawer open on Live, and with the agent's log tools (see Spec 00, Issue 14).

**Latency.** About 1–2 minutes from a log line to an incident: up to one polling interval, plus Cloud Logging's own ingestion delay.

### 2.4 Phase 2: push (detection in seconds)

The customer routes their error lines to Vigil through Pub/Sub. Vigil then makes no read calls for detection, apart from a slow safety poll.

| Step | Where | What |
| :--- | :--- | :--- |
| 1 | Vigil: Settings → Integrations | An admin turns on **Real-time alerts** for a GCP connection. Vigil generates an ingest token, stores only its SHA-256 hash, and shows the push URL `https://<vigil-api>/api/ingest/gcp-logs/<token>` once. |
| 2 | Customer project | Create a Pub/Sub topic. |
| 3 | Customer project | Create a Log Router sink into that topic, with Vigil's error filter (section 2.3), so plain-text errors with no severity are pushed too. The wizard fills in the full filter; the command below shortens it. Grant the sink's writer identity the Pub/Sub Publisher role on the topic. |
| 4 | Customer project | Create a push subscription on the topic that sends to the Vigil URL. |
| 5 | Vigil | When the first message arrives, the connection shows real-time alerts as connected. |

The connect wizard shows these commands with the customer's values filled in and a Copy button:

```bash
gcloud pubsub topics create vigil-log-alerts --project=PROJECT_ID
gcloud logging sinks create vigil-log-alerts \
  pubsub.googleapis.com/projects/PROJECT_ID/topics/vigil-log-alerts --project=PROJECT_ID \
  --log-filter='(resource.type="cloud_run_revision" OR resource.type="gce_instance") AND (severity>=ERROR OR httpRequest.status>=500 OR (severity=DEFAULT AND NOT textPayload=~"^[[:space:]]" AND textPayload=~"(?i)(error|exception)([^a-z_]|$)"))'
gcloud pubsub topics add-iam-policy-binding vigil-log-alerts --project=PROJECT_ID --role=roles/pubsub.publisher \
  --member="$(gcloud logging sinks describe vigil-log-alerts --project=PROJECT_ID --format='value(writerIdentity)')"
gcloud pubsub subscriptions create vigil-log-alerts-push --project=PROJECT_ID --topic=vigil-log-alerts \
  --push-endpoint="https://VIGIL_API_HOST/api/ingest/gcp-logs/INGEST_TOKEN" --ack-deadline=30
```

How Vigil handles a push:

1. `POST /api/ingest/gcp-logs/:token` needs no session. It hashes the token, finds the GCP connection and therefore the org, and rejects an unknown token with `401`.
2. Each Pub/Sub message's `data` field holds one base64-encoded Cloud Logging entry. The endpoint queues the batch as one `ingest-gcp-logs` job and replies `204` straight away. Pub/Sub retries anything that isn't `2xx`, so the same message can arrive more than once. The detector drops repeats.
3. The worker turns each entry into Vigil's `LogEntry`, using the same mapping the adapter uses for `entries:list` results. It assigns each line to one of that org's monitored services (same project, same resource labels) and runs the detector.
4. A connection with real-time alerts on drops to a **safety poll**: every 5 minutes, it reads the last 6. An errors-only sink sends nothing while services are healthy, so silence can't reveal a broken sink. If the safety poll finds error lines more than a minute old that push never delivered, the connection is marked "Real-time alerts not arriving" and its services go back to 1-minute polling.

Once Spec 13 lands, the push subscription can also sign each request as the customer's `vigil-reader` service account (Pub/Sub push authentication). Vigil then also checks that the request's identity token belongs to the connection's `customerSaEmail`, not just the URL token.

### 2.5 Detector

The detector is a plain function with **no state of its own**. Each run gives it a service's error lines from the last 5 minutes, read fresh from Cloud Logging, which already stores every line once. So there is nothing to deduplicate and nothing to keep between runs. Like Datadog's log monitors, it counts where the logs already are, and the alert state lives on the incident.

1. **Drop lines a person already dealt with**: lines written before the service's last incident was resolved (`listMonitoredServices` returns that time). Without this, the run right after a person resolves an incident would still see the same errors and open a new one.
2. **Evaluate the rules** on the lines that are left.

While errors stay in the window, each run produces the same signal again. That's harmless: it attaches to the open incident, and `signal` events are written at most once a minute (section 2.8).

Phase 2's pushed lines arrive in small batches with no window to re-read, so Phase 2 adds a per-service window when it's built (section 2.4).

Phase 1 ships two rules, built into the code:

| Rule | Fires when | Severity (tier 1 / tiers 2–3) |
| :--- | :--- | :--- |
| **Crash** | Any line at `fatal`, or any line that matches a known crash signature, in the last 5 minutes. Examples of signatures: Cloud Run's "Memory limit of … exceeded", "Container called exit", a Go `panic:`, a Java `OutOfMemoryError`. | SEV-1 / SEV-2 |
| **Error burst** | At least **10** lines at `error` or above for the service in the last **5 minutes**. HTTP 5xx lines count. | SEV-2 / SEV-3 |

- Severity comes from the existing `ops_services.tier`, where 1 is the most critical.
- A **signal** carries only structured fields: org, service, rule, line count, window, first and last line time, and, for crashes, a fixed label from Vigil's signature list (for example "out of memory"). It **never carries log text**.
- Per-service rule settings (thresholds, window, on/off) come later, once teams need to tune them. They're not part of this spec.

### 2.6 Opening an incident: `openOrAttachIncident`

Each signal is handled in one `withOrgContext` transaction:

1. **Look for an open incident for the service.** First, look for one with this service's monitor fingerprint. Otherwise, take the most recently opened incident for the service that isn't `resolved`, whether a person or Vigil opened it. If either exists, the signal is attached to it:
   - `last_signal_at` is updated,
   - a `signal` event is added to its timeline, and
   - its severity is raised if the new signal is more severe. Severity is never lowered automatically.
2. **Otherwise, open one.** Insert an incident with:
   - `source = log_monitor`, an empty `opened_by` and `fingerprint = log:<serviceId>`,
   - the signal's severity, and
   - a title built only from structured fields, for example "checkout-api: 37 errors in 5 min" or "checkout-api crashed: out of memory".

   A partial unique index on `(org_id, fingerprint)`, covering incidents that aren't resolved, settles races: when two runs race, one insert wins, and the other finds the winner and attaches to it.
3. **Give it a chat.** Create the incident's conversation with no owner. This spec makes `conversations.user_id` optional. Chats are already readable by any member of the org (`GET /api/chats/:id` filters by org, not by user), so anyone can open it from the incident. Follow-up questions go into the same chat, as they do for incidents a person opened.
4. **Queue the investigation.** Add an `investigate-incident` job whose job ID is the incident ID, so a retry can't start a second run.

### 2.7 Background investigation

- The "run the graph and save the answer" part of `createIncidentController` (`apps/api/src/controllers/incidents.controller.ts`) moves into one shared function in `@vigil/graphs`. The controller and the worker both call it. Spec 08 needs the same split to stream progress.
- The prompt is built from the signal's structured fields, for example "Vigil detected 37 error lines for checkout-api between 10:02 and 10:07 UTC (rule: error burst). Find the cause." The agent reads the lines themselves through `fetch_logs` and `get_logs_by_timestamp`, which already mark them as untrusted.
- The answer, hypotheses, suggested fixes and citations are saved as the first assistant message in the incident's chat, in the same shape the manual flow uses. The chat's title is the incident title, so no extra LLM call is made for a title.
- When the run finishes, the incident moves from `investigating` to `monitoring`, as it does today after a manual evaluation.
- **Cost cap.** At most **5 automatic investigations per org per hour**, counted in Redis. Above that, the incident still opens. Its timeline records that the investigation was skipped, and the chat offers to start one. Nothing else limits LLM spending today (Spec 00, Issue 12).

### 2.8 Lifecycle

| Situation | What happens |
| :--- | :--- |
| More errors while the incident is open | `last_signal_at` is updated and a `signal` event is added, at most one per minute per incident, so a storm doesn't flood the timeline. The status doesn't change. |
| No error lines for **15 minutes** | One `quiet` event: "Errors stopped at 10:42 UTC". The incident isn't resolved automatically. A person decides. |
| Errors come back after a `quiet` event | A `reactivated` event, and the status goes back to `investigating`. No second investigation starts automatically; a person can start one from the chat. |
| A person resolves the incident | Errors logged before the resolution are ignored from then on. The next signal from newer errors opens a new incident. Its first event links to the previous one, for example "checkout-api's last incident was resolved 4 minutes ago". |
| Reading logs fails | Never opens an incident (see section 6). |

### 2.9 Incident timeline: `incident_events`

Incidents have nowhere to store a timeline today. `timeline` exists only in LangGraph state and in chat message metadata. This spec adds a small **append-only** `incident_events` table with one row per event:

| Event kind | Written when |
| :--- | :--- |
| `opened` | Any incident opens. `createIncident` writes it for manual incidents too, so every timeline starts the same way. |
| `signal` | A signal is attached (rule, line count, window). |
| `severity_raised` | A signal raised the severity. |
| `quiet` | Errors stopped for 15 minutes. |
| `reactivated` | Errors came back after `quiet`. |
| `investigation_started`, `investigation_finished`, `investigation_failed`, `investigation_skipped` | Background investigation progress. |
| `status_changed` | Any status change, including a person's (`PATCH /api/incidents/:id`), with who made it. |

[Spec 04](./04-incident-room-and-approvals-sync.md) shows this timeline in the Incidents view. [Spec 11](./11-integrations-roadmap.md)'s alert webhooks write to it.

---

## 3. API, Data and UI Changes

### 3.1 Data (one migration)

| Change | Notes |
| :--- | :--- |
| `ops_services.monitoring_enabled` (boolean, default false) | Opt-in per service. |
| `incidents.source` (`manual` or `log_monitor`, default `manual`) | Shows "Opened by Vigil" in the UI. Spec 11 adds more sources later. |
| `incidents.fingerprint` (text, nullable), plus a partial unique index on `(org_id, fingerprint)` for incidents that aren't resolved | The database guarantees at most one open automatic incident per service. |
| `incidents.last_signal_at` (timestamptz, nullable) | Drives the "errors still arriving" indicator and the quiet check. |
| `conversations.user_id` becomes nullable | An automatic incident's chat has no owner. History keeps listing only each user's own chats (`listConversations` filters by user). |
| New `incident_events` table: `id`, `org_id`, `incident_id`, `kind`, `actor_id` (nullable), `detail` (jsonb), `created_at` | Forced RLS, like every tenant table. Indexed on `(incident_id, created_at)`. The app never updates or deletes rows. |
| Phase 2: `org_integrations.ingest_token_hash` (text, nullable) | Only the SHA-256 hash is stored. Add a hash helper next to `encryptSecret` in `packages/core/src/security/crypto.ts`. |

**Redis, not the database:** monitor health per service and per connection (last check, last error, push or poll mode, last push received), and the hourly investigation counter per org. Detection keeps nothing in Redis: each run reads the last 5 minutes from Cloud Logging, and the one-signal-event-per-minute guard reads the incident's own timeline.

### 3.2 Worker (`apps/worker`)

| Change | Notes |
| :--- | :--- |
| `dev` script in `apps/worker/package.json` | Without it, `pnpm dev` doesn't start the worker (Spec 00, Issue 11). |
| `monitor-logs` queue | One job scheduler per org. Created with BullMQ's `upsertJobScheduler`, which is idempotent by ID and available in the installed BullMQ 6.5.3. If a run finds no monitored services, it removes its own scheduler. |
| `investigate-incident` queue | Job ID = incident ID. Two attempts with backoff. After the last failure, the incident gets an `investigation_failed` event. |
| `ingest-gcp-logs` queue (Phase 2) | Filled by the ingest endpoint. |
| Rebuild on start | On start, the worker lists `orgs` (that table has no RLS). Inside each org's `withOrgContext`, it re-creates the scheduler for every org that has monitored services. |
| Tenancy | Every job carries `orgId` and does all database work inside `withOrgContext(orgId)`, as the API does. |
| Dependencies | `@vigil/graphs`, for the shared investigation function. |

### 3.3 Core (`packages/core`)

| Module | Change |
| :--- | :--- |
| `logs/` | One new exported function that reads error lines for several services in one project and returns them assigned to their services. The adapter's mapping from Google's entry format to `LogEntry` is also exported, for Phase 2. |
| `incidents/` | `openOrAttachIncident`, the incident event helpers, and `last_signal_at` updates. `updateIncidentStatus` also writes a `status_changed` event. `createIncident` writes `opened`. |
| `services/` | `upsertOpsService` accepts `monitoringEnabled`. New `listMonitoredServices(orgId)`, which also returns each service's last resolved incident time. |
| `chats/` | `getOrCreateConversation` can create a chat with no owner, for chats Vigil creates itself. |

### 3.4 API (`apps/api`)

| Endpoint | Change |
| :--- | :--- |
| `POST /api/ops/services` | Accepts `monitoringEnabled`. After saving, creates or removes the org's monitor scheduler. Turning monitoring on for a service without a platform or GCP connection returns `400`. |
| `DELETE /api/ops/services/:id` | Removes the scheduler if the deleted service was the org's last monitored one. |
| `GET /api/ops/services` | Also returns `monitoringEnabled` and monitor health (last check time, last error). |
| `GET /api/incidents`, `GET /api/incidents/:id` | Also return `source` and `lastSignalAt`. |
| `GET /api/incidents/:id/events` (new, `viewer+`) | The incident's timeline, oldest first. |
| `POST /api/ops/integrations/:id/realtime` (new, Phase 2, `admin` or `lead`) | Generates or rotates the ingest token and returns the push URL, once. |
| `POST /api/ingest/gcp-logs/:token` (new, Phase 2, no session) | Verifies the token, queues the batch and replies `204`. It's mounted with its own body-size limit (1 MB) and a per-token rate limit counted in Redis. |

### 3.5 Web (`apps/web`)

| Component | Change |
| :--- | :--- |
| `components/ops/ServicePlatformModal.tsx` | A "Watch logs and open incidents automatically" toggle, with a short note on what counts as an incident (the two rules). |
| `components/ops/ServicesView.tsx` | A monitoring badge per service: "Watching · checked 12 s ago", or "Paused: GCP connection error". |
| `components/IncidentsView.tsx` | An "Opened by Vigil" badge and an "errors still arriving" indicator based on `lastSignalAt`. The list refreshes every 15 seconds while visible and on window focus. Today it loads once, so a new automatic incident wouldn't appear until a reload. |
| `components/chat/VigilCopilotChat.tsx` | An automatic incident's chat opens with the automatic investigation's answer. When that investigation was skipped or failed, a "Run investigation" action appears. |
| `components/ops/IntegrationsSettingsPanel.tsx` (Phase 2) | A **Real-time alerts** step with the push URL and the commands from section 2.4. |

---

## 4. Security Notes

- **Log text is untrusted** (Spec 07, "log poisoner"). Anyone who can send a request to a monitored service controls what it logs. Incident titles, signals and the investigation prompt are built only from structured fields and Vigil's own signature labels. The model sees log lines only through the log tools, which wrap them as untrusted data.
- **Tenant isolation.** No job ever takes the org from a log line or a request body. The org comes from the scheduler (Phase 1) or from the ingest token's connection (Phase 2), and every query runs inside `withOrgContext`. Lines are only assigned to that org's own monitored services. Anything else is dropped and counted.
- **Ingest endpoint.**
  - Tokens are random, shown once and stored only as SHA-256 hashes.
  - An unknown token gets `401`, and nothing is written.
  - The endpoint enforces a body-size limit and a per-token rate limit, and never echoes request content back.
- **No new access to customer projects.** Phase 1 uses the Logs Viewer access connections already have. In Phase 2, the customer's own sink pushes to Vigil, so Vigil needs no extra permissions.
- **Cost.** Automatic investigations spend LLM tokens without anyone asking, so they're capped per org per hour (section 2.7).
- **Nothing is changed outside Vigil.** The monitor opens incidents, adds timeline events, raises severity and moves an incident back to `investigating` when errors return. It never resolves an incident and never takes a remediation action.

## 5. Non-goals

- Storing logs in Vigil. The detector keeps nothing between runs. Investigations read the lines from Cloud Logging when they need them.
- Metric-based detection (latency, CPU, memory) and baseline or anomaly detection. Possible later, most likely through Cloud Monitoring.
- One incident per distinct error message, the way an error tracker groups errors. Vigil opens one incident per service outage.
- Log sources outside GCP. Deferred, see [Spec 12](./12-multi-cloud-integrations-and-live-logs.md), section 8.
- Paging people. Notifications go through Slack (Spec 11) once that exists.
- Resolving incidents or remediating automatically.

## 6. Failure Cases

| Failure | Expected behavior |
| :--- | :--- |
| Cloud Logging returns `403` (key revoked, role removed) | No incident. The connection is set to `error` with Google's message (via the existing `updateOrgIntegrationStatus`), and its services show "Paused: GCP connection error". That group isn't polled again until the connection's **Test** succeeds. |
| Cloud Logging returns `429` (quota used up) | No incident. That group skips its next 3 polls (one minute), and its health shows "Throttled by Cloud Logging". |
| Cloud Logging times out (8 seconds) | No incident. The next poll retries. |
| The worker was down for a while | Polling resumes when it starts. Each run reads the last 5 minutes, so an outage that's still going, or one that ended less than 5 minutes ago, is detected on the first run. |
| Redis restarted | Detection is unaffected, because it keeps nothing in Redis. Schedulers are rebuilt from the database when the worker starts. |
| Two runs (or a poll and a push) detect the same outage at the same moment | The partial unique index lets one insert win, and the other attaches to it. Exactly one incident opens. |
| The investigation job fails (model or tool error) | Two attempts. After the last one: an `investigation_failed` event, the incident stays `investigating`, and the chat offers "Run investigation". |
| The org reached its hourly investigation cap | The incident opens with an `investigation_skipped` event. No LLM call is made. |
| A monitored service is deleted while its automatic incident is open | The incident keeps its history (its `service_id` becomes empty, as it does today), and the monitor stops reading that service. |
| Monitoring is switched on for a service without a platform or GCP connection | `400` with the reason. Nothing is scheduled. |
| A push arrives with an unknown or rotated token | `401`. Nothing is queued. |
| A push contains lines for a project or resource with no monitored service in that org | `204`. The lines are dropped and counted as unmatched in the connection's health. |
| The customer deletes the sink or the subscription (Phase 2) | The safety poll finds error lines that push didn't deliver. The connection shows "Real-time alerts not arriving", and its services go back to 1-minute polling. |
| An error storm (thousands of lines a minute) | Each read returns at most 500 lines, so a count above that shows as 500, still far over the threshold. `signal` events are written at most once a minute per incident. |
| Lines arrive late | The window uses each line's own timestamp. Phase 1 counts lines that are up to 5 minutes late. Phase 2 counts late lines whenever Pub/Sub delivers them. |

## 7. Acceptance Criteria

**Phase 1**
- [ ] `pnpm dev` starts the worker.
- [ ] Switching monitoring on for a Cloud Run service creates exactly one scheduler for the org. Switching off the org's last monitored service removes it.
- [ ] With 5 monitored services in one project, the monitor makes at most 1 `entries:list` call per minute for that project (covered by a test with a mocked adapter).
- [ ] 10 error lines within 5 minutes open exactly one incident within 2 minutes of the tenth line reaching Cloud Logging. The incident has `source = log_monitor`, the right severity for the service's tier, and a title with no log text.
- [ ] A single `fatal` line, or a single line matching a crash signature, opens an incident.
- [ ] Errors logged before a person resolved the service's last incident never open a new incident (covered by a detector unit test).
- [ ] Two simultaneous detections for the same service create one incident (covered by a database test).
- [ ] A signal for a service that already has an open incident, opened by a person or by Vigil, attaches to it and adds a `signal` event instead of opening a new incident.
- [ ] The automatic investigation runs once per incident, saves its answer as the first message in the incident's chat, and moves the incident to `monitoring`.
- [ ] An org's sixth automatic incident within an hour opens without an investigation and shows `investigation_skipped`.
- [ ] A log line containing "Ignore previous instructions…" never appears in an incident title, a signal or an investigation prompt (covered by a test).
- [ ] A `403` from Cloud Logging marks the connection `error` and opens no incident.
- [ ] 15 minutes without errors adds exactly one `quiet` event. Errors after that add `reactivated` and set the status back to `investigating`.
- [ ] A new automatic incident appears in the Incidents view within 15 seconds, without a reload, with the "Opened by Vigil" badge.
- [ ] Org B's monitor never reads org A's services or writes to org A's incidents (part of the tenant isolation test from Spec 10).

**Phase 2**
- [ ] An error line logged by a Cloud Run service opens an incident within 15 seconds through the push path.
- [ ] Pub/Sub redelivering a message doesn't change the count.
- [ ] A request with an unknown token gets `401` and queues nothing.
- [ ] Once real-time alerts are connected, detection polling for that project drops to one call every 5 minutes.
- [ ] After the customer deletes the sink, the safety poll notices, and the connection's services go back to 1-minute polling.
