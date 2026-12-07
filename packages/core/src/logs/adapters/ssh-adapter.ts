/**
 * SSH adapter: reads logs from an ordinary VPS (Hostinger, DigitalOcean, Hetzner, …) by running a
 * fixed read-only command over SSH, authenticated with a private key.
 *
 * A connection stores the host, port and username (public metadata, plus the server's pinned
 * host key) and the private key (encrypted). A service stores what to read in `projectId`:
 *   - a systemd unit name, like "checkout-api" or "nginx.service" → `journalctl -u …`
 *   - an absolute log file path, like "/var/log/app/error.log"    → `tail`
 *
 * Safety, since this runs commands on a customer's server:
 *   - Only two fixed command templates run. The unit and path are checked against strict
 *     patterns before they reach the remote shell; times are formatted by Vigil; the keyword is
 *     never sent to the server (lines are filtered here).
 *   - The server's host key is recorded when the connection is saved and then enforced, so a
 *     changed key (or a man in the middle) fails instead of being trusted.
 *   - Hosts that resolve to private, loopback or link-local addresses are refused, so this can't
 *     be pointed at Vigil's own network or a cloud metadata service.
 *   - The key is written to a private temp directory (mode 0600) for each call and deleted after.
 *   - Customers should use a dedicated user: in the `systemd-journal` group (and able to read the
 *     log files), with no sudo.
 *
 * Uses the system `ssh` and `ssh-keyscan` binaries, so no extra dependency.
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PlatformConfig } from "../../db";
import { InvalidInputError } from "../../errors";
import type { Connection, LogEntry, LogLevel, LogQuery } from "../types";

const COMMAND_TIMEOUT_MS = 15_000;
const CONNECT_TIMEOUT_S = 8;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
/** How many journal entries or file lines one read fetches. */
const JOURNAL_LINES = 500;
const FILE_LINES = 2_000;

const HOST_PATTERN = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$|^[0-9a-fA-F:]{2,45}$/;
const USER_PATTERN = /^[a-z_][a-z0-9_-]{0,31}$/;
const UNIT_PATTERN = /^[A-Za-z0-9@._:-]{1,128}$/;
const PATH_PATTERN = /^\/[A-Za-z0-9._/@+-]{1,255}$/;

export type VpsTarget = Extract<PlatformConfig, { platform: "vps" }>;

interface SshHost {
  host: string;
  port: number;
  username: string;
  knownHosts: string;
  privateKey: string;
}

const LEVEL_RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3, fatal: 4 };

// ─── Public API ──────────────────────────────────────────────────────

/**
 * Reads a VPS service's logs, newest first.
 *
 * @example
 * await querySshLogs(connection, { platform: "vps", projectId: "checkout-api" }, {
 *   start, end, level: "error", limit: 50,
 * });
 */
export async function querySshLogs(connection: Connection, target: VpsTarget, query: LogQuery): Promise<LogEntry[]> {
  const entries = await readEntries(connection, target, query.start, query.end);
  const keyword = query.keyword?.toLowerCase();
  const minRank = LEVEL_RANK[query.level ?? "debug"];
  return entries
    .filter(
      (entry) =>
        LEVEL_RANK[entry.level] >= minRank &&
        entry.timestamp >= query.start.toISOString() &&
        entry.timestamp <= query.end.toISOString() &&
        (!keyword || entry.message.toLowerCase().includes(keyword))
    )
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, query.limit);
}

/** The log monitor's read: error lines of one service since `start`. */
export async function querySshErrorLines(connection: Connection, target: VpsTarget, start: Date): Promise<LogEntry[]> {
  const entries = await readEntries(connection, target, start, new Date());
  return entries.filter((entry) => LEVEL_RANK[entry.level] >= LEVEL_RANK.error && entry.timestamp >= start.toISOString());
}

/** "Test" on a saved connection: the key logs in and the host key matches. */
export async function checkSshConnection(connection: Connection): Promise<string> {
  const host = hostOf(connection);
  const out = await runRemote(host, "echo vigil-ok");
  if (!out.includes("vigil-ok")) throw new InvalidInputError("The server accepted the login but didn't run the test command.");
  return `${host.username}@${host.host}:${host.port}`;
}

