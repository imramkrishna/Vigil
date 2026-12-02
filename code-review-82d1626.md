# Code review: commit 82d1626

- **Commit:** `82d1626` "Refactor code structure for improved readability and maintainability"
- **Scope:** `git diff HEAD~1` (26 files). There was no branch diff and no uncommitted change, because `main` matched `origin/main`.
- **Review date:** 2026-12-02

## Summary

The review found 13 issues: 4 important, 3 pre-existing, and 6 nits.

| # | Severity | Location | Problem |
|---|----------|----------|---------|
| 1 | Important | `apps/web/app/dashboard/page.tsx:153` | Switching chats during an evaluation shows the wrong incident |
| 2 | Important | `apps/api/src/controllers/incidents.controller.ts:207` | A finishing evaluation undoes a user's "Mark resolved" |
| 3 | Important | `packages/core/src/incidents/queries.ts:18` | "Open chat" lets a teammate delete or rename someone else's chat |
| 4 | Important | `apps/api/src/controllers/incidents.controller.ts:109` | Retrying after a failed first evaluation ignores the new severity |
| 5 | Pre-existing | `apps/web/app/dashboard/page.tsx:131` | A slow conversation load pulls the user back to it |
| 6 | Pre-existing (plausible) | `packages/core/src/db/migrations/0006_gcp_only_cleanup.sql:1` | 0006 can still fail and roll back 0007 |
| 7 | Pre-existing | `apps/web/app/dashboard/page.tsx:134` | Conversation load errors are invisible on the chat tab |
| 8 | Nit | `packages/core/src/incidents/queries.ts:20` | The incident list gets slower as conversations grow (no index) |
| 9 | Nit | `apps/web/components/ops/ServicesView.tsx:215` | Rolling back a failed delete can show the wrong services |
| 10 | Nit | `apps/api/src/controllers/incidents.controller.ts:150` | A malformed id returns 500 instead of 400 or 404 |
| 11 | Nit | `apps/api/src/controllers/incidents.controller.ts:60` | PATCH with no JSON body returns 500 instead of 400 |
| 12 | Nit | `apps/web/components/chat/VigilCopilotChat.tsx:350` | The chat's service picker goes stale |
| 13 | Nit (plausible) | `apps/api/src/controllers/incidents.controller.ts:94` | Two concurrent first messages can open two incidents |

## How the review was done

- Six angles were planned: line-by-line, removed behavior, cross-file callers, language pitfalls, wrappers, and CLAUDE.md conventions.
  - Only the line-by-line and conventions angles finished as subagents.
  - The other four angles and the early verifiers stopped when the account hit its 5-hour usage limit.
  - Those angles, the verification of every finding and the final gap sweep were then done directly from the code.
- No `CLAUDE.md` or `CLAUDE.local.md` exists in the repo, so there are no conventions findings.
- `tsc --noEmit` passes for `apps/api`, `apps/web`, `packages/core` and `packages/graphs`.
- These were checked and found not to be problems:
  - The Drizzle correlated subquery renders fully qualified columns, so it correctly matches each incident row.
  - The 0007 migration and snapshot chain are consistent.
  - `apiFetch` sends a JSON `Content-Type` on PATCH.
  - There are no import cycles in the schema.
- Every finding was confirmed by reading the code, except #6 and #13. Those two are marked plausible: #6 depends on the database's state, and #13 has a narrow timing window.

## Findings

### 1. Switching chats during an evaluation shows the wrong incident

**Severity:** Important. The pre-existing overwrite gets worse, because `incident` is now a live prop.
**Where:** `apps/web/app/dashboard/page.tsx:153`, and `apps/web/components/chat/VigilCopilotChat.tsx:387-393`

**Problem:** Suppose an evaluation finishes after the user has switched chats. The chat that is now open shows the other chat's incident bar and hides the severity and service pickers. It also says follow-ups go to that other incident.

`handleConversationSync` writes `conversationId` and `incident` into whichever chat is open. `VigilCopilotChat`'s `evaluate` keeps running after a remount and calls `onConversationSync` without checking that its chat is still the current one.

