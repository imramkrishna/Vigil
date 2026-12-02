# Spec 02: Human-in-the-Loop Approvals & Real Action Execution

**Status:** Planned (rebuild). The first version was removed in v1:
- Migration 0005 dropped the `approvals` and `action_log` tables.
- The graph no longer has `awaitApproval` or `executeAction`.
- Spec 00 Issue 9 (approving returned 404) went away with it, and the design below prevents it from coming back.

**Depends on:** [Spec 07](./07-security-and-threat-model.md) (token rules, action checks), [Spec 09](./09-feedback-and-observability.md) (audit trail).
**Enables:** [Spec 04](./04-incident-room-and-approvals-sync.md) (approval views), [Spec 11](./11-integrations-roadmap.md) (Slack approvals, approval watchdog).

---

## 1. Problem

Today an evaluation ends with text. `formHypotheses` returns ranked hypotheses and up to four `suggestedFixes`, each with a title, a description, an optional command or patch, and a priority from P0 to P2. Nothing happens outside Vigil: an engineer copies the fix into a ticket or a Slack message by hand.

For actions that are safe and easy to undo, Vigil should do the work itself, but only after an authorized person approves exactly what will happen:
- opening a GitHub issue
- posting a status update
- scheduling a follow-up

The first version of this feature failed in a specific way. The approval row was created inside the same node that called `interrupt()`, so the state returned to the API never contained the approval ID, and the inline **Approve** button called `POST /api/approvals/<incident id>/decide`, which returned 404. Section 2.1 avoids this by design.

---

## 2. Design

### 2.1 Graph changes

The graph today is `agent ⇄ runTools → formHypotheses → END`. The rebuilt graph adds four nodes after `formHypotheses`:

```mermaid
flowchart LR
    A["agent"] <--> T["runTools"]
    A --> H["formHypotheses<br/>(may propose one action)"]
    H --> V{"validateAction<br/>(code only)"}
    V -- "no action, or rejected by checks" --> E(["END"])
    V -- "valid action" --> R["requestApproval<br/>inserts approvals row, returns approvalId"]
    R --> W["awaitApproval<br/>interrupt({ approvalId })"]
    W -- "rejected" --> E
    W -- "approved" --> X["executeAction<br/>idempotent via action_log"]
    X --> E
```

| Node | New? | What it does |
| :--- | :--- | :--- |
| `formHypotheses` | Changed | Same output as today, plus an optional `proposedAction` chosen from its suggested fixes. It includes a `kind`, a target service, a title, a body, and the evidence IDs (citation `sourceId`s) it relies on. |
| `validateAction` | New, no model | Drops the action unless all of these hold:<br/>- its `kind` is allowed<br/>- its target is a registered service in this org<br/>- that service has what the kind needs: a `repoUrl` for `create_ticket`, a `slackChannel` for `post_status`<br/>- every evidence ID appears in this run's citations, deploys or logs<br/><br/>Either way, it writes a timeline line. |
| `requestApproval` | New | Inserts the `approvals` row as `pending` and returns its ID into state. This node **finishes before the pause**, so the approval ID is in the checkpointed state that `graph.invoke` returns to the API. That's the fix for the old 404. |
| `awaitApproval` | New | Calls `interrupt({ approvalId })`. It resumes with `{ decision, decidedBy }`. |
| `executeAction` | New | Runs the action once (section 2.4) and records the result. |

New state fields in `packages/graphs/src/state.ts`: `proposedAction`, `approvalId`, `decision` and `executionResult`.

Automatic investigations from [Spec 14](./14-log-monitoring-and-auto-incidents.md) go through the same graph. They stop at `awaitApproval` like any other run; nothing is ever approved automatically.

### 2.2 Data (new migration, forced RLS on both tables)

| Table | Columns | Notes |
| :--- | :--- | :--- |
| `approvals` | `id`, `org_id`, `incident_id`, `thread_id`, `action` (jsonb snapshot of exactly what will run), `status` (`pending`, `approved`, `rejected`, `executed`, `failed`, `expired`), `requested_at`, `decided_by`, `decided_at`, `error` | One row per proposed action. `thread_id` is what the decide endpoint resumes. |
| `action_log` | `idempotency_key` (primary key), `org_id`, `approval_id`, `result` (jsonb), `created_at` | The idempotency key is the approval ID, so each approval executes at most once. |

**No new incident status.** "Awaiting approval" is shown when an incident has a `pending` approval row. `INCIDENT_STATUSES` stays `investigating`, `monitoring` and `resolved`, so the web types and the database can't drift apart again. After a successful action, the incident moves to `monitoring` if it isn't there already.

### 2.3 API

| Endpoint | Role | Behavior |
| :--- | :--- | :--- |
| `POST /api/incidents` | `responder+` | Request unchanged. The response adds `approval: { id, action }` when the run paused for approval, read straight from the returned state. |
| `GET /api/approvals?status=pending` | `viewer+` | The org's approvals, newest first, with the incident title and severity. |
| `POST /api/approvals/:id/decide` | `lead`, `admin` | Body: `{ decision: "approved" \| "rejected" }`.<br/>1. Records the decision with a conditional update that only succeeds while the row is `pending`. Otherwise it returns `409`.<br/>2. Resumes the approval's `thread_id` with a LangGraph `Command({ resume })`.<br/>3. Returns the execution result. |
| `POST /api/approvals/:id/retry` | `lead`, `admin` | Only for `failed` approvals. Runs the same execution function directly, still guarded by `action_log`. |

