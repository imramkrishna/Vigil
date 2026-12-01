import crypto from "node:crypto";
import type { Request, Response } from "express";
import {
  appendConversationMessage,
  createIncident,
  generateAndUpdateChatTitle,
  getIncidentById,
  getIncidentForConversation,
  getOpsServiceById,
  getOrCreateConversation,
  INCIDENT_STATUSES,
  listIncidents,
  listOpsServices,
  SEVERITIES,
  setIncidentService,
  updateIncidentStatus,
  type IncidentStatus,
  type Severity,
} from "@vigil/core";
import { getVigilGraph } from "@vigil/graphs";

// GET /api/incidents — List all incidents / failure evaluations for the active organization
export async function listIncidentsController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const rows = await listIncidents(orgId);
    res.json({ incidents: rows });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch incidents";
    res.status(500).json({ error: message });
  }
}

// GET /api/incidents/:id — Get a single incident
export async function getIncidentByIdController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const incidentId = String(req.params.id ?? "");

    const incident = await getIncidentById(orgId, incidentId);
    if (!incident) {
      res.status(404).json({ error: "Incident not found." });
      return;
    }

    res.json({ incident });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch incident";
    res.status(500).json({ error: message });
  }
}

// PATCH /api/incidents/:id — Change an incident's status, e.g. mark it resolved or reopen it
export async function updateIncidentStatusController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const incidentId = String(req.params.id ?? "");
    const { status } = req.body as { status?: IncidentStatus };

    if (!status || !INCIDENT_STATUSES.includes(status)) {
      res.status(400).json({ error: `status must be one of: ${INCIDENT_STATUSES.join(", ")}.` });
      return;
    }

    const incident = await updateIncidentStatus(orgId, incidentId, status);
    if (!incident) {
      res.status(404).json({ error: "Incident not found." });
      return;
    }

    res.json({ incident });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to update incident";
    res.status(500).json({ error: message });
  }
}

/**
 * The incident this evaluation belongs to. A chat's first message opens one;
 * later messages reuse it, linking the service if one was picked since.
 */
async function findOrOpenIncident(params: {
  orgId: string;
  userId: string;
  conversationId?: string;
  threadId: string;
  title: string;
  severity: Severity;
  serviceId: string | null;
}) {
  const existing = params.conversationId
    ? await getIncidentForConversation(params.orgId, params.conversationId)
    : null;

  if (!existing) {
    return createIncident({
      orgId: params.orgId,
      threadId: params.threadId,
      title: params.title,
      severity: params.severity,
      serviceId: params.serviceId,
      openedBy: params.userId,
    });
  }

  if (params.serviceId && params.serviceId !== existing.serviceId) {
    return (await setIncidentService(params.orgId, existing.id, params.serviceId)) ?? existing;
  }
  return existing;
}

// POST /api/incidents — Run a failure evaluation. The first message of a chat opens an
// incident; later messages in the same chat are added to it.
export async function createIncidentController(req: Request, res: Response) {
  try {
    const {
      title,
      severity = "SEV-2",
      query,
      symptomSummary,
      conversationId,
      serviceId,
    } = req.body as {
      title?: string;
      severity?: Severity;
      query?: string;
      symptomSummary?: string;
      conversationId?: string;
      serviceId?: string | null;
    };

    if (!title || !title.trim()) {
      res.status(400).json({ error: "title is required." });
      return;
    }

    if (!SEVERITIES.includes(severity)) {
      res
        .status(400)
        .json({ error: "Invalid severity (SEV-1, SEV-2, SEV-3)." });
      return;
    }

    const { orgId, userId } = req.auth!;
    const cleanPrompt = (query ?? symptomSummary ?? title).trim();

    const pickedService = serviceId ? await getOpsServiceById(orgId, serviceId) : null;
    if (serviceId && !pickedService) {
      res.status(400).json({ error: "Service not found." });
      return;
    }

    // Each evaluation runs on its own LangGraph thread; a new incident keeps the first one.
    const threadId = `inc-${crypto.randomUUID()}`;
    const incident = await findOrOpenIncident({
      orgId,
      userId,
      conversationId,
      threadId,
      title: title.trim(),
      severity,
      serviceId: pickedService?.id ?? null,
    });

    const conversation = await getOrCreateConversation({
      orgId,
      userId,
      conversationId,
      threadId,
      mode: "incident",
      incidentId: incident.id,
    });

    await appendConversationMessage({
      orgId,
      conversationId: conversation.id,
      role: "user",
      mode: "incident",
      content: cleanPrompt,
    });

    // Tell the agent which service to investigate, or which ones exist so it can pick a real name.
    const service =
      pickedService ?? (incident.serviceId ? await getOpsServiceById(orgId, incident.serviceId) : null);
    const knownServices = service ? [] : (await listOpsServices(orgId)).map((s) => s.name);

    const graph = await getVigilGraph();
    const state = await graph.invoke(
      {
        orgId,
        threadId,
        incidentId: incident.id,
        severity: incident.severity,
        query: cleanPrompt,
        serviceName: service?.name,
        knownServices,
      },
      {
        configurable: { thread_id: threadId },
      }
    );

    // The first evaluation moves a new incident to monitoring; follow-ups keep its status.
    if (incident.status === "investigating") {
      await updateIncidentStatus(orgId, incident.id, "monitoring");
    }
    const updatedIncident = await getIncidentById(orgId, incident.id);

    const answer =
      state.answer ||
      "Evaluation completed. Review the ranked root-cause hypotheses and suggested fixes below.";

    await appendConversationMessage({
      orgId,
      conversationId: conversation.id,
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

    let chatTitle = conversation.title;
    if (
      !chatTitle ||
      chatTitle === "New chat" ||
      chatTitle === "New evaluation"
    ) {
      chatTitle = await generateAndUpdateChatTitle({
        orgId,
        conversationId: conversation.id,
        threadId,
        userMessage: cleanPrompt,
        assistantResponse: answer,
        mode: "incident",
      });
    }

    res.status(201).json({
      incident: updatedIncident ?? incident,
      conversationId: conversation.id,
      title: chatTitle,
      threadId,
      hypotheses: state.hypotheses,
      suggestedFixes: state.suggestedFixes,
      answer,
      citations: state.citations,
      confidence: state.confidence,
      timeline: state.timeline,
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to run failure evaluation";
    res.status(500).json({ error: message });
  }
}
