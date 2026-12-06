export type Severity = "SEV-1" | "SEV-2" | "SEV-3";
export type Confidence = "high" | "medium" | "low";
export type LogLevel = "debug" | "info" | "warn" | "error" | "fatal";
export type DeploymentPlatform = "cloud_run" | "gcp_vm" | "vercel" | "render";
export type IntegrationProvider = "gcp" | "vercel" | "render";
export type IntegrationStatus = "pending" | "connected" | "error";

/** Where a service's logs live: Google Cloud, or a Vercel project. */
export type PlatformConfig =
  | { platform: "cloud_run"; projectId: string; serviceName: string; region?: string }
  | { platform: "gcp_vm"; projectId: string; instanceName: string; zone?: string }
  | { platform: "vercel"; projectId: string }
  | { platform: "render"; projectId: string };

/** A saved GCP or Vercel connection. The key or token itself is never returned by the API. */
export interface OrgIntegrationRow {
  id: string;
  provider: IntegrationProvider;
  name: string;
  publicConfig: { projectId?: string; clientEmail?: string };
  status: IntegrationStatus;
  lastVerifiedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ServiceLogEntry {
  id: string;
  timestamp: string;
  service: string;
  platform?: DeploymentPlatform;
  level: LogLevel;
  message: string;
  traceId?: string;
  metadata?: Record<string, unknown>;
}

export interface Citation {
  sourceId: string;
  title: string;
  sourceUrl?: string;
  snippet: string;
}

export interface Hypothesis {
  cause: string;
  /** 0–1, or a percentage from older responses. */
  confidence: number;
  evidence: string;
}

export interface SuggestedFix {
  title: string;
  description: string;
  commandOrPatch?: string;
  priority: "P0" | "P1" | "P2";
}

export interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** Display time, e.g. "10:42". */
  createdAt: string;
  confidence?: Confidence;
  grounded?: boolean;
  /** Steps the agent ran (tool calls). */
  timeline?: string[];
  citations?: Citation[];
  hypotheses?: Hypothesis[];
  suggestedFixes?: SuggestedFix[];
}

export interface ServiceRegistrationPayload {
  name: string;
  integrationId: string | null;
  tier: 1 | 2 | 3;
  owner: string;
  slackChannel: string;
  repoUrl: string;
  githubBranch: string;
  platform: DeploymentPlatform;
  platformConfig: Record<string, string>;
  monitoringEnabled: boolean;
}
