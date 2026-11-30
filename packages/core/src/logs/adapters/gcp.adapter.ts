import { GoogleAuth } from "google-auth-library";
import type { DeploymentPlatform } from "../../db";
import { redactLogMessage } from "../../security";
import {
  fetchWithTimeout,
  normalizeLevel,
  ProviderAuthError,
  type AdapterQueryOptions,
  type LogEntry,
  type LogProviderAdapter,
  type TestConnectionResult,
} from "../types";

const GCP_LOGGING_SCOPE = "https://www.googleapis.com/auth/logging.read";
const GCP_ENTRIES_ENDPOINT = "https://logging.googleapis.com/v2/entries:list";

export interface RawGcpLogEntry {
  insertId?: string;
  timestamp?: string;
  receiveTimestamp?: string;
  severity?: string;
  textPayload?: string;
  jsonPayload?: Record<string, unknown>;
  httpRequest?: {
    requestMethod?: string;
    requestUrl?: string;
    status?: number;
    latency?: string;
    remoteIp?: string;
    userAgent?: string;
  };
  trace?: string;
  logName?: string;
  resource?: {
    type?: string;
    labels?: Record<string, string>;
  };
}

export function formatGcpLogEntry(
  entry: RawGcpLogEntry,
  serviceName: string,
  platform: DeploymentPlatform,
  index = 0
): LogEntry {
  let message = "";

  if (entry.textPayload && entry.textPayload.trim()) {
    message = entry.textPayload.trim();
  } else if (entry.jsonPayload && Object.keys(entry.jsonPayload).length > 0) {
    const msgField =
      typeof entry.jsonPayload.message === "string"
        ? entry.jsonPayload.message
        : typeof entry.jsonPayload.msg === "string"
          ? entry.jsonPayload.msg
          : null;
    message = msgField ?? JSON.stringify(entry.jsonPayload);
  }

  if (entry.httpRequest) {
    const { requestMethod, requestUrl, status, latency } = entry.httpRequest;
    const statusStr = status ? `HTTP ${status}` : "HTTP";
    const methodUrl = [requestMethod, requestUrl].filter(Boolean).join(" ");
    const latencyStr = latency ? ` (${latency})` : "";
    const httpSummary = `${statusStr} ${methodUrl}${latencyStr}`.trim();
    message = message ? `${httpSummary} — ${message}` : httpSummary;
  }

  if (!message) {
    message = "GCP log entry";
  }

  let level = normalizeLevel(entry.severity);
  if (
    entry.httpRequest?.status &&
    entry.httpRequest.status >= 500 &&
    level === "info"
  ) {
    level = "error";
  } else if (
    entry.httpRequest?.status &&
    entry.httpRequest.status >= 400 &&
    level === "info"
  ) {
    level = "warn";
  }

  return {
    id: entry.insertId ?? `gcp-${index}`,
    timestamp: entry.timestamp ?? entry.receiveTimestamp ?? new Date().toISOString(),
    service: serviceName,
    platform,
    level,
    message: redactLogMessage(message),
    traceId: entry.trace,
    metadata: {
      ...(entry.jsonPayload ?? {}),
      ...(entry.httpRequest ? { httpRequest: entry.httpRequest } : {}),
      ...(entry.resource?.labels ? { resourceLabels: entry.resource.labels } : {}),
    },
  };
}

function escapeFilterValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function resolveGcpConfig(opts: {
  platformConfig?: Record<string, unknown> | null;
  integration?: { publicConfig?: Record<string, unknown> } | null;
}) {
  const pc = (opts.platformConfig ?? {}) as Record<string, unknown>;
  const ic = (opts.integration?.publicConfig ?? {}) as Record<string, unknown>;
  return {
    projectId: String(pc.projectId ?? ic.projectId ?? "").trim(),
    serviceName: String(pc.serviceName ?? "").trim(),
    region: String(pc.region ?? ic.region ?? "").trim(),
    instanceName: String(pc.instanceName ?? "").trim(),
    instanceId: String(pc.instanceId ?? "").trim(),
    zone: String(pc.zone ?? "").trim(),
    logName: String(pc.logName ?? "").trim(),
  };
}

export function buildGcpLoggingFilter(opts: {
  platform: DeploymentPlatform;
  serviceName: string;
  config: ReturnType<typeof resolveGcpConfig>;
  startTimeMs: number;
  endTimeMs: number;
  level?: string;
  keyword?: string;
}): string {
  const parts: string[] = [];

  if (opts.platform === "gcp_vm") {
    parts.push(`resource.type="gce_instance"`);
    if (opts.config.instanceId) {
      parts.push(
        `resource.labels.instance_id="${escapeFilterValue(opts.config.instanceId)}"`
      );
    } else if (opts.config.instanceName) {
      parts.push(
        `labels."compute.googleapis.com/resource_name"="${escapeFilterValue(opts.config.instanceName)}"`
      );
    }
    if (opts.config.zone) {
      parts.push(
        `resource.labels.zone="${escapeFilterValue(opts.config.zone)}"`
      );
    }
    if (opts.config.logName) {
      parts.push(`logName:"${escapeFilterValue(opts.config.logName)}"`);
    }
  } else {
    parts.push(`resource.type="cloud_run_revision"`);
    const cloudRunSvc = opts.config.serviceName || opts.serviceName;
    if (cloudRunSvc) {
      parts.push(
        `resource.labels.service_name="${escapeFilterValue(cloudRunSvc)}"`
      );
    }
    if (opts.config.region) {
      parts.push(
        `resource.labels.location="${escapeFilterValue(opts.config.region)}"`
      );
    }
  }

  parts.push(`timestamp>="${new Date(opts.startTimeMs).toISOString()}"`);
  parts.push(`timestamp<="${new Date(opts.endTimeMs).toISOString()}"`);

  if (opts.level) {
    const severityMap: Record<string, string> = {
      debug: "DEBUG",
      info: "INFO",
      warn: "WARNING",
      error: "ERROR",
      fatal: "CRITICAL",
    };
    const gcpSeverity = severityMap[opts.level.toLowerCase()] ?? opts.level.toUpperCase();
    parts.push(`severity>=${gcpSeverity}`);
  }

  if (opts.keyword && opts.keyword.trim()) {
    const escaped = escapeFilterValue(opts.keyword.trim());
    parts.push(`(textPayload:"${escaped}" OR jsonPayload:"${escaped}" OR httpRequest.requestUrl:"${escaped}")`);
  }

  return parts.join(" AND ");
}

