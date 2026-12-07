/**
 * AWS Lambda adapter: reads a function's logs from CloudWatch Logs, authenticated with an IAM
 * access key. Vigil stores the access key ID and region (public metadata) and the secret access
 * key (encrypted). A service stores the function name (in `projectId`) and, optionally, a region
 * that overrides the connection's.
 *
 * Lambda writes to the log group `/aws/lambda/<functionName>`. Reading logs takes three steps:
 *   1. filterLogEvents()  asks CloudWatch for the events in the time window (a signed request).
 *   2. toLogEntry()       turns each event into Vigil's LogEntry.
 *   3. levelOf()          works out the level from Lambda's text format, JSON logs, or error words.
 *
 * No AWS SDK is used: requests are signed with Signature Version 4 in this file, which keeps
 * the dependency list unchanged. The IAM policy needs only `logs:FilterLogEvents` and
 * `logs:DescribeLogGroups` on `arn:aws:logs:*:*:log-group:/aws/lambda/*`.
 */
import { createHash, createHmac, randomUUID } from "node:crypto";
import type { PlatformConfig } from "../../db";
import { InvalidInputError } from "../../errors";
import type { Connection, LogEntry, LogLevel, LogQuery } from "../types";

const REQUEST_TIMEOUT_MS = 8_000;
const MONITOR_PAGE_SIZE = 500;
/** A query asks for this many events, then filters by level, so a level filter has room to work. */
const QUERY_PAGE_SIZE = 300;
const REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d$/;
const FUNCTION_NAME_PATTERN = /^[A-Za-z0-9-_]{1,64}$/;

export type LambdaTarget = Extract<PlatformConfig, { platform: "lambda" }>;

interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

interface CloudWatchEvent {
  eventId?: string;
  timestamp?: number;
  message?: string;
  logStreamName?: string;
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 };

/**
 * Terms CloudWatch matches (case-sensitively) to pre-select likely error lines for the monitor,
 * so a busy function's INFO lines don't crowd the page. `levelOf` still decides each line's level.
 */
const ERROR_FILTER_PATTERN =
  '?ERROR ?error ?Error ?Exception ?exception ?FATAL ?fatal ?panic ?"Task timed out" ?"Runtime exited" ?"Out of memory" ?"signal: killed" ?"Status: error" ?"Status: timeout"';

// ─── Public API ──────────────────────────────────────────────────────

/**
 * Reads a Lambda function's logs, newest first.
 *
 * @example
 * await queryLambdaLogs(
 *   { secret: "wJalr…", publicConfig: { accessKeyId: "AKIA…", region: "us-east-1" } },
 *   { platform: "lambda", projectId: "checkout-fn" },
 *   { start, end, level: "error", limit: 50 }
 * );
 */
export async function queryLambdaLogs(
  connection: Connection,
  target: LambdaTarget,
  query: LogQuery
): Promise<LogEntry[]> {
  const creds = credentialsOf(connection, target);
  const events = await filterLogEvents(creds, {
    logGroupName: logGroupOf(target),
    startTime: query.start.getTime(),
    endTime: query.end.getTime(),
    limit: QUERY_PAGE_SIZE,
    ...(query.keyword ? { filterPattern: quoteTerm(query.keyword) } : {}),
  });
  const minRank = LEVEL_RANK[query.level ?? "debug"];
  return events
    .map((event) => toLogEntry(event, target))
    .filter((entry) => LEVEL_RANK[entry.level] >= minRank)
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, query.limit);
}

/** The log monitor's read: error lines of one function since `start`. */
export async function queryLambdaErrorLines(
  connection: Connection,
  target: LambdaTarget,
  start: Date
): Promise<LogEntry[]> {
  const creds = credentialsOf(connection, target);
  const events = await filterLogEvents(creds, {
    logGroupName: logGroupOf(target),
    startTime: start.getTime(),
    endTime: Date.now(),
    limit: MONITOR_PAGE_SIZE,
    filterPattern: ERROR_FILTER_PATTERN,
  });
  return events
    .map((event) => toLogEntry(event, target))
    .filter((entry) => LEVEL_RANK[entry.level] >= LEVEL_RANK.error);
}

/** "Test" on a saved connection: the keys are valid and can list Lambda log groups. */
export async function checkAwsConnection(connection: Connection): Promise<string> {
  const creds = credentialsOf(connection);
  await cloudWatch(creds, "DescribeLogGroups", { logGroupNamePrefix: "/aws/lambda/", limit: 1 });
  return `AWS account (${creds.region})`;
}

