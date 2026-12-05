import { Worker } from "bullmq";
import { addIncidentEvent } from "@vigil/core";
import { redisConnection } from "../config/redis";
import { INVESTIGATE_QUEUE, type InvestigateJobData } from "../queues/types";
import { investigateIncident } from "../jobs/investigateIncident";

export const investigateWorker = new Worker<InvestigateJobData>(
  INVESTIGATE_QUEUE,
  async (job) => {
    console.log(`[Investigate] Started for incident ${job.data.incidentId}`);
    await investigateIncident(job.data);
  },
  { connection: redisConnection, concurrency: 2 }, // each run is a long LLM conversation
);

investigateWorker.on("failed", async (job, err) => {
  if (!job) return;
  console.error(`[Investigate] Run failed for incident ${job.data.incidentId}:`, err.message);

  const isFinalFailure = job.attemptsMade >= (job.opts.attempts ?? 1);
  if (isFinalFailure) {
    await addIncidentEvent(
      { id: job.data.incidentId, orgId: job.data.orgId },
      "investigation_failed",
      { reason: err.message },
    ).catch((eventErr) => console.error("[Investigate] Couldn't record the failure:", eventErr));
  }
});

console.log("👷 Investigate Worker is running and waiting for jobs.");
