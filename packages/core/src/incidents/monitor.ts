/**
 * Turning the log monitor's signals into incidents (Spec 14, section 2.6).
 * Each service has at most one open automatic incident: new signals attach to it.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, ne, sql } from "drizzle-orm";
import {
  conversations,
  incidents,
  SEVERITIES,
  withOrgContext,
  type DbTransaction,
  type Incident,
  type Severity,
} from "../db";
import { insertIncidentEvent, lastIncidentEventAt } from "./events";

/** What the detector found for one service. Structured fields only, never log text. */
export interface MonitorSignal {
  orgId: string;
  serviceId: string;
  serviceName: string;
  rule: "crash" | "error_burst";
  severity: Severity;
  /** Error lines in the window (error burst), or crash lines found (crash). */
  lineCount: number;
  windowMinutes: number;
  firstAt: Date;
  lastAt: Date;
  /** For crashes: Vigil's own label, such as "out of memory". */
  crashLabel?: string;
}

/** A `signal` event is written at most once a minute per incident, so an error storm doesn't flood the timeline. */
const SIGNAL_EVENT_INTERVAL_MS = 60_000;

/**
 * Attaches the signal to its service's open incident, or opens one with an ownerless chat.
 * `created` is true when a new incident was opened, so the caller knows to investigate it.
 */
export async function openOrAttachIncident(
  signal: MonitorSignal
): Promise<{ incident: Incident; created: boolean }> {
  return withOrgContext(signal.orgId, async (tx) => {
    const open = await findOpenIncident(tx, signal);
    if (open) return { incident: await attachSignal(tx, open, signal), created: false };

    const opened = await insertIncident(tx, signal);
    if (opened) return { incident: opened, created: true };

    // Another run opened it at the same moment, and the unique index kept this one out.
    const winner = await findOpenIncident(tx, signal);
    if (!winner) throw new Error(`No open incident found for service ${signal.serviceId} after a conflict.`);
    return { incident: await attachSignal(tx, winner, signal), created: false };
  });
}

/** The fingerprint of a service's automatic incident. */
function fingerprintOf(signal: MonitorSignal): string {
  return `log:${signal.serviceId}`;
}

/** The service's unresolved incident: the monitor's own first, else the newest one a person opened. */
async function findOpenIncident(tx: DbTransaction, signal: MonitorSignal): Promise<Incident | null> {
  const [row] = await tx
    .select()
    .from(incidents)
    .where(
      and(
        eq(incidents.orgId, signal.orgId),
        eq(incidents.serviceId, signal.serviceId),
        ne(incidents.status, "resolved")
      )
    )
    .orderBy(
      desc(sql`${incidents.fingerprint} is not distinct from ${fingerprintOf(signal)}`),
      desc(incidents.openedAt)
    )
    .limit(1);
  return row ?? null;
}

/** Opens the automatic incident with its chat and first events. Null if another run just opened it. */
async function insertIncident(tx: DbTransaction, signal: MonitorSignal): Promise<Incident | null> {
  const threadId = `inc-${randomUUID()}`;
  const title = incidentTitle(signal);

  const [incident] = await tx
    .insert(incidents)
    .values({
      orgId: signal.orgId,
      threadId,
      title,
      serviceId: signal.serviceId,
      severity: signal.severity,
      status: "investigating",
      source: "log_monitor",
      fingerprint: fingerprintOf(signal),
      lastSignalAt: signal.lastAt,
    })
    .onConflictDoNothing()
    .returning();
  if (!incident) return null;

  // The incident's chat has no owner; any member of the org can open it from the incident.
  await tx.insert(conversations).values({
    orgId: signal.orgId,
    userId: null,
    threadId,
    title,
    mode: "incident",
    incidentId: incident.id,
  });
  await insertIncidentEvent(tx, incident, "opened", { source: "log_monitor" });
  await insertIncidentEvent(tx, incident, "signal", signalDetail(signal));
  return incident;
}

/** Records a signal on an open incident: last signal time, a severity raise if needed, and a timeline event. */
async function attachSignal(tx: DbTransaction, incident: Incident, signal: MonitorSignal): Promise<Incident> {
  const raise = isMoreSevere(signal.severity, incident.severity);
  const [updated] = await tx
    .update(incidents)
    .set({
      lastSignalAt: sql`greatest(${incidents.lastSignalAt}, ${signal.lastAt})`,
      severity: raise ? signal.severity : incident.severity,
    })
    .where(eq(incidents.id, incident.id))
    .returning();

  if (raise) {
    await insertIncidentEvent(tx, incident, "severity_raised", { from: incident.severity, to: signal.severity });
  }
  const lastSignalEvent = await lastIncidentEventAt(tx, incident, "signal");
  if (!lastSignalEvent || Date.now() - lastSignalEvent.getTime() >= SIGNAL_EVENT_INTERVAL_MS) {
    await insertIncidentEvent(tx, incident, "signal", signalDetail(signal));
  }
  return updated ?? incident;
}

/**
 * A title built only from structured fields: log text is untrusted (Spec 07).
 *
 * @example
 * incidentTitle({ serviceName: "checkout-api", rule: "error_burst", lineCount: 37, windowMinutes: 5, … });
 * // → "checkout-api: 37 errors in 5 min"
 * incidentTitle({ serviceName: "checkout-api", rule: "crash", crashLabel: "out of memory", … });
 * // → "checkout-api crashed: out of memory"
 */
function incidentTitle(signal: MonitorSignal): string {
  if (signal.rule === "crash") return `${signal.serviceName} crashed: ${signal.crashLabel ?? "fatal error"}`;
  return `${signal.serviceName}: ${signal.lineCount} errors in ${signal.windowMinutes} min`;
}

function signalDetail(signal: MonitorSignal): Record<string, unknown> {
  return {
    rule: signal.rule,
    lineCount: signal.lineCount,
    windowMinutes: signal.windowMinutes,
    firstAt: signal.firstAt.toISOString(),
    lastAt: signal.lastAt.toISOString(),
    crashLabel: signal.crashLabel,
  };
}

/** SEV-1 is the most severe. */
function isMoreSevere(a: Severity, b: Severity): boolean {
  return SEVERITIES.indexOf(a) < SEVERITIES.indexOf(b);
}
