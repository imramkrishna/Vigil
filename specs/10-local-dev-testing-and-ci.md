# Spec 10: Local Setup, Testing & CI

**Status:** Planned (foundation; do this first, see [Spec 00, section 3](./00-repo-review-and-known-issues.md))
**Fixes:** Issues 10, 11 and 15 from [Spec 00](./00-repo-review-and-known-issues.md). Also provides the tests needed to verify Specs 05–09 and 14, including the tenant isolation test that Issue 13 relies on.

---

## 1. Problem

Today the repo has:
- **A stale `.env.example`.** It lists variables nothing reads and misses ones the code needs (Issue 15).
- **A worker that doesn't start under `pnpm dev`.** `apps/worker/package.json` has no `dev` script, so uploaded runbooks stay `pending` (Issue 11).
- **No local infrastructure setup.** You need a Postgres database with `pgvector` (Neon in practice) and a Redis server, set up by hand.
- **No seed data.** A fresh workspace is empty, so an evaluation has nothing to find.
- **No automated tests** and **no CI.** Every change is checked by hand, and the most important property, tenant isolation, has no test at all.

A reviewer or new teammate should be able to **clone the repo and run a working demo in about 10 minutes**, and every pull request should be checked automatically.

---

## 2. Environment Template (`.env.example`)

Replace the committed `.env.example` at the repo root with one that matches the code exactly. Every variable gets a comment, and variables are grouped and marked as required or optional:

