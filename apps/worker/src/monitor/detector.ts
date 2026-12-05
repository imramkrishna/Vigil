/**
 * The log monitor's detector (Spec 14, section 2.5). Each monitored service has a window of
 * recent error lines in Redis: a sorted set whose members are the lines' Cloud Logging IDs and
 * whose scores are their timestamps. Re-read lines are already in the set, so they never count twice.
 */
import type { LogEntry, MonitorSignal, OpsService } from "@vigil/core";
import { redisConnection as redis } from "../config/redis";

const WINDOW_MINUTES = 5;
const WINDOW_MS = WINDOW_MINUTES * 60_000;
/** Above this, the count is "at least 1,000"; keeps an error storm from filling Redis. */
const MAX_WINDOW_LINES = 1_000;
/** The error-burst rule fires at this many error lines within the window. */
const BURST_THRESHOLD = 10;

/** Crash messages Vigil recognizes. Titles and prompts use the label, never the log text. */
const CRASH_SIGNATURES = [
  { label: "out of memory", pattern: /Memory limit of .+ exceeded|OutOfMemoryError|JavaScript heap out of memory/i },
  { label: "container exited", pattern: /Container called exit/i },
  { label: "panic", pattern: /\bpanic:/ },
];

/**
 * Adds the service's error lines to its window and checks the two rules. The rules only run when
 * the lines include new ones, so a service whose errors stopped stops producing signals.
 *
 * @example
 * await detect(checkoutApi, lines);
 * // → [{ rule: "error_burst", severity: "SEV-2", lineCount: 37, serviceName: "checkout-api", … }]
 * // → [] when nothing new arrived or no rule matched
 */
export async function detect(service: OpsService, lines: LogEntry[]): Promise<MonitorSignal[]> {
  if (lines.length === 0) return [];

  const key = `monitor:window:${service.id}`;
  const newLines = await addToWindow(key, lines);
  if (newLines.length === 0) return [];

  const signal = {
    orgId: service.orgId,
    serviceId: service.id,
    serviceName: service.name,
    windowMinutes: WINDOW_MINUTES,
  };
  const isCritical = service.tier === 1;
  const signals: MonitorSignal[] = [];

  // Crash: fires on the first new crash line.
  const crashLines = newLines.filter((line) => crashLabelOf(line));
  if (crashLines.length > 0) {
    signals.push({
      ...signal,
      rule: "crash",
      severity: isCritical ? "SEV-1" : "SEV-2",
      lineCount: crashLines.length,
      crashLabel: crashLabelOf(crashLines[0]!),
      ...timeRange(crashLines),
    });
  }

  // Error burst: at least 10 error lines in the window.
  const window = await windowStats(key);
  if (window.count >= BURST_THRESHOLD) {
    signals.push({
      ...signal,
      rule: "error_burst",
      severity: isCritical ? "SEV-2" : "SEV-3",
      lineCount: window.count,
      firstAt: window.firstAt,
      lastAt: window.lastAt,
    });
  }
  return signals;
}

/** Adds the lines to the window, drops lines that fell out of it, and returns the lines it didn't have yet. */
async function addToWindow(key: string, lines: LogEntry[]): Promise<LogEntry[]> {
  const scores = await redis.zmscore(key, ...lines.map((line) => line.id));
  const newLines = lines.filter((_, i) => scores[i] === null);

  await redis.zadd(key, ...lines.flatMap((line) => [Date.parse(line.timestamp), line.id]));
  await redis.zremrangebyscore(key, "-inf", Date.now() - WINDOW_MS);
  await redis.zremrangebyrank(key, 0, -(MAX_WINDOW_LINES + 1));
  await redis.pexpire(key, 2 * WINDOW_MS); // a quiet service's window is deleted
  return newLines;
}

/** How many lines the window holds, and the times of its oldest and newest. */
async function windowStats(key: string) {
  const count = await redis.zcard(key);
  const [, oldest] = await redis.zrange(key, "0", "0", "WITHSCORES"); // [member, score]
  const [, newest] = await redis.zrange(key, "-1", "-1", "WITHSCORES");
  return { count, firstAt: new Date(Number(oldest)), lastAt: new Date(Number(newest)) };
}

/**
 * Vigil's label for a crash line, or undefined if the line isn't one.
 *
 * @example
 * crashLabelOf({ level: "error", message: "Memory limit of 512 MiB exceeded with 530 MiB used.", … }); // → "out of memory"
 * crashLabelOf({ level: "fatal", message: "unexpected state", … });                                   // → "fatal error"
 * crashLabelOf({ level: "error", message: "HTTP 502 POST /checkout", … });                            // → undefined
 */
function crashLabelOf(line: LogEntry): string | undefined {
  const signature = CRASH_SIGNATURES.find(({ pattern }) => pattern.test(line.message));
  if (signature) return signature.label;
  return line.level === "fatal" ? "fatal error" : undefined;
}

/** The times of the oldest and newest of the lines. */
function timeRange(lines: LogEntry[]) {
  const times = lines.map((line) => Date.parse(line.timestamp));
  return { firstAt: new Date(Math.min(...times)), lastAt: new Date(Math.max(...times)) };
}
