import {
  addIncidentEvent,
  listMonitoredServices,
  openOrAttachIncident,
  readErrorLines,
  type Incident,
  type MonitorSignal,
} from "@vigil/core";
import { redisConnection as redis } from "../config/redis";
import { detect } from "../monitor/detector";
import { investigateQueue, stopMonitoring } from "../queues";

/** Automatic investigations spend LLM tokens without anyone asking, so each org gets this many an hour. */
const INVESTIGATIONS_PER_HOUR = 5;

/** One monitoring run for one org (Spec 14, section 2.3). */
export async function monitorOrg(orgId: string) {
  // 1. The org's monitored services
  const services = await listMonitoredServices(orgId);
  if (services.length === 0) return stopMonitoring(orgId); // its last monitored service was turned off or deleted

  // 2. Error lines from the last 5 minutes: one Cloud Logging call per GCP connection + project
  const linesByService = await readErrorLines(orgId, services);
  console.log(`[Monitor] ${linesByService.size} services with error lines for org ${orgId}: ${[...linesByService.keys()]} keys : ${[...linesByService.values()].flat()} lines`);
  for (const service of services) {
    console.log(`[Monitor] Checking ${service.name} for signals.`);
    // 3. Check the two rules against the service's lines
    console.log(`[Monitor] ${linesByService.get(service.id)?.length ?? 0} lines for ${service.name}`);
    const signals = detect(service, linesByService.get(service.id) ?? []);
    console.log(`[Monitor] ${signals.length} signals for ${service.name}:`, signals);
    // 4. One open incident per service: open a new one, or attach to the open one
    for (const signal of signals) {
      const { incident, created } = await openOrAttachIncident(signal);
      console.log(
        `[Monitor] ${signal.rule} on ${service.name}: ${created ? "opened" : "attached to"} incident ${incident.id}`
      );
      if (created) await startInvestigation(incident, signal);
    }
  }
}

/** Queues the new incident's investigation, unless the org has used up this hour's automatic ones. */
async function startInvestigation(incident: Incident, signal: MonitorSignal) {
  if (!(await takeInvestigationSlot(incident.orgId))) {
    await addIncidentEvent(incident, "investigation_skipped", {
      reason: `The org already had ${INVESTIGATIONS_PER_HOUR} automatic investigations this hour.`,
    });
    return;
  }
  await investigateQueue.add(
    "investigate",
    { orgId: incident.orgId, incidentId: incident.id, prompt: investigationPrompt(signal) },
    { jobId: incident.id }
  );
}

/** Counts one automatic investigation for the org this hour; false once the hourly cap is reached. */
async function takeInvestigationSlot(orgId: string): Promise<boolean> {
  const hour = new Date().toISOString().slice(0, 13); // e.g. "2026-12-04T12"
  const key = `monitor:investigations:${orgId}:${hour}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 60 * 60);
  return count <= INVESTIGATIONS_PER_HOUR;
}

/**
 * The agent's question, built only from structured fields. The agent reads the log lines itself
 * through its log tools, which mark them as untrusted.
 *
 * @example
 * investigationPrompt({ rule: "error_burst", serviceName: "checkout-api", lineCount: 37, … });
 * // → "Vigil detected 37 error lines for checkout-api between 2026-12-04T10:02:11.000Z and
 * //    2026-12-04T10:06:58.000Z (rule: error burst). Find the cause."
 */
function investigationPrompt(signal: MonitorSignal): string {
  const what =
    signal.rule === "crash"
      ? `a crash (${signal.crashLabel}) in ${signal.serviceName}`
      : `${signal.lineCount} error lines for ${signal.serviceName}`;
  const rule = signal.rule === "crash" ? "crash" : "error burst";
  return (
    `Vigil detected ${what} between ${signal.firstAt.toISOString()} and ${signal.lastAt.toISOString()} ` +
    `(rule: ${rule}). Find the cause.`
  );
}
