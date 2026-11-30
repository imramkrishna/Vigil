import type { DeploymentPlatform, OrgIntegration, PlatformConfig } from "../db";
import {
  decryptIntegrationSecret,
  findDefaultOrgIntegrationForProvider,
  getOrgIntegrationWithSecret,
  updateOrgIntegrationStatus,
} from "../integrations";
import { redactLogMessage } from "../security";
import { getRecentDeploys, getServiceByName } from "../services";
import { awsAdapter } from "./adapters/aws.adapter";
import { gcpAdapter } from "./adapters/gcp.adapter";
import { renderAdapter } from "./adapters/render.adapter";
import { vercelAdapter } from "./adapters/vercel.adapter";
import { vpsAdapter } from "./adapters/vps.adapter";
import {
  platformToProvider,
  ProviderAuthError,
  type AdapterQueryOptions,
  type FetchLiveLogsParams,
  type FetchLogsParams,
  type LiveLogsQuery,
  type LogEntry,
  type LogLevel,
  type LogProviderAdapter,
  type TestConnectionResult,
  type TimestampLogsQuery,
} from "./types";

export * from "./types";
export { formatGcpLogEntry, buildGcpLoggingFilter } from "./adapters/gcp.adapter";

const ADAPTERS: Record<string, LogProviderAdapter> = {
  gcp: gcpAdapter,
  aws: awsAdapter,
  render: renderAdapter,
  vercel: vercelAdapter,
  vps: vpsAdapter,
  custom: vpsAdapter,
};

async function resolveIntegrationForService(
  orgId: string,
  platform: DeploymentPlatform | null | undefined,
  integrationId: string | null | undefined
): Promise<{ integration: OrgIntegration | null; decryptedSecret: string | null }> {
  let integration: OrgIntegration | null = null;

  if (integrationId) {
    integration = await getOrgIntegrationWithSecret(orgId, integrationId);
  } else {
    const provider = platformToProvider(platform);
    if (provider && provider !== "custom") {
      integration = await findDefaultOrgIntegrationForProvider(orgId, provider);
    }
  }

  const decryptedSecret = integration
    ? decryptIntegrationSecret(integration)
    : null;

  return { integration, decryptedSecret };
}

async function dispatchServiceLogs(params: {
  orgId: string;
  service?: string;
  level?: LogLevel;
  keyword?: string;
  startTimeMs: number;
  endTimeMs: number;
  limit: number;
  liveTail: boolean;
}): Promise<LogEntry[]> {
  if (params.service?.trim()) {
    const matched = await getServiceByName(params.orgId, params.service);
    const target = matched[0];

    if (target?.platform) {
      const provider = platformToProvider(target.platform);
      const adapter = provider ? ADAPTERS[provider] : undefined;

      if (adapter) {
        const { integration, decryptedSecret } =
          await resolveIntegrationForService(
            params.orgId,
            target.platform,
            target.integrationId
          );

        const opts: AdapterQueryOptions = {
          orgId: params.orgId,
          serviceId: target.id,
          serviceName: target.name,
          platform: target.platform,
          logUrl:
            target.logUrl ??
            (target.platformConfig as { logUrl?: string } | null)?.logUrl,
          platformConfig: target.platformConfig,
          integration,
          decryptedSecret,
          startTimeMs: params.startTimeMs,
          endTimeMs: params.endTimeMs,
          level: params.level,
          keyword: params.keyword,
          limit: params.limit,
        };

        try {
          return params.liveTail
            ? await adapter.getLiveLogs(opts)
            : await adapter.getLogsByTimestamp(opts);
        } catch (err) {
          if (err instanceof ProviderAuthError && integration) {
            await updateOrgIntegrationStatus({
              orgId: params.orgId,
              integrationId: integration.id,
              status: "error",
              lastError: err.message,
            }).catch(() => {});
          }
          throw err;
        }
      }
    }
  }

  return buildCorrelatedLogs(params.orgId, {
    service: params.service,
    level: params.level,
    keyword: params.keyword,
    limit: params.limit,
    liveTail: params.liveTail,
  });
}

export async function getLiveLogs(query: LiveLogsQuery): Promise<LogEntry[]> {
  const limit = Math.min(Math.max(query.lines ?? 30, 1), 100);
  const now = Date.now();
  return dispatchServiceLogs({
    orgId: query.orgId,
    service: query.service,
    level: query.level,
    keyword: query.keyword,
    startTimeMs: now - 5 * 60_000,
    endTimeMs: now,
    limit,
    liveTail: true,
  });
}

export async function getLogsByTimestamp(
  query: TimestampLogsQuery
): Promise<LogEntry[]> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const startMs =
    query.startTime instanceof Date
      ? query.startTime.getTime()
      : Date.parse(query.startTime);
  const endMs = query.endTime
    ? query.endTime instanceof Date
      ? query.endTime.getTime()
      : Date.parse(query.endTime)
    : Date.now();

  if (Number.isNaN(startMs) || Number.isNaN(endMs) || startMs > endMs) {
    throw new Error("Invalid startTime or endTime range.");
  }

  return dispatchServiceLogs({
    orgId: query.orgId,
    service: query.service,
    level: query.level,
    keyword: query.keyword,
    startTimeMs: startMs,
    endTimeMs: endMs,
    limit,
    liveTail: false,
  });
}

