import type { IntegrationProvider, OpsService, OrgIntegration, PlatformConfig } from "../db";
import { InvalidInputError } from "../errors";
import {
  decryptIntegrationSecret,
  findDefaultOrgIntegration,
  getOrgIntegrationWithSecret,
  updateOrgIntegrationStatus,
  type PublicOrgIntegration,
} from "../integrations";
import { getServiceByName } from "../services";
import {
  checkGcpAccess,
  parseGcpTarget,
  queryGcpErrorLines,
  queryGcpLogs,
  type GcpTarget,
} from "./adapters/gcp-adapter";
import {
  checkVercelAccess,
  parseVercelTarget,
  queryVercelErrorLines,
  queryVercelLogs,
  type VercelTarget,
} from "./adapters/vercel-adapter";
import type { ConnectionTestResult, LogEntry, LogLevel } from "./types";

export * from "./types";
export { parseGcpTarget } from "./adapters/gcp-adapter";
export { parseVercelTarget } from "./adapters/vercel-adapter";

/** Validates a service's platform and its settings (GCP or Vercel). */
export function parsePlatformTarget(platform: unknown, config: unknown): PlatformConfig {
  return platform === "vercel" ? parseVercelTarget(config) : parseGcpTarget(platform, config);
}

/** Which kind of connection a platform's logs are read with. */
export function providerOf(platform: unknown): IntegrationProvider {
  return platform === "vercel" ? "vercel" : "gcp";
}

/** With no start time, a query covers the last 5 minutes (a live tail). */
const TAIL_WINDOW_MS = 5 * 60_000;
/**
 * The log monitor counts error lines from this many recent minutes (Spec 14). Each run reads
 * the whole window fresh from Cloud Logging, so nothing is kept between runs.
 */
export const MONITOR_WINDOW_MINUTES = 5;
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

/** Reads a registered service's logs (Google Cloud Logging or Vercel), newest first. */
export async function queryServiceLogs(query: ServiceLogsQuery): Promise<LogEntry[]> {
  const end = query.end ?? new Date();
  const start = query.start ?? new Date(end.getTime() - TAIL_WINDOW_MS);
  if (!isValidDate(start) || !isValidDate(end) || start > end) {
    throw new InvalidInputError("startTime and endTime must be valid timestamps, with startTime first.");
  }

  const service = await findService(query.orgId, query.service);
  const target = parsePlatformTarget(service.platform, service.platformConfig);
  const credential = await loadCredential(query.orgId, service.integrationId, providerOf(target.platform));
  const logQuery = {
    start,
    end,
    level: query.level,
    keyword: query.keyword?.trim() || undefined,
    limit: clampLimit(query.limit),
  };

  if (target.platform === "vercel") {
    const logs = await queryVercelLogs(credential, target, logQuery);
    return logs.map((log) => ({ ...log, service: service.name }));
  }
  return queryGcpLogs(credential, target, logQuery);
}

/**
 * The log monitor's read (Spec 14): error lines from the last 5 minutes for each service, keyed
 * by service ID. Services that share a GCP connection and project are read with one request.
 * A group that fails to read is logged and left out, so a read error never opens an incident.
 */
export async function readErrorLines(
  orgId: string,
  services: OpsService[]
): Promise<Map<string, LogEntry[]>> {
  const start = new Date(Date.now() - MONITOR_WINDOW_MINUTES * 60_000);
  const linesByService = new Map<string, LogEntry[]>();

  for (const group of groupByConnectionAndProject(services)) {
    try {
      const credential = await loadCredential(orgId, group.integrationId, group.provider);
      if (group.provider === "vercel") {
        // One project per target: read it once and share the lines among its services.
        const lines = await queryVercelErrorLines(credential, group.services[0]!.target as VercelTarget, start);
        console.log(`[Monitor] Read ${lines.length} error lines for Vercel project ${group.projectId} (org ${orgId})`);
        for (const service of group.services) {
          linesByService.set(service.id, lines.map((line) => ({ ...line, service: service.name })));
        }
        continue;
      }
      const targets = group.services.map((service) => service.target as GcpTarget);
      const lines = await queryGcpErrorLines(credential, group.projectId, targets, start);
      console.log(`[Monitor] Read ${lines.flat().length} error lines for project ${group.projectId} (org ${orgId})`);
      group.services.forEach((service, i) => linesByService.set(service.id, lines[i] ?? []));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error(`[Monitor] Couldn't read logs for project ${group.projectId} (org ${orgId}): ${reason}`);
    }
  }
  return linesByService;
}

