import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { orgIntegrations, type IntegrationProvider } from "./integrations";
import { orgs } from "./tenancy";

export const DEPLOYMENT_PLATFORMS = ["cloud_run", "gcp_vm", "vercel", "render", "lambda", "cloudflare_worker", "vps"] as const;
export type DeploymentPlatform = (typeof DEPLOYMENT_PLATFORMS)[number];

/** Where a service's logs live: Google Cloud Logging, or a Vercel project. */
export type PlatformConfig =
  | {
      platform: "cloud_run";
      projectId: string;
      serviceName: string;
      region?: string;
    }
  | {
      platform: "gcp_vm";
      projectId: string;
      instanceName: string;
      zone?: string;
    }
  | {
      platform: "vercel";
      projectId: string;
    }
  | {
      platform: "render";
      /** The Render service ID (`srv-…`). Named projectId so every provider's target has one. */
      projectId: string;
    }
  | {
      platform: "lambda";
      /** The Lambda function name. */
      projectId: string;
      /** Overrides the connection's region. */
      region?: string;
    }
  | {
      platform: "cloudflare_worker";
      /** The Worker's script name. */
      projectId: string;
    }
  | {
      platform: "vps";
      /** A systemd unit name, or an absolute log file path. */
      projectId: string;
    };

/** Which kind of connection a platform's logs are read with. */
export function providerOfPlatform(platform: unknown): IntegrationProvider {
  switch (platform) {
    case "vercel":
      return "vercel";
    case "render":
      return "render";
    case "lambda":
      return "aws";
    case "cloudflare_worker":
      return "cloudflare";
    case "vps":
      return "ssh";
    default:
      return "gcp";
  }
}

export const opsServices = pgTable(
  "ops_services",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    integrationId: uuid("integration_id").references(() => orgIntegrations.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    tier: integer("tier").notNull().default(1),
    owner: text("owner"),
    slackChannel: text("slack_channel"),
    repoUrl: text("repo_url"),
    githubBranch: text("github_branch").default("main"),
    platform: text("platform", { enum: DEPLOYMENT_PLATFORMS }),
    platformConfig: jsonb("platform_config").$type<PlatformConfig>(),
    /** Watch this service's logs and open incidents automatically (Spec 14). */
    monitoringEnabled: boolean("monitoring_enabled").notNull().default(false),
  },
  (t) => [
    uniqueIndex("ops_services_org_name_uq").on(t.orgId, t.name),
    index("ops_services_org_idx").on(t.orgId),
  ]
);

export const opsDeploys = pgTable(
  "ops_deploys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => orgs.id, { onDelete: "cascade" }),
    service: text("service").notNull(),
    sha: text("sha").notNull(),
    author: text("author"),
    configDiff: jsonb("config_diff").$type<Record<string, unknown>>(),
    status: text("status", { enum: ["success", "failed", "rolled_back"] })
      .notNull()
      .default("success"),
    deployedAt: timestamp("deployed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("ops_deploys_org_service_time_idx").on(
      t.orgId,
      t.service,
      t.deployedAt
    ),
  ]
);

export type OpsService = typeof opsServices.$inferSelect;
export type NewOpsService = typeof opsServices.$inferInsert;
export type OpsDeploy = typeof opsDeploys.$inferSelect;
export type NewOpsDeploy = typeof opsDeploys.$inferInsert;
