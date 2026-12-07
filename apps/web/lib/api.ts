import type {
  Citation,
  Confidence,
  DeploymentPlatform,
  Hypothesis,
  IntegrationProvider,
  LogLevel,
  OrgIntegrationRow,
  PlatformConfig,
  ServiceLogEntry,
  ServiceRegistrationPayload,
  Severity,
  SuggestedFix,
} from "../types/vigil";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

export interface AuthUser {
  userId: string;
  email: string;
  name: string;
  orgId: string;
  orgName: string;
  role: "viewer" | "responder" | "lead" | "admin";
  githubConnected?: boolean;
}

export interface DocumentRow {
  id: string;
  name: string;
  sourceUrl: string;
  status: "pending" | "indexed" | "failed";
  errorMessage?: string | null;
  createdAt: string;
  indexedAt?: string | null;
}

export type IncidentStatus = "investigating" | "monitoring" | "resolved";

export interface IncidentRow {
  id: string;
  title: string;
  severity: Severity;
  status: IncidentStatus;
  openedAt: string;
  resolvedAt?: string | null;
  serviceId: string | null;
  /** The linked service's name; null when none is linked. */
  serviceName: string | null;
  /** The chat the incident was opened from, if any. */
  conversationId: string | null;
}

/** A registered service: where its logs and code live, and who owns it. */
export interface ServiceRow {
  id: string;
  name: string;
  tier: number;
  owner: string | null;
  slackChannel: string | null;
  repoUrl: string | null;
  githubBranch: string | null;
  /** The GCP connection that reads its logs; null uses the org's default. */
  integrationId: string | null;
  /** Null for services saved before logs were set up. */
  platformConfig: PlatformConfig | null;
  /** Vigil watches its logs and opens incidents automatically. */
  monitoringEnabled: boolean;
}

export interface DeployRow {
  service: string;
  sha: string;
  author: string | null;
  deployedAt: string;
  /** Commit message (GitHub commits only). */
  message?: string;
  status: string;
  configDiff?: {
    message?: string;
    stats?: { additions?: number; deletions?: number };
  } | null;
}

export interface ConversationRow {
  id: string;
  threadId: string;
  title: string;
  messageCount: number;
  lastMessagePreview?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationMessageRow {
  id: string;
  role: "user" | "assistant";
  content: string;
  confidence?: Confidence | null;
  grounded?: boolean | null;
  metadata?: {
    timeline?: string[];
    citations?: Citation[];
    hypotheses?: Hypothesis[];
    suggestedFixes?: SuggestedFix[];
  } | null;
  createdAt: string;
}

/** The result shown next to a "Test connection" button. */
export interface ConnectionTestResult {
  ok: boolean;
  message: string;
}

/** What POST /api/incidents returns after an evaluation runs. */
export interface EvaluationResult {
  incident: IncidentRow;
  conversationId: string;
  threadId: string;
  title: string;
  answer: string;
  confidence: Confidence;
  citations: Citation[];
  hypotheses: Hypothesis[];
  suggestedFixes: SuggestedFix[];
  timeline: string[];
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...init?.headers,
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || data?.message || `Request failed (${res.status})`);
  }
  return data as T;
}

function post<T>(path: string, body?: unknown) {
  return apiFetch<T>(path, { method: "POST", body: JSON.stringify(body ?? {}) });
}

// ─── Auth & session ──────────────────────────────────────────────────

export async function getMe(): Promise<AuthUser | null> {
  try {
    const res = await apiFetch<{ user: AuthUser }>("/api/me");
    return res.user;
  } catch {
    return null;
  }
}

export function signInEmail(email: string, password: string) {
  return post("/api/auth/sign-in/email", { email, password });
}

export function signUpEmail(name: string, email: string, password: string) {
  return post("/api/auth/sign-up/email", { name, email, password });
}

/** Starts a GitHub OAuth flow and sends the browser to GitHub. */
async function startGitHubOAuth(path: string, returnTo: string) {
  const { url } = await post<{ url?: string }>(path, {
    provider: "github",
    callbackURL: `${window.location.origin}${returnTo}`,
  });
  if (url) window.location.href = url;
}

export function signInWithGitHub() {
  return startGitHubOAuth("/api/auth/sign-in/social", "/dashboard");
}

/** Links GitHub to the signed-in account (falls back to signing in), then returns to Settings. */
export async function connectGitHubAccount() {
  try {
    await startGitHubOAuth("/api/auth/link-social", "/dashboard?tab=settings");
  } catch {
    await signInWithGitHub();
  }
}

export async function signOut() {
  try {
    await post("/api/auth/sign-out");
  } catch {
    // Already signed out or offline; the redirect to /login still happens.
  }
}

// ─── Runbooks ────────────────────────────────────────────────────────

export async function listDocs(): Promise<DocumentRow[]> {
  const res = await apiFetch<{ documents: DocumentRow[] }>("/api/docs");
  return res.documents ?? [];
}

export function uploadDocPdf(file: File) {
  const form = new FormData();
  form.append("file", file);
  return apiFetch<{ documentId: string; documentUrl: string }>("/api/docs/upload", {
    method: "POST",
    body: form,
  });
}

export function deleteDoc(id: string) {
  return apiFetch(`/api/docs/${id}`, { method: "DELETE" });
}

