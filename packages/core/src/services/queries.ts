import { and, desc, eq, ilike, sql } from "drizzle-orm";
import {
  account,
  members,
  opsDeploys,
  opsServices,
  orgIntegrations,
  withOrgContext,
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
}) {
  return withOrgContext(params.orgId, async (tx) => {
    if (params.integrationId) {
      const [owned] = await tx
        .select({ id: orgIntegrations.id })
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
