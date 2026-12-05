export const INJESTION_QUEUE = "injestion-queue";
export const MONITOR_QUEUE = "monitor-logs";
export const INVESTIGATE_QUEUE = "investigate-incident";

export interface MonitorJobData {
  orgId: string;
}
export interface IngestionJobData {
  documentUrl: string;
  documentId: string;
  orgId: string;
}
export interface InvestigateJobData {
  orgId: string;
  incidentId: string;
  /** The agent's question, built only from the signal's structured fields. */
  prompt: string;
}
