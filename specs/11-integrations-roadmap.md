# Spec 11: Integrations Roadmap

**Status:** Planned (after the core is safe and tested)
**Builds on:** [Spec 14](./14-log-monitoring-and-auto-incidents.md) (automatic incidents and the incident timeline) and [Spec 02](./02-hitl-approvals-and-action-execution.md) (approvals, for sections 1.2 Phase 2 and 3).

This spec groups four integrations that make Vigil part of a team's real incident workflow, instead of a separate tool people have to remember to open.

---

## 1. Slack: Incident Updates and Approvals

### 1.1 Problem
Vigil has no Slack integration. Each service's `slack_channel` is stored in `ops_services` and shown by the `lookup_service` tool, but nothing ever posts to it. During an incident the team lives in Slack, not in Vigil's dashboard. That matters more once Spec 14 opens incidents automatically: nobody hears about them unless they're watching the Incidents view.

### 1.2 Design

| Phase | Capability | How |
| :--- | :--- | :--- |
| **Phase 1** | Post incident updates | Post to the service's `slackChannel` when:<br/>- an incident opens (manual or automatic)<br/>- its severity is raised<br/>- its status changes<br/>- an evaluation finishes, with the summary and a link back to the incident<br/><br/>Use a Slack app installed once per org. Its bot token (`chat:write`, plus `chat:write.public` for public channels) is stored encrypted with `encryptSecret`. A plain incoming webhook isn't enough, because it can only post to the one channel chosen when it was created. |
| **Phase 2** (after Spec 02) | Approve from Slack | Interactive messages show the proposed action, an evidence summary, and **Approve** / **Reject** buttons. A click calls back to Vigil. Vigil checks that the Slack user maps to a Vigil member with the `lead` or `admin` role before it records the decision. |
| **Phase 3** | Start an evaluation from Slack | A slash command, for example `/vigil investigate checkout-api 502s after deploy`, starts an incident evaluation. Vigil replies in a thread with the summary, the top hypothesis and a link. |

The updates are triggered by the same `incident_events` rows that Spec 14 writes. Posting runs as a worker job, so a Slack outage never slows down Vigil.

### 1.3 Safety rules
- Verify Slack's request signature on every callback, the same way as GitHub webhooks ([Spec 05](./05-github-webhooks-and-proactive-ingestion.md)).
- A Slack user with no linked Vigil account, or without the right role, can see approval messages but can't approve.
- Messages never include raw log text. They use the incident title (built from structured fields, Spec 14) and the evaluation summary.

### 1.4 Acceptance criteria
- [ ] A new incident, manual or automatic, is posted to the service's Slack channel within 30 seconds, with a link back to Vigil.
- [ ] A status change on the incident is posted in the same thread.
- [ ] (Phase 2) A `lead` can approve from Slack. A `viewer` clicking **Approve** gets an "insufficient permissions" reply, and nothing is recorded.

---

## 2. Alert Webhooks: More Sources for Automatic Incidents

### 2.1 Problem
Spec 14 opens incidents from Vigil's own log monitoring. Many teams already have alerting that knows about failures Vigil's rules can't see, such as latency, saturation and uptime checks. Today someone has to notice those alerts, open Vigil and type the symptoms. The investigation should start the moment the alert fires.

### 2.2 Design
Each alert source is one more **signal source** feeding Spec 14's `openOrAttachIncident`. Duplicate handling, incident opening, the investigation job and its hourly cap are shared, not rebuilt.

1. **Sources, in order:**
   1. **Cloud Monitoring** alerting policies, through a webhook notification channel. This is GCP-native, so it fits the current GCP-only scope.
   2. **Alertmanager.**
   3. **PagerDuty.**
2. **Inbound endpoints:** `POST /api/webhooks/{cloud-monitoring,alertmanager,pagerduty}/:orgWebhookId`. Each one verifies the source's signature, or a per-org shared secret stored as a hash. Like the other webhooks, each replies quickly and queues the work.
3. **Mapping an alert to a signal:**
   - **Service:** matched from the alert's resource or labels against `ops_services`, for example the Cloud Run `service_name`.
   - **Severity:** from the alert's priority, through a per-org mapping (for example P1 → SEV-1).
   - **Title:** built from the alert policy name and the service.
   - **Summary text:** the alert's own description goes on the incident timeline. The agent sees it wrapped as untrusted text.
4. **Duplicate protection:** the alert's own ID becomes the incident `fingerprint`, for example `cloud_monitoring:<incident_id>`, `alertmanager:<fingerprint>` or `pagerduty:<incident id>`. Spec 14's partial unique index and its "attach to the service's open incident" rule mean repeated or flapping alerts don't start several investigations.
5. **Auto-investigate:** the investigation starts through Spec 14's `investigate-incident` job, within the same hourly cap. After Spec 02, it stops at the approval step. **No action is ever executed automatically.**
6. **Resolve sync:** when the alert resolves upstream, add an `incident_events` row and suggest moving the incident to `resolved`. Don't resolve it automatically.
7. **Data:** `incidents.source` gains `cloud_monitoring`, `alertmanager` and `pagerduty`.

