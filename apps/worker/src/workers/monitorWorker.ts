import { Worker } from "bullmq";
import { redisConnection } from "../config/redis";
import { MONITOR_QUEUE, type MonitorJobData } from "../queues/types";
import { monitorOrg } from "../jobs/monitorOrg";

export const monitorWorker = new Worker<MonitorJobData>(
  MONITOR_QUEUE,
  (job) => monitorOrg(job.data.orgId),
  { connection: redisConnection, concurrency: 10 }, // up to 10 orgs at once
);

monitorWorker.on("failed", (job, err) => {
  console.error(
    `[Monitor] Run failed for org ${job?.data.orgId}:`,
    err.message,
  );
});

console.log("👷 Monitor Worker is running and waiting for jobs.");

