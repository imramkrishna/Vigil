import { Queue } from "bullmq";
import { listMonitoredServices, listOrgIds } from "@vigil/core";
import { redisConnection } from "../config/redis";
import {
  INJESTION_QUEUE,
  INVESTIGATE_QUEUE,
  MONITOR_QUEUE,
  type IngestionJobData,
  type InvestigateJobData,
  type MonitorJobData,
} from "./types";

export const injestionQueue = new Queue<IngestionJobData>(INJESTION_QUEUE, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 2,
    backoff: {
      type: "exponential",
      delay: 20000,
    },
  },
});

export const monitorQueue = new Queue<MonitorJobData>(MONITOR_QUEUE, {
  connection: redisConnection,
});

/** Automatic incidents' investigations. Add jobs with `jobId: incidentId`, so one incident is never investigated twice. */
export const investigateQueue = new Queue<InvestigateJobData>(INVESTIGATE_QUEUE, {
  connection: redisConnection,
  defaultJobOptions: {
    attempts: 2,
    backoff: { type: "exponential", delay: 30_000 },
    removeOnComplete: 100,
    removeOnFail: 500,
  },
});

/** One schedule per org, stored in Redis under this ID. */
function monitorSchedulerId(orgId: string) {
  return `monitor:${orgId}`;
}

/** Adds a monitor-logs job for this org every 20 seconds. Safe to call again: it updates, never duplicates. */
export function startMonitoring(orgId: string) {
  return monitorQueue.upsertJobScheduler(
    monitorSchedulerId(orgId),
    { every: 20_000 },                  // ← the 20 seconds
    {
      name: "monitor-org",
      data: { orgId },                  // becomes job.data.orgId in monitorWorker
      opts: { removeOnComplete: 100, removeOnFail: 500 },
    }
  );
}

export function stopMonitoring(orgId: string) {
  return monitorQueue.removeJobScheduler(monitorSchedulerId(orgId));
}

/** Schedule on if any of the org's services is monitored, off if none. Call after any service change. */
export async function syncMonitoring(orgId: string) {
  const monitored = await listMonitoredServices(orgId);
  if (monitored.length > 0) await startMonitoring(orgId);
  else await stopMonitoring(orgId);
}

/**
 * Rebuilds every org's schedule from the database, for when Redis lost them.
 * Also removes schedules for orgs that don't exist (deleted or test ones).
 */
export async function restoreMonitoringSchedules() {
  const orgIds = await listOrgIds();
  for (const orgId of orgIds) await syncMonitoring(orgId);

  const validIds = new Set(orgIds.map(monitorSchedulerId));
  for (const scheduler of await monitorQueue.getJobSchedulers()) {
    if (!validIds.has(scheduler.key)) await monitorQueue.removeJobScheduler(scheduler.key);
  }
}
