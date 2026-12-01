import { and, desc, eq, getTableColumns, sql } from "drizzle-orm";
import {
  conversations,
  incidents,
  opsServices,
  withOrgContext,
  type IncidentStatus,
  type Severity,
} from "../db";

/**
 * An incident plus what the UI shows next to it: the service's name and the
 * chat it was opened from (the oldest one, if several link to it).
 */
const incidentRowFields = {
  ...getTableColumns(incidents),
  serviceName: opsServices.name,
  conversationId: sql<string | null>`(
    select ${conversations.id} from ${conversations}
    where ${conversations.incidentId} = ${incidents.id}
    order by ${conversations.createdAt}
    limit 1
  )`,
};

export async function getIncidentById(orgId: string, incidentId: string) {
  return withOrgContext(orgId, async (tx) => {
    const [row] = await tx
      .select(incidentRowFields)
      .from(incidents)
      .leftJoin(opsServices, eq(opsServices.id, incidents.serviceId))
      .where(and(eq(incidents.id, incidentId), eq(incidents.orgId, orgId)))
      .limit(1);
    return row ?? null;
  });
}

export async function listIncidents(orgId: string) {
  return withOrgContext(orgId, async (tx) => {
    return tx
      .select(incidentRowFields)
      .from(incidents)
      .leftJoin(opsServices, eq(opsServices.id, incidents.serviceId))
      .where(eq(incidents.orgId, orgId))
      .orderBy(desc(incidents.openedAt));
  });
}

/** The incident a chat is about, or null if the chat hasn't opened one yet. */
export async function getIncidentForConversation(orgId: string, conversationId: string) {
  return withOrgContext(orgId, async (tx) => {
    const [row] = await tx
      .select(getTableColumns(incidents))
      .from(conversations)
      .innerJoin(incidents, eq(incidents.id, conversations.incidentId))
      .where(and(eq(conversations.id, conversationId), eq(conversations.orgId, orgId)))
      .limit(1);
    return row ?? null;
  });
}

/**
 * Sets an incident's status and returns it, or null if it doesn't exist.
 * Resolving stamps `resolvedAt`; any other status clears it, so reopening works.
 */
export async function updateIncidentStatus(orgId: string, incidentId: string, status: IncidentStatus) {
  await withOrgContext(orgId, async (tx) => {
    await tx
      .update(incidents)
      .set({ status, resolvedAt: status === "resolved" ? new Date() : null })
      .where(and(eq(incidents.id, incidentId), eq(incidents.orgId, orgId)));
  });
  return getIncidentById(orgId, incidentId);
}

/** Links an incident to a service and returns it, or null if it doesn't exist. */
export async function setIncidentService(orgId: string, incidentId: string, serviceId: string) {
  await withOrgContext(orgId, async (tx) => {
    await tx
      .update(incidents)
      .set({ serviceId })
      .where(and(eq(incidents.id, incidentId), eq(incidents.orgId, orgId)));
  });
  return getIncidentById(orgId, incidentId);
}

export async function createIncident(params: {
  orgId: string;
  threadId: string;
  title: string;
  severity: Severity;
  serviceId: string | null;
  openedBy?: string;
}) {
  return withOrgContext(params.orgId, async (tx) => {
    const [created] = await tx
      .insert(incidents)
      .values({
        orgId: params.orgId,
        threadId: params.threadId,
        title: params.title,
        severity: params.severity,
        serviceId: params.serviceId,
        status: "investigating",
        openedBy: params.openedBy ?? null,
      })
      .returning();
    return created!;
  });
}
