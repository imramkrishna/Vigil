/**
 * Google Cloud Logging adapter: reads the logs of Cloud Run services and Compute Engine VMs,
 * authenticated with a customer's service account JSON key.
 *
 * Reading logs (queryGcpLogs) takes three steps:
 *   1. buildFilter()  turns the target and the query into a Logging query string.
 *   2. fetchLogs()    gets an access token (getAccessToken) and asks Cloud Logging for the logs.
 *   3. toLogEntry()   turns each of Google's logs into Vigil's LogEntry.
 *
 * Google's API calls a log line a "LogEntry" (its endpoint is entries:list); this file says "log".
 *
 * The other exports are used outside that path:
 *   - queryGcpErrorLines()      the log monitor's read: error lines for several services at once.
 *   - checkGcpAccess()          "Test" on a saved GCP connection.
 *   - parseServiceAccountKey()  validates a pasted key before it is stored.
 *   - parseGcpTarget()          validates a service's GCP settings.
 *
 * The examples use a Cloud Run service "checkout-api" in the project "my-proj".
 */
import { randomUUID } from "node:crypto";
import { JWT } from "google-auth-library";
import type { PlatformConfig } from "../../db";
import { InvalidInputError } from "../../errors";
import type { LogEntry, LogLevel, LogQuery } from "../types";

/** A service's settings on Google Cloud (everything but Vercel and Render). */
export type GcpTarget = Exclude<PlatformConfig, { platform: "vercel" | "render" }>;

const LIST_LOGS_URL = "https://logging.googleapis.com/v2/entries:list";
const LOGGING_READ_SCOPE = "https://www.googleapis.com/auth/logging.read";
const REQUEST_TIMEOUT_MS = 8_000;
/** The most error lines one monitor read returns, for all its services together. */
const ERROR_LINES_PAGE_SIZE = 500;
/** The label that holds a VM's name; its resource labels hold only the numeric instance ID. */
const VM_NAME_LABEL = "compute.googleapis.com/resource_name";

/** Vigil level → Cloud Logging severity. Used as a minimum when filtering. */
const LEVEL_TO_SEVERITY: Record<LogLevel, string> = {
  debug: "DEBUG",
  info: "INFO",
  warn: "WARNING",
  error: "ERROR",
  fatal: "CRITICAL",
};

/**
 * How Vigil spots an error in a line that has no severity, such as plain-text `console.error`
 * output on Cloud Run: error words like "Error:", "TypeError", "Exception", "panic" or
 * "out of memory". Written so it works both as a JavaScript and a Cloud Logging (RE2) regex.
 */
const ERROR_TEXT_PATTERN =
  "(error|exception)([^a-z_]|$)|(^|[^a-z])(fatal|panic|uncaught|unhandled)([^a-z]|$)|out of memory|memory limit|called exit";
const ERROR_TEXT = new RegExp(ERROR_TEXT_PATTERN, "i");

/**
 * Lines with no severity whose text reads like an error. Indented lines are left out: they are
 * stack-trace lines ("    at …"), so one exception counts once, not once per stack frame.
 */
const NO_SEVERITY_ERROR_FILTER =
  `(severity=DEFAULT AND NOT textPayload=~"^[[:space:]]" AND ` +
  `(textPayload=~"(?i)(${ERROR_TEXT_PATTERN})" OR jsonPayload.message=~"(?i)(${ERROR_TEXT_PATTERN})"))`;

/** Every line Vigil counts as an error: the same rules `levelOf` applies to a single line. */
const ERROR_FILTER = `(severity>=ERROR OR httpRequest.status>=500 OR ${NO_SEVERITY_ERROR_FILTER})`;
const WARN_FILTER = `(severity>=WARNING OR httpRequest.status>=400 OR ${NO_SEVERITY_ERROR_FILTER})`;

/** Cloud Logging's nine severities → Vigil's five levels. */
const SEVERITY_TO_LEVEL: Record<string, LogLevel> = {
  DEFAULT: "info",
  DEBUG: "debug",
  INFO: "info",
  NOTICE: "info",
  WARNING: "warn",
  ERROR: "error",
  CRITICAL: "fatal",
  ALERT: "fatal",
  EMERGENCY: "fatal",
};

/** The fields of a service account key file that Vigil uses. */
interface ServiceAccountKey {
  type: "service_account";
  client_email: string;
  private_key: string;
  private_key_id?: string;
}

