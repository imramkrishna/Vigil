# Spec 09: Feedback, Audit Trail, Usage & Observability

**Status:** Planned
**Fixes:** Issue 12 (no limit on LLM spending) from [Spec 00](./00-repo-review-and-known-issues.md), together with [Spec 14](./14-log-monitoring-and-auto-incidents.md)'s cap on automatic investigations.

---

## 1. Problem

Migration 0005 dropped `feedback`, `audit_events`, `model_usage` and `tenant_budgets`. Today Vigil has:
- **No feedback:** operators can't report a bad evaluation, so we can't learn from them.
- **No audit trail:** there's no record of who changed an incident, a service or a GCP connection.
- **No usage record or budget:** `createTierModels` (`packages/core/src/llm/getModel.ts`) receives `orgId`, `graph`, `threadId` and `node` for every model call, but records nothing and checks nothing.
- **No tracing:** when an evaluation is wrong, we can't see which tool returned what, which prompt ran, or how long each step took.

This spec covers four connected pieces:
1. **Feedback:** let users rate evaluations, and turn bad ones into test cases.
2. **Audit trail:** record every important action, for accountability.
3. **Usage ledger and budget:** record what every model call costs, and stop at a monthly limit.
4. **Tracing and metrics:** see inside each run, and across runs.

---

## 2. Feedback Loop

```mermaid
flowchart LR
    U["User clicks Helpful / Flag<br/>on an evaluation or hypothesis"] --> API["POST /api/feedback"]
    API --> T["feedback table (message, thread, rating, reason)"]
    T --> R["Weekly review queue<br/>(flagged items)"]
    R -- "Confirmed bug" --> E["New case in evals/*.jsonl (Spec 06)"]
    R -- "Missing doc" --> D["Ask the team to upload a runbook"]
```

### 2.1 Capture
- Every assistant answer gets **Helpful** and **Flag** buttons in the chat, in `components/chat/CitationCards.tsx` and `components/chat/IncidentHypothesisPanel.tsx`. The same goes for the automatic investigations from Spec 14.
- **Flag** opens a short reason picker: wrong cause, wrong citation, missing information, unhelpful fix, other. There's also an optional comment.
- **Linking a rating to a run:** every evaluation already runs on its own LangGraph thread (`inc-<uuid>`). Store that `threadId` in the assistant message's metadata (`ChatMessageMetadata`). A rating then points to the message, and through it to the exact run and trace.

### 2.2 Data and API

The new `feedback` table has: `id`, `org_id`, `user_id`, `message_id` (the assistant message), `thread_id`, `rating` (`helpful` or `flagged`), `reason`, `comment` and `created_at`. It has forced RLS and one row per user per message. A second rating updates the first.

| Endpoint | Role | Purpose |
| :--- | :--- | :--- |
| `POST /api/feedback` | `viewer+` | Save a rating for a message. |
| `GET /api/feedback?rating=flagged` | `lead+` | The review queue of flagged evaluations, with the question, the answer and the citations. |

### 2.3 Turning feedback into improvements
- A lead reviews flagged items every week.
- Confirmed model or retrieval mistakes become new cases in the evaluation dataset ([Spec 06](./06-evaluation-harness.md)), so the same mistake is caught automatically next time.
- "Missing information" flags show which runbooks teams need to write.

---

## 3. Audit Trail

Recreate `audit_events` (`id`, `org_id`, `actor_id`, `event`, `detail` jsonb, `created_at`) with forced RLS. Write a row for:

| Event name | Trigger |
| :--- | :--- |
| `incident.created` | `POST /api/incidents`, or an automatic open by the log monitor (no `actor_id`; `detail` says "Vigil monitor") |
| `incident.status_changed` | `PATCH /api/incidents/:id` |
| `service.upserted` / `service.deleted` | Adding, editing or deleting a service, including turning monitoring on or off (Spec 14) |
| `integration.created` / `integration.tested` / `integration.deleted` | GCP connection changes |
| `integration.realtime_token_rotated` | Spec 14, Phase 2 |
| `document.uploaded` / `document.deleted` | Runbook changes |
| `github.connected` | GitHub account linked (through a Better Auth hook) |
| `member.role_changed` | Role changes, once an endpoint for them exists |
| `approval.decided` / `action.executed` / `action.failed` | After [Spec 02](./02-hitl-approvals-and-action-execution.md) |

