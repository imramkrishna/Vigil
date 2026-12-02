# Spec 12: Cloud Integrations, Database Design & Live Logs

**Status:** Implemented for GCP (Cloud Run and GCP VM). AWS, Render, Vercel and Linux VPS support is **deferred**, a decision made on 2026-11-30 (section 8).
**Extends:** [Spec 03: Live Logs API & Evidence Drawer](./03-live-logs-and-platform-adapters.md)
**Depends on:** [Spec 07: Security & Threat Model](./07-security-and-threat-model.md)
**Next steps:** [Spec 13](./13-gcp-keyless-impersonation.md) (keyless GCP access) and [Spec 14](./14-log-monitoring-and-auto-incidents.md) (log monitoring and automatic incidents).

> **History.** This spec first planned seven platforms: Cloud Run, GCP VM, AWS Lambda, AWS EC2, Render, Vercel and Linux VPS. All of them were built, then cut back to GCP only, so the GCP path could stay small and readable. Migration 0006 dropped the VPS push buffer (`ops_service_logs`) and `ops_services.log_url`. This version documents what exists. The multi-cloud plan is kept as deferred scope.

---

## 1. Overview & Supported Platforms

Vigil reads logs from each customer's **own** GCP project, through a connection the customer adds in Settings. Credentials are isolated from the service catalog.

| Platform identifier | Environment | Log source |
| :--- | :--- | :--- |
| **`cloud_run`** | Google Cloud Run | Cloud Logging, `resource.type="cloud_run_revision"`, filtered by service name and optionally region (`resource.labels.location`) |
| **`gcp_vm`** | Google Compute Engine, with the Ops Agent | Cloud Logging, `resource.type="gce_instance"`, matched by the `compute.googleapis.com/resource_name` label and optionally zone |

---

## 2. What This Design Fixed

These were the problems with the original design (global `.env` credentials and a single `logs.ts`). This is where each one stands now:

| # | Problem | Status |
| :--- | :--- | :--- |
| 1 | Only global server credentials (`GCP_ACCESS_TOKEN`, …), so the product was single-tenant | **Fixed.** Each org adds its own connections (`org_integrations`). |
| 2 | Short-lived raw GCP access tokens that broke silently after 60 minutes | **Fixed.** Vigil stores the service account key, and `google-auth-library` mints access tokens (cached per key) and renews them. |
| 3 | Secrets could leak through `ops_services.platform_config` to the browser and the LLM | **Fixed.** Secrets live only in `org_integrations.encrypted_secret`. `ops_services` holds routing fields only, so `GET /api/ops/services` and `lookup_service` return no secrets. |
| 4 | Credentials duplicated across services | **Fixed.** A service links to one connection (`integration_id`), or uses the org's default connection. |
| 5 | Cloud Run HTTP errors lost their method, path, status and latency, and there was no region filter | **Fixed.** The message starts with a request summary ("HTTP 502 POST /checkout (1.2s)"), 5xx/4xx raise the level, and region and zone filters exist. |
| 6 | No safe pattern for generic Linux VPS | **Deferred** with non-GCP platforms (section 8). |
| 7 | No exact time-window queries | **Fixed.** `GET /api/ops/logs` takes `startTime`/`endTime`, and the `get_logs_by_timestamp` tool exists. |
| 8 | One monolithic file, with a server-side request forgery risk from custom `logUrl` | **Fixed.** There's one GCP adapter. Custom URLs were removed, so Vigil fetches no customer-supplied URLs. |

---

## 3. Current Design

### 3.1 Core principle: separate cloud connections from service targets

Credentials belong to a **GCP connection** (`org_integrations`). `ops_services` stores **only non-sensitive routing fields** (`projectId`, `serviceName`/`region` or `instanceName`/`zone`), plus an optional foreign key `integration_id`.

```mermaid
flowchart LR
    subgraph DB["Postgres (forced RLS on org_id)"]
        Org["orgs"]
        Int["org_integrations<br/>GCP connections, key encrypted,<br/>never returned to UI or LLM"]
        Svc["ops_services<br/>service catalog, no secrets<br/>(safe for UI and lookup_service)"]
        Org --> Int
        Org --> Svc
        Svc -- "integration_id (nullable FK)" --> Int
    end

    subgraph Logs["packages/core/src/logs"]
        Q["queryServiceLogs · testServiceConnection · testIntegrationConnection<br/>decrypt key in memory"]
        A["adapters/gcp-adapter.ts<br/>queryGcpLogs · checkGcpAccess"]
        Q --> A
    end

    Int --> Q
    Svc --> Q
    A --> GCL["Cloud Logging entries:list"]
```

