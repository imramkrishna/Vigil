/**
 * Google Cloud Logging reader for Cloud Run services and Compute Engine VMs,
 * authenticated with a customer's service account JSON key.
 */
import { randomUUID } from "node:crypto";
import { JWT } from "google-auth-library";
import type { PlatformConfig } from "../db";
import { InvalidInputError } from "../errors";
import { redactLogFields, redactLogMessage } from "../security";
import type { LogEntry, LogLevel, LogQuery } from "./types";

const ENTRIES_LIST_URL = "https://logging.googleapis.com/v2/entries:list";
const LOGGING_READ_SCOPE = "https://www.googleapis.com/auth/logging.read";
const REQUEST_TIMEOUT_MS = 8_000;

const LEVEL_TO_SEVERITY: Record<LogLevel, string> = {
  debug: "DEBUG",
  info: "INFO",
  warn: "WARNING",
  error: "ERROR",
  fatal: "CRITICAL",
};

const SEVERITY_TO_LEVEL: Record<string, LogLevel> = {
  DEFAULT: "info",
  DEBUG: "debug",
  INFO: "info",
  NOTICE: "info",
  WARNING: "warn",
  ERROR: "error",
  CRITICAL: "fatal",
  ALERT: "fatal",
  EMERGENCY: "fatal",
};

interface ServiceAccountKey {
  type: "service_account";
  client_email: string;
  private_key: string;
  private_key_id?: string;
}

/** The fields of a Cloud Logging LogEntry that Vigil reads. */
interface RawLogEntry {
  insertId?: string;
  timestamp?: string;
  receiveTimestamp?: string;
  severity?: string;
  textPayload?: string;
  jsonPayload?: Record<string, unknown>;
  httpRequest?: HttpRequest;
  resource?: { labels?: Record<string, string> };
  trace?: string;
}

interface HttpRequest {
  requestMethod?: string;
  requestUrl?: string;
  status?: number;
  latency?: string;
}

// ─── Public API ──────────────────────────────────────────────────────

/** Reads a service's log entries, newest first. */
export async function queryGcpLogs(
  keyJson: string,
  target: PlatformConfig,
  query: LogQuery
): Promise<LogEntry[]> {
  const filter = buildFilter(target, query);
  const entries = await listEntries(keyJson, target.projectId, filter, query.limit);
  return entries.map((entry) => toLogEntry(entry, target));
}

/** Checks that the key can read Cloud Logging in `projectId`. Throws with the reason if not. */
export async function checkGcpAccess(keyJson: string, projectId: string): Promise<void> {
  const anHourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  await listEntries(keyJson, projectId, `timestamp>="${anHourAgo}"`, 1);
}

/** Validates a pasted service account JSON key. */
export function parseServiceAccountKey(keyJson: string): ServiceAccountKey {
  let key: Partial<ServiceAccountKey> | null;
  try {
    key = JSON.parse(keyJson);
  } catch {
    throw new InvalidInputError("The service account key isn't valid JSON. Paste the whole key file.");
  }
  if (key?.type !== "service_account" || !key.client_email || !key.private_key) {
    throw new InvalidInputError(
      'Expected a service account key: JSON with "type": "service_account", "client_email" and "private_key".'
    );
  }
  return key as ServiceAccountKey;
}

/** Validates a service's GCP settings, from a request body or a stored row. */
export function parseGcpTarget(platform: unknown, config: unknown): PlatformConfig {
  if (platform !== "cloud_run" && platform !== "gcp_vm") {
    throw new InvalidInputError('Platform must be "cloud_run" or "gcp_vm".');
  }

  const fields = (config ?? {}) as Record<string, unknown>;
  const read = (name: string) => {
    const value = fields[name];
    return typeof value === "string" ? value.trim() : "";
  };

  const projectId = read("projectId");
  if (!projectId) throw new InvalidInputError("GCP project ID is required.");

  if (platform === "cloud_run") {
    const serviceName = read("serviceName");
    if (!serviceName) throw new InvalidInputError("Cloud Run service name is required.");
    return { platform, projectId, serviceName, region: read("region") || undefined };
  }

  const instanceName = read("instanceName");
  if (!instanceName) throw new InvalidInputError("VM instance name is required.");
  return { platform, projectId, instanceName, zone: read("zone") || undefined };
}

// ─── Cloud Logging API ───────────────────────────────────────────────

async function listEntries(
  keyJson: string,
  projectId: string,
  filter: string,
  pageSize: number
): Promise<RawLogEntry[]> {
  const token = await getAccessToken(keyJson);
  const res = await fetch(ENTRIES_LIST_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      resourceNames: [`projects/${projectId}`],
      filter,
      orderBy: "timestamp desc",
      pageSize,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const reason = (googleErrorMessage(body) || res.statusText || "no details").replace(/\.$/, "");
    const hint =
      res.status === 403
        ? ` Make sure the service account has the Logs Viewer role (roles/logging.viewer) on project "${projectId}".`
        : "";
    throw new Error(`Cloud Logging returned ${res.status}: ${reason}.${hint}`);
  }

  const data = (await res.json()) as { entries?: RawLogEntry[] };
  return data.entries ?? [];
}