/** A log as Cloud Logging returns it (Google's "LogEntry"), with only the fields Vigil reads. */
interface GoogleLog {
  insertId?: string;
  timestamp?: string;
  receiveTimestamp?: string;
  severity?: string;
  textPayload?: string;
  jsonPayload?: Record<string, unknown>;
  httpRequest?: HttpRequest;
  resource?: { type?: string; labels?: Record<string, string> };
  labels?: Record<string, string>;
  trace?: string;
}

interface HttpRequest {
  requestMethod?: string;
  requestUrl?: string;
  status?: number;
  latency?: string;
}

// ─── Public API ──────────────────────────────────────────────────────

/**
 * Reads a service's logs, newest first.
 *
 * @example
 * await queryGcpLogs(
 *   keyJson,
 *   { platform: "cloud_run", projectId: "my-proj", serviceName: "checkout-api" },
 *   {
 *     start: new Date("2026-12-01T10:00:00Z"),
 *     end: new Date("2026-12-01T10:05:00Z"),
 *     level: "error",
 *     limit: 50,
 *   }
 * );
 * // → [{ id: "65f2a1c0000b3e", timestamp: "2026-12-01T10:03:12Z", service: "checkout-api",
 * //      platform: "cloud_run", level: "error",
 * //      message: "HTTP 502 POST /checkout (1.2s) — payment provider timed out", … }]
 */
export async function queryGcpLogs(
  keyJson: string,
  target: GcpTarget,
  query: LogQuery
): Promise<LogEntry[]> {
  const filter = buildFilter(target, query);
  const logs = await fetchLogs(keyJson, target.projectId, filter, query.limit);
  return logs.map((log) => toLogEntry(log, target));
}

/**
 * The log monitor's read: error lines since `start` for several services in one project, with
 * one request. An error line is ERROR or above, or an HTTP 5xx. The result lines up with
 * `targets`: `result[i]` holds the lines of `targets[i]`, newest first.
 *
 * @example
 * await queryGcpErrorLines(keyJson, "my-proj", [checkoutApi, apiVm], new Date("2026-12-01T10:00:00Z"));
 * // → [
 * //     [{ id: "65f2a1c0000b3e", service: "checkout-api", level: "error", … }],  // checkout-api
 * //     [],                                                                     // api-vm-01
 * //   ]
 */
export async function queryGcpErrorLines(
  keyJson: string,
  projectId: string,
  targets: GcpTarget[],
  start: Date
): Promise<LogEntry[][]> {
  const filter = errorLinesFilter(targets, start);
  const logs = await fetchLogs(keyJson, projectId, filter, ERROR_LINES_PAGE_SIZE);
  return targets.map((target) =>
    logs.filter((log) => isFromTarget(log, target)).map((log) => toLogEntry(log, target))
  );
}

/**
 * Checks that the key can read Cloud Logging in `projectId`, by asking for one log from the
 * last hour. Resolves even when the project has no logs; throws with Google's reason when
 * access is denied.
 *
 * @example
 * await checkGcpAccess(keyJson, "my-proj");
 * // → resolves when the key works, or throws, for example:
 * //   'Cloud Logging returned 403: The caller does not have permission. Make sure the service
 * //    account has the Logs Viewer role (roles/logging.viewer) on project "my-proj".'
 */
export async function checkGcpAccess(keyJson: string, projectId: string): Promise<void> {
  const anHourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
  await fetchLogs(keyJson, projectId, `timestamp>="${anHourAgo}"`, 1);
}

/**
 * Validates a pasted service account JSON key and returns it parsed.
 *
 * @example
 * parseServiceAccountKey(
 *   '{"type":"service_account","client_email":"vigil@my-proj.iam.gserviceaccount.com","private_key":"-----BEGIN PRIVATE KEY-----\n…"}'
 * );
 * // → { type: "service_account", client_email: "vigil@my-proj.iam.gserviceaccount.com",
 * //     private_key: "-----BEGIN PRIVATE KEY-----\n…" }
 *
 * parseServiceAccountKey("hello");                      // throws: isn't valid JSON
 * parseServiceAccountKey('{"type":"authorized_user"}'); // throws: expected a service account key
 */