### 3.2 Entity-relationship diagram (as implemented)

```mermaid
erDiagram
    ORGS ||--o{ ORG_INTEGRATIONS : owns
    ORGS ||--o{ OPS_SERVICES : owns
    ORG_INTEGRATIONS ||--o{ OPS_SERVICES : "reads logs for"
    USER ||--o{ ORG_INTEGRATIONS : created_by

    ORG_INTEGRATIONS {
        uuid id PK
        uuid org_id FK
        text provider "gcp"
        text name "Display name, unique per org"
        text auth_method "service_account_json"
        jsonb public_config "projectId, clientEmail"
        text encrypted_secret "AES-256-GCM iv:authTag:ciphertext"
        integer key_version "Master key version"
        text status "pending | connected | error"
        timestamptz last_verified_at
        text last_error
        uuid created_by FK
        timestamptz created_at
        timestamptz updated_at
    }

    OPS_SERVICES {
        uuid id PK
        uuid org_id FK
        uuid integration_id FK "Nullable, set null when the connection is deleted"
        text name "Unique per org"
        integer tier
        text owner
        text slack_channel
        text repo_url
        text github_branch
        text platform "cloud_run | gcp_vm"
        jsonb platform_config "Routing fields only"
    }
```

### 3.3 Query flow

```mermaid
sequenceDiagram
    participant Caller as Evidence Drawer / agent tool
    participant API as @vigil/api (GET /api/ops/logs)
    participant Core as queryServiceLogs
    participant DB as Postgres (RLS)
    participant Google as Google OAuth + Cloud Logging

    Caller->>API: GET /api/ops/logs?service=checkout-api&startTime=...&endTime=...
    API->>Core: queryServiceLogs({ orgId, service, start, end, level, keyword, limit })
    Core->>DB: service by exact name, then its connection or the org default (withOrgContext)
    Core->>Core: parseGcpTarget, decrypt key in memory
    Core->>Google: access token (cached per key, logging.read scope)
    Core->>Google: entries:list (resource, time window, severity, keyword)
    Google-->>Core: entries
    Core->>Core: normalize to LogEntry
    Core-->>API: LogEntry[] (newest first)
    API-->>Caller: { logs } (the agent's tools wrap them as untrusted)
```

---

## 4. Database Schema (as implemented)

The tables are defined in `packages/core/src/db/schema/integrations.ts` and `packages/core/src/db/schema/services.ts`.

### 4.1 `org_integrations`
- Columns as in the diagram above.
- `provider`, `auth_method` and `status` are `text` columns, checked by TypeScript enums. Adding a value (for example `gcp_impersonation` in Spec 13) needs no migration.
- **Indexes:** `org_integrations_org_provider_idx` on `(org_id, provider)`, and a unique `org_integrations_org_name_uq` on `(org_id, name)`.
- **RLS:** enabled and forced, with the policy `org_isolation` (migration 0004).

### 4.2 `ops_services`
- `integration_id` is a nullable foreign key to `org_integrations`, set to null when the connection is deleted. The service then uses the org's default connection: the connected one first, then the newest.
- `platform` is `cloud_run` or `gcp_vm`. `platform_config` is a typed union per platform:

| Platform | Fields in `platform_config` |
| :--- | :--- |
| **`cloud_run`** | `projectId`, `serviceName`, `region` (optional) |
| **`gcp_vm`** | `projectId`, `instanceName`, `zone` (optional) |

- `parseGcpTarget` validates these fields on save and before every read. It trims values, and turns an empty region or zone into "not set".
- **RLS:** enabled and forced (migration 0001).
- `log_url` was dropped in migration 0006.

### 4.3 `ops_service_logs`
Dropped in migration 0006. It was the push buffer for VPS log shippers, and comes back only with VPS support (section 8). Spec 14's push path doesn't store logs; it only counts recent error lines in Redis.

---

## 5. Authentication & Security (as implemented)

