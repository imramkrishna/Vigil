/**
 * Vercel adapter: reads the runtime logs of a Vercel project's latest production deployment,
 * authenticated with a customer's access token. Vigil stores two things per connection: the
 * project ID and the access token. Everything else is looked up from those.
 *
 * Reading logs (queryVercelLogs) takes three steps:
 *   1. getLatestDeploymentId()  finds the project's newest production deployment.
 *   2. streamRuntimeLogs()      listens to that deployment's runtime-log stream for a few seconds.
 *   3. toLogEntry()             turns each of Vercel's logs into Vigil's LogEntry.
 *
 * The other exports are used outside that path:
 *   - queryVercelErrorLines()  the log monitor's read: error lines of one project.
 *   - checkVercelAccess()      "Test" on a saved Vercel connection.
 *   - parseVercelTarget()      validates a service's Vercel settings.
 *   - parseVercelToken()       validates a pasted access token before it is stored.
 *
 * Vercel's runtime-logs endpoint is a live stream (newline-delimited JSON), so a read listens
 * for a short window and filters what arrives, rather than querying a time range.
 */
import { randomUUID } from "node:crypto";
import type { PlatformConfig } from "../../db";
import { InvalidInputError } from "../../errors";
import type { LogEntry, LogLevel, LogQuery } from "../types";

const VERCEL_API = "https://api.vercel.com";
const REQUEST_TIMEOUT_MS = 8_000;
/** How long one read listens to the runtime-log stream. */
const STREAM_WINDOW_MS = 8_000;
/** A read stops early once it has this many lines. */
const MAX_STREAM_LINES = 1_000;

export type VercelTarget = Extract<PlatformConfig, { platform: "vercel" }>;

/** A log as the runtime-logs stream returns it, with only the fields Vigil reads. */
interface VercelLog {
  rowId?: string;
  timestampInMs?: number;
  level?: string;
  message?: string;
  source?: string;
  domain?: string;
  requestMethod?: string;
  requestPath?: string;
  responseStatusCode?: number;
  deploymentId?: string;
  projectId?: string;
}

// ─── Public API ──────────────────────────────────────────────────────

/**
 * Reads a Vercel project's recent runtime logs, newest first. `query.start`/`query.end`,
 * `level` and `keyword` filter the lines that arrive during the listening window.
 *
 * @example
 * await queryVercelLogs(token, { platform: "vercel", projectId: "prj_123" }, {
 *   start: new Date(Date.now() - 5 * 60_000), end: new Date(), level: "error", limit: 50,
 * });
 */
export async function queryVercelLogs(
  token: string,
  target: VercelTarget,
  query: LogQuery
): Promise<LogEntry[]> {
  const logs = await readProjectLogs(token, target.projectId);
  const keyword = query.keyword?.toLowerCase();
  const minRank = LEVEL_RANK[query.level ?? "debug"];

  return logs
    .map((log) => toLogEntry(log, target))
    .filter((entry) => {
      const time = new Date(entry.timestamp).getTime();
      return (
        time >= query.start.getTime() &&
        time <= query.end.getTime() &&
        LEVEL_RANK[entry.level] >= minRank &&
        (!keyword || entry.message.toLowerCase().includes(keyword))
      );
    })
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, query.limit);
}

/** The log monitor's read: error lines of one project since `start`. */
export async function queryVercelErrorLines(
  token: string,
  target: VercelTarget,
  start: Date
): Promise<LogEntry[]> {
  const logs = await readProjectLogs(token, target.projectId);
  return logs
    .map((log) => toLogEntry(log, target))
    .filter((entry) => LEVEL_RANK[entry.level] >= LEVEL_RANK.error && new Date(entry.timestamp) >= start);
}

/**
 * "Test" on a saved connection: checks the token can see the project. Returns the project's name.
 * Throws with Vercel's message on a bad token or project.
 */
