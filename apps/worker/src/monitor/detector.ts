/**
 * The log monitor's two rules (Spec 14, section 2.5). Each run passes in a service's error
 * lines from the last few minutes, read fresh from Cloud Logging, so nothing is kept between runs.
 */
import {
  MONITOR_WINDOW_MINUTES,
  type LogEntry,
  type MonitoredService,
  type MonitorSignal,
} from "@vigil/core";

/** The error-burst rule fires at this many error lines within the window. */
const BURST_THRESHOLD = 10;

/** Crash messages Vigil recognizes. Titles and prompts use the label, never the log text. */
const CRASH_SIGNATURES = [
  { label: "out of memory", pattern: /Memory limit of .+ exceeded|OutOfMemoryError|JavaScript heap out of memory/i },
  { label: "container exited", pattern: /Container called exit/i },
  { label: "panic", pattern: /\bpanic:/ },
  { label: "function timeout", pattern: /Task timed out after/i }, // AWS Lambda
  { label: "runtime crash", pattern: /Runtime\.ExitError|Runtime exited with error/ }, // AWS Lambda
  { label: "killed by the OS", pattern: /signal: killed|Out of memory: Kill(ed)? process|oom-kill/i }, // Lambda, VPS
  { label: "worker exceeded limits", pattern: /exceeded (CPU|memory) limit/i }, // Cloudflare Workers
];

/**
 * Checks the two rules against a service's error lines. Lines written before the service's
 * last incident was resolved are left out: a person already dealt with them.
 *
 * @example
 * detect(checkoutApi, lines);
 * // → [{ rule: "error_burst", severity: "SEV-2", lineCount: 12, serviceName: "checkout-api", … }]
 * // → [] when no rule matches
 */
export function detect(service: MonitoredService, lines: LogEntry[]): MonitorSignal[] {
  const unhandled = lines.filter((line) => isAfter(line, service.lastResolvedAt));
  const signal = {
    orgId: service.orgId,
    serviceId: service.id,
    serviceName: service.name,
    windowMinutes: MONITOR_WINDOW_MINUTES,
  };
  const isCritical = service.tier === 1;
  const signals: MonitorSignal[] = [];

  // Crash: any crash line.
  const crashLines = unhandled.filter((line) => crashLabelOf(line));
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

  // Error burst: at least 10 error lines.
  if (unhandled.length >= BURST_THRESHOLD) {
    signals.push({
      ...signal,
      rule: "error_burst",
      severity: isCritical ? "SEV-2" : "SEV-3",
      lineCount: unhandled.length,
      ...timeRange(unhandled),
    });
  }
  return signals;
}

/** Whether the line was written after `time`. Always true when there is no time. */
function isAfter(line: LogEntry, time: Date | null): boolean {
  return !time || Date.parse(line.timestamp) > time.getTime();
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