| Group | Variables | Required? |
| :--- | :--- | :--- |
| Database | `DATABASE_URL` | Required |
| Redis | `REDIS_CONNECTION_URL`, for example `redis://localhost:6379` | Required (the worker runs jobs, and the API queues them) |
| LLM | `OPENROUTER_API_KEY` (`OPENAI_API_KEY` is accepted as a fallback) | Required |
| Auth | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `WEB_URL` | Required |
| Credential encryption | `CREDENTIALS_ENCRYPTION_KEY`: 32 bytes, as 64 hex characters or base64 | Required to save GCP connections |
| Storage | `S3_API` (endpoint), `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET_NAME`, `S3_PUBLIC_DEPLOYMENT_URL` | Required for runbook uploads. Any S3-compatible store works (Cloudflare R2 today, MinIO locally). |
| GitHub | `GITHUB_TOKEN` (fallback reads), `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Optional |
| Frontend | `NEXT_PUBLIC_API_URL` | Required |
| Server | `PORT` (API, default 4000) | Optional |

**Remove:** `REDIS_TOKEN`, `REDIS_REST_URL`, `S3_TOKEN_VALUE` and `FIRECRAWL_API_KEY`. Nothing reads them.

There are no log-provider variables. GCP credentials are stored per org, encrypted in the database ([Spec 12](./12-multi-cloud-integrations-and-live-logs.md)).

**Startup check:** the API and the worker check the required variables when they start, and exit with a clear list of what's missing. Today some modules fail later, at first use, with confusing errors. For example, `CREDENTIALS_ENCRYPTION_KEY` is only checked the first time a GCP connection is saved.

**Naming cleanup:** the root README still documents `REDIS_Host`, `REDIS_PORT` and `REDIS_Password`, but the code reads only `REDIS_CONNECTION_URL`. Update the README to match.

---

## 3. Local Infrastructure (Docker Compose) and `pnpm dev`

A `docker-compose.yml` at the repo root starts:

| Service | Image choice | Purpose |
| :--- | :--- | :--- |
| `postgres` | A PostgreSQL image with the `pgvector` extension included | Local replacement for Neon |
| `redis` | Official Redis image | BullMQ queues, caching ([Spec 05](./05-github-webhooks-and-proactive-ingestion.md)), monitor windows ([Spec 14](./14-log-monitoring-and-auto-incidents.md)) |
| `minio` (optional) | MinIO | Local S3-compatible storage for runbook uploads |

Then:
1. Add `"dev": "tsx watch src/index.ts"` to `apps/worker/package.json`, with `tsx` as a dev dependency like `apps/api` has. This fixes Issue 11.
2. `pnpm db:migrate` applies the migrations, including the RLS policies and the `tsv` trigger.
3. `pnpm db:seed` loads the demo data (section 4).
4. `pnpm dev` starts web, api and worker together.

---

## 4. Seed Data (`pnpm db:seed`)

Creates one realistic demo org, **"Acme Payments"**, plus a second, empty org used to test isolation:

| Data | Contents |
| :--- | :--- |
| Users | One user per role (`admin`, `lead`, `responder`, `viewer`) with known demo passwords, printed after seeding. |
| Services | 3–4 services (`checkout-api`, `payments-worker`, `auth-service`) with tiers, owners, Slack channels and `platformConfig` for both `cloud_run` and `gcp_vm`. |
| GCP connection | Only when a key file is given (for example `SEED_GCP_KEY_FILE`). Without one, services have no connection, and evaluations use the fake log adapter from [Spec 06](./06-evaluation-harness.md). |
| Deploys | About 10 `ops_deploys` rows, including one bad deploy that matches a seeded incident scenario. |
| Past incidents | About 8 resolved `incidents` rows with realistic titles, severities and resolution times. The old `ops_past_incidents` table no longer exists. |
| Runbooks | 3–4 short PDF runbooks (rollback procedure, connection pool tuning, on-call escalation). By default they're loaded from a fixture of pre-computed chunks and embeddings, so seeding makes no paid API calls. A flag runs the real ingestion instead. |

The seed script is **idempotent**: running it twice doesn't create duplicates. The evaluation harness ([Spec 06](./06-evaluation-harness.md)) reuses the same fixtures.

---

## 5. Shared Types

The web re-declares backend types in two files:
- `apps/web/lib/api.ts`: incident status and row, evaluation result, service, connection test result, current user.
- `apps/web/types/vigil.ts`: severity, log level, platform config, integration row, log entry, citation, hypothesis, suggested fix, chat turn, service registration.

The incident status names now match the database. Nothing stops these copies from drifting again, though (Issue 10). The old empty `packages/shared` was deleted.

**Plan:**
1. Create `packages/shared` (`@vigil/shared`) with the API request and response shapes only. The web can't import `@vigil/core` at runtime, because it pulls in `pg`, Drizzle and server-side environment loading.
2. `apps/api` controllers and `apps/web/lib/api.ts` both import from `@vigil/shared`. Enum-like lists (`SEVERITIES`, `INCIDENT_STATUSES`, `LOG_LEVELS`, `DEPLOYMENT_PLATFORMS`) are defined once and re-exported by `@vigil/core`.
3. Optional: define the shapes as Zod schemas (Zod is already a dependency), so the API validates request bodies with the same definitions the frontend uses.

---

## 6. Testing Strategy

Use **Vitest** for all TypeScript packages. It's fast, supports TypeScript natively and works in a pnpm monorepo.

| Layer | What to test | Examples |
| :--- | :--- | :--- |
| **Unit** (no database, no network) | Pure functions | - `parseGitHubRepo` with full URLs, `.git` suffixes, shorthand and invalid input<br/>- `parseGcpTarget` and `parseServiceAccountKey`<br/>- `encryptSecret`/`decryptSecret` round trip, and failure with the wrong key<br/>- the GCP adapter's filter building (including value escaping), severity-to-level mapping and message building, tested through `queryGcpLogs` with a mocked `fetch`<br/>- Spec 14's detector rules |
| **Database integration** (real Postgres from Docker) | RLS and queries | - **Tenant isolation test** (most important): create two orgs, insert data in both, and assert that every query and API route, called as org B, returns zero rows from org A. It covers every tenant table, including `conversations` once [Spec 07](./07-security-and-threat-model.md) adds RLS, and fails if RLS is disabled on any of them.<br/>- `GET /api/ops/integrations` never returns `encryptedSecret`.<br/>- GitHub token selection rules (Spec 07).<br/>- Spec 14's one-open-incident-per-service race. |
| **API integration** (Supertest against the Express app) | Routes and roles | - Unauthenticated requests get `401`.<br/>- A `viewer` gets `403` on `POST /api/incidents`, `POST /api/ops/services` and `POST /api/ops/integrations`.<br/>- Webhook signature checks (Spec 05) and ingest token checks (Spec 14). |
| **Graph tests** (fake LLM) | Control flow | - The `agent` ⇄ `runTools` loop stops after `MAX_TOOL_ROUNDS` (4).<br/>- Tools are bound to the server's `orgId`, so a tool call can't reach another org.<br/>- `runTools` turns a tool error into an error message for the model instead of failing the graph.<br/>- The `formHypotheses` output matches its schema.<br/>- (After [Spec 02](./02-hitl-approvals-and-action-execution.md)) The run pauses for approval, and resuming with "approved" executes exactly once. |
| **Frontend** (optional, later) | Key flows | Playwright: log in, run an evaluation, open the Evidence Drawer's Logs tab. |

**External calls in tests:** mock Octokit, Cloud Logging (at the adapter boundary, or `fetch`) and OpenRouter. No test should need network access.

---

## 7. Continuous Integration (GitHub Actions)

One workflow, on every pull request and every push to `main`:

| Job | Steps | Notes |
| :--- | :--- | :--- |
| `typecheck` | Install with pnpm (cached), then run `tsc --noEmit` for every package | Fast. Catches most mistakes. |
| `lint` | ESLint across the monorepo | Only `apps/web` has an ESLint config today. Add one for the other packages, or lint `apps/web` only at first. |
| `test` | Start Postgres (pgvector) and Redis as service containers, run migrations, run Vitest | Includes the tenant isolation test. |
| `eval-retrieval` | Retrieval suite from Spec 06 | Deterministic, no LLM cost. |
| `eval-full` | Full evaluation suite | Only when graph, prompt, model or retrieval files change. Needs the `OPENROUTER_API_KEY` secret. |

**Branch protection:** require `typecheck`, `test` and `eval-retrieval` to pass before merging to `main`.

---

## 8. Containerized Deployment (later)

- One Dockerfile per app (`api`, `worker`, `web`), using multi-stage builds so production images contain only built output and production dependencies.
- Migrations run as a separate one-off step on deploy, never automatically at startup.
- Health endpoints: `/health` exists on the API. Add a similar check to the worker that confirms Redis and the database are reachable.

---

## 9. Non-goals
- Full end-to-end browser test coverage (only a few key flows).
- Multi-region or Kubernetes deployment manifests.

## 10. Acceptance Criteria
- [ ] A new developer can go from `git clone` to a working demo in about 10 minutes, using only the README instructions: log in, run an incident evaluation against seeded data, and see hypotheses with citations.
- [ ] `pnpm dev` starts web, api and worker.
- [ ] `.env.example` lists exactly the variables the code reads, with a comment for each.
- [ ] `pnpm db:seed` creates the demo org and can be run twice safely.
- [ ] The tenant isolation test exists, runs in CI, and fails if RLS is disabled on any tenant table.
- [ ] CI runs typecheck, lint and tests on every pull request, and merging is blocked on failure.
- [ ] The web's API types come from `@vigil/shared` instead of being re-declared in `apps/web/lib/api.ts` and `apps/web/types/vigil.ts`.