**How it fails:**
1. Send a message in chat A. The evaluation takes 30-60 s.
2. Click the header "New evaluation", or open chat B from history.
3. When A returns, `chat.incident` becomes INC-A.
   - Chat B's bar now offers "Mark resolved" for INC-A, so a click resolves the wrong incident.
   - In a fresh chat the pickers disappear, so the first message opens a SEV-1 incident with no service.

**Fix:** Tag each sync with the chat key or `conversationId`, and update `chat` only while it still matches. Keep the `upsertChatThread` call.

### 2. A finishing evaluation undoes a user's "Mark resolved"

**Severity:** Important. The new PATCH route and the new button make this reachable.
**Where:** `apps/api/src/controllers/incidents.controller.ts:207`

**Problem:** If someone resolves an incident while its first evaluation is still running, the resolve is silently undone when the evaluation finishes.

The handler checks `incident.status === "investigating"` against the copy it read before the long `graph.invoke`. It then calls `updateIncidentStatus`, which is an unconditional UPDATE and now also sets `resolvedAt` to null.

**How it fails:**
1. A chat evaluation creates incident I with status `investigating`.
2. While the graph runs, a user clicks "Mark resolved" on I in the Incidents tab, so `status=resolved` and `resolvedAt=T`.
3. The graph finishes and the stale check passes.
4. I becomes `monitoring` with `resolvedAt=NULL`, so it shows as active again.

**Fix:** Make the move to monitoring conditional in SQL:
`UPDATE incidents SET status='monitoring' WHERE id=$1 AND org_id=$2 AND status='investigating'`.

### 3. "Open chat" lets a teammate delete or rename someone else's chat

**Severity:** Important. The new "Open chat" button exposes this.
**Where:** `packages/core/src/incidents/queries.ts:18`
Related code:
- `apps/web/components/IncidentsView.tsx:178`
- `apps/web/lib/chatHistory.ts:127`
- `packages/core/src/chats/queries.ts:249`

**Problem:** Any member of the org can open a teammate's incident chat with the new "Open chat" button. The chat is then added to their own history, where Delete or Rename acts on the teammate's conversation. Several pieces combine to allow this:
- The `conversationId` subquery has no user filter.
- `loadChatThreadMessages` adds the loaded chat to the viewer's history.
- `GET`, `DELETE` and `PATCH /api/chats/:id` check only `orgId`.

**How it fails:**
1. Alice's chat C opens INC-1.
2. Bob, in the same org, clicks "Open chat" on INC-1, and C appears in his sidebar.
3. Bob deletes C to tidy his history. `deleteConversation(orgId, C)` deletes Alice's chat and all its messages, and INC-1 loses its "Open chat" link for everyone.

Any follow-ups Bob sends also land in Alice's chat.

**Fix:** Do one of these:
- Return `conversationId` only for the caller's own conversations.
- Scope `getConversationWithMessages`, `deleteConversation` and `updateConversationTitle` by `userId`.

### 4. Retrying after a failed first evaluation ignores the new severity

**Severity:** Important. The old code created a new incident for every request.
**Where:** `apps/api/src/controllers/incidents.controller.ts:109`

**Problem:** A chat's first evaluation can fail after its incident was created, for example on an LLM or tool error. The client never learns about the incident, so it keeps showing the pickers, but a retry silently ignores the newly picked severity.

`findOrOpenIncident` reuses the linked incident and re-links a newly picked service through `setIncidentService`. It never applies `severity`, and the graph runs with `incident.severity`.

**How it fails:**
1. Pick SEV-3 and send. Incident I is created as SEV-3 and linked.
2. `graph.invoke` throws and the API returns 500.
3. The pickers are still visible, so the user switches to SEV-1 and retries.
4. The agent is told SEV-3, I stays SEV-3, and the IncidentBar shows SEV-3.

**Fix:** Do one of these:
- When reusing an incident that has never finished an evaluation (still `investigating`), update its severity from the request.
- Return the incident along with the error, so the UI switches to follow-up mode.

### 5. A slow conversation load pulls the user back to it

