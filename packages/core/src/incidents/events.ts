import { and, desc, eq } from "drizzle-orm";
import {
  incidentEvents,
  withOrgContext,
  type DbTransaction,
  type Incident,
  type IncidentEventKind,
} from "../db";

type IncidentRef = Pick<Incident, "id" | "orgId">;

/** Adds an event to an incident's timeline. */
export async function addIncidentEvent(
  incident: IncidentRef,
  kind: IncidentEventKind,
  detail: Record<string, unknown> = {}
) {
  await withOrgContext(incident.orgId, (tx) => insertIncidentEvent(tx, incident, kind, detail));
}

/** Adds an event to an incident's timeline, inside a transaction that's already open. */
export async function insertIncidentEvent(
  tx: DbTransaction,
  incident: IncidentRef,
  kind: IncidentEventKind,
  detail: Record<string, unknown> = {}
) {
  await tx.insert(incidentEvents).values({
    orgId: incident.orgId,
    incidentId: incident.id,
    kind,
    detail,
  });
}

/** When the incident's newest event of this kind was written, or null if it has none. */
export async function lastIncidentEventAt(
  tx: DbTransaction,
  incident: IncidentRef,
  kind: IncidentEventKind
): Promise<Date | null> {
  const [row] = await tx
    .select({ createdAt: incidentEvents.createdAt })
    .from(incidentEvents)
    .where(and(eq(incidentEvents.incidentId, incident.id), eq(incidentEvents.kind, kind)))
    .orderBy(desc(incidentEvents.createdAt))
    .limit(1);
  return row?.createdAt ?? null;
}