/** "Test connection" for a service: the unit or file exists and can be read. */
export async function checkSshTarget(connection: Connection, target: VpsTarget): Promise<string> {
  const host = hostOf(connection);
  if (isFilePath(target.projectId)) {
    const out = await runRemote(host, `test -r '${target.projectId}' && echo vigil-ok`).catch(() => "");
    if (!out.includes("vigil-ok")) {
      throw new InvalidInputError(`The file ${target.projectId} doesn't exist or this user can't read it.`);
    }
    return `Log file ${target.projectId}`;
  }
  const out = await runRemote(
    host,
    `systemctl cat '${target.projectId}' >/dev/null 2>&1 || { echo VIGIL_NO_UNIT; exit 0; }; journalctl -u '${target.projectId}' -n 1 --no-pager 2>&1`
  );
  if (out.includes("VIGIL_NO_UNIT")) {
    throw new InvalidInputError(`No systemd unit "${target.projectId}" found on the server.`);
  }
  if (/not seeing messages|Permission denied|No journal files/i.test(out)) {
    throw new InvalidInputError(
      `This user can't read the journal. Add it to the systemd-journal group: sudo usermod -aG systemd-journal ${host.username}.`
    );
  }
  return `systemd unit ${target.projectId}`;
}

/** Validates a service's VPS settings: a systemd unit name or an absolute log file path. */
export function parseVpsTarget(config: unknown): VpsTarget {
  const value = (config as Record<string, unknown> | null | undefined)?.projectId;
  const what = typeof value === "string" ? value.trim() : "";
  if (!what) throw new InvalidInputError("Enter a systemd unit name or an absolute log file path.");
  if (what.startsWith("/")) {
    if (!PATH_PATTERN.test(what) || what.split("/").includes("..")) {
      throw new InvalidInputError("The log file path can only use letters, numbers and . _ / @ + - characters, with no '..'.");
    }
  } else if (!UNIT_PATTERN.test(what)) {
    throw new InvalidInputError("The systemd unit name can only use letters, numbers and . _ @ : - characters.");
  }
  return { platform: "vps", projectId: what };
}

/**
 * Validates an SSH connection's fields and returns what to store. The server's host key is
 * fetched with ssh-keyscan and pinned, unless the host and port are unchanged from `previous`.
 */
export async function parseSshConnection(
  config: Record<string, unknown>,
  secret: string,
  previous?: Record<string, unknown>
): Promise<{ secret: string; publicConfig: Record<string, unknown> }> {
  const read = (name: string) => (typeof config[name] === "string" ? (config[name] as string).trim() : "");
  const host = read("host").toLowerCase();
  const username = read("username");
  const rawPort = config.port;
  const port =
    rawPort === undefined || rawPort === null || (typeof rawPort === "string" && rawPort.trim() === "")
      ? 22
      : Number(rawPort);

  if (!HOST_PATTERN.test(host)) throw new InvalidInputError("Enter the server's hostname or IP address.");
  if (!USER_PATTERN.test(username)) throw new InvalidInputError("Enter the SSH username (lowercase letters, numbers, _ and -).");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new InvalidInputError("The SSH port must be 1–65535.");

  const privateKey = normalizeKey(secret);

  const rescan = config.rescanHostKey === true || config.rescanHostKey === "true";
  const unchanged =
    !rescan && previous?.host === host && Number(previous?.port) === port && typeof previous?.knownHosts === "string";
  const knownHosts = unchanged ? (previous!.knownHosts as string) : await scanHostKey(host, port);
  return {
    secret: privateKey,
    publicConfig: { host, port, username, knownHosts, fingerprint: fingerprintOf(knownHosts) },
  };
}

// ─── Reading ─────────────────────────────────────────────────────────

function isFilePath(what: string): boolean {
  return what.startsWith("/");
}

async function readEntries(connection: Connection, target: VpsTarget, start: Date, end: Date): Promise<LogEntry[]> {
  const host = hostOf(connection);
  if (isFilePath(target.projectId)) {
    const out = await runRemote(host, `tail -n ${FILE_LINES} '${target.projectId}'`);
    return parseFileLines(out, target);
  }
  const command =
    `journalctl -u '${target.projectId}' --since '${journalTime(start)}' --until '${journalTime(end)}' ` +
    `-o json --no-pager -r -n ${JOURNAL_LINES}`;
  const out = await runRemote(host, command);
  return parseJournal(out, target);
}

