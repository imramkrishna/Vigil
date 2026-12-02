# Spec 04: Incident State Sync Across Views

**Status:** Planned
**Depends on:** [Spec 14](./14-log-monitoring-and-auto-incidents.md) for the incident timeline (`incident_events`) and automatic incidents. [Spec 02](./02-hitl-approvals-and-action-execution.md) for the approvals part (section 2.5).

> **History.** The first version kept `IncidentRoomView.tsx`, `ApprovalsInboxView.tsx` and the chat in sync around approval decisions, using an `awaiting_approval` status. Those views, that status and the approval flow no longer exist. This version covers the views the app has today, and adds approvals back when Spec 02 lands.

---

## 1. Problem

An incident's state shows up in three places:

| View | Component | What it shows |
| :--- | :--- | :--- |
| **Chat** | `components/chat/VigilCopilotChat.tsx`, with `IncidentHypothesisPanel.tsx`, `AgentTimelineTrace.tsx`, `CitationCards.tsx` and the Evidence Drawer | The evaluation that opened or updated the incident: summary, hypotheses, suggested fixes and citations. |
| **Incidents** (Incidents tab) | `components/IncidentsView.tsx`, with `IncidentStatusButton.tsx` | Every incident with severity, status and service. **Resolve** / **Reopen** calls `PATCH /api/incidents/:id`. **Open chat** jumps to the incident's chat. |
| **History** | `components/ChatHistoryView.tsx` and the sidebar | The current user's chats, some linked to incidents. |

What's wrong today:
- The Incidents view loads its list when it opens, and again only after the current user runs an evaluation or clicks Retry. A status change made by a teammate, or in another tab, doesn't appear until a reload.
- Incidents opened automatically by the log monitor ([Spec 14](./14-log-monitoring-and-auto-incidents.md)) wouldn't appear until a reload either.
- There's no incident timeline. What happened and when is only implied by chat messages: opened, evaluated, resolved, reopened, and by whom.
- Two people can change the same incident's status at the same time, and neither sees the other's change.

---

## 2. Design

### 2.1 One source of truth
Every view reads incident state from the API and never keeps its own copy for long. After any change, the view that made it re-reads the affected incident from the server. Other views pick it up on their next refresh (section 2.2).

### 2.2 Refreshing
- **Short term:**
  - The Incidents view re-reads `GET /api/incidents` every 15 seconds while it's visible, and whenever the window regains focus.
  - The chat re-reads its linked incident on focus.
- **Long term:** an org-level event stream ([Spec 08](./08-streaming-investigations.md)) pushes incident changes, so every open view updates within a second.

### 2.3 Incident timeline
The incident detail panel in `IncidentsView.tsx` shows `GET /api/incidents/:id/events`, from Spec 14's `incident_events` table:
- who opened the incident (a person, or "Vigil monitor")
- monitor signals and quiet periods
- evaluations started and finished
- every status change, with who made it

### 2.4 Conflicting status changes
`PATCH /api/incidents/:id` accepts an optional `expectedStatus`. If the incident's status has changed since the view last read it, the API returns `409` with the current state and who changed it. The view then refreshes instead of overwriting the other person's change. Requests without `expectedStatus` behave as they do today.

### 2.5 Approvals (after Spec 02)
- The Incidents view shows an "Awaiting approval" badge for incidents with a pending approval.
- A new **Approvals** view lists pending and decided approvals, from `GET /api/approvals`. Leads and admins can approve or reject there or in the chat.
- After a decision, the chat turn, the Approvals view and the incident timeline all show the result, for example the GitHub issue link.

### 2.6 Status names
These already match everywhere: `investigating`, `monitoring` and `resolved`, in the schema, in `apps/web/lib/api.ts` and in `components/ui/incidentStatus.ts`. Keep them in one shared definition once [Spec 10, section 5](./10-local-dev-testing-and-ci.md) adds shared types.

---

## 3. API, Data and UI Changes

| Area | Change |
| :--- | :--- |
| `PATCH /api/incidents/:id` | Optional `expectedStatus`, with `409` on a mismatch. Writes a `status_changed` event (Spec 14). |
| `GET /api/incidents/:id/events` | New in Spec 14; shown here. |
| `IncidentsView.tsx` | 15-second refresh while visible, refresh on focus, timeline in the detail panel, and the "Opened by Vigil" badge (Spec 14). |
| `VigilCopilotChat.tsx` | Re-reads the linked incident on focus. Shows the current status next to the evaluation. |
| New Approvals view (after Spec 02) | Added to `components/dashboard/views.ts` and the sidebar. |

## 4. Non-goals
- Real-time collaboration, such as several cursors or presence indicators.
- Offline mode.

## 5. Failure Cases

| Failure | Expected behavior |
| :--- | :--- |
| Two people change the same incident's status at once | The first change wins. The second gets `409` with the current state and who changed it, and the view refreshes. The timeline shows both attempts' outcome. |
| Status changed in another tab | The current view shows the new state on its next refresh or focus. |
| An automatic incident opens while the Incidents view is open | It appears within 15 seconds without a reload. |
| API unreachable | Show an error banner. **Never** show demo data in place of real incidents once the user is logged in. |
| Approval decided elsewhere (after Spec 02) | Deciding again returns `409`. The view refreshes and disables the buttons. |

## 6. Acceptance Criteria
- [x] Incident status names are the same in every view and match the database.
- [ ] A status change in one browser shows up in another browser's Incidents view within 15 seconds, without a reload.
- [ ] An incident opened by the log monitor appears in the Incidents view within 15 seconds.
- [ ] The incident detail panel shows the timeline, including who changed the status and when.
- [ ] A stale **Resolve** click (the status changed in the meantime) gets `409`, and the view refreshes instead of overwriting.
- [ ] (After Spec 02) Approving in the chat updates the Approvals view and the Incidents view within 15 seconds, and the GitHub issue link appears in all three places.
- [ ] Logged-in users never see demo data in place of real data.