export async function fetchLogs(params: FetchLogsParams): Promise<LogEntry[]> {
  const limit = Math.min(Math.max(params.limit ?? 25, 1), 100);
  const sinceMinutes = params.sinceMinutes ?? 60;
  const now = Date.now();
  return dispatchServiceLogs({
    orgId: params.orgId,
    service: params.service,
    level: params.level,
    keyword: params.keyword,
    startTimeMs: now - sinceMinutes * 60_000,
    endTimeMs: now,
    limit,
    liveTail: false,
  });
}

export async function fetchLiveLogs(
  params: FetchLiveLogsParams
): Promise<LogEntry[]> {
  const limit = Math.min(Math.max(params.lines ?? 20, 1), 100);
  const now = Date.now();
  return dispatchServiceLogs({
    orgId: params.orgId,
    service: params.service,
    level: params.level,
    startTimeMs: now - 5 * 60_000,
    endTimeMs: now,
    limit,
    liveTail: true,
  });
}

export async function testServiceLogsConnection(
  orgId: string,
  params: {
    name?: string;
    platform: DeploymentPlatform;
    integrationId?: string | null;
    logUrl?: string;
    platformConfig?: PlatformConfig | Record<string, unknown> | null;
  }
): Promise<TestConnectionResult> {
  const provider = platformToProvider(params.platform);
  const adapter = provider ? ADAPTERS[provider] : undefined;
  if (!adapter) {
    return {
      ok: false,
      provider: "custom",
      message: `Unsupported platform "${params.platform}".`,
    };
  }

  let integration: OrgIntegration | null = null;
  let decryptedSecret: string | null = null;
  try {
    const resolved = await resolveIntegrationForService(
      orgId,
      params.platform,
      params.integrationId
    );
    integration = resolved.integration;
    decryptedSecret = resolved.decryptedSecret;
  } catch (err) {
    return {
      ok: false,
      provider: adapter.provider,
      authError: true,
      message:
        err instanceof Error
          ? err.message
          : "Failed to decrypt integration credentials.",
    };
  }

  const result = await adapter.testConnection({
    orgId,
    serviceName: params.name?.trim() || "test-service",
    platform: params.platform,
    logUrl: params.logUrl,
    platformConfig: params.platformConfig,
    integration,
    decryptedSecret,
  });

  if (integration) {
    await updateOrgIntegrationStatus({
      orgId,
      integrationId: integration.id,
      status: result.ok ? "connected" : "error",
      lastError: result.ok ? null : result.message,
    }).catch(() => {});
  }

  return result;
}

export async function testIntegrationConnection(
  orgId: string,
  integrationId: string
): Promise<TestConnectionResult> {
  const integration = await getOrgIntegrationWithSecret(orgId, integrationId);
  if (!integration) {
    return {
      ok: false,
      provider: "custom",
      message: "Integration not found.",
    };
  }

  const adapter = ADAPTERS[integration.provider];
  if (!adapter) {
    return {
      ok: false,
      provider: integration.provider,
      message: `Unsupported provider "${integration.provider}".`,
    };
  }

  const platformByProvider: Record<string, DeploymentPlatform> = {
    gcp: "cloud_run",
    aws: "aws_lambda",
    render: "render",
    vercel: "vercel",
    vps: "vps",
  };

  let decryptedSecret: string | null = null;
  try {
    decryptedSecret = decryptIntegrationSecret(integration);
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Failed to decrypt integration secret.";
    await updateOrgIntegrationStatus({
      orgId,
      integrationId: integration.id,
      status: "error",
      lastError: msg,
    });
    return {
      ok: false,
      provider: integration.provider,
      authError: true,
      message: msg,
    };
  }

  const result = await adapter.testConnection({
    orgId,
    serviceName: integration.name,
    platform: platformByProvider[integration.provider] ?? "custom",
    platformConfig: integration.publicConfig,
    integration,
    decryptedSecret,
  });

  await updateOrgIntegrationStatus({
    orgId,
    integrationId: integration.id,
    status: result.ok ? "connected" : "error",
    lastError: result.ok ? null : result.message,
  });

  return result;
}

async function buildCorrelatedLogs(
  orgId: string,
  opts: {
    service?: string;
    level?: LogLevel;
    keyword?: string;
    limit: number;
    liveTail?: boolean;
  }
): Promise<LogEntry[]> {
  const deploys = await getRecentDeploys(orgId, opts.service, 5);

  const now = Date.now();
  const entries: LogEntry[] = [];

  for (const [idx, deploy] of deploys.entries()) {
    const level: LogLevel =
      deploy.status === "failed"
        ? "error"
        : deploy.status === "rolled_back"
          ? "warn"
          : "info";

    entries.push({
      id: `log-deploy-${deploy.id}`,
      timestamp: opts.liveTail
        ? new Date(now - idx * 4_000).toISOString()
        : deploy.deployedAt.toISOString(),
      service: deploy.service,
      level,
      message: redactLogMessage(
        `Deploy sha=${deploy.sha} status=${deploy.status} by ${deploy.author ?? "ci"}`
      ),
      traceId: `tr-${deploy.sha.slice(0, 8)}`,
      metadata: {
        sha: deploy.sha,
        status: deploy.status,
        configDiff: deploy.configDiff ?? {},
      },
    });
  }

  return entries
    .filter((entry) => {
      if (opts.level && entry.level !== opts.level) return false;
      if (
        opts.keyword &&
        !entry.message.toLowerCase().includes(opts.keyword.toLowerCase())
      ) {
        return false;
      }
      return true;
    })
    .slice(0, opts.limit);
}
