import type {
  DeploymentPlatform,
  IntegrationProvider,
  OrgIntegration,
  PlatformConfig,
} from "../db";

export type LogLevel = "debug" | "info" | "warn" | "error" | "fatal";

export interface LogEntry {
  id: string;
  timestamp: string;
  service: string;
  platform?: DeploymentPlatform;
  level: LogLevel;
  message: string;
  traceId?: string;
  metadata?: Record<string, unknown>;
}

export interface FetchLogsParams {
  orgId: string;
  service?: string;
  level?: LogLevel;
  keyword?: string;
  sinceMinutes?: number;
  limit?: number;
}

export interface FetchLiveLogsParams {
  orgId: string;
  service?: string;
  level?: LogLevel;
  lines?: number;
}

export interface LiveLogsQuery {
  orgId: string;
  service: string;
  level?: LogLevel;
  keyword?: string;
  lines?: number;
}

export interface TimestampLogsQuery {
  orgId: string;
  service: string;
  startTime: string | Date;
  endTime?: string | Date;
  level?: LogLevel;
  keyword?: string;
  limit?: number;
}

export interface TestConnectionResult {
  ok: boolean;
  provider: IntegrationProvider | "custom";
  message: string;
  authError?: boolean;
  sampleCount?: number;
  latencyMs?: number;
}

export interface AdapterQueryOptions {
  orgId: string;
  serviceId?: string;
  serviceName: string;
  platform: DeploymentPlatform;
  logUrl?: string;
  platformConfig?: PlatformConfig | Record<string, unknown> | null;
  integration?: OrgIntegration | null;
  decryptedSecret?: string | null;
  startTimeMs: number;
  endTimeMs: number;
  level?: LogLevel;
  keyword?: string;
  limit: number;
}

export interface LogProviderAdapter {
  readonly provider: IntegrationProvider | "custom";
  getLiveLogs(opts: AdapterQueryOptions): Promise<LogEntry[]>;
  getLogsByTimestamp(opts: AdapterQueryOptions): Promise<LogEntry[]>;
  testConnection(
    opts: Omit<AdapterQueryOptions, "startTimeMs" | "endTimeMs" | "limit">
  ): Promise<TestConnectionResult>;
}

export class ProviderAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderAuthError";
  }
}

export const PROVIDER_TIMEOUT_MS = 8_000;

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = PROVIDER_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(`Provider request timed out after ${timeoutMs}ms.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeLevel(raw?: string): LogLevel {
  const val = (raw ?? "").toLowerCase();
  if (
    val.includes("fatal") ||
    val.includes("crit") ||
    val.includes("emerg") ||
    val.includes("alert")
  ) {
    return "fatal";
  }
  if (val.includes("err")) return "error";
  if (val.includes("warn")) return "warn";
  if (val.includes("debug")) return "debug";
  return "info";
}

export function inferLevelFromMessage(
  message: string,
  fallback?: LogLevel
): LogLevel {
  const lower = message.toLowerCase();
  if (lower.includes("fatal") || lower.includes("panic")) return "fatal";
  if (
    lower.includes("error") ||
    lower.includes("exception") ||
    /\b5\d{2}\b/.test(lower)
  ) {
    return "error";
  }
  if (lower.includes("warn") || /\b4\d{2}\b/.test(lower)) return "warn";
  return fallback ?? "info";
}

export function platformToProvider(
  platform?: DeploymentPlatform | null
): IntegrationProvider | "custom" | null {
  switch (platform) {
    case "cloud_run":
    case "gcp_vm":
      return "gcp";
    case "aws_lambda":
    case "aws_ec2":
      return "aws";
    case "render":
      return "render";
    case "vercel":
      return "vercel";
    case "vps":
      return "vps";
    case "custom":
      return "custom";
    default:
      return null;
  }
}