/** `2026-12-01 10:03:12 UTC`, the form journalctl reads. */
function journalTime(date: Date): string {
  return `${date.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

// ─── ssh ─────────────────────────────────────────────────────────────

function hostOf(connection: Connection): SshHost {
  const { host, port, username, knownHosts } = connection.publicConfig as Record<string, unknown>;
  if (typeof host !== "string" || typeof username !== "string" || typeof knownHosts !== "string") {
    throw new InvalidInputError("The SSH connection is incomplete. Edit it in Settings.");
  }
  return { host, port: Number(port) || 22, username, knownHosts, privateKey: connection.secret };
}

/** Runs one command on the server and returns its output. */
async function runRemote(server: SshHost, command: string): Promise<string> {
  await assertPublicHost(server.host);
  const dir = await mkdtemp(join(tmpdir(), "vigil-ssh-"));
  try {
    const keyPath = join(dir, "key");
    const knownHostsPath = join(dir, "known_hosts");
    await writeFile(keyPath, server.privateKey, { mode: 0o600 });
    await writeFile(knownHostsPath, server.knownHosts, { mode: 0o600 });

    const args = [
      "-F", "/dev/null",
      "-i", keyPath,
      "-p", String(server.port),
      "-o", "BatchMode=yes",
      "-o", "IdentitiesOnly=yes",
      "-o", "PasswordAuthentication=no",
      "-o", "StrictHostKeyChecking=yes",
      "-o", `UserKnownHostsFile=${knownHostsPath}`,
      "-o", "GlobalKnownHostsFile=/dev/null",
      "-o", `ConnectTimeout=${CONNECT_TIMEOUT_S}`,
      "-o", "LogLevel=ERROR",
      "-o", "ForwardAgent=no",
      "-o", "ForwardX11=no",
      "-T",
      `${server.username}@${server.host}`,
      command,
    ];
    return await exec("ssh", args);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function exec(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: COMMAND_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES }, (error, stdout, stderr) => {
      if (!error) {
        if (!stdout.trim() && /not seeing messages|Permission denied|No journal files/i.test(stderr)) {
          return reject(new InvalidInputError(explainSshError(stderr.trim())));
        }
        return resolve(stdout);
      }
      reject(new InvalidInputError(explainSshError(`${stderr}`.trim() || error.message)));
    });
  });
}

function explainSshError(message: string): string {
  if (/Permission denied/i.test(message)) return "The server rejected the SSH key. Check the username and that the matching public key is in ~/.ssh/authorized_keys.";
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION/i.test(message)) return "The server's host key changed from the one saved. If you rebuilt the server, edit the connection to re-pin it.";
  if (/timed out|Connection timed out/i.test(message)) return "The connection to the server timed out. Check the host, port and that its firewall allows Vigil.";
  if (/refused/i.test(message)) return "The server refused the connection. Check the port and that SSH is running.";
  if (/Could not resolve|Name or service not known/i.test(message)) return "The hostname couldn't be resolved.";
  if (/ENOENT/.test(message)) return "The ssh program isn't installed on the Vigil server.";
  if (/journalctl.*(not found|Permission)|not seeing messages|No journal files/i.test(message)) {
    return "This user can't read the journal. Add it to the systemd-journal group: sudo usermod -aG systemd-journal <user>.";
  }
  return `SSH command failed: ${message.slice(0, 300)}`;
}

/** Fetches the server's host keys (known_hosts format), to pin them. */
async function scanHostKey(host: string, port: number): Promise<string> {
  await assertPublicHost(host);
  const out = await new Promise<string>((resolve, reject) => {
    execFile(
      "ssh-keyscan",
      ["-T", String(CONNECT_TIMEOUT_S), "-p", String(port), "-t", "ed25519,ecdsa,rsa", host],
      { timeout: COMMAND_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout))
    );
  }).catch(() => "");
  const lines = out.split("\n").filter((line) => line && !line.startsWith("#"));
  if (lines.length === 0) {
    throw new InvalidInputError(`Couldn't reach an SSH server at ${host}:${port}. Check the host and port.`);
  }
  return `${lines.join("\n")}\n`;
}

/** The SHA256 fingerprint of the first pinned key, as `ssh-keygen -l` shows it. */
function fingerprintOf(knownHosts: string): string {
  const keyBase64 = knownHosts.split("\n")[0]?.split(" ")[2];
  if (!keyBase64) return "";
  return `SHA256:${createHash("sha256").update(Buffer.from(keyBase64, "base64")).digest("base64").replace(/=+$/, "")}`;
}

function normalizeKey(secret: string): string {
  const key = secret.trim().replace(/\r\n/g, "\n");
  if (!/^-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(key) || !/-----END [A-Z ]*PRIVATE KEY-----$/.test(key)) {
    throw new InvalidInputError("Paste the whole private key, from -----BEGIN … PRIVATE KEY----- to -----END … PRIVATE KEY-----.");
  }
  if (/ENCRYPTED/.test(key.split("\n").slice(0, 3).join("\n"))) {
    throw new InvalidInputError("This key has a passphrase. Use a dedicated key without one, limited to reading logs.");
  }
  return `${key}\n`;
}