| Provider | Auth method | How it works | Secret stored? |
| :--- | :--- | :--- | :--- |
| **GCP** | `service_account_json` | The customer creates a key for a service account with **Logs Viewer** (`roles/logging.viewer`) on their project, and pastes it into Vigil. Vigil:<br/>1. validates it (`parseServiceAccountKey`)<br/>2. encrypts it (AES-256-GCM, with `CREDENTIALS_ENCRYPTION_KEY`, and stores the key version)<br/>3. tests it (`checkGcpAccess` reads one log from the last hour) | Yes, encrypted. Spec 13's keyless impersonation stores none. |

### Guardrails

| # | Guardrail | Status |
| :--- | :--- | :--- |
| 1 | **Master key separation.** `CREDENTIALS_ENCRYPTION_KEY` (32 bytes, hex or base64) lives only in the environment or a secret manager, never in Postgres. A missing or invalid key throws a clear configuration error and never falls back to plain text. | In place |
| 2 | **Write-only secrets API.** `GET /api/ops/integrations` returns `toPublicIntegration`: `id`, `provider`, `name`, `authMethod`, `publicConfig`, `status`, `lastVerifiedAt`, `lastError` and timestamps. It never returns `encrypted_secret`. | In place |
| 3 | **Role checks.** Only `admin` and `lead` can create or delete connections. `responder` can also re-test them. Everyone can view their status and read logs. | In place |
| 4 | **Keeping secrets out of the LLM.** `lookup_service` reads only `ops_services`, which holds no secrets. Log tools wrap lines as untrusted. | In place. Redaction and length caps are still missing ([Spec 03, section 8](./03-live-logs-and-platform-adapters.md)). |
| 5 | **Cross-tenant safety.** A service can only link to a connection in its own org (`upsertOpsService` checks this). Spec 13 explains why a single shared Vigil identity must never be used for keyless access. | In place |

---

## 6. Module Layout (as implemented)

| Module | Responsibility |
| :--- | :--- |
| `packages/core/src/security/crypto.ts` | `encryptSecret` and `decryptSecret` (AES-256-GCM, versioned master key). |
| `packages/core/src/integrations/queries.ts` | `createOrgIntegration` (validate and encrypt), `listOrgIntegrations` (public view), `getOrgIntegrationWithSecret` and `findDefaultOrgIntegration` (internal only), `updateOrgIntegrationStatus`, `deleteOrgIntegration` and `decryptIntegrationSecret`. |
| `packages/core/src/logs/types.ts` | `LogEntry`, `LogLevel`, `LogQuery` and `ConnectionTestResult`. |
| `packages/core/src/logs/adapters/gcp-adapter.ts` | `queryGcpLogs`, `checkGcpAccess`, `parseServiceAccountKey` and `parseGcpTarget`. Filter building, token caching and normalization are private helpers. |
| `packages/core/src/logs/index.ts` | `queryServiceLogs`, `testServiceConnection` and `testIntegrationConnection`. |
| `apps/api/src/controllers/ops.controller.ts` | Service, log, connection and deploy endpoints. |
| `packages/graphs/src/tools.ts` | `fetch_live_logs`, `fetch_logs` and `get_logs_by_timestamp`. |
| `apps/web/components/ops/IntegrationsSettingsPanel.tsx` | Settings → Integrations: add, test and delete GCP connections. |
| `apps/web/components/ops/ServicePlatformModal.tsx`, `apps/web/components/chat/EvidenceDrawer.tsx` | Service setup with **Test connection**, and the Logs tab ([Spec 03](./03-live-logs-and-platform-adapters.md)). |

---

## 7. API (as implemented)

| Method & path | Role | Behavior |
| :--- | :--- | :--- |
| `GET /api/ops/integrations` | `viewer+` | The org's connections, as the public view only. |
| `POST /api/ops/integrations` | `admin`, `lead` | Body: `{ name, projectId, serviceAccountKey }`. Validates, encrypts, saves, then tests right away. Returns `{ integration, testResult }` with `201`. |
| `POST /api/ops/integrations/:id/test` | `admin`, `lead`, `responder` | Re-checks access and updates `status`, `last_verified_at` and `last_error`. |
| `DELETE /api/ops/integrations/:id` | `admin`, `lead` | Deletes the connection. Services that used it fall back to the org's default connection. |
| `GET /api/ops/services`, `POST /api/ops/services`, `DELETE /api/ops/services/:id` | `viewer+` / `responder+` / `admin`, `lead` | The service catalog. Saving validates the GCP target and the connection's org. |
| `GET /api/ops/logs`, `POST /api/ops/services/test-logs` | `viewer+` / `responder+` | See [Spec 03](./03-live-logs-and-platform-adapters.md). |

