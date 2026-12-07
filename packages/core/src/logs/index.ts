import {
  providerOfPlatform,
  type IntegrationProvider,
  type OpsService,
  type OrgIntegration,
  type PlatformConfig,
} from "../db";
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
  checkCloudflareConnection,
  checkCloudflareTarget,
  parseCloudflareTarget,
  queryCloudflareErrorLines,
  queryCloudflareLogs,
  type CloudflareTarget,
} from "./adapters/cloudflare-adapter";
import {
  checkAwsConnection,
  checkLambdaTarget,
  parseLambdaTarget,
  queryLambdaErrorLines,
  queryLambdaLogs,
  type LambdaTarget,
} from "./adapters/lambda-adapter";
import {
  checkRenderAccess,
  parseRenderTarget,
  queryRenderErrorLines,
  queryRenderLogs,
  type RenderTarget,
} from "./adapters/render-adapter";
import {
  checkSshConnection,
  checkSshTarget,
  parseVpsTarget,
  querySshErrorLines,
  querySshLogs,
  type VpsTarget,
} from "./adapters/ssh-adapter";
import {
  checkVercelAccess,
  parseVercelTarget,
  queryVercelErrorLines,
  queryVercelLogs,
  type VercelTarget,
} from "./adapters/vercel-adapter";
import type { Connection, ConnectionTestResult, LogEntry, LogLevel, LogQuery } from "./types";

export * from "./types";
export { parseGcpTarget } from "./adapters/gcp-adapter";

/**
 * Every provider except GCP reads logs through an entry in this table. GCP is different (key
 * file, several platforms), so it has its own branches below. To add a provider: write its
 * adapter, add its platform to the schema, and add an entry here.
 */
type ExternalProvider = Exclude<IntegrationProvider, "gcp">;
interface ExternalAdapter {
  label: string;
  /** What the secret is called in messages. */
  credentialName: string;
  parseTarget(config: unknown): PlatformConfig;
  queryLogs(connection: Connection, target: PlatformConfig, query: LogQuery): Promise<LogEntry[]>;
  queryErrorLines(connection: Connection, target: PlatformConfig, start: Date): Promise<LogEntry[]>;
  /** The saved connection works. Throws if not; returns what it reached. */
  checkConnection(connection: Connection): Promise<string>;
  /** A service's settings work with the connection. Throws if not; returns what it reached. */
  checkTarget(connection: Connection, target: PlatformConfig): Promise<string>;
}

/** Vercel and Render store the project / service ID on the connection itself. */
const connectionResourceId = (connection: Connection) => String(connection.publicConfig.projectId ?? "");

const EXTERNAL_ADAPTERS: Record<ExternalProvider, ExternalAdapter> = {
  vercel: {
    label: "Vercel",
    credentialName: "access token",
    parseTarget: parseVercelTarget,
    queryLogs: (c, target, query) => queryVercelLogs(c.secret, target as VercelTarget, query),
    queryErrorLines: (c, target, start) => queryVercelErrorLines(c.secret, target as VercelTarget, start),
    checkConnection: async (c) => `Vercel project "${await checkVercelAccess(c.secret, connectionResourceId(c))}"`,
    checkTarget: async (c, target) => `Vercel project "${await checkVercelAccess(c.secret, target.projectId)}"`,
  },
  render: {
    label: "Render",
    credentialName: "API key",
    parseTarget: parseRenderTarget,
    queryLogs: (c, target, query) => queryRenderLogs(c.secret, target as RenderTarget, query),
    queryErrorLines: (c, target, start) => queryRenderErrorLines(c.secret, target as RenderTarget, start),
    checkConnection: async (c) => `Render service "${await checkRenderAccess(c.secret, connectionResourceId(c))}"`,
    checkTarget: async (c, target) => `Render service "${await checkRenderAccess(c.secret, target.projectId)}"`,
  },
  aws: {
    label: "AWS",
    credentialName: "secret access key",
    parseTarget: parseLambdaTarget,
    queryLogs: (c, target, query) => queryLambdaLogs(c, target as LambdaTarget, query),
    queryErrorLines: (c, target, start) => queryLambdaErrorLines(c, target as LambdaTarget, start),
    checkConnection: checkAwsConnection,
    checkTarget: (c, target) => checkLambdaTarget(c, target as LambdaTarget),
  },
  cloudflare: {
    label: "Cloudflare",
    credentialName: "API token",
    parseTarget: parseCloudflareTarget,
    queryLogs: (c, target, query) => queryCloudflareLogs(c, target as CloudflareTarget, query),
    queryErrorLines: (c, target, start) => queryCloudflareErrorLines(c, target as CloudflareTarget, start),
    checkConnection: checkCloudflareConnection,
    checkTarget: (c, target) => checkCloudflareTarget(c, target as CloudflareTarget),
  },
  ssh: {
    label: "VPS",
    credentialName: "private key",
    parseTarget: parseVpsTarget,
    queryLogs: (c, target, query) => querySshLogs(c, target as VpsTarget, query),
    queryErrorLines: (c, target, start) => querySshErrorLines(c, target as VpsTarget, start),
    checkConnection: checkSshConnection,
    checkTarget: (c, target) => checkSshTarget(c, target as VpsTarget),
  },
};