async function resolveGcpAccessToken(opts: {
  integration?: { authMethod?: string } | null;
  decryptedSecret?: string | null;
}): Promise<string> {
  if (
    opts.integration?.authMethod === "service_account_json" &&
    opts.decryptedSecret
  ) {
    let credentials: Record<string, unknown>;
    try {
      credentials = JSON.parse(opts.decryptedSecret) as Record<string, unknown>;
    } catch {
      throw new ProviderAuthError(
        "Stored GCP service account JSON is invalid. Please re-upload a valid JSON key."
      );
    }
    const auth = new GoogleAuth({
      credentials,
      scopes: [GCP_LOGGING_SCOPE],
    });
    const client = await auth.getClient();
    const tokenRes = await client.getAccessToken();
    if (!tokenRes.token) {
      throw new ProviderAuthError(
        "Failed to mint GCP access token from the uploaded Service Account JSON."
      );
    }
    return tokenRes.token;
  }

  if (
    opts.integration?.authMethod === "iam_delegation" ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.GCP_VIGIL_SA_JSON
  ) {
    try {
      const vigilSaJson = process.env.GCP_VIGIL_SA_JSON;
      const auth = new GoogleAuth({
        ...(vigilSaJson ? { credentials: JSON.parse(vigilSaJson) } : {}),
        scopes: [GCP_LOGGING_SCOPE],
      });
      const client = await auth.getClient();
      const tokenRes = await client.getAccessToken();
      if (tokenRes.token) {
        return tokenRes.token;
      }
    } catch (err) {
      if (!process.env.GCP_ACCESS_TOKEN) {
        throw new ProviderAuthError(
          `GCP IAM authentication failed: ${err instanceof Error ? err.message : "check Vigil ADC credentials"}`
        );
      }
    }
  }

  if (process.env.GCP_ACCESS_TOKEN) {
    return process.env.GCP_ACCESS_TOKEN;
  }

  throw new ProviderAuthError(
    "No GCP credentials available. Connect a GCP integration in Settings → Integrations."
  );
}

async function queryGcpLogs(opts: AdapterQueryOptions): Promise<LogEntry[]> {
  const config = resolveGcpConfig({
    platformConfig: opts.platformConfig as Record<string, unknown> | null,
    integration: opts.integration,
  });

  if (!config.projectId) {
    throw new Error("GCP projectId is required to query Cloud Logging.");
  }

  const token = await resolveGcpAccessToken({
    integration: opts.integration,
    decryptedSecret: opts.decryptedSecret,
  });

  const filter = buildGcpLoggingFilter({
    platform: opts.platform,
    serviceName: opts.serviceName,
    config,
    startTimeMs: opts.startTimeMs,
    endTimeMs: opts.endTimeMs,
    level: opts.level,
    keyword: opts.keyword,
  });

  const res = await fetchWithTimeout(opts.logUrl || GCP_ENTRIES_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      resourceNames: [`projects/${config.projectId}`],
      filter,
      orderBy: "timestamp desc",
      pageSize: opts.limit,
    }),
  });

  if (res.status === 401 || res.status === 403) {
    throw new ProviderAuthError(
      `GCP Cloud Logging permission denied (${res.status}): grant roles/logging.viewer on project "${config.projectId}".`
    );
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(
      `GCP Cloud Logging error (${res.status}): ${errText.slice(0, 220)}`
    );
  }

  const data = (await res.json()) as { entries?: RawGcpLogEntry[] };
  return (data.entries ?? []).map((entry, idx) =>
    formatGcpLogEntry(entry, opts.serviceName, opts.platform, idx)
  );
}

export const gcpAdapter: LogProviderAdapter = {
  provider: "gcp",

  async getLiveLogs(opts) {
    return queryGcpLogs(opts);
  },

  async getLogsByTimestamp(opts) {
    return queryGcpLogs(opts);
  },

  async testConnection(opts): Promise<TestConnectionResult> {
    const started = Date.now();
    try {
      const entries = await queryGcpLogs({
        ...opts,
        startTimeMs: Date.now() - 60 * 60_000,
        endTimeMs: Date.now(),
        limit: 1,
      });
      return {
        ok: true,
        provider: "gcp",
        message:
          entries.length > 0
            ? "Connected to Google Cloud Logging and verified log read access."
            : "Connected to Google Cloud Logging (no log entries in the last hour).",
        sampleCount: entries.length,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        ok: false,
        provider: "gcp",
        authError: err instanceof ProviderAuthError,
        message:
          err instanceof Error ? err.message : "Failed to connect to GCP Cloud Logging.",
        latencyMs: Date.now() - started,
      };
    }
  },
};