// ─── Services, logs & deploys ────────────────────────────────────────

export async function listServices(): Promise<ServiceRow[]> {
  const res = await apiFetch<{ services: ServiceRow[] }>("/api/ops/services");
  return res.services ?? [];
}

export function registerService(payload: ServiceRegistrationPayload) {
  return post("/api/ops/services", payload);
}

/** Deletes a service. Its incidents are kept, without the link. Admins and leads only. */
export function deleteService(id: string) {
  return apiFetch(`/api/ops/services/${id}`, { method: "DELETE" });
}

export function testServiceLogs(payload: {
  platform: DeploymentPlatform;
  integrationId: string | null;
  platformConfig: Record<string, string>;
}) {
  return post<ConnectionTestResult>("/api/ops/services/test-logs", payload);
}

/** Reads a service's logs. Without `startTime`, the API returns the last 5 minutes. */
export async function fetchServiceLogs(params: {
  service: string;
  startTime?: string;
  endTime?: string;
  level?: LogLevel;
  keyword?: string;
  limit?: number;
}): Promise<ServiceLogEntry[]> {
  const query = new URLSearchParams({ service: params.service });
  if (params.startTime) query.set("startTime", params.startTime);
  if (params.endTime) query.set("endTime", params.endTime);
  if (params.level) query.set("level", params.level);
  if (params.keyword) query.set("keyword", params.keyword);
  if (params.limit) query.set("limit", String(params.limit));

  const res = await apiFetch<{ logs: ServiceLogEntry[] }>(`/api/ops/logs?${query}`);
  return res.logs ?? [];
}

export async function listDeploys(): Promise<DeployRow[]> {
  const res = await apiFetch<{ deploys: DeployRow[] }>("/api/ops/deploys");
  return res.deploys ?? [];
}

// ─── Connections ─────────────────────────────────────────────────

export async function listIntegrations(): Promise<OrgIntegrationRow[]> {
  const res = await apiFetch<{ integrations: OrgIntegrationRow[] }>("/api/ops/integrations");
  return res.integrations ?? [];
}

/**
 * Saves a connection, then tests it. `config` holds the provider's public fields and `secret`
 * its secret (GCP key JSON, token, API key, AWS secret key, or SSH private key).
 */
export function createIntegration(payload: {
  provider: IntegrationProvider;
  name: string;
  config: Record<string, string>;
  secret: string;
}) {
  return post<{ integration: OrgIntegrationRow; testResult: ConnectionTestResult }>(
    "/api/ops/integrations",
    payload
  );
}

/** Renames a connection, changes its fields, or replaces its secret; then re-tests it. */
export function updateIntegration(
  id: string,
  payload: { name?: string; config?: Record<string, string | boolean>; secret?: string }
) {
  return apiFetch<{ integration: OrgIntegrationRow; testResult: ConnectionTestResult }>(
    `/api/ops/integrations/${id}`,
    { method: "PATCH", body: JSON.stringify(payload) }
  );
}

export function testIntegration(id: string) {
  return post<{ result: ConnectionTestResult; integration: OrgIntegrationRow | null }>(
    `/api/ops/integrations/${id}/test`
  );
}

export function deleteIntegration(id: string) {
  return apiFetch(`/api/ops/integrations/${id}`, { method: "DELETE" });
}

// ─── Incidents & evaluations ─────────────────────────────────────────

export async function listIncidents(): Promise<IncidentRow[]> {
  const res = await apiFetch<{ incidents: IncidentRow[] }>("/api/incidents");
  return res.incidents ?? [];
}

/**
 * Runs a failure evaluation. A chat's first evaluation opens an incident; pass the
 * chat's `conversationId` to add a follow-up to it. `serviceId` links the incident to a service.
 */
export function createIncident(params: {
  title: string;
  severity: Severity;
  symptomSummary: string;
  conversationId?: string;
  serviceId?: string;
}) {
  return post<EvaluationResult>("/api/incidents", params);
}

/** Marks an incident resolved, or reopens it, and returns it updated. */
export async function updateIncidentStatus(id: string, status: IncidentStatus): Promise<IncidentRow> {
  const res = await apiFetch<{ incident: IncidentRow }>(`/api/incidents/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  return res.incident;
}

// ─── Chat history ────────────────────────────────────────────────────

export async function listChats(): Promise<ConversationRow[]> {
  const res = await apiFetch<{ conversations: ConversationRow[] }>("/api/chats");
  return res.conversations ?? [];
}

export async function createChat(): Promise<ConversationRow> {
  const res = await post<{ conversation: ConversationRow }>("/api/chats");
  return res.conversation;
}

export function getChat(conversationId: string) {
  return apiFetch<{
    conversation: ConversationRow;
    messages: ConversationMessageRow[];
    /** The incident the chat is about; null until its first evaluation. */
    incident: IncidentRow | null;
  }>(`/api/chats/${conversationId}`);
}

export function renameChat(conversationId: string, title: string) {
  return apiFetch(`/api/chats/${conversationId}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  });
}

export function deleteChat(conversationId: string) {
  return apiFetch(`/api/chats/${conversationId}`, { method: "DELETE" });
}

export function clearChats() {
  return apiFetch("/api/chats", { method: "DELETE" });
}