interface ServiceGroup {
  provider: IntegrationProvider;
  /** Null uses the org's default connection for the provider. */
  integrationId: string | null;
  projectId: string;
  services: { id: string; name: string; target: PlatformConfig }[];
}

/** Services grouped by the connection and project their logs are read with. */
function groupByConnectionAndProject(services: OpsService[]): ServiceGroup[] {
  const groups = new Map<string, ServiceGroup>();
  for (const service of services) {
    if (!service.platformConfig) continue; // saved before logs were set up
    const target = parsePlatformTarget(service.platform, service.platformConfig);
    const provider = providerOf(target.platform);
    const key = `${provider}/${service.integrationId ?? "default"}/${target.projectId}`;
    const group = groups.get(key) ?? {
      provider,
      integrationId: service.integrationId,
      projectId: target.projectId,
      services: [],
    };
    group.services.push({ id: service.id, name: service.name, target });
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** "Test connection" in the Add service dialog: reads the last hour of logs for unsaved settings. */
export async function testServiceConnection(
  orgId: string,
  integrationId: string | null,
  target: PlatformConfig
): Promise<ConnectionTestResult> {
  return toTestResult(async () => {
    const credential = await loadCredential(orgId, integrationId, providerOf(target.platform));
    if (target.platform === "vercel") {
      const name = await checkVercelAccess(credential, target.projectId);
      return `Connected to Vercel project "${name}".`;
    }
    const end = new Date();
    const start = new Date(end.getTime() - 60 * 60_000);
    const logs = await queryGcpLogs(credential, target, { start, end, limit: 1 });

    if (logs.length > 0) return "Connected. Found recent logs for this service.";
    const fields = target.platform === "cloud_run" ? "service name and region" : "instance name and zone";
    return `Connected, but there are no logs in the last hour. Check the ${fields}.`;
  });
}

/** "Test" on a saved connection: checks its key or token works for its project, and records the result. */
export async function testIntegrationConnection(
  orgId: string,
  integrationId: string
): Promise<{ result: ConnectionTestResult; integration: PublicOrgIntegration | null }> {
  const row = await getOrgIntegrationWithSecret(orgId, integrationId);
  if (!row) {
    return { result: { ok: false, message: "Connection not found." }, integration: null };
  }

  const projectId = String(row.publicConfig.projectId ?? "");
  const result = await toTestResult(async () => {
    if (row.provider === "vercel") {
      const name = await checkVercelAccess(requireKey(row), projectId);
      return `Connected. The token can access Vercel project "${name}".`;
    }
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

/**
 * The decrypted key or token of the service's connection, or of the org's default one for the
 * provider. A connection of another provider (a GCP key on a Vercel service) is refused.
 */
async function loadCredential(
  orgId: string,
  integrationId: string | null,
  provider: IntegrationProvider
): Promise<string> {
  const integration = integrationId
    ? await getOrgIntegrationWithSecret(orgId, integrationId)
    : await findDefaultOrgIntegration(orgId, provider);
  if (!integration) {
    throw new InvalidInputError(
      provider === "vercel"
        ? "No Vercel connection found. Add a project ID and access token in Settings → Integrations."
        : "No GCP connection found. Add a service account key in Settings → Integrations."
    );
  }
  if (integration.provider !== provider) {
    throw new InvalidInputError(
      `Connection "${integration.name}" is a ${integration.provider} connection, but this service needs a ${provider} one.`
    );
  }
  return requireKey(integration);
}

function requireKey(integration: OrgIntegration): string {
  const secret = decryptIntegrationSecret(integration);
  if (!secret) {
    throw new InvalidInputError(
      `Connection "${integration.name}" has no ${integration.provider === "vercel" ? "access token" : "service account key"}. Update it in Settings → Integrations.`
    );
  }
  return secret;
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
