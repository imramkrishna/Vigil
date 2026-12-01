import type { OrgIntegration, PlatformConfig } from "../db";
import { InvalidInputError } from "../errors";
import {
  decryptIntegrationSecret,
  findDefaultOrgIntegration,
  getOrgIntegrationWithSecret,
  updateOrgIntegrationStatus,
  type PublicOrgIntegration,
} from "../integrations";
import { getServiceByName } from "../services";
import { checkGcpAccess, parseGcpTarget, queryGcpLogs } from "./adapters/gcp-adapter";
import type { ConnectionTestResult, LogEntry, LogLevel } from "./types";

export * from "./types";
export { parseGcpTarget } from "./adapters/gcp-adapter";

/** With no start time, a query covers the last 5 minutes (a live tail). */
const TAIL_WINDOW_MS = 5 * 60_000;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export interface ServiceLogsQuery {
  orgId: string;
  /** Registered service name (exact, case-insensitive). */
  service: string;
  /** Defaults to 5 minutes before `end`. */
  start?: Date;
  /** Defaults to now. */
  end?: Date;
  level?: LogLevel;
  keyword?: string;
  /** 1–100, default 50. */
  limit?: number;
}

/** Reads a registered service's logs from Google Cloud Logging, newest first. */
export async function queryServiceLogs(query: ServiceLogsQuery): Promise<LogEntry[]> {
  const end = query.end ?? new Date();
  const start = query.start ?? new Date(end.getTime() - TAIL_WINDOW_MS);
  if (!isValidDate(start) || !isValidDate(end) || start > end) {
    throw new InvalidInputError("startTime and endTime must be valid timestamps, with startTime first.");
  }

  const service = await findService(query.orgId, query.service);
  const target = parseGcpTarget(service.platform, service.platformConfig);
  const keyJson = await loadServiceAccountKey(query.orgId, service.integrationId);

  return queryGcpLogs(keyJson, target, {
    start,
    end,
    level: query.level,
    keyword: query.keyword?.trim() || undefined,
    limit: clampLimit(query.limit),
  });
}

/** "Test connection" in the Add service dialog: reads the last hour of logs for unsaved settings. */
export async function testServiceConnection(
  orgId: string,
  integrationId: string | null,
  target: PlatformConfig
): Promise<ConnectionTestResult> {
  return toTestResult(async () => {
    const keyJson = await loadServiceAccountKey(orgId, integrationId);
    const end = new Date();
    const start = new Date(end.getTime() - 60 * 60_000);
    const logs = await queryGcpLogs(keyJson, target, { start, end, limit: 1 });

    if (logs.length > 0) return "Connected. Found recent logs for this service.";
    const fields = target.platform === "cloud_run" ? "service name and region" : "instance name and zone";
    return `Connected, but there are no logs in the last hour. Check the ${fields}.`;
  });
}

/** "Test" on a saved GCP connection: checks its key can read logs in its project, and records the result. */
export async function testIntegrationConnection(
  orgId: string,
  integrationId: string
): Promise<{ result: ConnectionTestResult; integration: PublicOrgIntegration | null }> {
  const row = await getOrgIntegrationWithSecret(orgId, integrationId);
  if (!row) {
    return { result: { ok: false, message: "GCP connection not found." }, integration: null };
  }

  const projectId = String(row.publicConfig.projectId ?? "");
  const result = await toTestResult(async () => {
    await checkGcpAccess(requireKey(row), projectId);
    return `Connected. The key can read logs in project "${projectId}".`;
  });

  const integration = await updateOrgIntegrationStatus({
    orgId,
    integrationId,
    status: result.ok ? "connected" : "error",
    lastError: result.ok ? null : result.message,
  });
  return { result, integration };
}

// ─── Helpers ─────────────────────────────────────────────────────────

/** The service with exactly this name, or an error that lists similar names. */
async function findService(orgId: string, name: string) {
  const candidates = await getServiceByName(orgId, name);
  const wanted = name.trim().toLowerCase();
  const service = candidates.find((candidate) => candidate.name.toLowerCase() === wanted);
  if (service) return service;

  const similar = candidates.map((candidate) => candidate.name).join(", ");
  throw new InvalidInputError(
    similar ? `Service "${name}" not found. Similar services: ${similar}.` : `Service "${name}" not found.`
  );
}

/** The decrypted key of the service's GCP connection, or of the org's default one. */
async function loadServiceAccountKey(orgId: string, integrationId: string | null): Promise<string> {
  const integration = integrationId
    ? await getOrgIntegrationWithSecret(orgId, integrationId)
    : await findDefaultOrgIntegration(orgId);
  if (!integration) {
    throw new InvalidInputError("No GCP connection found. Add a service account key in Settings → Integrations.");
  }
  return requireKey(integration);
}

function requireKey(integration: OrgIntegration): string {
  const key = decryptIntegrationSecret(integration);
  if (!key) {
    throw new InvalidInputError(
      `GCP connection "${integration.name}" has no service account key. Delete it and add it again with a JSON key.`
    );
  }
  return key;
}

/** Runs a check; its return value is the success message, and a thrown error the failure message. */
async function toTestResult(check: () => Promise<string>): Promise<ConnectionTestResult> {
  try {
    return { ok: true, message: await check() };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

function clampLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_LIMIT);
}

function isValidDate(date: Date): boolean {
  return !Number.isNaN(date.getTime());
}
