import { Worker } from "bullmq";
import { redisConnection } from "../config/redis";
import { INJESTION_QUEUE, type IngestionJobData } from "../queues/types";
import { ingestDocument } from "../jobs/ingestDocument";
import { markDocumentFailed } from "@vigil/core";

export const injestionWorker = new Worker<IngestionJobData>(
  INJESTION_QUEUE,
  async (job) => {
    const { documentUrl, documentId, orgId } = job.data;
    try {
      return await ingestDocument({
        documentUrl,
        documentId,
        orgId,
      });
    } catch (error) {
      console.error("Error while ingesting document : ", {
        documentId,
        attemptsMade: job.attemptsMade,
        error,
      });
      throw error;
    }
  },
  {
    connection: redisConnection,
  },
);

injestionWorker.on("completed", (job) => {
  console.log(
    `[Worker] Completed ingestion job ${job.id} for document ${job.data.documentId}`,
  );
});

injestionWorker.on("failed", async (job, err) => {
  if (!job) return;

  const maxAttempts = job.opts.attempts ?? 2;
  const isFinalFailure = job?.attemptsMade >= maxAttempts;
  if (isFinalFailure) {
    console.error(
      `[Worker] Failed ingestion job ${job?.id} for document ${job?.data.documentId}:`,
      err.message,
    );
    await markDocumentFailed(job.data.orgId, job.data.documentId, err.message);
  }
});

console.log("👷 Injestion Worker is running and waiting for jobs.");