**Severity:** Pre-existing. The old `handleSelectThread` had the same race, and the new "Open chat" button is another way in.
**Where:** `apps/web/app/dashboard/page.tsx:131`

**Problem:** If a conversation loads slowly, it can pull the user back to it after they have moved on. `openConversation` awaits `loadChatThreadMessages` and then always calls `openChat`. That remounts the chat and switches to the chat tab, even if the user has meanwhile started a new chat, opened another thread or changed tab.

**How it fails:**
1. Click "Open chat" on INC-1 while `getChat` is slow.
2. Immediately click New chat and send a message.
3. INC-1's load resolves and `openChat` remounts the chat on INC-1.
4. The running evaluation's loader and answer disappear from view.

**Fix:** Keep the most recently requested `conversationId` in a ref, and ignore results from older requests.

### 6. Migration 0006 can still fail and roll back 0007

**Severity:** Pre-existing, and plausible only: it depends on the target database's state.
**Where:** `packages/core/src/db/migrations/0006_gcp_only_cleanup.sql:1`

**Problem:** This commit added `IF EXISTS` to 0005 for databases that never had some tables. On those same databases, `drizzle-kit migrate` can still fail at 0006 and roll back 0007 with it. 0006 still runs plain `DROP TABLE "ops_service_logs" CASCADE` and `DROP COLUMN "log_url"`, and Drizzle applies all pending migrations in one transaction. A database that never had 0000's tables may lack these as well.

**How it fails:**
1. The target database has no `ops_service_logs` table.
2. `migrate` runs 0005, which now succeeds.
3. 0006 fails with `table "ops_service_logs" does not exist`, and the transaction rolls back, including 0007.
4. `incidents.service_id` never gets created.
5. Once this code ships, `listIncidents`, `getIncidentById` and `createIncident` all return 500.

**Fix:** Add `IF EXISTS` to both statements in 0006. Before migrating, check the hosted Neon database with a dry run that is rolled back.

### 7. Conversation load errors are invisible on the chat tab

**Severity:** Pre-existing. The new "Open chat" button reaches this path too.
**Where:** `apps/web/app/dashboard/page.tsx:134`

**Problem:** When a conversation fails to load, the user sees an empty chat and no error. By then `openConversation` has already switched to the chat tab. The error goes to `setNotice`, but notices render only on the other tabs (inside the `view &&` block), so the error shows up later, out of context.

**How it fails:**
1. Click "Open chat" on an incident whose conversation fails to load, from a network error or a 5xx.
2. The chat tab shows an empty composer with no message.
3. The "Couldn't load ..." notice appears only later, when the user switches to Incidents.

**Fix:** Show load errors inside `VigilCopilotChat`, for example through an error prop, or also render the notice on the chat tab.

### 8. The incident list gets slower as conversations grow (no index)

**Severity:** Nit (performance)
**Where:** `packages/core/src/incidents/queries.ts:20`

**Problem:** Listing incidents gets slower as conversations pile up, because the new `conversationId` subquery runs once per incident with no usable index.
- It filters `conversations` on `incident_id`, which has no index. The only indexes are on `(org_id, user_id, updated_at)` and `(org_id)`.
- It has no org filter, so each incident row scans every org's conversations.
- It runs in the unbounded `listIncidents` and in every `getIncidentById`, which is called on each chat open, status change and evaluation.

**How it fails:** With 2k incidents and 50k conversations across orgs, `GET /api/incidents` runs 2k sequential scans of `conversations`. That is about 100M row visits, so the Incidents tab takes seconds to load.

**Fix:** Add an index on `conversations(incident_id, created_at)` in a migration, or replace the subquery with a single `LATERAL` or `DISTINCT ON` join.

### 9. Rolling back a failed delete can show the wrong services

**Severity:** Nit
**Where:** `apps/web/components/ops/ServicesView.tsx:215`

**Problem:** If two service deletes are in flight and one fails, the list can show deleted services or hide services that still exist. `handleDelete` copies the whole list when the user clicks (`const previous = services`) and restores that copy on failure (line 220), which throws away the other in-flight change. Responders see the delete button but always get 403, so the failure path is easy to hit.

