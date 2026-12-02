# Spec 05: GitHub Webhooks & Proactive Ingestion

**Status:** Planned
**Fixes:** Issue 1 (replaces the deleted `features/` doc), Issue 6 (GitHub call volume) and part of Issue 5 (hidden GitHub errors) from [Spec 00](./00-repo-review-and-known-issues.md).
**Depends on:** [Spec 10](./10-local-dev-testing-and-ci.md), because the worker must run under `pnpm dev` (Issue 11).

---

## 1. Problem

Today Vigil only learns about code changes **reactively**. Every time the agent or the Evidence Drawer needs recent deploys, `fetchGitHubDeploysForOrg` (`packages/core/src/services/github.ts`) calls the GitHub API live. This has three problems:

1. **Slow and expensive:** up to 33 GitHub requests per lookup, repeated every time the drawer opens and every time the agent calls the tool.
2. **No history:** commits are never saved. Nothing writes to `ops_deploys`, so past deploys can't be compared over time.
3. **Stale runbooks:** when a team updates `docs/runbooks/*.md` in their repo, Vigil doesn't know. Runbooks only arrive as PDFs that someone uploads by hand.

Most outages are caused by recent changes, so Vigil should record each change **when it happens**, not search for it during an incident.

---

## 2. Solution Overview

Two ingestion paths that work together:

| Path | Trigger | What it does | When it is used |
| :--- | :--- | :--- | :--- |
| **A. Proactive (webhooks)** | GitHub sends `push` and `deployment_status` events to Vigil | Saves commit metadata and diffs to `ops_deploys`. Queues changed docs for ingestion. | Normal operation. Covers most reads. |
| **B. Reactive (live fetch with cache)** | The agent tool or the Evidence Drawer needs deploys, and nothing recent is stored | Calls Octokit (the existing `fetchGitHubCommitsForRepo`) and caches the result in Redis | Fallback when webhooks aren't set up yet, and for the newest few minutes |

```mermaid
flowchart TD
    subgraph A["Path A: Proactive"]
        GH["GitHub push / deployment_status event"] --> WH["POST /api/webhooks/github/:orgWebhookId"]
        WH --> Verify{"Valid HMAC signature?"}
        Verify -- "No" --> Reject["401, log and drop"]
        Verify -- "Yes" --> Q1["Record delivery ID, queue githubEvent job (BullMQ)"]
        Q1 --> Match["Worker: find ops_services rows by repo + branch"]
        Match --> Save["Upsert commits into ops_deploys (unique by org + service + sha)"]
        Match -- "docs/ or runbooks/ or CHANGELOG changed" --> Q2["Queue document ingestion job"]
        Q2 --> W["@vigil/worker: fetch file, hash, chunk, embed"]
    end

    subgraph B["Path B: Reactive fallback"]
        Tool["get_recent_deploys / GET /api/ops/deploys"] --> DB["Read ops_deploys"]
        DB -- "Fresh rows found" --> Return["Return stored deploys"]
        DB -- "Nothing recent" --> Cache{"Redis cache hit?"}
        Cache -- "Yes" --> Return
        Cache -- "No" --> Live["Octokit live fetch"] --> Store["Write to cache"] --> Return
    end
```

---

## 3. Webhook Endpoint Design

### 3.1 Endpoint
- **Route:** `POST /api/webhooks/github/:orgWebhookId`, in a new `webhooks.controller.ts` and `routes/webhooks.ts`.
- **Auth:** No session. The request is authenticated only by its signature.
- **Raw body:** The signature is computed over the exact bytes GitHub sent, so the route must read the raw request body **before** `express.json()` parses it. Mount it in `apps/api/src/index.ts` next to the Better Auth handler, which is already mounted before `express.json()`, with a raw body parser for this route only.

### 3.2 Signature verification
1. GitHub signs every delivery with HMAC SHA-256, using the webhook secret, and sends the result in the `X-Hub-Signature-256` header.
2. Vigil recomputes the HMAC over the raw body and compares the two values with a **constant-time comparison**, to avoid timing attacks.
3. A missing or mismatched signature returns `401`, and the delivery is dropped without any database write.
4. **Per-org secrets:** each org gets its own webhook secret, so a leaked secret affects only one tenant.
   - It's encrypted with `encryptSecret`, the same AES-256-GCM helper used for GCP keys (`packages/core/src/security/crypto.ts`).
   - It's shown once in the Add Service modal.
   - `:orgWebhookId` in the URL finds the right secret before the signature is checked.

### 3.3 Events handled

| GitHub event | Action |
| :--- | :--- |
| `ping` | Return `200`, so the GitHub UI shows the webhook as healthy. |
| `push` | For each commit on the tracked `githubBranch`, upsert an `ops_deploys` row with `sha`, `author`, `message`, `url`, `deployedAt` and `configDiff` (changed files and diff stats). Per-file patches come from one `getCommit` call per commit, for the 10 most recent commits only. |
| `deployment_status` | Update the matching row's `ops_deploys.status` (`success`, `failed` or `rolled_back`). This gives the agent real deploy outcomes, not just commits. |
| Anything else | Return `202` and ignore it. |

### 3.4 Duplicate and retry safety
- GitHub may deliver the same event more than once. Store the `X-GitHub-Delivery` ID in a small `webhook_deliveries` table, and skip IDs that were already processed.
- Add a unique index on `ops_deploys (org_id, service, sha)`, so re-processing a commit updates the row instead of inserting a duplicate.

### 3.5 Respond fast, work later
GitHub expects a reply within about 10 seconds. The controller only verifies the signature, records the delivery ID and queues a BullMQ job. Add `githubEventQueue` next to the existing `injestionQueue` in `apps/worker/src/queue.ts`. The worker then makes the Octokit calls and the database writes.

