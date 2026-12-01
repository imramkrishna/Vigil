import { and, desc, eq, sql } from "drizzle-orm";
import {
  orgIntegrations,
  withOrgContext,
  type IntegrationAuthMethod,
  type IntegrationProvider,
  type IntegrationStatus,
  type OrgIntegration,
} from "../db";
import { parseServiceAccountKey } from "../logs/adapters/gcp-adapter";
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
  orgId: string
): Promise<OrgIntegration | null> {
  return withOrgContext(orgId, async (tx) => {
    const [row] = await tx
      .select()
      .from(orgIntegrations)
      .where(eq(orgIntegrations.orgId, orgId))
      .orderBy(
        desc(sql`${orgIntegrations.status} = 'connected'`),
        desc(orgIntegrations.createdAt)
      )
      .limit(1);
    return row ?? null;
  });
}

/** Saves a GCP connection. The service account key is validated, then stored encrypted. */
export async function createOrgIntegration(params: {
  orgId: string;
  createdBy: string | null;
  name: string;
  projectId: string;
  serviceAccountKey: string;
}): Promise<PublicOrgIntegration> {
  const key = parseServiceAccountKey(params.serviceAccountKey);
  const { ciphertext, keyVersion } = encryptSecret(params.serviceAccountKey.trim());

  const row = await withOrgContext(params.orgId, async (tx) => {
    const [inserted] = await tx
      .insert(orgIntegrations)
      .values({
        orgId: params.orgId,
        provider: "gcp",
        authMethod: "service_account_json",
        name: params.name.trim(),
        publicConfig: {
          projectId: params.projectId.trim(),
          clientEmail: key.client_email,
        },
        encryptedSecret: ciphertext,
        keyVersion,
        createdBy: params.createdBy,
      })
      .returning();
    return inserted!;
  });

  return toPublicIntegration(row);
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

/** The decrypted service account key, or null if the row has none. */
export function decryptIntegrationSecret(row: OrgIntegration): string | null {
  return row.encryptedSecret ? decryptSecret(row.encryptedSecret) : null;
}
