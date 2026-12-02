# Vigil Engineering Specifications (`specs/`)

This folder holds Vigil's design specifications: what each subsystem does, why it's built that way, what's left to do, and how we know it's finished.

**Start here:** [Spec 00: Repository Review & Known Issues](./00-repo-review-and-known-issues.md). It lists the current strengths, what was removed since the first review, the open issues, and the recommended order of work.

---

## Specification Index

| Spec | Area | Status | Summary |
| :--- | :--- | :--- | :--- |
| **[00](./00-repo-review-and-known-issues.md)** | Repo review | Living document | Strengths, 15 known issues with severity and impact, what the v1 cleanup and the GCP-only decision removed, and the recommended build order. |
| **[01](./01-octokit-and-github-oauth.md)** | GitHub & Octokit | Implemented (known gaps) | Multi-tenant GitHub reads with `@octokit/rest`, and GitHub OAuth through Better Auth. Gaps: token selection, hidden errors, no caching. |
| **[02](./02-hitl-approvals-and-action-execution.md)** | Approvals & actions | Planned (rebuild) | Rebuild human approvals on the current graph; they were removed in v1. The proposed action is checked in code, the approval is written before the pause, and GitHub issues and follow-ups execute exactly once. |
| **[03](./03-live-logs-and-platform-adapters.md)** | Live logs API | Implemented for GCP (known gaps) | `GET /api/ops/logs`, **Test connection**, the Evidence Drawer's Logs tab and the agent's log tools. Gaps: line length caps, secret redaction, backing off on quota errors. |
| **[04](./04-incident-room-and-approvals-sync.md)** | Incident state sync | Planned | Keep the chat, the Incidents view and History consistent, with refresh, an incident timeline and conflict-safe status changes. Approvals come after Spec 02. |
| **[05](./05-github-webhooks-and-proactive-ingestion.md)** | GitHub webhooks | Planned | Save commits as they happen, ingest markdown runbooks from repos automatically, and cache live GitHub calls. |
| **[06](./06-evaluation-harness.md)** | Evaluation | Planned | Scored suites for retrieval, groundedness, root-cause ranking, investigation path, fix grounding and prompt injection, with a CI gate. |
| **[07](./07-security-and-threat-model.md)** | Security | Planned (some controls in place) | Threat model, prompt-injection controls, GitHub token rules, encrypted OAuth tokens, chat-table RLS and budget abuse. |
| **[08](./08-streaming-investigations.md)** | Streaming | Planned | Stream evaluation progress to the browser with SSE, relayed from the worker through Redis streams. Adds an org-wide stream of incident changes. |
| **[09](./09-feedback-and-observability.md)** | Feedback, audit & usage | Planned | Feedback, the audit trail, an LLM usage ledger with a monthly budget (bringing back tables dropped in v1), tracing and a usage dashboard. |
| **[10](./10-local-dev-testing-and-ci.md)** | Foundation | Planned (do first) | The worker in `pnpm dev`, an accurate `.env.example`, Docker Compose, seed data, shared types, Vitest, a tenant isolation test and GitHub Actions CI. |
| **[11](./11-integrations-roadmap.md)** | Integrations | Planned | Slack incident updates and approvals; Cloud Monitoring, Alertmanager and PagerDuty alerts as incident sources; an approval watchdog; a GitHub App. |
| **[12](./12-multi-cloud-integrations-and-live-logs.md)** | Cloud integrations & logs | Implemented for GCP; other clouds deferred | Per-org GCP connections with encrypted keys, a service catalog with no secrets, the GCP log adapter, and the deferred multi-cloud plan. |
| **[13](./13-gcp-keyless-impersonation.md)** | GCP keyless access | Planned (next GCP step) | Datadog-style access: Vigil's base SA → a per-org principal → impersonating the customer's SA. No stored keys, no cross-tenant access, and a click-by-click Google Cloud Console guide. |
| **[14](./14-log-monitoring-and-auto-incidents.md)** | Log monitoring & automatic incidents | Planned | Watch monitored services' logs (polling first, then Pub/Sub push), detect crashes and error bursts, open exactly one incident per outage, and investigate it in the background. |

### Recommended order
**10 → 07 → 13 → 14 → 08 → 05 → 06 / 09 → 02 / 04 → 11.** The reasoning is in [Spec 00, section 3](./00-repo-review-and-known-issues.md).

---

## Status Meanings

| Status | Meaning |
| :--- | :--- |
| **Planned** | Designed, not started. |
| **Planned (rebuild)** | Built once, removed, and planned again against the current code. |
| **Next up** | The next spec to implement. |
| **In progress** | Some acceptance criteria are checked. |
| **Implemented (known gaps)** | The core works, but some acceptance criteria are still open. "Implemented for GCP" means the same, with other platforms deferred. |
| **Done** | Every acceptance criterion is checked and covered by tests where stated. |
| **Living document** | Updated continuously; has no "done" state. |

---

## Spec Template

Every new spec should use these sections, in order:

1. **Status**, plus which issues it fixes and which specs it depends on.
2. **Problem:** what is wrong or missing today, and why it matters.
3. **Solution / Design:** how it will work, with a diagram where it helps. Describe behavior in prose and tables, without code snippets. Setup commands that customers run, like the `gcloud` steps in Specs 13 and 14, are fine.
4. **API, data and UI changes:** endpoints, tables and components affected.
5. **Security notes:** anything that touches untrusted input, credentials or permissions.
6. **Non-goals:** what this spec deliberately leaves out.
7. **Failure cases:** a table of what can go wrong and the expected behavior.
8. **Acceptance criteria:** a checklist. The spec is **Done** only when every box is checked.

When an acceptance criterion is met, tick its box and update the status column above. When an issue in Spec 00 is resolved, mark it **Resolved** there too. When code a spec relies on is removed, update the spec in the same change, and record the removal in Spec 00, section 1.1.

---

## Related Documentation
- **[Root `README.md`](../README.md):** system architecture, the LangGraph workflow, the database schema, API endpoints and environment variables. Parts of it still describe features removed in v1: approvals, ask mode, `routeTask`, web tools, the budget ledger and the postmortem editor. Where it disagrees with these specs, the specs and [Spec 00, section 1.1](./00-repo-review-and-known-issues.md) match the current code.
- **[`apps/web/README.md`](../apps/web/README.md):** frontend components and workspace views.