export function parseServiceAccountKey(keyJson: string): ServiceAccountKey {
  let key: Partial<ServiceAccountKey> | null;
  try {
    key = JSON.parse(keyJson);
  } catch {
    throw new InvalidInputError("The service account key isn't valid JSON. Paste the whole key file.");
  }
  if (key?.type !== "service_account" || !key.client_email || !key.private_key) {
    throw new InvalidInputError(
      'Expected a service account key: JSON with "type": "service_account", "client_email" and "private_key".'
    );
  }
  return key as ServiceAccountKey;
}

/**
 * Validates a service's GCP settings, from a request body or a stored row.
 * Values are trimmed, and an empty region or zone becomes undefined.
 *
 * @example
 * parseGcpTarget("cloud_run", { projectId: " my-proj ", serviceName: "checkout-api", region: "" });
 * // → { platform: "cloud_run", projectId: "my-proj", serviceName: "checkout-api", region: undefined }
 *
 * parseGcpTarget("gcp_vm", { projectId: "my-proj", instanceName: "api-vm-01", zone: "us-central1-a" });
 * // → { platform: "gcp_vm", projectId: "my-proj", instanceName: "api-vm-01", zone: "us-central1-a" }
 *
 * parseGcpTarget("gcp_vm", { projectId: "my-proj" }); // throws: VM instance name is required
 * parseGcpTarget("aws", {});                          // throws: platform must be "cloud_run" or "gcp_vm"
 */
export function parseGcpTarget(platform: unknown, config: unknown): GcpTarget {
  if (platform !== "cloud_run" && platform !== "gcp_vm") {
    throw new InvalidInputError('Platform must be "cloud_run" or "gcp_vm".');
  }

  const fields = (config ?? {}) as Record<string, unknown>;
  /** A config field as a trimmed string ("" when it is missing or not a string). */
  const read = (name: string) => {
    const value = fields[name];
    return typeof value === "string" ? value.trim() : "";
  };

  const projectId = read("projectId");
  if (!projectId) throw new InvalidInputError("GCP project ID is required.");

  if (platform === "cloud_run") {
    const serviceName = read("serviceName");
    if (!serviceName) throw new InvalidInputError("Cloud Run service name is required.");
    return { platform, projectId, serviceName, region: read("region") || undefined };
  }

  const instanceName = read("instanceName");
  if (!instanceName) throw new InvalidInputError("VM instance name is required.");
  return { platform, projectId, instanceName, zone: read("zone") || undefined };
}

// ─── Cloud Logging API ───────────────────────────────────────────────

/**
 * Asks Cloud Logging for the logs that match `filter`, newest first, in Google's format.
 * Reads only the first page, and gives up after 8 seconds.
 *
 * @example
 * await fetchLogs(keyJson, "my-proj", 'resource.type="cloud_run_revision" AND …', 50);
 * // → [{ insertId: "65f2a1c0000b3e", timestamp: "2026-12-01T10:03:12Z", severity: "ERROR", … }]
 * // → [] when nothing matches
 *
 * // When Google refuses, it throws with Google's message, for example on a 403:
 * //   'Cloud Logging returned 403: The caller does not have permission. Make sure the service
 * //    account has the Logs Viewer role (roles/logging.viewer) on project "my-proj".'
 */
async function fetchLogs(
  keyJson: string,
  projectId: string,
  filter: string,
  pageSize: number
): Promise<GoogleLog[]> {
  const token = await getAccessToken(keyJson);
  const res = await fetch(LIST_LOGS_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      resourceNames: [`projects/${projectId}`],
      filter,
      orderBy: "timestamp desc",
      pageSize,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    const reason = (googleErrorMessage(body) || res.statusText || "no details").replace(/\.$/, "");
    const hint =
      res.status === 403
        ? ` Make sure the service account has the Logs Viewer role (roles/logging.viewer) on project "${projectId}".`
        : "";
    throw new Error(`Cloud Logging returned ${res.status}: ${reason}.${hint}`);
  }

  // Google sends the logs in a field named `entries`.
  const data = (await res.json()) as { entries?: GoogleLog[] };
  return data.entries ?? [];
}

/** One client per key, so each access token is reused until it expires. */
const authClients = new Map<string, JWT>();

/**
 * An OAuth access token for the key, limited to reading logs (the logging.read scope).
 * The first call for a key asks Google for a token. Later calls reuse it until shortly
 * before it expires (about an hour), when the client fetches a new one.
 *
 * @example
 * await getAccessToken(keyJson);
 * // → "ya29.c.b0Aaek…"
 * // Throws "Google rejected the service account key: …" when Google refuses the key,
 * // for example because it was deleted in Google Cloud.
 */
