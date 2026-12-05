import { randomUUID } from "node:crypto";
import { addIncidentEvent, getIncidentById, listOpsServices } from "@vigil/core";
import { runInvestigation } from "@vigil/graphs";
import type { InvestigateJobData } from "../queues/types";

/** Investigates an automatic incident and saves the answer in its chat (Spec 14, section 2.7). */
export async function investigateIncident({ orgId, incidentId, prompt }: InvestigateJobData) {
  const incident = await getIncidentById(orgId, incidentId);
  if (!incident?.conversationId) return; // deleted since it was queued

  await addIncidentEvent(incident, "investigation_started");

  // Without a service, the agent gets every service's name so it can pick a real one.
  const serviceName = incident.serviceName ?? undefined;
  const knownServices = serviceName ? [] : (await listOpsServices(orgId)).map((s) => s.name);

  await runInvestigation({
    incident,
    threadId: `inc-${randomUUID()}`, // each run gets its own LangGraph thread, so a retry starts clean
    conversationId: incident.conversationId,
    query: prompt,
    serviceName,
    knownServices,
  });

  await addIncidentEvent(incident, "investigation_finished");
}
