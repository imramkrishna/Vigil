export const INJESTION_QUEUE = "injestion-queue";
export const MONITOR_QUEUE = "monitor-logs";

export interface MonitorJobData {
  orgId: string;
}
export interface IngestionJobData {
  documentUrl: string;
  documentId: string;
  orgId: string;
}