### 3.6 Data changes (one migration)

| Change | Why |
| :--- | :--- |
| `ops_deploys.message` and `ops_deploys.url` (text, nullable) | `ops_deploys` has no column for the commit message or link today. The live path keeps the message inside `configDiff`. |
| Unique index on `ops_deploys (org_id, service, sha)` | Duplicate protection (section 3.4). `ops_deploys.service` holds the service **name**, so renaming a service leaves old rows under the old name. A `service_id` column is a possible later change. |
| `webhook_deliveries` table: `org_id`, `delivery_id` (unique), `event`, `status` (`processed`, `unmatched`, `failed`), `received_at`; forced RLS | Duplicate protection, plus the delivery status shown in the setup UI. |
| Per-org webhook ID and encrypted secret | Signature verification. They can live on `orgs` or in a small `org_webhooks` table. |

---

## 4. Automatic Runbook Ingestion

When a `push` changes files that match any of these paths, the worker queues them for ingestion:
- `docs/**/*.md`
- `runbooks/**/*.md`
- `CHANGELOG.md`
- `README.md` (root only)

**Steps:**
1. Fetch the file with `fetchGitHubFileContent` (it exists in `packages/core/src/services/github.ts` but isn't used yet), passing the pushed commit SHA as the ref.
2. Compute the SHA-256 hash with `computeContentHash`. If `checkIfDocumentExists` finds an identical document in the org, skip the file.
3. Upload the markdown to the same object storage as PDFs (`uploadFileToS3`), and save a `documents` row with mime type `text/markdown`. Two schema changes are needed:
   - `documents.user_id` is required today. Repository files have no uploader, so make it nullable.
   - Add a `documents.source_url` column for the GitHub file URL.
4. Set `ChunkMetadata.sourceUrl` to the GitHub file URL. `search_runbooks` already returns that field as the citation link, so citations point straight at the source file.
5. Run the existing pipeline: `generateChunks`, `embedChunks`, `saveDocumentChunks` and `markDocumentIndexed`. Today the worker's first step only parses PDFs (`processPdf`), so add a markdown loader that produces the same input for `generateChunks`.
6. **Deleted files:** `DOCUMENT_STATUSES` is `pending`, `indexed` or `failed` today. Add `archived`. Archiving deletes the document's chunks, so `hybridSearch` stops returning them, but keeps the document row for history.

---

## 5. Reactive Fallback with Caching

Until webhooks are set up for a repo, the live path stays, with caching:

| Data | Cache key | How long to cache | Reason |
| :--- | :--- | :--- | :--- |
| Commit list for a branch | org + repo + branch | 60 seconds | New commits can land at any time, so keep this short. |
| Commit detail (files and patches) | repo + sha | 7 days | A commit's contents never change once it exists. |

Redis already runs for BullMQ, so no new infrastructure is needed. The only Redis client today is in `apps/worker/src/redis.ts`; the API reaches Redis only through `@vigil/worker/queue`. Move the client into a small shared module, so `fetchGitHubDeploysForOrg` in `@vigil/core` can use the cache.

Caching also helps with Issue 5. When a live fetch fails, serve the cached data if there is any, and say so in the agent timeline.

---

## 6. Setup Experience

In the Add Service modal (`components/ops/ServicePlatformModal.tsx`), after the user saves a service with a `repoUrl`:
1. Show the webhook URL, and the per-org secret (shown once, with a copy button).
2. List the events to enable in GitHub: `push` and `deployment_status`.
3. Show the last delivery's time and status (from `webhook_deliveries`), so users can tell the webhook is working.

With a GitHub App ([Spec 11](./11-integrations-roadmap.md)), webhooks are configured automatically and this manual step goes away.

---

## 7. Non-goals
- Processing pull request review comments or CI check-run logs.
- Backfilling full repository history. Only new events are processed, plus the 10 most recent commits on first setup.
- Supporting GitLab or Bitbucket (possible in a future spec).

## 8. Failure Cases

| Failure | Expected behavior |
| :--- | :--- |
| Invalid or missing signature | `401`, nothing written, and the attempt is logged. |
| The repo in the event matches no registered service | `202`. The delivery is recorded as `unmatched`, so it can be debugged. |
| An Octokit call in the worker fails (token revoked, rate limit) | The job retries with backoff. After the last attempt, the commit is saved with the basic data from the event payload (no patches), and the error is recorded. |
| The same delivery is sent twice | The second copy is skipped, based on `X-GitHub-Delivery`. |
| A huge push (for example 500 commits) | Only the newest 10 commits get detailed diffs. The rest are saved with basic metadata. |
| A markdown file is too large or isn't valid UTF-8 | The document is marked `failed` with the reason, and the rest of the push is processed. |

## 9. Acceptance Criteria
- [ ] A signed `push` event creates `ops_deploys` rows under the correct `org_id`, with SHA, author, message, link, timestamp and changed-file stats.
- [ ] An unsigned or wrongly signed request returns `401` and writes nothing (covered by an automated test).
- [ ] Sending the same delivery twice creates no duplicate rows (covered by a test).
- [ ] Changing `docs/runbooks/x.md` in a push makes that runbook searchable through `search_runbooks` within 2 minutes, with a citation linking to the GitHub file.
- [ ] Deleting a runbook file in a push archives the document, and `search_runbooks` stops returning it.
- [ ] With webhooks active, `GET /api/ops/deploys` makes **zero** GitHub API calls for data that's already stored.
- [ ] Without webhooks, repeated `GET /api/ops/deploys` calls within 60 seconds make at most one commit-list call per repo.