Add `GET /api/audit` (`admin` only) and an **Audit log** section in Settings (`components/SettingsView.tsx`), so admins can answer "who changed this, and when?".

The audit table is **append-only**: the app never updates or deletes rows. RLS keeps each org's log private.

`audit_events` is the security record of who did what across the org. `incident_events` (Spec 14) is an incident's own timeline, shown to everyone working on it. Both are append-only, and they're kept separate on purpose.

---

## 4. Tracing

1. **What to trace:** each run of the graph is one trace. Each node, tool call and model call is a span, with timing, input size, output size, model name and token counts.
2. **Tool choice:**
   - LangSmith works with LangGraph with almost no code (environment variables only).
   - OpenTelemetry is the vendor-neutral option, if you'd rather send traces to Grafana, Honeycomb or similar.
   - Pick one. LangSmith is the faster start.
3. **Privacy:** don't send customer runbook text or log contents to a third-party tracing service without the customer's consent. Offer a setting that sends only metadata (timings, token counts, tool names).
4. **Linking:** use the run's `threadId` as the trace ID, so a flagged evaluation opens its full trace directly.

---

## 5. Usage Ledger and Budget

| Piece | Design |
| :--- | :--- |
| **Ledger** | Recreate `model_usage` (`org_id`, `graph`, `node`, `thread_id`, `model`, `input_tokens`, `output_tokens`, `cost_usd`, `latency_ms`, `created_at`) with forced RLS. A LangChain callback attached in `createTierModels` writes one row per model call, using the options it already receives. Cost comes from a pinned price table per model. |
| **Budget** | Recreate `tenant_budgets` (`org_id`, `monthly_limit_usd`) with a sensible default for new orgs. |
| **Check** | Before any evaluation starts, manual or automatic, compare this month's spend with the budget. |
| **Over budget** | A manual evaluation gets `429` with "Monthly AI budget reached". An automatic investigation is skipped with an `investigation_skipped` event, and the incident still opens. |

---

## 6. Metrics Dashboard

Add a **Usage** section in Settings (admins and leads):

| Metric | Source |
| :--- | :--- |
| Spend this month vs budget, by node and by model | `model_usage`, `tenant_budgets` |
| p50 / p95 latency per evaluation | `model_usage.latency_ms` and trace spans |
| Helpful vs flagged rate over time | `feedback` |
| Share of evaluations with `low` confidence | `conversation_messages.confidence` |
| Automatic incidents per week, and how many were resolved without changes | `incidents.source` (Spec 14) |
| Mean time to resolve incidents | `incidents.opened_at` to `resolved_at` |
| Approval stats: time to decision, approve vs reject rate | `approvals`, after Spec 02 |

---

## 7. Non-goals
- Real-time alerting on Vigil's own health (use your hosting provider's monitoring).
- User analytics or product tracking.

## 8. Failure Cases

| Failure | Expected behavior |
| :--- | :--- |
| The tracing service is unavailable | Runs continue normally. Tracing errors are logged and never block a request. |
| Feedback for a message in another org | `404`. RLS also blocks the write. |
| An audit write fails | The main action still completes, but the failure is logged loudly and the audit write is retried in the background. |
| A usage ledger write fails | The model call's result is still returned. The failure is logged. The budget check uses what was recorded. |
| The price table has no entry for a model | The call is recorded with its token counts and `cost_usd` 0, and a warning is logged, so a missing price is visible instead of silent. |

## 9. Acceptance Criteria
- [ ] Users can mark any evaluation as helpful or flagged, and the rating is stored with its message and thread.
- [ ] Leads can see a list of flagged evaluations with the full question, answer and citations.
- [ ] Every event in section 3 writes an `audit_events` row (covered by tests).
- [ ] Admins can view the audit log in Settings.
- [ ] Every model call writes a `model_usage` row with tokens, cost and latency.
- [ ] Once an org is over its monthly budget, the next manual evaluation returns `429` and the next automatic investigation is skipped.
- [ ] A graph run produces a trace showing every node, tool and model call, with timings and token counts.
- [ ] The Usage section shows spend by node and the helpful/flagged rate.
