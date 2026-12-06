/**
 * Render adapter: reads a Render service's logs with a customer's API key. Vigil stores two
 * things per connection: the Render service ID (`srv-…`, kept in the `projectId` field so it
 * works like the other providers) and the API key. The workspace (owner) ID that Render's logs
 * endpoint needs is looked up from the service.
 *
 * Reading logs (queryRenderLogs) takes three steps:
 *   1. getOwnerId()  asks Render which workspace owns the service.
 *   2. fetchLogs()   lists the service's logs in the time window, newest first.
 *   3. toLogEntry()  turns each of Render's logs into Vigil's LogEntry.
 *
 * The other exports are used outside that path:
 *   - queryRenderErrorLines()  the log monitor's read: error lines since a time.
 *   - checkRenderAccess()      "Test" on a saved Render connection.
 *   - parseRenderTarget()      validates a service's Render settings.
 *   - parseRenderToken()       validates a pasted API key before it is stored.
 */
import { randomUUID } from "node:crypto";
import type { PlatformConfig } from "../../db";
import { InvalidInputError } from "../../errors";
import type { LogEntry, LogLevel, LogQuery } from "../types";

const RENDER_API = "https://api.render.com/v1";
const REQUEST_TIMEOUT_MS = 8_000;
/** The most error lines one monitor read returns. */
const ERROR_LINES_PAGE_SIZE = 100;
/** Render accepts at most this many logs per request. */
const MAX_PAGE_SIZE = 100;

export type RenderTarget = Extract<PlatformConfig, { platform: "render" }>;

/** A log as Render returns it, with only the fields Vigil reads. */
interface RenderLog {
  id?: string;
  timestamp?: string;
  message?: string;
  labels?: { name: string; value: string }[];
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 };

// ─── Public API ──────────────────────────────────────────────────────

/**
 * Reads a Render service's logs, newest first.
 *
 * @example
 * await queryRenderLogs(apiKey, { platform: "render", projectId: "srv-abc123" }, {
 *   start: new Date(Date.now() - 5 * 60_000), end: new Date(), level: "error", limit: 50,
 * });
 */
export async function queryRenderLogs(
  apiKey: string,
  target: RenderTarget,
  query: LogQuery
): Promise<LogEntry[]> {
  const ownerId = await getOwnerId(apiKey, target.projectId);
  const minRank = LEVEL_RANK[query.level ?? "debug"];
  // Level and keyword are filtered here, so ask for a full page to leave room for what's dropped.
  const logs = await fetchLogs(apiKey, ownerId, target.projectId, query.start, query.end, MAX_PAGE_SIZE, query.keyword);
  return logs
    .map((log) => toLogEntry(log, target))
    .filter((entry) => LEVEL_RANK[entry.level] >= minRank)
    .slice(0, query.limit);
}

/** The log monitor's read: error lines of one service since `start`. */
export async function queryRenderErrorLines(
  apiKey: string,
  target: RenderTarget,
  start: Date
): Promise<LogEntry[]> {
  const ownerId = await getOwnerId(apiKey, target.projectId);
  const logs = await fetchLogs(apiKey, ownerId, target.projectId, start, new Date(), ERROR_LINES_PAGE_SIZE);
  return logs.map((log) => toLogEntry(log, target)).filter((entry) => LEVEL_RANK[entry.level] >= LEVEL_RANK.error);
}

/** "Test" on a saved connection: checks the key can see the service. Returns the service's name. */
export async function checkRenderAccess(apiKey: string, serviceId: string): Promise<string> {
  const service = await getService(apiKey, serviceId);
  return service.name ?? serviceId;
}

/** Validates a service's Render settings: a service ID is all it needs. */
export function parseRenderTarget(config: unknown): RenderTarget {
  const id = (config as Record<string, unknown> | null | undefined)?.projectId;
  if (typeof id !== "string" || !id.trim()) {
    throw new InvalidInputError("Render service ID is required.");
  }
  return { platform: "render", projectId: id.trim() };
}

/** Validates a pasted API key (non-empty, no whitespace) and returns it trimmed. */
export function parseRenderToken(token: string): string {
  const trimmed = token.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    throw new InvalidInputError("The Render API key is empty or contains spaces.");
  }
  return trimmed;
}

// ─── Render API ──────────────────────────────────────────────────────

async function renderGet(apiKey: string, url: URL | string, serviceId: string): Promise<Response> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (res.ok) return res;

  let detail = "";
  try {
    const body = (await res.json()) as { message?: string };
    detail = body.message ?? "";
  } catch {
    // not JSON; fall through to the status hint
  }
  const hint =
    res.status === 401 || res.status === 403
      ? "Check the API key."
      : res.status === 404
        ? `Check the service ID "${serviceId}".`
        : "";
  throw new InvalidInputError(`Render returned ${res.status}${detail ? `: ${detail}` : ""}. ${hint}`.trim());
}

async function getService(apiKey: string, serviceId: string): Promise<{ name?: string; ownerId?: string }> {
  const res = await renderGet(apiKey, `${RENDER_API}/services/${encodeURIComponent(serviceId)}`, serviceId);
  return (await res.json()) as { name?: string; ownerId?: string };
}

async function getOwnerId(apiKey: string, serviceId: string): Promise<string> {
  const { ownerId } = await getService(apiKey, serviceId);
  if (!ownerId) throw new InvalidInputError(`Render didn't return a workspace for service "${serviceId}".`);
  return ownerId;
}

async function fetchLogs(
  apiKey: string,
  ownerId: string,
  serviceId: string,
  start: Date,
  end: Date,
  limit: number,
  keyword?: string
): Promise<RenderLog[]> {
  const url = new URL(`${RENDER_API}/logs`);
  url.searchParams.set("ownerId", ownerId);
  url.searchParams.append("resource", serviceId);
  url.searchParams.set("startTime", start.toISOString());
  url.searchParams.set("endTime", end.toISOString());
  url.searchParams.set("direction", "backward");
  url.searchParams.set("limit", String(limit));
  if (keyword) url.searchParams.append("text", keyword);

  const res = await renderGet(apiKey, url, serviceId);
  const body = (await res.json()) as { logs?: RenderLog[] };
  return body.logs ?? [];
}

// ─── Mapping ─────────────────────────────────────────────────────────

const ERROR_TEXT = /(error|exception)([^a-z_]|$)|(^|[^a-z])(fatal|panic|uncaught|unhandled)([^a-z]|$)|out of memory/i;

function labelOf(log: RenderLog, name: string): string | undefined {
  return log.labels?.find((label) => label.name === name)?.value;
}

function levelOf(log: RenderLog): LogLevel {
  switch (labelOf(log, "level")?.toLowerCase()) {
    case "debug":
      return "debug";
    case "warn":
    case "warning":
      return "warn";
    case "error":
      return "error";
    case "fatal":
    case "critical":
      return "fatal";
    case "info":
      return "info";
  }
  const status = Number(labelOf(log, "statusCode") ?? 0);
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  // No level label: plain-text output, so judge by the first line (indented lines are stack frames).
  const message = log.message ?? "";
  return !/^\s/.test(message) && ERROR_TEXT.test(message) ? "error" : "info";
}

function toLogEntry(log: RenderLog, target: RenderTarget): LogEntry {
  return {
    id: log.id ?? randomUUID(),
    timestamp: log.timestamp ?? new Date().toISOString(),
    service: target.projectId, // replaced with the registered service's name by the caller
    platform: "render",
    level: levelOf(log),
    message: log.message?.trim() ?? "",
    metadata: Object.fromEntries((log.labels ?? []).map((label) => [label.name, label.value])),
  };
}
