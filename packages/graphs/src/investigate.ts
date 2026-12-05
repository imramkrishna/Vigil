import { appendConversationMessage, updateIncidentStatus, type Incident } from "@vigil/core";
import { getVigilGraph } from "./graph";

const FALLBACK_ANSWER =
  "Evaluation completed. Review the ranked root-cause hypotheses and suggested fixes below.";

/**
 * Runs the investigation graph for an incident and saves its answer to the incident's chat.
 * A new incident then moves from investigating to monitoring; follow-ups keep their status.
 * Used by `POST /api/incidents` and by the worker's automatic investigations.
 */
export async function runInvestigation(params: {
  incident: Pick<Incident, "id" | "orgId" | "severity" | "status">;
  threadId: string;
  conversationId: string;
  query: string;
  /** The service to investigate; without one, `knownServices` lets the agent pick a real name. */
  serviceName?: string;
  knownServices: string[];
}) {
  const { incident, threadId } = params;
  const graph = await getVigilGraph();
  const state = await graph.invoke(
    {
      orgId: incident.orgId,
      threadId,
      incidentId: incident.id,
      severity: incident.severity,
      query: params.query,
      serviceName: params.serviceName,
      knownServices: params.knownServices,
    },
    { configurable: { thread_id: threadId } }
  );

  if (incident.status === "investigating") {
    await updateIncidentStatus(incident.orgId, incident.id, "monitoring");
  }

  const answer = state.answer || FALLBACK_ANSWER;
  await appendConversationMessage({
    orgId: incident.orgId,
    conversationId: params.conversationId,
    role: "assistant",
    mode: "incident",
    content: answer,
    confidence: state.confidence,
    grounded: true,
    metadata: {
      citations: state.citations,
      timeline: state.timeline,
      hypotheses: state.hypotheses,
      suggestedFixes: state.suggestedFixes,
    },
  });

  return { state, answer };
}
