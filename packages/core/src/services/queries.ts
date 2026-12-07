import { and, desc, eq, getTableColumns, ilike, sql } from "drizzle-orm";
import {
  account,
  db,
  incidents,
  members,
  opsDeploys,
  opsServices,
  orgIntegrations,
  orgs,
  withOrgContext,
  providerOfPlatform,
  type PlatformConfig,
} from "../db";
import { InvalidInputError } from "../errors";

export async function getOrgGitHubToken(
  orgId: string
): Promise<string | undefined> {
  try {
    return await withOrgContext(orgId, async (tx) => {
      const [row] = await tx
        .select({ accessToken: account.accessToken })
        .from(account)
        .innerJoin(members, eq(members.userId, account.userId))
        .where(
          and(eq(members.orgId, orgId), eq(account.providerId, "github"))
        )
        .limit(1);

      return row?.accessToken ?? undefined;
    });
  } catch {
    return undefined;
  }
}

/** Up to 5 services whose name contains `serviceName` (case-insensitive), exact match first. */
export async function getServiceByName(orgId: string, serviceName: string) {
  const name = serviceName.trim();
  return withOrgContext(orgId, async (tx) => {
    return tx
      .select()
      .from(opsServices)
      .where(
        and(
          eq(opsServices.orgId, orgId),
          ilike(opsServices.name, `%${name}%`)
        )
      )
      .orderBy(desc(sql`lower(${opsServices.name}) = lower(${name})`), opsServices.name)
      .limit(5);
  });
}

export async function getRecentDeploys(
  orgId: string,
  serviceName?: string,
  limit = 10
) {
  return withOrgContext(orgId, async (tx) => {
    if (serviceName?.trim()) {
      return tx
        .select()
        .from(opsDeploys)
        .where(
          and(
            eq(opsDeploys.orgId, orgId),
            ilike(opsDeploys.service, `%${serviceName.trim()}%`)
          )
        )
        .orderBy(desc(opsDeploys.deployedAt))
        .limit(limit);
    }

    return tx
      .select()
      .from(opsDeploys)
      .where(eq(opsDeploys.orgId, orgId))
      .orderBy(desc(opsDeploys.deployedAt))
      .limit(limit);
  });
}

export async function getOpsServiceById(orgId: string, serviceId: string) {
  return withOrgContext(orgId, async (tx) => {
    const [row] = await tx
      .select()
      .from(opsServices)
      .where(and(eq(opsServices.id, serviceId), eq(opsServices.orgId, orgId)))
      .limit(1);
    return row ?? null;
  });
}

/** Deletes a service; its incidents stay, without the link. False if it didn't exist. */
export async function deleteOpsService(orgId: string, serviceId: string): Promise<boolean> {
  return withOrgContext(orgId, async (tx) => {
    const deleted = await tx
      .delete(opsServices)
      .where(and(eq(opsServices.id, serviceId), eq(opsServices.orgId, orgId)))
      .returning({ id: opsServices.id });
    return deleted.length > 0;
  });
}

export async function listOpsServices(orgId: string) {
  return withOrgContext(orgId, async (tx) => {
    return tx
      .select()
      .from(opsServices)
      .where(eq(opsServices.orgId, orgId))
      .orderBy(opsServices.tier, opsServices.name);
  });
}

/**
 * The org's services with log monitoring turned on (Spec 14), each with the time its last
 * incident was resolved. The monitor ignores errors from before that: a person dealt with them.
 */
export async function listMonitoredServices(orgId: string) {
  return withOrgContext(orgId, async (tx) => {
    return tx
      .select({
        ...getTableColumns(opsServices),
        lastResolvedAt: sql<Date | null>`(
          select max(${incidents.resolvedAt}) from ${incidents}
          where ${incidents.serviceId} = ${opsServices.id}
        )`.mapWith(incidents.resolvedAt),
      })
      .from(opsServices)
      .where(and(eq(opsServices.orgId, orgId), eq(opsServices.monitoringEnabled, true)));
  });
}

export type MonitoredService = Awaited<ReturnType<typeof listMonitoredServices>>[number];

/** Every org's ID. `orgs` has no row-level security, so this needs no org context. */
export async function listOrgIds(): Promise<string[]> {
  const rows = await db.select({ id: orgs.id }).from(orgs);
  return rows.map((row) => row.id);
}

const PROVIDER_LABELS = {
  gcp: "GCP",
  vercel: "Vercel",
  render: "Render",
  aws: "AWS",
  cloudflare: "Cloudflare",
  ssh: "VPS (SSH)",
} as const;

export async function upsertOpsService(params: {
  orgId: string;
  integrationId: string | null;
  name: string;
  tier?: number;
  owner?: string;
  slackChannel?: string;
  repoUrl?: string;
  githubBranch?: string;
  platformConfig: PlatformConfig;
  monitoringEnabled?: boolean;
}) {
  return withOrgContext(params.orgId, async (tx) => {
    if (params.integrationId) {
      const [owned] = await tx
        .select({ id: orgIntegrations.id, provider: orgIntegrations.provider })
        .from(orgIntegrations)
        .where(
          and(
            eq(orgIntegrations.id, params.integrationId),
            eq(orgIntegrations.orgId, params.orgId)
          )
        )
        .limit(1);

      if (!owned) {
        throw new InvalidInputError(
          "Invalid integrationId: integration not found in this organization."
        );
      }
      const wanted = providerOfPlatform(params.platformConfig.platform);
      if (owned.provider !== wanted) {
        throw new InvalidInputError(`This service needs a ${wanted} connection, not a ${owned.provider} one.`);
      }
    } else if (params.monitoringEnabled) {
      // Monitoring needs a connection to read logs; with none picked, the org's default is used.
      const provider = providerOfPlatform(params.platformConfig.platform);
      const [anyConnection] = await tx
        .select({ id: orgIntegrations.id })
        .from(orgIntegrations)
        .where(
          and(
            eq(orgIntegrations.orgId, params.orgId),
            eq(orgIntegrations.provider, provider)
          )
        )
        .limit(1);

      if (!anyConnection) {
        throw new InvalidInputError(
          `Add a ${PROVIDER_LABELS[provider]} connection in Settings before turning on log monitoring.`
        );
      }
    }

    const fields = {
      integrationId: params.integrationId,
      tier: params.tier ?? 1,
      owner: params.owner ?? null,
      slackChannel: params.slackChannel ?? null,
      repoUrl: params.repoUrl ?? null,
      githubBranch: params.githubBranch ?? "main",
      platform: params.platformConfig.platform,
      platformConfig: params.platformConfig,
      monitoringEnabled: params.monitoringEnabled ?? false,
    };

    const [row] = await tx
      .insert(opsServices)
      .values({ orgId: params.orgId, name: params.name.trim(), ...fields })
      .onConflictDoUpdate({
        target: [opsServices.orgId, opsServices.name],
        set: fields,
      })
      .returning();
    return row!;
  });
}