/** One client per key, so each access token is reused until it expires. */
const authClients = new Map<string, JWT>();

async function getAccessToken(keyJson: string): Promise<string> {
  const key = parseServiceAccountKey(keyJson);
  const cacheKey = `${key.client_email}:${key.private_key_id ?? ""}`;
  let client = authClients.get(cacheKey);
  if (!client) {
    client = new JWT({
      email: key.client_email,
      key: key.private_key,
      keyId: key.private_key_id,
      scopes: [LOGGING_READ_SCOPE],
    });
    authClients.set(cacheKey, client);
  }

  const { token } = await client.getAccessToken().catch((err: unknown) => {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Google rejected the service account key: ${reason}`);
  });
  if (!token) throw new Error("Google returned no access token for the service account key.");
  return token;
}

/** The readable message inside a Google API error body. */
function googleErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    return parsed.error?.message ?? body.slice(0, 300);
  } catch {
    return body.slice(0, 300);
  }
}

// ─── Query filter ────────────────────────────────────────────────────

/** Builds a Logging query: https://cloud.google.com/logging/docs/view/logging-query-language */
function buildFilter(target: PlatformConfig, query: LogQuery): string {
  const clauses = [
    ...resourceFilter(target),
    `timestamp>="${query.start.toISOString()}"`,
    `timestamp<="${query.end.toISOString()}"`,
  ];
  if (query.level) {
    clauses.push(`severity>=${LEVEL_TO_SEVERITY[query.level]}`);
  }
  if (query.keyword) {
    const keyword = quoted(query.keyword);
    clauses.push(`(textPayload:${keyword} OR jsonPayload:${keyword} OR httpRequest.requestUrl:${keyword})`);
  }
  return clauses.join(" AND ");
}

function resourceFilter(target: PlatformConfig): string[] {
  if (target.platform === "cloud_run") {
    const clauses = [
      'resource.type="cloud_run_revision"',
      `resource.labels.service_name=${quoted(target.serviceName)}`,
    ];
    if (target.region) clauses.push(`resource.labels.location=${quoted(target.region)}`);
    return clauses;
  }

  const clauses = [
    'resource.type="gce_instance"',
    `labels."compute.googleapis.com/resource_name"=${quoted(target.instanceName)}`,
  ];
  if (target.zone) clauses.push(`resource.labels.zone=${quoted(target.zone)}`);
  return clauses;
}

/** A user-supplied value as an escaped, quoted query string. */
function quoted(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// ─── Normalizing entries ─────────────────────────────────────────────

function toLogEntry(entry: RawLogEntry, target: PlatformConfig): LogEntry {
  return {
    id: entry.insertId ?? randomUUID(),
    timestamp: entry.timestamp ?? entry.receiveTimestamp ?? new Date().toISOString(),
    service: target.platform === "cloud_run" ? target.serviceName : target.instanceName,
    platform: target.platform,
    level: levelOf(entry),
    message: redactLogMessage(messageOf(entry)),
    traceId: entry.trace,
    metadata: redactLogFields({ payload: entry.jsonPayload, resource: entry.resource?.labels }),
  };
}

/** The entry's severity, raised to warn/error when an INFO request returned 4xx/5xx. */
function levelOf(entry: RawLogEntry): LogLevel {
  const level = SEVERITY_TO_LEVEL[entry.severity ?? "DEFAULT"] ?? "info";
  const status = entry.httpRequest?.status ?? 0;
  if (level !== "info") return level;
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  return "info";
}

/** For example: "HTTP 500 POST /checkout (1.2s) — payment provider timed out". */
function messageOf(entry: RawLogEntry): string {
  const request = entry.httpRequest ? describeRequest(entry.httpRequest) : "";
  const payload = entry.textPayload?.trim() || payloadText(entry.jsonPayload);
  return [request, payload].filter(Boolean).join(" — ") || "(empty log entry)";
}

function describeRequest(req: HttpRequest): string {
  const summary = [req.status ? `HTTP ${req.status}` : "HTTP", req.requestMethod, req.requestUrl]
    .filter(Boolean)
    .join(" ");
  return req.latency ? `${summary} (${req.latency})` : summary;
}

/** The payload's `message` (or `msg`) field, or else the whole payload as JSON. */
function payloadText(payload: Record<string, unknown> | undefined): string {
  if (!payload || Object.keys(payload).length === 0) return "";
  const text = payload.message ?? payload.msg;
  return typeof text === "string" ? text : JSON.stringify(payload);
}