### 2.3 Acceptance criteria
- [ ] A firing Cloud Monitoring alert creates exactly one incident, even if it's delivered several times.
- [ ] An alert for a service that already has an open incident attaches to it instead of opening a new one.
- [ ] The investigation starts automatically and (after Spec 02) stops at the approval step.
- [ ] A resolved alert adds a timeline event to the matching incident.

---

## 3. Approval Watchdog: Escalation for Stuck Approvals

**Blocked on [Spec 02](./02-hitl-approvals-and-action-execution.md).** Approvals don't exist today.

### 3.1 Problem
An approval can wait forever. If the on-call lead is asleep or misses the notification, a SEV-1 fix sits in the queue with nobody watching. The graph is checkpointed, so the wait survives restarts, which is good, but nothing notices how long it's been.

### 3.2 Design
A repeating background job in `@vigil/worker` (a BullMQ job scheduler that runs every minute):

| Severity | Remind after | Escalate after | Escalation action |
| :--- | :--- | :--- | :--- |
| SEV-1 | 5 minutes | 15 minutes | Notify all `lead` and `admin` members in Slack (section 1), and mark the approval as escalated in the UI |
| SEV-2 | 15 minutes | 60 minutes | Notify all leads |
| SEV-3 | 1 hour | 24 hours | Daily digest |

Thresholds can be set per org. Each reminder and escalation writes an `audit_events` row (the table is recreated by [Spec 09](./09-feedback-and-observability.md)). Email notifications would need an email provider, which the codebase doesn't have yet. Slack comes first.

The watchdog **never** approves or rejects anything itself. It only notifies people.

**Stale approvals:** if an approval is still pending after a long limit (for example 7 days), mark it `expired`. Resuming an expired approval needs a fresh investigation, because the evidence is probably out of date.

### 3.3 Acceptance criteria
- [ ] A SEV-1 approval pending for 15 minutes triggers an escalation notification and an audit row.
- [ ] The watchdog never changes an approval's decision.
- [ ] Expired approvals can't be approved, and the UI explains why.

---

## 4. GitHub App: Replacing OAuth for Repository Access

### 4.1 Problem
The current OAuth approach ([Spec 01](./01-octokit-and-github-oauth.md)) has three drawbacks:
- The `repo` scope gives full read and write access to **every** private repo the user can reach (Issue 7 in [Spec 00](./00-repo-review-and-known-issues.md)).
- Access is tied to one person. If they leave the company or revoke the token, the workspace loses GitHub access.
- Webhooks must be set up by hand for every repo ([Spec 05](./05-github-webhooks-and-proactive-ingestion.md)).

### 4.2 Design
Register a **Vigil GitHub App** (this is how Vercel, Sentry and Linear do it):

| Aspect | OAuth today | GitHub App |
| :--- | :--- | :--- |
| Which repos | All repos the user can access | Only the repos the customer picks during install |
| Permissions | `repo` (full read/write) | Fine-grained: Contents read-only, Metadata read-only, Issues read/write, Deployments read-only |
| Who owns access | One user | The organization's installation |
| Token lifetime | Long-lived, stored in the database | Short-lived (about 1 hour), created on demand from the app's private key |
| Webhooks | Set up by hand per repo | Sent automatically for all installed repos |

**Flow:**
1. An admin clicks **Install GitHub App** in Settings, picks repositories on GitHub, and is redirected back with an installation ID.
2. Vigil stores the installation ID on the `orgs` row (a new column). It lists the installed repos, so services can be linked from a dropdown instead of by pasting URLs.
3. `createOctokit` in `packages/core/src/services/github.ts` gains a new mode that creates a short-lived installation token for the org when needed.
4. **Write actions (Spec 02):** to keep "the approver did this" accountability, pick one of these and document it in [Spec 07](./07-security-and-threat-model.md):
   - keep using the approver's OAuth token for writes, or
   - write as the app and include the approver's name in the issue body.
5. OAuth stays supported during the move. If an org has an installation, it's used for reads; otherwise the existing token rules apply.

### 4.3 Acceptance criteria
- [ ] An admin can install the app on selected repos, and Vigil can read commits only from those repos.
- [ ] No long-lived GitHub token is stored for orgs that use the app.
- [ ] `push` webhooks arrive automatically for installed repos, with no manual setup.
- [ ] Removing the app on GitHub marks the integration as disconnected in Vigil within one webhook delivery.

---

## 5. Non-goals
- Jira, Linear or ServiceNow ticketing. They're good candidates for a future spec once the GitHub Issues path in Spec 02 works.
- Microsoft Teams. It's similar to Slack; a later spec if needed.
- Any fully automatic remediation with no human approval.
