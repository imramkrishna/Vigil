import { and, desc, eq, sql } from "drizzle-orm";
import { InvalidInputError } from "../errors";
import {
  orgIntegrations,
  withOrgContext,
  type IntegrationAuthMethod,
  type IntegrationProvider,
  type IntegrationStatus,
  type OrgIntegration,
} from "../db";
import { parseServiceAccountKey } from "../logs/adapters/gcp-adapter";
import { parseCloudflareConnection } from "../logs/adapters/cloudflare-adapter";
import { parseAwsConnection } from "../logs/adapters/lambda-adapter";
import { parseRenderToken } from "../logs/adapters/render-adapter";
import { parseSshConnection } from "../logs/adapters/ssh-adapter";
import { parseVercelToken } from "../logs/adapters/vercel-adapter";
import { decryptSecret, encryptSecret } from "../security";

/** Safe public view of an integration — NEVER includes encryptedSecret or raw credentials. */
export interface PublicOrgIntegration {
  id: string;
  orgId: string;
  provider: IntegrationProvider;
  name: string;
  authMethod: IntegrationAuthMethod;
  publicConfig: Record<string, unknown>;
  status: IntegrationStatus;
  lastVerifiedAt: Date | null;
  lastError: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toPublicIntegration(row: OrgIntegration): PublicOrgIntegration {
  return {
    id: row.id,
    orgId: row.orgId,
    provider: row.provider,
    name: row.name,
    authMethod: row.authMethod,
    publicConfig: row.publicConfig ?? {},
    status: row.status,
    lastVerifiedAt: row.lastVerifiedAt,
    lastError: row.lastError,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listOrgIntegrations(orgId: string): Promise<PublicOrgIntegration[]> {
  const rows = await withOrgContext(orgId, async (tx) => {
    return tx
      .select()
      .from(orgIntegrations)
      .where(eq(orgIntegrations.orgId, orgId))
      .orderBy(desc(orgIntegrations.createdAt));
  });
  return rows.map(toPublicIntegration);
}

/** Internal-only helper: loads the full row including encryptedSecret. */
export async function getOrgIntegrationWithSecret(
  orgId: string,
  integrationId: string
): Promise<OrgIntegration | null> {
  return withOrgContext(orgId, async (tx) => {
    const [row] = await tx
      .select()
      .from(orgIntegrations)
      .where(
        and(
          eq(orgIntegrations.orgId, orgId),
          eq(orgIntegrations.id, integrationId)
        )
      )
      .limit(1);
    return row ?? null;
  });
}

/** Internal-only helper: the connection to use when a service doesn't pick one — connected first, then newest. */
export async function findDefaultOrgIntegration(
  orgId: string,
  provider: IntegrationProvider
): Promise<OrgIntegration | null> {
  return withOrgContext(orgId, async (tx) => {
    const [row] = await tx
      .select()
      .from(orgIntegrations)
      .where(
        and(
          eq(orgIntegrations.orgId, orgId),
          eq(orgIntegrations.provider, provider)
        )
      )
      .orderBy(
        desc(sql`${orgIntegrations.status} = 'connected'`),
        desc(orgIntegrations.createdAt)
      )
      .limit(1);
    return row ?? null;
  });
}

/**
 * Saves a connection. `config` holds the provider's public fields (GCP/Vercel/Render: projectId;
 * AWS: accessKeyId, region; Cloudflare: accountId; SSH: host, port, username). `secret` is the
 * provider's secret: GCP key JSON, Vercel token, Render key, AWS secret key, Cloudflare token or
 * SSH private key. It is validated, then stored encrypted.
 */
export async function createOrgIntegration(params: {
  orgId: string;
  createdBy: string | null;
  provider: IntegrationProvider;
  name: string;
  config: Record<string, unknown>;
  secret: string;
}): Promise<PublicOrgIntegration> {
  const { secret, publicConfig, authMethod } = await prepareCredentials(
    params.provider,
    params.config,
    params.secret
  );
  const { ciphertext, keyVersion } = encryptSecret(secret);

  const row = await withOrgContext(params.orgId, async (tx) => {
    const [inserted] = await tx
      .insert(orgIntegrations)
      .values({
        orgId: params.orgId,
        provider: params.provider,
        authMethod,
        name: params.name.trim(),
        publicConfig,
        encryptedSecret: ciphertext,
        keyVersion,
        createdBy: params.createdBy,
      })
      .returning();
    return inserted!;
  });

  return toPublicIntegration(row);
}

/**
 * Edits a saved connection: its name, any of its public fields, and/or its secret. Omitted
 * fields are kept. The status goes back to "pending" until re-tested.
 */
export async function updateOrgIntegration(params: {
  orgId: string;
  integrationId: string;
  name?: string;
  config?: Record<string, unknown>;
  secret?: string;
}): Promise<PublicOrgIntegration | null> {
  const current = await getOrgIntegrationWithSecret(params.orgId, params.integrationId);
  if (!current) return null;

  const changes: Partial<OrgIntegration> = {};
  const name = params.name?.trim();
  if (name) changes.name = name;

  const newConfig = Object.fromEntries(
    Object.entries(params.config ?? {}).filter(
      ([, value]) => value !== undefined && (typeof value !== "string" || value.trim() !== "")
    )
  );
  const newSecret = params.secret?.trim();
  const rescanHostKey = newConfig.rescanHostKey === true || newConfig.rescanHostKey === "true";
  const configChanged =
    rescanHostKey ||
    Object.entries(newConfig).some(
      ([key, value]) => key !== "rescanHostKey" && String(current.publicConfig[key] ?? "") !== String(value ?? "")
    );

  if (newSecret || configChanged) {
    // Re-validate everything together: the merged public fields, and the new or the current secret.
    const secret = newSecret || decryptIntegrationSecret(current) || "";
    const prepared = await prepareCredentials(
      current.provider,
      { ...current.publicConfig, ...newConfig },
      secret,
      current.publicConfig
    );
    changes.publicConfig = prepared.publicConfig;
    if (newSecret) {
      const { ciphertext, keyVersion } = encryptSecret(prepared.secret);
      changes.encryptedSecret = ciphertext;
      changes.keyVersion = keyVersion;
    }
  }
  if (Object.keys(changes).length === 0) {
    throw new InvalidInputError("Nothing to update.");
  }

  const row = await withOrgContext(params.orgId, async (tx) => {
    const [updated] = await tx
      .update(orgIntegrations)
      .set({ ...changes, status: "pending", lastError: null, updatedAt: new Date() })
      .where(
        and(
          eq(orgIntegrations.orgId, params.orgId),
          eq(orgIntegrations.id, params.integrationId)
        )
      )
      .returning();
    return updated ?? null;
  });
  return row ? toPublicIntegration(row) : null;
}

/** Validates a provider's fields and secret; returns what to store. */
async function prepareCredentials(
  provider: IntegrationProvider,
  config: Record<string, unknown>,
  secret: string,
  previous?: Record<string, unknown>
): Promise<{
  secret: string;
  authMethod: IntegrationAuthMethod;
  publicConfig: Record<string, unknown>;
}> {
  const projectId = typeof config.projectId === "string" ? config.projectId.trim() : "";
  switch (provider) {
    case "vercel":
    case "render": {
      if (!projectId) {
        throw new InvalidInputError(provider === "render" ? "Render service ID is required." : "Vercel project ID is required.");
      }
      return {
        secret: provider === "vercel" ? parseVercelToken(secret) : parseRenderToken(secret),
        authMethod: "access_token",
        publicConfig: { projectId },
      };
    }
    case "aws":
      return { ...parseAwsConnection(config, secret), authMethod: "aws_access_key" };
    case "cloudflare":
      return { ...parseCloudflareConnection(config, secret), authMethod: "access_token" };
    case "ssh":
      return { ...(await parseSshConnection(config, secret, previous)), authMethod: "ssh_key" };
    default: {
      if (!projectId) throw new InvalidInputError("GCP project ID is required.");
      const key = parseServiceAccountKey(secret);
      return {
        secret: secret.trim(),
        authMethod: "service_account_json",
        publicConfig: { projectId, clientEmail: key.client_email },
      };
    }
  }
}

export async function updateOrgIntegrationStatus(params: {
  orgId: string;
  integrationId: string;
  status: IntegrationStatus;
  lastError?: string | null;
}): Promise<PublicOrgIntegration | null> {
  const row = await withOrgContext(params.orgId, async (tx) => {
    const [updated] = await tx
      .update(orgIntegrations)
      .set({
        status: params.status,
        lastError: params.lastError ?? null,
        ...(params.status === "connected" ? { lastVerifiedAt: new Date() } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(orgIntegrations.orgId, params.orgId),
          eq(orgIntegrations.id, params.integrationId)
        )
      )
      .returning();
    return updated ?? null;
  });
  return row ? toPublicIntegration(row) : null;
}

export async function deleteOrgIntegration(
  orgId: string,
  integrationId: string
): Promise<boolean> {
  return withOrgContext(orgId, async (tx) => {
    const deleted = await tx
      .delete(orgIntegrations)
      .where(
        and(
          eq(orgIntegrations.orgId, orgId),
          eq(orgIntegrations.id, integrationId)
        )
      )
      .returning({ id: orgIntegrations.id });
    return deleted.length > 0;
  });
}

/** The decrypted GCP key or Vercel access token, or null if the row has none. */
export function decryptIntegrationSecret(row: OrgIntegration): string | null {
  return row.encryptedSecret ? decryptSecret(row.encryptedSecret) : null;
}
