import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { user } from "./auth";
import { orgs } from "./tenancy";

export const INTEGRATION_PROVIDERS = ["gcp", "vercel", "render", "aws", "cloudflare", "ssh"] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

export const INTEGRATION_AUTH_METHODS = ["service_account_json", "access_token", "aws_access_key", "ssh_key"] as const;
export type IntegrationAuthMethod = (typeof INTEGRATION_AUTH_METHODS)[number];

export const INTEGRATION_STATUSES = ["pending", "connected", "error"] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

export const orgIntegrations = pgTable(
  "org_integrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: INTEGRATION_PROVIDERS }).notNull(),
    name: text("name").notNull(),
    authMethod: text("auth_method", {
      enum: INTEGRATION_AUTH_METHODS,
    }).notNull(),
    /** Non-secret metadata. GCP: projectId, clientEmail. Vercel/Render: projectId. AWS: accessKeyId, region. Cloudflare: accountId. SSH: host, port, username, pinned knownHosts. */
    publicConfig: jsonb("public_config")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    /** The GCP key, access token / API key, AWS secret key or SSH private key, AES-256-GCM encrypted (`iv:authTag:ciphertext`). */
    encryptedSecret: text("encrypted_secret"),
    keyVersion: integer("key_version").notNull().default(1),
    status: text("status", { enum: INTEGRATION_STATUSES })
      .notNull()
      .default("pending"),
    lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdBy: uuid("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("org_integrations_org_provider_idx").on(t.orgId, t.provider),
    uniqueIndex("org_integrations_org_name_uq").on(t.orgId, t.name),
  ]
);

export type OrgIntegration = typeof orgIntegrations.$inferSelect;
export type NewOrgIntegration = typeof orgIntegrations.$inferInsert;