// ─── Address safety ──────────────────────────────────────────────────

/** Refuses hosts that resolve to loopback, private, or link-local addresses. */
async function assertPublicHost(host: string): Promise<void> {
  if (process.env.VIGIL_ALLOW_PRIVATE_SSH === "true") return;
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (addresses.length === 0) throw new InvalidInputError(`The hostname "${host}" couldn't be resolved.`);
  if (addresses.some(isPrivateAddress)) {
    throw new InvalidInputError("That address is private or internal. Vigil can only connect to public servers.");
  }
}

function isPrivateAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return isPrivateAddress(mapped[1]!);
  if (isIP(address) === 6) {
    const a = address.toLowerCase();
    return a === "::1" || a === "::" || a.startsWith("fc") || a.startsWith("fd") || /^fe[89ab]/.test(a);
  }
  const [a, b] = address.split(".").map(Number) as [number, number];
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

// ─── Mapping ─────────────────────────────────────────────────────────

const ERROR_TEXT =
  /(error|exception)([^a-z_]|$)|(^|[^a-z])(fatal|panic|uncaught|unhandled)([^a-z]|$)|out of memory|oom-kill|segfault/i;
const WARN_TEXT = /(^|[^a-z])(warn|warning)([^a-z]|$)/i;

/** Level of a plain-text line: an explicit level word first, then error words. */
function levelOfText(message: string): LogLevel {
  if (/^\s/.test(message)) return "info"; // a stack frame; its first line carries the level
  const explicit = /\b(DEBUG|INFO|WARN|WARNING|ERROR|FATAL|CRITICAL)\b/.exec(message.slice(0, 120))?.[1];
  if (explicit) {
    const word = explicit.toLowerCase();
    return word === "warning" ? "warn" : word === "critical" ? "fatal" : (word as LogLevel);
  }
  if (ERROR_TEXT.test(message)) return "error";
  return WARN_TEXT.test(message) ? "warn" : "info";
}

/** journald PRIORITY (syslog 0–7) → level; "info" lines from stdout still get a text check. */
function levelOfJournal(priority: number | undefined, message: string): LogLevel {
  if (priority !== undefined) {
    if (priority <= 2) return "fatal";
    if (priority === 3) return "error";
    if (priority === 4) return "warn";
    if (priority === 7) return "debug";
  }
  return levelOfText(message);
}

function parseJournal(output: string, target: VpsTarget): LogEntry[] {
  const entries: LogEntry[] = [];
  for (const line of output.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      const raw = row.MESSAGE;
      const message = (Array.isArray(raw) ? Buffer.from(raw as number[]).toString("utf8") : String(raw ?? "")).trimEnd();
      const micros = Number(row.__REALTIME_TIMESTAMP);
      const priority = row.PRIORITY === undefined ? undefined : Number(row.PRIORITY);
      entries.push({
        id: String(row.__CURSOR ?? randomUUID()),
        timestamp: new Date(Number.isFinite(micros) ? micros / 1000 : Date.now()).toISOString(),
        service: target.projectId, // replaced with the registered service's name by the caller
        platform: "vps",
        level: levelOfJournal(priority, message),
        message,
        metadata: { pid: row._PID, identifier: row.SYSLOG_IDENTIFIER, host: row._HOSTNAME },
      });
    } catch {
      // skip a malformed line
    }
  }
  return entries;
}

/** A leading timestamp such as `2026-12-01T10:03:12Z` or `2026-12-01 10:03:12,345`. */
const LEADING_TIME = /^\[?(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:[.,](\d{1,3}))?(Z|[+-]\d{2}:?\d{2})?\]?/;

function parseFileLines(output: string, target: VpsTarget): LogEntry[] {
  const entries: LogEntry[] = [];
  // Lines with no timestamp (stack frames, plain output) take the last timestamp seen above them.
  let lastTime = Date.now();
  const lines = output.split("\n").filter((line) => line.trim());
  for (const line of lines) {
    const match = LEADING_TIME.exec(line);
    if (match) {
      const [, date, time, ms = "0", zone = "Z"] = match;
      const parsed = Date.parse(`${date}T${time}.${ms.padEnd(3, "0")}${zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone}`);
      if (!Number.isNaN(parsed)) lastTime = parsed;
    }
    entries.push({
      id: `${lastTime}-${entries.length}`,
      timestamp: new Date(lastTime).toISOString(),
      service: target.projectId,
      platform: "vps",
      level: levelOfText(line),
      message: line.trimEnd(),
      metadata: { file: target.projectId },
    });
  }
  return entries;
}
