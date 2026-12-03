import { Queue } from "bullmq";
import { redisConnection } from "../config/redis";
import {
  INJESTION_QUEUE,
  MONITOR_QUEUE,
  type MonitorJobData,
  type IngestionJobData,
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





/** Adds a monitor-logs job for this org every 20 seconds. Safe to call again: it updates, never duplicates. */
export function startMonitoring(orgId: string) {
  return monitorQueue.upsertJobScheduler(
    `monitor:${orgId}`,                 // one schedule per org
    { every: 20_000 },                  // ← the 20 seconds
    {
      name: "monitor-org",
      data: { orgId },                  // becomes job.data.orgId in monitorWorker
      opts: { removeOnComplete: 100, removeOnFail: 500 },
    }
  );
}

export function stopMonitoring(orgId: string) {
  return monitorQueue.removeJobScheduler(`monitor:${orgId}`);
}