export async function checkVercelAccess(token: string, projectId: string): Promise<string> {
  const res = await fetch(`${VERCEL_API}/v9/projects/${encodeURIComponent(projectId)}`, {
    headers: authHeaders(token),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw await vercelError(res, projectId);
  const project = (await res.json()) as { name?: string };
  return project.name ?? projectId;
}

/** Validates a service's Vercel settings: a project ID is all it needs. */
export function parseVercelTarget(config: unknown): VercelTarget {
  const projectId = (config as Record<string, unknown> | null | undefined)?.projectId;
  if (typeof projectId !== "string" || !projectId.trim()) {
    throw new InvalidInputError("Vercel project ID is required.");
  }
  return { platform: "vercel", projectId: projectId.trim() };
}

/** Validates a pasted access token (non-empty, no whitespace) and returns it trimmed. */
export function parseVercelToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    throw new InvalidInputError("The Vercel access token is empty or contains spaces.");
  }
  return trimmed;
}

// ─── Vercel API ──────────────────────────────────────────────────────

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 };

function authHeaders(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function vercelError(res: Response, projectId: string): Promise<InvalidInputError> {
  let detail = "";
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    detail = body.error?.message ?? "";
  } catch {
    // not JSON; fall through to the status hint
  }
  const hint =
    res.status === 401 || res.status === 403
      ? "Check the access token and its scope."
      : res.status === 404
        ? `Check the project ID "${projectId}".`
        : "";
  return new InvalidInputError(`Vercel returned ${res.status}${detail ? `: ${detail}` : ""}. ${hint}`.trim());
}

/** The newest production deployment of a project. */
async function getLatestDeploymentId(token: string, projectId: string): Promise<string> {
  const url = new URL(`${VERCEL_API}/v7/deployments`);
  url.searchParams.set("projectId", projectId);
  url.searchParams.set("target", "production");
  url.searchParams.set("limit", "1");

  const res = await fetch(url, { headers: authHeaders(token), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw await vercelError(res, projectId);
  const data = (await res.json()) as { deployments?: { uid: string }[] };
  const uid = data.deployments?.[0]?.uid;
  if (!uid) throw new InvalidInputError(`Project "${projectId}" has no production deployment yet.`);
  return uid;
}

async function readProjectLogs(token: string, projectId: string): Promise<VercelLog[]> {
  const deploymentId = await getLatestDeploymentId(token, projectId);
  return streamRuntimeLogs(token, projectId, deploymentId, STREAM_WINDOW_MS);
}

/** Listens to a deployment's runtime-log stream for `windowMs`, and returns the lines that arrived. */
async function streamRuntimeLogs(
  token: string,
  projectId: string,
  deploymentId: string,
  windowMs: number
): Promise<VercelLog[]> {
  const url = `${VERCEL_API}/v1/projects/${encodeURIComponent(projectId)}/deployments/${encodeURIComponent(
    deploymentId
  )}/runtime-logs`;
  const logs: VercelLog[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), windowMs);

  try {
    const res = await fetch(url, { headers: authHeaders(token), signal: controller.signal });
    if (!res.ok || !res.body) throw await vercelError(res, projectId);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (logs.length < MAX_STREAM_LINES) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          logs.push(JSON.parse(line) as VercelLog);
        } catch {
          // skip a partial or malformed line
        }
      }
    }
    controller.abort();
  } catch (err) {
    // Running out the listening window is the normal way a read ends.
    if (!(err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError"))) throw err;
  } finally {
    clearTimeout(timer);
  }
  return logs;
}

// ─── Mapping ─────────────────────────────────────────────────────────

function levelOf(log: VercelLog): LogLevel {
  const level = (log.level ?? "info").toLowerCase();
  if (level === "error" || level === "fatal") return "error";
  if (level === "warning" || level === "warn") return "warn";
  if (level === "debug") return "debug";
  const status = log.responseStatusCode ?? 0;
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  return "info";
}

function toLogEntry(log: VercelLog, target: VercelTarget): LogEntry {
  const request = [log.requestMethod, log.requestPath].filter(Boolean).join(" ");
  const status = log.responseStatusCode && log.responseStatusCode > 0 ? ` → ${log.responseStatusCode}` : "";
  const message = log.message?.trim() || `${request}${status}`.trim();

  return {
    id: log.rowId ?? randomUUID(),
    timestamp: new Date(log.timestampInMs ?? Date.now()).toISOString(),
    service: target.projectId, // replaced with the registered service's name by the caller
    platform: "vercel",
    level: levelOf(log),
    message,
    metadata: {
      source: log.source,
      domain: log.domain,
      request: request || undefined,
      status: log.responseStatusCode,
      deploymentId: log.deploymentId,
    },
  };
}