**How it fails:**
1. A responder deletes A, then B, and both requests return 403.
2. A's rollback restores `[A, B, C]`.
3. B's rollback then restores its own copy, `[B, C]`, so A disappears although it still exists.

With an admin, if A fails and B succeeds, B reappears even though the server deleted it.

**Fix:** On failure, put back only the failed row with a functional update, or call `reload()`.

### 10. A malformed id returns 500 instead of 400 or 404

**Severity:** Nit
**Where:** `apps/api/src/controllers/incidents.controller.ts:150`, also line 67 and `apps/api/src/controllers/ops.controller.ts:82`

**Problem:** A malformed id returns a 500 containing the raw Postgres error, instead of the intended 400 or 404. Three values go straight into uuid comparisons:
- `serviceId` on `POST /api/incidents`
- `:id` on the new `PATCH /api/incidents/:id`
- `:id` on `DELETE /api/ops/services/:id`

Postgres then throws 22P02, which no handler maps to a client error.

**How it fails:**
- `POST /api/incidents {title: "x", serviceId: "checkout-api"}` returns 500 `invalid input syntax for type uuid: "checkout-api"` instead of 400.
- `PATCH /api/incidents/INC-3F2A1C` returns 500 instead of 404.
- `DELETE /api/ops/services/foo` returns 500.

**Fix:** Validate the UUID format first, and return 400 "Service not found." or 404.

### 11. PATCH with no JSON body returns 500 instead of 400

**Severity:** Nit
**Where:** `apps/api/src/controllers/incidents.controller.ts:60`

**Problem:** `PATCH /api/incidents/:id` returns a 500 TypeError instead of a 400 when the request has no JSON body. Under Express 5 (`^5.3.0`), `express.json()` leaves `req.body` undefined when nothing was parsed, so `const { status } = req.body` throws. `createChatController` already guards against this with `req.body ?? {}`.

**How it fails:** A PATCH to `/api/incidents/<id>` with no body, or with a non-JSON `Content-Type`, gets 500 `Cannot destructure property 'status' of 'req.body' as it is undefined` instead of 400 `status must be one of ...`.

**Fix:** Destructure from `(req.body ?? {})`.

### 12. The chat's service picker goes stale

**Severity:** Nit
**Where:** `apps/web/components/chat/VigilCopilotChat.tsx:350`

**Problem:** Until the chat remounts, its service picker can offer a service that has been deleted, and it doesn't show services added since. The list is fetched once on mount, and the chat stays mounted while other tabs are in use. Picking a deleted service makes every send fail with 400 "Service not found.".

**How it fails:**
1. With the chat open, go to Services and delete `payments`.
2. Return to an empty chat. `payments` is still in the picker.
3. Pick it and send. The conversation is created first, then the POST returns 400.
4. An empty "New evaluation" chat is left in history.

**Fix:** Do one of these:
- Refetch services when the chat tab becomes active.
- Refetch services after ServicesView changes them.
- Clear a stale selection when a send returns 400.

### 13. Two concurrent first messages can open two incidents

**Severity:** Nit, and plausible only: the timing window is narrow.
**Where:** `apps/api/src/controllers/incidents.controller.ts:94`

**Problem:** Two first-message requests on the same conversation can each open an incident. `findOrOpenIncident`'s lookup and `createIncident` run in separate transactions. `getOrCreateConversation` links an incident only to a conversation that doesn't have one yet. The second incident is therefore orphaned, but it is still evaluated and returned to the client.

**How it fails:**
1. Two tabs, or a client retry, POST `/api/incidents` with the same not-yet-linked `conversationId` at the same time.
2. Both requests find no incident and create I1 and I2.
3. The conversation links to I1.

The second response shows I2 in the IncidentBar, and I2 never gets "Open chat". Later follow-ups go to I1.

**Fix:** Lock the conversation row (`SELECT ... FOR UPDATE`), or link it with `UPDATE ... WHERE incident_id IS NULL` and reuse whichever incident wins.
