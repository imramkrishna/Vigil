/**
 * Cloudflare Workers adapter: reads a Worker's logs from Workers Logs (Cloudflare's observability
 * data), authenticated with an API token. Vigil stores the account ID (public metadata) and the
 * API token (encrypted). A service stores the Worker's script name (in `projectId`).
 *
 * Cloudflare keeps Worker logs only when Workers Logs is on for the Worker
 * (`[observability] enabled = true` in wrangler.toml), so an empty result usually means it's off.
 * The token needs the account-level "Workers Observability" permission.
 *
 * Reading logs takes two steps: runQuery() asks the telemetry query endpoint for events in the
 * window, and toLogEntry() turns each event into Vigil's LogEntry.
 */
import { randomUUID } from "node:crypto";
import type { PlatformConfig } from "../../db";
import { InvalidInputError } from "../../errors";
import type { Connection, LogEntry, LogLevel, LogQuery } from "../types";

const CF_API = "https://api.cloudflare.com/client/v4";
const REQUEST_TIMEOUT_MS = 10_000;
const MONITOR_PAGE_SIZE = 200;
const QUERY_PAGE_SIZE = 200;
const ACCOUNT_ID_PATTERN = /^[0-9a-f]{32}$/i;
const SCRIPT_NAME_PATTERN = /^[A-Za-z0-9._-]{1,63}$/;

export type CloudflareTarget = Extract<PlatformConfig, { platform: "cloudflare_worker" }>;

/** An event from the telemetry query, with only the fields Vigil reads. */
interface TelemetryEvent {
  timestamp?: number;
  source?: unknown;
  $metadata?: { id?: string; message?: string; level?: string; error?: string; service?: string };
  $workers?: { outcome?: string; eventType?: string; requestId?: string };
  event?: {
    request?: { method?: string; url?: string };
    response?: { status?: number };
  };
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 };

// ─── Public API ──────────────────────────────────────────────────────

/**
 * Reads a Worker's logs, newest first.
 *
 * @example
 * await queryCloudflareLogs(
 *   { secret: "cfut_…", publicConfig: { accountId: "023e105f4ecef8ad9ca31a8372d0c353" } },
 *   { platform: "cloudflare_worker", projectId: "checkout-worker" },
 *   { start, end, level: "error", limit: 50 }
 * );
 */
export async function queryCloudflareLogs(
  connection: Connection,
  target: CloudflareTarget,
  query: LogQuery
): Promise<LogEntry[]> {
  const events = await runQuery(connection, target.projectId, query.start, query.end, QUERY_PAGE_SIZE);
  const keyword = query.keyword?.toLowerCase();
  const minRank = LEVEL_RANK[query.level ?? "debug"];
  return events
    .map((event) => toLogEntry(event, target))
    .filter(
      (entry) =>
        LEVEL_RANK[entry.level] >= minRank && (!keyword || entry.message.toLowerCase().includes(keyword))
    )
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, query.limit);
}

/** The log monitor's read: error lines of one Worker since `start`. */
export async function queryCloudflareErrorLines(
  connection: Connection,
  target: CloudflareTarget,
  start: Date
): Promise<LogEntry[]> {
  const events = await runQuery(connection, target.projectId, start, new Date(), MONITOR_PAGE_SIZE);
  return events.map((event) => toLogEntry(event, target)).filter((entry) => LEVEL_RANK[entry.level] >= LEVEL_RANK.error);
}

/** "Test" on a saved connection: the token can query Workers Logs in the account. */
export async function checkCloudflareConnection(connection: Connection): Promise<string> {
  const end = new Date();
  await runQuery(connection, null, new Date(end.getTime() - 60 * 60_000), end, 1);
  return `Cloudflare account ${String(connection.publicConfig.accountId ?? "").slice(0, 8)}…`;
}

/** "Test connection" for a service: reads the Worker's last hour. Empty means Workers Logs is likely off. */
export async function checkCloudflareTarget(connection: Connection, target: CloudflareTarget): Promise<string> {
  const end = new Date();
  const events = await runQuery(connection, target.projectId, new Date(end.getTime() - 60 * 60_000), end, 1);
  if (events.length === 0) {
    throw new InvalidInputError(
      `Connected, but Workers Logs has no events for "${target.projectId}" in the last hour. Check the script name, and that observability is enabled for the Worker.`
    );
  }
  return `Worker "${target.projectId}" (found recent logs)`;
}

/** Validates a service's Cloudflare settings: the Worker's script name. */
export function parseCloudflareTarget(config: unknown): CloudflareTarget {
  const name = (config as Record<string, unknown> | null | undefined)?.projectId;
  if (typeof name !== "string" || !name.trim()) throw new InvalidInputError("Worker script name is required.");
  if (!SCRIPT_NAME_PATTERN.test(name.trim())) {
    throw new InvalidInputError("Worker script names use letters, numbers, dots, hyphens and underscores.");
  }
  return { platform: "cloudflare_worker", projectId: name.trim() };
}

