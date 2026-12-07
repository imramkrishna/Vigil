import type { DeploymentPlatform } from "../db";

export const LOG_LEVELS = ["debug", "info", "warn", "error", "fatal"] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

/** One log line, normalized from the provider's format. */
export interface LogEntry {
  id: string;
  timestamp: string;
  /** The Cloud Run service or VM instance that wrote the line. */
  service: string;
  platform: DeploymentPlatform;
  level: LogLevel;
  message: string;
  traceId?: string;
  metadata?: Record<string, unknown>;
}

/** A time window to read, plus optional filters. */
export interface LogQuery {
  start: Date;
  end: Date;
  level?: LogLevel;
  keyword?: string;
  limit: number;
}

/** The result shown next to a "Test connection" button. */
export interface ConnectionTestResult {
  ok: boolean;
  message: string;
}

/** A saved connection as an adapter sees it: the decrypted secret and the public metadata. */
export interface Connection {
  secret: string;
  publicConfig: Record<string, unknown>;
}