---

## 8. Deferred Scope (future)

This was planned and built once, then deliberately cut. Keep it as the reference for when non-GCP platforms come back:

| Platform | Planned approach |
| :--- | :--- |
| AWS Lambda and EC2 | A cross-account IAM role with a per-org `ExternalId`: STS `AssumeRole` issues 15-minute credentials, and CloudWatch Logs `FilterLogEvents` reads the logs. No stored secret. |
| Render | A read-only API key stored encrypted, or Render log streams pushed to Vigil. |
| Vercel | A scoped token stored encrypted, or a Vercel log drain pushed to Vigil. |
| Linux VPS | A per-org ingest token (stored as a hash) used by Fluent Bit, Vector or a journald forwarder to push logs to `POST /api/ingest/logs`, into a 14-day rolling buffer (`ops_service_logs`), with a retention job in the worker. |

**How to add one back:**
- Add the provider and platform values to `INTEGRATION_PROVIDERS` and `DEPLOYMENT_PLATFORMS`.
- Write a new adapter file next to `gcp-adapter.ts`, with its **own narrow target type**, not a shared catch-all options object.
- Dispatch on the platform in `queryServiceLogs`.
- For push-based platforms, reuse the pattern from Spec 14 Phase 2: a hashed per-connection token, a fast-replying ingest endpoint, and a worker job.

## 9. Non-Goals
- Acting as a long-term log store. Vigil reads Cloud Logging when needed.
- SSH-based log tailing, or storing customer SSH private keys.
- Metrics or traces (logs only).

## 10. Failure Cases (as implemented)

| Failure | Behavior |
| :--- | :--- |
| The pasted key isn't valid JSON, or isn't a service account key | `400`: "The service account key isn't valid JSON. Paste the whole key file." or "Expected a service account key: JSON with "type": "service_account", "client_email" and "private_key"." |
| Google rejects the key (for example, it was deleted in Google Cloud) | The error says "Google rejected the service account key: …". The connection's **Test** sets its status to `error`. |
| The service account lacks Logs Viewer | Cloud Logging returns `403`. The message adds: "Make sure the service account has the Logs Viewer role (roles/logging.viewer) on project …". The test result and `last_error` show it, and the agent sees "Tool fetch_logs failed: …" and continues with other evidence. |
| `CREDENTIALS_ENCRYPTION_KEY` is missing or invalid | Saving or reading a connection fails with "Server configuration error: CREDENTIALS_ENCRYPTION_KEY is required…". Nothing is stored in plain text. |
| Cloud Logging takes longer than 8 seconds | The request is aborted, and the error is returned so callers never hang. |
| The org has no connection | `400`: "No GCP connection found. Add a service account key in Settings → Integrations." |
| The connection has no stored key | `400`: "GCP connection "x" has no service account key. Delete it and add it again with a JSON key." |
| A connection is deleted while services use it | Those services fall back to the org's default connection. |

## 11. Acceptance Criteria
- [x] `org_integrations` exists with forced RLS, `ops_services` links to it through `integration_id`, and `ops_services` stores no secrets.
- [x] `encryptSecret`/`decryptSecret` use AES-256-GCM, and `GET /api/ops/integrations` never returns `encrypted_secret`.
- [x] Live and time-window reads return real lines from Cloud Run (including formatted HTTP request entries) and GCP VMs through `gcp-adapter.ts`.
- [x] `GET /api/ops/logs` supports both a live tail and explicit `startTime`/`endTime` queries, shown in the Evidence Drawer's **Logs** tab.
- [x] `POST /api/ops/services/test-logs` performs a real check from `ServicePlatformModal.tsx`.
- [x] Admins and leads can add, test and delete GCP connections in Settings → Integrations.
- [ ] Log entries returned to the agent and the browser are redacted for secrets and length-capped (the untrusted wrapper is done).
- [ ] Automated tests cover the crypto round trip, RLS isolation on `org_integrations`, the integrations API never returning secrets, and the adapter's filter escaping and HTTP request parsing ([Spec 10](./10-local-dev-testing-and-ci.md)).

*Deferred criteria (AWS, Render, Vercel and VPS adapters, and the push ingest endpoint) move to section 8.*
