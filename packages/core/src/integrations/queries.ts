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
import { parseRenderToken } from "../logs/adapters/render-adapter";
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
 * Saves a connection. GCP: `secret` is the service account JSON key. Vercel/Render: `secret` is the
 * access token or API key. Either way it is validated, then stored encrypted; `projectId` is public metadata.
 */
export async function createOrgIntegration(params: {
  orgId: string;
  createdBy: string | null;
  provider: IntegrationProvider;
  name: string;
  projectId: string;
  secret: string;
}): Promise<PublicOrgIntegration> {
  const { secret, publicConfig, authMethod } = prepareCredentials(
    params.provider,
    params.projectId,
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
 * Edits a saved connection: its name, project ID, and/or its secret (a new GCP key or Vercel
 * access token). Omitted fields are kept. The status goes back to "pending" until re-tested.
 */
export async function updateOrgIntegration(params: {
  orgId: string;
  integrationId: string;
  name?: string;
  projectId?: string;
  secret?: string;
}): Promise<PublicOrgIntegration | null> {
  const current = await getOrgIntegrationWithSecret(params.orgId, params.integrationId);
  if (!current) return null;

  const changes: Partial<OrgIntegration> = {};
  const name = params.name?.trim();
  if (name) changes.name = name;

  const newSecret = params.secret?.trim();
  const projectId = params.projectId?.trim();
  if (newSecret || projectId) {
    const publicConfig = { ...current.publicConfig };
    if (projectId) publicConfig.projectId = projectId;
    if (newSecret) {
      const prepared = prepareCredentials(
        current.provider,
        String(publicConfig.projectId ?? ""),
        newSecret
      );
      Object.assign(publicConfig, prepared.publicConfig);
      const { ciphertext, keyVersion } = encryptSecret(prepared.secret);
      changes.encryptedSecret = ciphertext;
      changes.keyVersion = keyVersion;
    }
    changes.publicConfig = publicConfig;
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

/** Validates a provider's credentials; returns what to store: the secret and its public metadata. */
function prepareCredentials(
  provider: IntegrationProvider,
  projectId: string,
  secret: string
): {
  secret: string;
  authMethod: IntegrationAuthMethod;
  publicConfig: Record<string, unknown>;
} {
  if (provider === "vercel" || provider === "render") {
    return {
      secret: provider === "vercel" ? parseVercelToken(secret) : parseRenderToken(secret),
      authMethod: "access_token",
      publicConfig: { projectId: projectId.trim() },
    };
  }
  const key = parseServiceAccountKey(secret);
  return {
    secret: secret.trim(),
    authMethod: "service_account_json",
    publicConfig: { projectId: projectId.trim(), clientEmail: key.client_email },
  };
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