/** Validates a Cloudflare connection's fields and returns what to store. */
export function parseCloudflareConnection(
  config: Record<string, unknown>,
  secret: string
): { secret: string; publicConfig: Record<string, unknown> } {
  const accountId = typeof config.accountId === "string" ? config.accountId.trim() : "";
  const token = secret.trim();
  if (!ACCOUNT_ID_PATTERN.test(accountId)) {
    throw new InvalidInputError("The account ID is a 32-character hex string (Cloudflare dashboard → Workers → Overview).");
  }
  if (!token || /\s/.test(token)) throw new InvalidInputError("The API token is empty or contains spaces.");
  return { secret: token, publicConfig: { accountId } };
}

// ─── Cloudflare API ──────────────────────────────────────────────────

/** Events in [start, end], newest first, optionally for one Worker. */
async function runQuery(
  connection: Connection,
  scriptName: string | null,
  start: Date,
  end: Date,
  limit: number
): Promise<TelemetryEvent[]> {
  const accountId = String(connection.publicConfig.accountId ?? "");
  if (!ACCOUNT_ID_PATTERN.test(accountId)) {
    throw new InvalidInputError("The Cloudflare connection has no valid account ID. Edit it in Settings.");
  }

  const filters = scriptName
    ? [{ key: "$metadata.service", operation: "eq", type: "string", value: scriptName }]
    : [];
  const res = await fetch(`${CF_API}/accounts/${accountId}/workers/observability/telemetry/query`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${connection.secret}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      queryId: `vigil-${randomUUID()}`,
      view: "events",
      limit,
      timeframe: { from: start.getTime(), to: end.getTime() },
      parameters: { datasets: ["cloudflare-workers"], filters },
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const body = (await res.json().catch(() => ({}))) as {
    success?: boolean;
    errors?: { message?: string }[];
    result?: { events?: { events?: TelemetryEvent[] } | TelemetryEvent[] };
  };
  if (!res.ok || body.success === false) {
    const detail = body.errors?.map((e) => e.message).filter(Boolean).join("; ") ?? "";
    const hint =
      res.status === 401 || res.status === 403
        ? "Check the API token and that it has the Workers Observability permission."
        : res.status === 404
          ? "Check the account ID."
          : "";
    throw new InvalidInputError(`Cloudflare returned ${res.status}${detail ? `: ${detail}` : ""}. ${hint}`.trim());
  }

  const events = body.result?.events;
  return Array.isArray(events) ? events : (events?.events ?? []);
}

// ─── Mapping ─────────────────────────────────────────────────────────

const LEVELS: Record<string, LogLevel> = {
  debug: "debug",
  log: "info",
  info: "info",
  warn: "warn",
  warning: "warn",
  error: "error",
  fatal: "fatal",
};

function messageOf(event: TelemetryEvent): string {
  const meta = event.$metadata;
  if (meta?.message) return meta.message;
  if (meta?.error) return meta.error;
  const source = event.source;
  if (typeof source === "string") return source;
  if (source && typeof source === "object") {
    const text = (source as Record<string, unknown>).message;
    return typeof text === "string" ? text : JSON.stringify(source);
  }
  const req = event.event?.request;
  const status = event.event?.response?.status;
  if (req?.method || req?.url) {
    return `${[req.method, req.url].filter(Boolean).join(" ")}${status ? ` → ${status}` : ""}`;
  }
  return "";
}

function levelOf(event: TelemetryEvent): LogLevel {
  const outcome = event.$workers?.outcome;
  if (outcome && outcome !== "ok" && outcome !== "canceled") return "error"; // exception, exceededCpu, …
  const explicit = LEVELS[(event.$metadata?.level ?? "").toLowerCase()];
  if (explicit && explicit !== "info") return explicit;
  const status = event.event?.response?.status ?? 0;
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  return explicit ?? "info";
}

function toLogEntry(event: TelemetryEvent, target: CloudflareTarget): LogEntry {
  return {
    id: event.$metadata?.id ?? randomUUID(),
    timestamp: new Date(event.timestamp ?? Date.now()).toISOString(),
    service: target.projectId, // replaced with the registered service's name by the caller
    platform: "cloudflare_worker",
    level: levelOf(event),
    message: messageOf(event).trim() || `Worker ${event.$workers?.outcome ?? "event"}`,
    traceId: event.$workers?.requestId,
    metadata: { outcome: event.$workers?.outcome, eventType: event.$workers?.eventType },
  };
}