async function getAccessToken(keyJson: string): Promise<string> {
  const key = parseServiceAccountKey(keyJson);
  const cacheKey = `${key.client_email}:${key.private_key_id ?? ""}`;
  let client = authClients.get(cacheKey);
  if (!client) {
    client = new JWT({
      email: key.client_email,
      key: key.private_key,
      keyId: key.private_key_id,
      scopes: [LOGGING_READ_SCOPE],
    });
    authClients.set(cacheKey, client);
  }

  const { token } = await client.getAccessToken().catch((err: unknown) => {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Google rejected the service account key: ${reason}`);
  });
  if (!token) throw new Error("Google returned no access token for the service account key.");
  return token;
}

/**
 * The readable message inside a Google API error body, or else the body's first 300 characters.
 *
 * @example
 * googleErrorMessage('{"error":{"code":403,"message":"The caller does not have permission"}}');
 * // → "The caller does not have permission"
 *
 * googleErrorMessage("<html>Bad Gateway</html>");
 * // → "<html>Bad Gateway</html>"
 */
function googleErrorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    return parsed.error?.message ?? body.slice(0, 300);
  } catch {
    return body.slice(0, 300);
  }
}

// ─── Query filter ────────────────────────────────────────────────────

/**
 * Builds a Logging query: https://cloud.google.com/logging/docs/view/logging-query-language
 * `level` is a minimum, so "error" also matches CRITICAL (see minimumLevelFilter). `keyword` is searched in text
 * payloads, JSON payloads and request URLs.
 *
 * @example
 * buildFilter(
 *   { platform: "cloud_run", projectId: "my-proj", serviceName: "checkout-api" },
 *   {
 *     start: new Date("2026-12-01T10:00:00Z"),
 *     end: new Date("2026-12-01T10:05:00Z"),
 *     level: "error",
 *     keyword: "timeout",
 *     limit: 50,
 *   }
 * );
 * // → one line, wrapped here for reading:
 * //   resource.type="cloud_run_revision" AND resource.labels.service_name="checkout-api"
 * //   AND timestamp>="2026-12-01T10:00:00.000Z" AND timestamp<="2026-12-01T10:05:00.000Z"
 * //   AND (severity>=ERROR OR httpRequest.status>=500 OR <error-looking line with no severity>)
 * //   AND (textPayload:"timeout" OR jsonPayload:"timeout" OR httpRequest.requestUrl:"timeout")
 */
function buildFilter(target: GcpTarget, query: LogQuery): string {
  const clauses = [
    ...resourceFilter(target),
    `timestamp>="${query.start.toISOString()}"`,
    `timestamp<="${query.end.toISOString()}"`,
  ];
  if (query.level) {
    clauses.push(minimumLevelFilter(query.level));
  }
  if (query.keyword) {
    const keyword = quoted(query.keyword);
    clauses.push(`(textPayload:${keyword} OR jsonPayload:${keyword} OR httpRequest.requestUrl:${keyword})`);
  }
  return clauses.join(" AND ");
}

/**
 * The filter for "this level or above". Warnings and errors also match failed requests and
 * error-looking lines with no severity, so a level filter finds what `levelOf` labels.
 */
function minimumLevelFilter(level: LogLevel): string {
  if (level === "error") return ERROR_FILTER;
  if (level === "warn") return WARN_FILTER;
  return `severity>=${LEVEL_TO_SEVERITY[level]}`;
}

/**
 * The clauses that select one Cloud Run service or VM. A VM is matched by its
 * "compute.googleapis.com/resource_name" label, because its resource labels hold only
 * the numeric instance ID.
 *
 * @example
 * resourceFilter({ platform: "cloud_run", projectId: "my-proj", serviceName: "checkout-api", region: "us-central1" });
 * // → ['resource.type="cloud_run_revision"',
 * //    'resource.labels.service_name="checkout-api"',
 * //    'resource.labels.location="us-central1"']
 *
 * resourceFilter({ platform: "gcp_vm", projectId: "my-proj", instanceName: "api-vm-01", zone: "us-central1-a" });
 * // → ['resource.type="gce_instance"',
 * //    'labels."compute.googleapis.com/resource_name"="api-vm-01"',
 * //    'resource.labels.zone="us-central1-a"']
 */
function resourceFilter(target: GcpTarget): string[] {
  if (target.platform === "cloud_run") {
    const clauses = [
      'resource.type="cloud_run_revision"',
      `resource.labels.service_name=${quoted(target.serviceName)}`,
    ];
    if (target.region) clauses.push(`resource.labels.location=${quoted(target.region)}`);
    return clauses;
  }

  const clauses = [
    'resource.type="gce_instance"',
    `labels."${VM_NAME_LABEL}"=${quoted(target.instanceName)}`,
  ];
  if (target.zone) clauses.push(`resource.labels.zone=${quoted(target.zone)}`);
  return clauses;
}

/**
 * The log monitor's filter: any of the targets, since `start`, errors only (see ERROR_FILTER).
 *
 * @example
 * errorLinesFilter([checkoutApi, apiVm], new Date("2026-12-01T10:00:00Z"));
 * // → one line, wrapped here for reading:
 * //   ((resource.type="cloud_run_revision" AND resource.labels.service_name="checkout-api")
 * //    OR (resource.type="gce_instance" AND labels."compute.googleapis.com/resource_name"="api-vm-01"))
 * //   AND timestamp>="2026-12-01T10:00:00.000Z"
 * //   AND (severity>=ERROR OR httpRequest.status>=500
 * //        OR (severity=DEFAULT AND <not indented> AND <error words in textPayload or jsonPayload.message>))
 */
function errorLinesFilter(targets: GcpTarget[], start: Date): string {
  const anyTarget = targets.map((target) => `(${resourceFilter(target).join(" AND ")})`).join(" OR ");
  return [`(${anyTarget})`, `timestamp>="${start.toISOString()}"`, ERROR_FILTER].join(" AND ");
}

/**
 * Whether a log came from this Cloud Run service or VM: the same checks as `resourceFilter`,
 * made on a log that has already been read.
 */
function isFromTarget(log: GoogleLog, target: GcpTarget): boolean {
  const resource = log.resource?.labels ?? {};
  if (target.platform === "cloud_run") {
    return (
      log.resource?.type === "cloud_run_revision" &&
      resource.service_name === target.serviceName &&
      (!target.region || resource.location === target.region)
    );
  }
  return (
    log.resource?.type === "gce_instance" &&
    log.labels?.[VM_NAME_LABEL] === target.instanceName &&
    (!target.zone || resource.zone === target.zone)
  );
}

/**
 * A user-supplied value as a quoted query string. `\` and `"` are escaped, so the value
 * can't close the string and add filter terms of its own.
 *
 * @example
 * quoted("checkout-api"); // → "checkout-api"   (quotes included)
 * quoted('say "hi"');     // → "say \"hi\""
 */
function quoted(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// ─── Normalizing logs ────────────────────────────────────────────────

/**
 * Turns one of Google's logs into Vigil's LogEntry. Missing fields fall back:
 * no insertId → a random id; no timestamp → receiveTimestamp, else now.
 *
 * @example
 * toLogEntry(
 *   {
 *     insertId: "65f2a1c0000b3e",
 *     timestamp: "2026-12-01T10:03:12Z",
 *     severity: "ERROR",
 *     httpRequest: { requestMethod: "POST", requestUrl: "/checkout", status: 502, latency: "1.2s" },
 *     jsonPayload: { message: "payment provider timed out", orderId: "o_91" },
 *     resource: { labels: { service_name: "checkout-api", location: "us-central1" } },
 *     trace: "projects/my-proj/traces/4bf92f35",
 *   },
 *   { platform: "cloud_run", projectId: "my-proj", serviceName: "checkout-api" }
 * );
 * // → {
 * //     id: "65f2a1c0000b3e",
 * //     timestamp: "2026-12-01T10:03:12Z",
 * //     service: "checkout-api",
 * //     platform: "cloud_run",
 * //     level: "error",
 * //     message: "HTTP 502 POST /checkout (1.2s) — payment provider timed out",
 * //     traceId: "projects/my-proj/traces/4bf92f35",
 * //     metadata: {
 * //       payload: { message: "payment provider timed out", orderId: "o_91" },
 * //       resource: { service_name: "checkout-api", location: "us-central1" },
 * //     },
 * //   }
 */
function toLogEntry(log: GoogleLog, target: GcpTarget): LogEntry {
  return {
    id: log.insertId ?? randomUUID(),
    timestamp: log.timestamp ?? log.receiveTimestamp ?? new Date().toISOString(),
    service: target.platform === "cloud_run" ? target.serviceName : target.instanceName,
    platform: target.platform,
    level: levelOf(log),
    message: messageOf(log),
    traceId: log.trace,
    metadata: { payload: log.jsonPayload, resource: log.resource?.labels },
  };
}

/**
 * The log's level, from its severity. An info log for a failed request is raised:
 * HTTP 5xx → "error", 4xx → "warn". A log with no severity whose text reads like an
 * error is raised to "error", so plain-text errors count without the app setting a severity.
 *
 * @example
 * levelOf({ severity: "WARNING" });                                   // → "warn"
 * levelOf({ severity: "CRITICAL" });                                  // → "fatal"
 * levelOf({ severity: "INFO", httpRequest: { status: 503 } });        // → "error"
 * levelOf({ severity: "INFO", httpRequest: { status: 404 } });        // → "warn"
 * levelOf({ textPayload: "Error :  Error: Error in /test route" });   // → "error" (no severity)
 * levelOf({ textPayload: "    at /workspace/dist/index.js:17:15" });  // → "info"  (a stack-trace line)
 * levelOf({});                                                        // → "info"  (no severity = DEFAULT)
 */
function levelOf(log: GoogleLog): LogLevel {
  const level = SEVERITY_TO_LEVEL[log.severity ?? "DEFAULT"] ?? "info";
  const status = log.httpRequest?.status ?? 0;
  if (level !== "info") return level;
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  if ((log.severity ?? "DEFAULT") === "DEFAULT" && readsLikeError(log)) return "error";
  return "info";
}

/** Whether a log's first line has error words and isn't indented (see ERROR_TEXT_PATTERN). */
function readsLikeError(log: GoogleLog): boolean {
  const message = log.jsonPayload?.message;
  const text = log.textPayload ?? (typeof message === "string" ? message : "");
  return !/^\s/.test(text) && ERROR_TEXT.test(text);
}

/**
 * One readable line: the request summary and the payload text, joined by " — ".
 *
 * @example
 * messageOf({ textPayload: "Listening on port 8080" });
 * // → "Listening on port 8080"
 *
 * messageOf({
 *   httpRequest: { status: 502, requestMethod: "POST", requestUrl: "/checkout", latency: "1.2s" },
 *   jsonPayload: { message: "payment provider timed out" },
 * });
 * // → "HTTP 502 POST /checkout (1.2s) — payment provider timed out"
 *
 * messageOf({}); // → "(empty log entry)"
 */
function messageOf(log: GoogleLog): string {
  const request = log.httpRequest ? describeRequest(log.httpRequest) : "";
  const payload = log.textPayload?.trim() || payloadText(log.jsonPayload);
  return [request, payload].filter(Boolean).join(" — ") || "(empty log entry)";
}

/**
 * A one-line summary of an HTTP request log.
 *
 * @example
 * describeRequest({ status: 502, requestMethod: "POST", requestUrl: "/checkout", latency: "1.2s" });
 * // → "HTTP 502 POST /checkout (1.2s)"
 *
 * describeRequest({ requestMethod: "GET", requestUrl: "/health" });
 * // → "HTTP GET /health"
 */
function describeRequest(req: HttpRequest): string {
  const summary = [req.status ? `HTTP ${req.status}` : "HTTP", req.requestMethod, req.requestUrl]
    .filter(Boolean)
    .join(" ");
  return req.latency ? `${summary} (${req.latency})` : summary;
}

/**
 * The text of a JSON log: its `message` (or `msg`) field, or else the whole payload as JSON.
 *
 * @example
 * payloadText({ message: "payment provider timed out", orderId: "o_91" }); // → "payment provider timed out"
 * payloadText({ msg: "db pool exhausted" });                                // → "db pool exhausted"
 * payloadText({ event: "retry", attempt: 3 });                              // → '{"event":"retry","attempt":3}'
 * payloadText(undefined);                                                   // → ""
 */
function payloadText(payload: Record<string, unknown> | undefined): string {
  if (!payload || Object.keys(payload).length === 0) return "";
  const text = payload.message ?? payload.msg;
  return typeof text === "string" ? text : JSON.stringify(payload);
}
