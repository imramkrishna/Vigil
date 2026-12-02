# Spec 08: Streaming Investigations (Live Timeline)

**Status:** Planned
**Depends on:** [Spec 14](./14-log-monitoring-and-auto-incidents.md), which moves the graph run into a background job (`investigate-incident`) and a shared run function that this spec streams from.

---

## 1. Problem

`POST /api/incidents` waits until the whole graph finishes before sending anything back. An evaluation can involve up to 4 tool rounds (`MAX_TOOL_ROUNDS`) plus a strong-model hypothesis step. That often means **30–60 seconds of a "Working on it…" spinner**. During an outage, that wait feels broken, and users may click again or refresh, which starts duplicate evaluations.

The graph already records progress as it goes:
- `runTools` adds a "Called tools: …" line to `state.timeline` each round.
- `formHypotheses` adds a summary line.
- Each tool's results are collected into `opsContext` and `retrievedChunks`.

None of this reaches the user until the end.

---

## 2. Solution

Stream graph progress to the browser using **Server-Sent Events (SSE)**. SSE is one-way (server to browser), runs over normal HTTP, works with cookies and the existing CORS setup, and reconnects automatically. That's a better fit than WebSockets here.

Spec 14 runs evaluations in the worker, not in the API process. The API therefore can't stream straight from the graph. Instead, the worker writes progress events to a **Redis stream** per thread, and the API's SSE endpoint relays them.

```mermaid
sequenceDiagram
    participant UI as VigilCopilotChat
    participant API as @vigil/api
    participant Q as investigate-incident job (worker)
    participant G as LangGraph
    participant R as Redis stream (one per thread)

    UI->>API: POST /api/incidents
    API->>Q: queue run (job ID = threadId)
    API-->>UI: 202 { incidentId, conversationId, threadId }
    UI->>API: GET /api/threads/:threadId/stream (SSE)
    Q->>G: stream graph run (per-node updates)
    G-->>Q: agent chose tools
    Q->>R: step { node: "agent", tools: [...] }
    G-->>Q: runTools finished
    Q->>R: tool + evidence events
    G-->>Q: formHypotheses finished
    Q->>R: hypotheses event, then done
    R-->>API: new events (blocking read)
    API-->>UI: event: step / tool / evidence / hypotheses / done
```

---

## 3. Event Types

| Event | When it is sent | Payload (described, not code) |
| :--- | :--- | :--- |
| `step` | A graph node finishes (`agent`, `runTools`, `formHypotheses`) | Node name, a short human-readable message, timestamp. |
| `tool` | A tool call finishes | Tool name, a safe argument summary (no secrets), result count and duration. Log text is never included. |
| `evidence` | New citations, deploys or log lines are collected | The new items only, so the Evidence Drawer can fill in live. Log lines are length-capped and redacted, as in [Spec 03](./03-live-logs-and-platform-adapters.md). |
| `hypotheses` | `formHypotheses` finishes | Summary, ranked causes with confidence, suggested fixes and citations: the same shape that's saved to the chat. |
| `approval_required` (after [Spec 02](./02-hitl-approvals-and-action-execution.md)) | The graph pauses at `awaitApproval` | The approval ID and the proposed action. |
| `error` | Any node fails | A safe error message (no stack traces) and whether a retry is possible. |
| `done` | The run finished or paused | The final incident status. |

---

## 4. Backend Design

1. **Split "start" from "run".**
   - `POST /api/incidents` creates (or reuses) the incident and chat, saves the user's message, queues the run, and returns `incidentId`, `conversationId` and `threadId` with `202`.
   - The run uses the shared function from Spec 14, so it survives API restarts.
   - `POST /api/incidents?wait=true` keeps today's blocking behavior, for scripts and tests.
2. **Worker writes events.** The job runs the graph with per-node streaming ("updates" mode). It appends each event to the Redis stream `run:<threadId>`. The stream is capped at 1,000 events and expires a day after the run ends.
3. **Stream endpoint.** `GET /api/threads/:threadId/stream` checks the session and confirms that the thread belongs to the caller's org, by looking up its chat or incident under `withOrgContext`. It then reads the Redis stream and forwards events, waiting for new ones until `done`.
4. **Reconnect support.** Each Redis stream entry ID is used as the SSE event ID. When the browser reconnects with `Last-Event-ID`, the server replays everything after it, then continues live.
5. **Several viewers.** Every SSE connection reads the same stream, so teammates watching the same evaluation see the same events at no extra cost.
6. **Keep-alive.** Send a comment line every 15 seconds, so proxies and load balancers don't close idle connections.
7. **Tenant safety.** Opening a stream for another org's thread returns `404`, not `403`, to avoid revealing that the thread exists.
8. **Org-wide incident changes.**
   - `GET /api/incidents/stream` sends `incident_changed` events for the caller's org: opened, status changed, severity raised, new signal.
   - The API and the worker write these to a per-org Redis stream whenever they write an `incident_events` row ([Spec 14](./14-log-monitoring-and-auto-incidents.md)).
   - [Spec 04](./04-incident-room-and-approvals-sync.md) uses this stream to replace its 15-second refresh.

---

## 5. Frontend Design

1. `components/chat/VigilCopilotChat.tsx` opens an `EventSource` right after `POST /api/incidents` returns.
2. `components/chat/AgentTimelineTrace.tsx` shows steps as they arrive, with the current step animated.
3. The Evidence Drawer's badge count goes up live as `evidence` events arrive.
4. The `hypotheses` event fills `IncidentHypothesisPanel.tsx` without waiting for a reload.
5. (After Spec 02) When `approval_required` arrives, the approval card appears with the real approval ID.
6. `components/IncidentsView.tsx` subscribes to `GET /api/incidents/stream` while it's open.

---

## 6. Non-goals
- Two-way chat over WebSockets.
- Token-by-token streaming of the summary text. `formHypotheses` uses structured output, so it returns the whole evaluation at once.

## 7. Failure Cases

| Failure | Expected behavior |
| :--- | :--- |
| The browser tab is closed mid-evaluation | The run continues in the worker. Reopening the chat replays the stream, then shows the saved answer. |
| The API restarts mid-stream | The browser reconnects automatically with `Last-Event-ID`, and the API replays the missed events from Redis. The run itself isn't affected. |
| The worker restarts mid-run | The job is retried (two attempts). An `error` event says the run is restarting. The retry continues the same thread from its Postgres checkpoint. |
| A node throws an error | An `error` event is sent. The incident stays `investigating`, with a "Retry evaluation" option. |
| The Redis stream has expired (more than a day later) | The stream endpoint sends `done` straight away, and the chat shows the saved answer from the database. |

## 8. Acceptance Criteria
- [ ] The first `step` event reaches the browser within 2 seconds of starting an evaluation.
- [ ] Every tool call appears in the timeline while the run is in progress, not only at the end.
- [ ] Refreshing the page mid-run reconnects and shows the full timeline, with no duplicate steps.
- [ ] Two browsers watching the same evaluation see the same events.
- [ ] Opening another org's thread stream returns `404` (covered by a test).
- [ ] `POST /api/incidents?wait=true` still returns the full result in one response.
- [ ] (After Spec 02) `approval_required` carries a valid approval ID that `POST /api/approvals/:id/decide` accepts.