/** "Test connection" for a service: the function's log group exists and is readable. */
export async function checkLambdaTarget(connection: Connection, target: LambdaTarget): Promise<string> {
  const creds = credentialsOf(connection, target);
  const logGroupName = logGroupOf(target);
  const data = (await cloudWatch(creds, "DescribeLogGroups", { logGroupNamePrefix: logGroupName, limit: 5 })) as {
    logGroups?: { logGroupName?: string }[];
  };
  if (!data.logGroups?.some((group) => group.logGroupName === logGroupName)) {
    throw new InvalidInputError(
      `No CloudWatch log group "${logGroupName}" in ${creds.region}. Check the function name and region, and that the function has run at least once.`
    );
  }
  return `Lambda function "${target.projectId}" (${creds.region})`;
}

/** Validates a service's Lambda settings: the function name, and an optional region. */
export function parseLambdaTarget(config: unknown): LambdaTarget {
  const fields = (config ?? {}) as Record<string, unknown>;
  const read = (name: string) => (typeof fields[name] === "string" ? (fields[name] as string).trim() : "");
  const functionName = read("projectId");
  if (!functionName) throw new InvalidInputError("Lambda function name is required.");
  if (!FUNCTION_NAME_PATTERN.test(functionName)) {
    throw new InvalidInputError("Lambda function name can only have letters, numbers, hyphens and underscores.");
  }
  const region = read("region");
  if (region && !REGION_PATTERN.test(region)) {
    throw new InvalidInputError(`"${region}" doesn't look like an AWS region (for example us-east-1).`);
  }
  return { platform: "lambda", projectId: functionName, region: region || undefined };
}

/** Validates an AWS connection's fields and returns what to store. */
export function parseAwsConnection(
  config: Record<string, unknown>,
  secret: string
): { secret: string; publicConfig: Record<string, unknown> } {
  const read = (name: string) => (typeof config[name] === "string" ? (config[name] as string).trim() : "");
  const accessKeyId = read("accessKeyId");
  const region = read("region");
  const secretAccessKey = secret.trim();
  if (!/^[A-Z0-9]{16,128}$/.test(accessKeyId)) {
    throw new InvalidInputError("The access key ID looks wrong. It is 16–128 capital letters and numbers, like AKIA….");
  }
  if (!REGION_PATTERN.test(region)) {
    throw new InvalidInputError("Enter an AWS region, for example us-east-1.");
  }
  if (!secretAccessKey || /\s/.test(secretAccessKey)) {
    throw new InvalidInputError("The secret access key is empty or contains spaces.");
  }
  return { secret: secretAccessKey, publicConfig: { accessKeyId, region } };
}

// ─── CloudWatch Logs API ─────────────────────────────────────────────

function credentialsOf(connection: Connection, target?: LambdaTarget): AwsCredentials {
  const accessKeyId = String(connection.publicConfig.accessKeyId ?? "");
  const region = target?.region ?? String(connection.publicConfig.region ?? "");
  if (!accessKeyId || !region) {
    throw new InvalidInputError("The AWS connection is missing its access key ID or region. Edit it in Settings.");
  }
  return { accessKeyId, secretAccessKey: connection.secret, region };
}

function logGroupOf(target: LambdaTarget): string {
  return `/aws/lambda/${target.projectId}`;
}

/** A keyword as a CloudWatch filter term: quoted, so it matches literally. */
function quoteTerm(keyword: string): string {
  return `"${keyword.replace(/["\\]/g, "")}"`;
}

async function filterLogEvents(
  creds: AwsCredentials,
  params: Record<string, unknown>
): Promise<CloudWatchEvent[]> {
  const data = (await cloudWatch(creds, "FilterLogEvents", { ...params, interleaved: true })) as {
    events?: CloudWatchEvent[];
  };
  return data.events ?? [];
}