### 2.4 Action kinds

| Kind | What executes | Needs |
| :--- | :--- | :--- |
| `create_ticket` | A GitHub issue on the service's repository, through a new `createGitHubIssueForRepo` in `packages/core/src/services/github.ts` (`octokit.rest.issues.create`). The issue contains the incident title, a severity label, the evidence summary and a link back to the incident. | The service's `repoUrl`, and the **approver's own** GitHub token ([Spec 07, section 4](./07-security-and-threat-model.md)). |
| `post_status` | A message to the service's `slackChannel`. | The Slack integration ([Spec 11, section 1](./11-integrations-roadmap.md)). Until it exists, `validateAction` doesn't allow this kind. |
| `schedule_followup` | A follow-up (owner, due date, note) recorded on the incident's timeline (`incident_events`, [Spec 14](./14-log-monitoring-and-auto-incidents.md)). | Nothing outside Vigil. |

How `executeAction` runs an action:
1. If `action_log` already has a row for this approval ID, return the stored result without running anything again.
2. Run the action. On success, save the result to `action_log`, set the approval to `executed` and add an `incident_events` row.
3. On failure, save nothing to `action_log` (so a retry can run), set the approval to `failed` with a safe error message, and end the run.

### 2.5 UI

- **`components/chat/IncidentHypothesisPanel.tsx`** (inside `VigilCopilotChat.tsx`) shows the proposed action exactly as it will run. Leads and admins see **Approve** and **Reject**. Other roles see "Waiting for a lead to approve".
- **`components/IncidentsView.tsx`** shows an "Awaiting approval" badge on incidents with a pending approval.
- An **Approvals** view lists pending and decided approvals; see [Spec 04](./04-incident-room-and-approvals-sync.md).
- The result (for example the GitHub issue link) appears in the chat turn, in the Approvals view and on the incident timeline.

---

## 3. Security Notes ([Spec 07](./07-security-and-threat-model.md))
- **Use the approver's token for writes.** `createGitHubIssueForRepo` runs with the approving user's own GitHub token, never another member's. If the approver hasn't connected GitHub, the action fails with "Connect GitHub to execute this action" and can be retried after connecting.
- **Check the action in code before anyone sees it.** `validateAction` runs before the approval is created, so an action that targets an unknown service, or cites evidence this run didn't collect, never reaches a person.
- **Show exactly what will run.** The `approvals.action` snapshot is what gets executed. It can't change between approval and execution.
- **Audit everything.** Approval decisions, executions and failures each write an `audit_events` row ([Spec 09](./09-feedback-and-observability.md) recreates that table).
- **Optional four-eyes rule** for SEV-1: the approver can't be the person who opened the incident.

## 4. Non-goals
- Automatic rollbacks or infrastructure changes, for example changing Cloud Run traffic. The only external writes are tickets, status messages and follow-ups.
- Approving several actions at once.
- Editing a proposed action before approving. Possible later; for now it's approve or reject only.
- Approving anything automatically, including actions proposed by automatic investigations.

## 5. Failure Cases

| Failure | Expected behavior |
| :--- | :--- |
| The approval ID doesn't exist or belongs to another org | `404`. The graph isn't resumed. |
| The approval was already decided | `409 Conflict`. The graph isn't resumed a second time. The response says who decided and when. |
| The proposed action targets a service with no `repoUrl` (for `create_ticket`) | `validateAction` drops it and adds a timeline line. No approval is created. |
| GitHub fails during issue creation | Nothing is saved to `action_log`, the approval becomes `failed` with the reason, and the error is recorded in `audit_events`. A lead can retry. |
| The same approval is submitted twice at the same moment | The conditional update lets only one decision through. The `action_log` primary key would also block a second execution. |
| The action is rejected | The graph ends, and the incident status doesn't change. The timeline records who rejected it. |
| The approval is still pending after 7 days | It's marked `expired` (the watchdog in [Spec 11, section 3](./11-integrations-roadmap.md)). Approving it afterwards returns `409` and asks for a fresh investigation. |

## 6. Acceptance Criteria
- [ ] `POST /api/incidents` returns `approval.id` whenever the run paused for approval, read from the returned state with no extra lookup.
- [ ] Clicking **Approve** in the chat panel succeeds and shows the result.
- [ ] Approving a `create_ticket` action creates a real GitHub issue with the approver's own token, and shows the link in the chat, the Approvals view and the incident timeline.
- [ ] Approving the same approval twice creates exactly one GitHub issue (covered by a test).
- [ ] A `viewer` or `responder` gets `403` when trying to decide an approval.
- [ ] An action that targets an unregistered service, or cites evidence that isn't in the run, never reaches the approval queue (covered by a test).
- [ ] Incident statuses stay `investigating`, `monitoring` and `resolved` in the database and the web, with "Awaiting approval" shown as a badge.