function externalAdapterOf(provider: IntegrationProvider): ExternalAdapter | null {
  return provider === "gcp" ? null : EXTERNAL_ADAPTERS[provider];
}

/** Validates a service's platform and its settings. */
export function parsePlatformTarget(platform: unknown, config: unknown): PlatformConfig {
  return externalAdapterOf(providerOf(platform))?.parseTarget(config) ?? parseGcpTarget(platform, config);
}

/** Which kind of connection a platform's logs are read with. */
export function providerOf(platform: unknown): IntegrationProvider {
  return providerOfPlatform(platform);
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

/** Reads a registered service's logs (Google Cloud Logging, Vercel, Render, Lambda, Cloudflare or a VPS), newest first. */
export async function queryServiceLogs(query: ServiceLogsQuery): Promise<LogEntry[]> {
  const end = query.end ?? new Date();
  const start = query.start ?? new Date(end.getTime() - TAIL_WINDOW_MS);
  if (!isValidDate(start) || !isValidDate(end) || start > end) {
    throw new InvalidInputError("startTime and endTime must be valid timestamps, with startTime first.");
  }

  const service = await findService(query.orgId, query.service);
  const target = parsePlatformTarget(service.platform, service.platformConfig);
  const connection = await loadConnection(query.orgId, service.integrationId, providerOf(target.platform));
  const logQuery = {
    start,
    end,
    level: query.level,
    keyword: query.keyword?.trim() || undefined,
    limit: clampLimit(query.limit),
  };

  const adapter = externalAdapterOf(providerOf(target.platform));
  if (adapter) {
    const logs = await adapter.queryLogs(connection, target, logQuery);
    return logs.map((log) => ({ ...log, service: service.name }));
  }
  return queryGcpLogs(connection.secret, target as GcpTarget, logQuery);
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
      const connection = await loadConnection(orgId, group.integrationId, group.provider);
      const adapter = externalAdapterOf(group.provider);
      if (adapter) {
        // One resource per target: read it once and share the lines among its services.
        const lines = await adapter.queryErrorLines(connection, group.services[0]!.target, start);
        console.log(`[Monitor] Read ${lines.length} error lines for ${adapter.label} ${group.projectId} (org ${orgId})`);
        for (const service of group.services) {
          linesByService.set(service.id, lines.map((line) => ({ ...line, service: service.name })));
        }
        continue;
      }
      const targets = group.services.map((service) => service.target as GcpTarget);
      const lines = await queryGcpErrorLines(connection.secret, group.projectId, targets, start);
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
    const region = "region" in target ? (target.region ?? "") : "";
    const key = `${provider}/${service.integrationId ?? "default"}/${target.projectId}/${region}`;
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
    const connection = await loadConnection(orgId, integrationId, providerOf(target.platform));
    const adapter = externalAdapterOf(providerOf(target.platform));
    if (adapter) {
      const reached = await adapter.checkTarget(connection, target);
      return `Connected to ${reached}.`;
    }
    const end = new Date();
    const start = new Date(end.getTime() - 60 * 60_000);
    const logs = await queryGcpLogs(connection.secret, target as GcpTarget, { start, end, limit: 1 });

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
    const adapter = externalAdapterOf(row.provider);
    if (adapter) {
      const reached = await adapter.checkConnection(toConnection(row));
      return `Connected. The ${adapter.credentialName} works for ${reached}.`;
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
async function loadConnection(
  orgId: string,
  integrationId: string | null,
  provider: IntegrationProvider
): Promise<Connection> {
  const adapter = externalAdapterOf(provider);
  const integration = integrationId
    ? await getOrgIntegrationWithSecret(orgId, integrationId)
    : await findDefaultOrgIntegration(orgId, provider);
  if (!integration) {
    throw new InvalidInputError(
      adapter
        ? `No ${adapter.label} connection found. Add its ID and ${adapter.credentialName} in Settings → Integrations.`
        : "No GCP connection found. Add a service account key in Settings → Integrations."
    );
  }
  if (integration.provider !== provider) {
    throw new InvalidInputError(
      `Connection "${integration.name}" is a ${integration.provider} connection, but this service needs a ${provider} one.`
    );
  }
  return toConnection(integration);
}

function toConnection(integration: OrgIntegration): Connection {
  return { secret: requireKey(integration), publicConfig: integration.publicConfig ?? {} };
}

function requireKey(integration: OrgIntegration): string {
  const secret = decryptIntegrationSecret(integration);
  if (!secret) {
    throw new InvalidInputError(
      `Connection "${integration.name}" has no ${externalAdapterOf(integration.provider)?.credentialName ?? "service account key"} saved. Update it in Settings → Integrations.`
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