/** One signed CloudWatch Logs call (JSON protocol). */
async function cloudWatch(creds: AwsCredentials, action: string, body: unknown): Promise<unknown> {
  const host = `logs.${creds.region}.amazonaws.com`;
  const payload = JSON.stringify(body);
  const target = `Logs_20140328.${action}`;
  const headers = signRequest(creds, host, target, payload);

  const res = await fetch(`https://${host}/`, {
    method: "POST",
    headers,
    body: payload,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await res.text();
  if (res.ok) return text ? JSON.parse(text) : {};

  let detail = "";
  try {
    const err = JSON.parse(text) as { message?: string; Message?: string; __type?: string };
    detail = err.message ?? err.Message ?? err.__type ?? "";
  } catch {
    detail = text.slice(0, 200);
  }
  const hint =
    res.status === 400 && /ResourceNotFound/i.test(text)
      ? "The log group wasn't found."
      : res.status === 403 || /AccessDenied|UnrecognizedClient|InvalidSignature|ExpiredToken/i.test(text)
        ? "Check the access key, secret and its IAM permissions (logs:FilterLogEvents, logs:DescribeLogGroups)."
        : "";
  throw new InvalidInputError(`CloudWatch returned ${res.status}${detail ? `: ${detail}` : ""}. ${hint}`.trim());
}

const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();

/** AWS Signature Version 4 headers for a POST to `/` with a JSON body. */
function signRequest(creds: AwsCredentials, host: string, amzTarget: string, payload: string) {
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, ""); // 20261207T130000Z
  const dateStamp = amzDate.slice(0, 8);
  const contentType = "application/x-amz-json-1.1";
  const signedHeaders = "content-type;host;x-amz-date;x-amz-target";
  const canonicalHeaders =
    `content-type:${contentType}\nhost:${host}\nx-amz-date:${amzDate}\nx-amz-target:${amzTarget}\n`;
  const canonicalRequest = ["POST", "/", "", canonicalHeaders, signedHeaders, sha256(payload)].join("\n");

  const scope = `${dateStamp}/${creds.region}/logs/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonicalRequest)].join("\n");
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${creds.secretAccessKey}`, dateStamp), creds.region), "logs"),
    "aws4_request"
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");

  return {
    "Content-Type": contentType,
    "X-Amz-Date": amzDate,
    "X-Amz-Target": amzTarget,
    Authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

// ─── Mapping ─────────────────────────────────────────────────────────

const ERROR_TEXT =
  /(error|exception)([^a-z_]|$)|(^|[^a-z])(fatal|panic|uncaught|unhandled)([^a-z]|$)|out of memory|task timed out|runtime exited|signal: killed/i;
/** Lambda's text format: `2026-12-01T10:03:12.345Z<TAB>requestId<TAB>ERROR<TAB>message`. */
const TEXT_LEVEL = /^\S+\t[0-9a-f-]{36}\t(DEBUG|INFO|WARN|WARNING|ERROR|FATAL|CRITICAL)\t/;
const JSON_LEVELS: Record<string, LogLevel> = {
  debug: "debug",
  trace: "debug",
  info: "info",
  warn: "warn",
  warning: "warn",
  error: "error",
  fatal: "fatal",
  critical: "fatal",
};

function levelOf(message: string): LogLevel {
  // Lambda's own START / END / INIT lines are routine. REPORT lines say if the run failed.
  if (/^REPORT /.test(message)) return /Status: (error|timeout)/.test(message) ? "error" : "info";
  if (/^(START|END|INIT_START|EXTENSION|TELEMETRY)\b/.test(message)) return "info";
  if (/^(Task timed out|RequestId: \S+ Error: )/.test(message) || /Runtime\.ExitError|Runtime exited/.test(message)) {
    return "error";
  }

  const text = TEXT_LEVEL.exec(message);
  if (text) return JSON_LEVELS[text[1]!.toLowerCase()] ?? "info";

  if (message.trimStart().startsWith("{")) {
    try {
      const json = JSON.parse(message) as Record<string, unknown>;
      const level = String(json.level ?? json.severity ?? json.LEVEL ?? "").toLowerCase();
      if (JSON_LEVELS[level]) return JSON_LEVELS[level]!;
    } catch {
      // not JSON after all
    }
  }
  // Plain output: judge by the first line. Indented lines are stack frames.
  return !/^\s/.test(message) && ERROR_TEXT.test(message) ? "error" : "info";
}

function toLogEntry(event: CloudWatchEvent, target: LambdaTarget): LogEntry {
  const message = (event.message ?? "").trimEnd();
  return {
    id: event.eventId ?? randomUUID(),
    timestamp: new Date(event.timestamp ?? Date.now()).toISOString(),
    service: target.projectId, // replaced with the registered service's name by the caller
    platform: "lambda",
    level: levelOf(message),
    message,
    metadata: { logStream: event.logStreamName },
  };
}
