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
