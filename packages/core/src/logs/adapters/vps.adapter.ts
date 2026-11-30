import { and, desc, eq, gte, ilike, lte } from "drizzle-orm";
import { opsServiceLogs, withOrgContext } from "../../db";
import { assertSafeExternalUrl, redactLogMessage } from "../../security";
import {
  fetchWithTimeout,
  normalizeLevel,
  type AdapterQueryOptions,
  type LogEntry,
  type LogProviderAdapter,
  type TestConnectionResult,
} from "../types";

async function queryBufferedVpsLogs(
  opts: AdapterQueryOptions
): Promise<LogEntry[]> {
  if (!opts.serviceId) return [];

  const rows = await withOrgContext(opts.orgId, async (tx) => {
    const conditions = [
      eq(opsServiceLogs.orgId, opts.orgId),
      eq(opsServiceLogs.serviceId, opts.serviceId!),
      gte(opsServiceLogs.timestamp, new Date(opts.startTimeMs)),
      lte(opsServiceLogs.timestamp, new Date(opts.endTimeMs)),
    ];
    if (opts.level) {
      conditions.push(eq(opsServiceLogs.level, opts.level));
    }
    if (opts.keyword?.trim()) {
      conditions.push(ilike(opsServiceLogs.message, `%${opts.keyword.trim()}%`));
    }

    return tx
      .select()
      .from(opsServiceLogs)
      .where(and(...conditions))
      .orderBy(desc(opsServiceLogs.timestamp))
      .limit(opts.limit);
  });

  return rows.map((row) => ({
    id: row.id,
    timestamp: row.timestamp.toISOString(),
    service: opts.serviceName,
    platform: opts.platform,
    level: normalizeLevel(row.level),
    message: redactLogMessage(row.message),
    traceId: row.traceId ?? undefined,
    metadata: row.metadata ?? undefined,
  }));
}

async function queryCustomUrlLogs(
  opts: AdapterQueryOptions
): Promise<LogEntry[]> {
  const pc = (opts.platformConfig ?? {}) as Record<string, unknown>;
  const targetUrl = (opts.logUrl ?? (pc.logUrl as string | undefined) ?? "").trim();
  if (!targetUrl) {
    return queryBufferedVpsLogs(opts);
  }

  const safeUrl = await assertSafeExternalUrl(targetUrl);
  safeUrl.searchParams.set("service", opts.serviceName);
  safeUrl.searchParams.set("startTime", new Date(opts.startTimeMs).toISOString());
  safeUrl.searchParams.set("endTime", new Date(opts.endTimeMs).toISOString());
  safeUrl.searchParams.set("since", new Date(opts.startTimeMs).toISOString());
  safeUrl.searchParams.set("limit", String(opts.limit));
  if (opts.level) safeUrl.searchParams.set("level", opts.level);
  if (opts.keyword?.trim()) safeUrl.searchParams.set("keyword", opts.keyword.trim());

  const bearer = opts.decryptedSecret ?? process.env.LOG_PROVIDER_TOKEN;
  const res = await fetchWithTimeout(safeUrl.toString(), {
    headers: bearer ? { Authorization: `Bearer ${bearer}` } : undefined,
  });

  if (!res.ok) {
    throw new Error(`Custom logUrl error (${res.status} ${res.statusText})`);
  }

  const data = (await res.json()) as
    | { logs?: Array<Partial<LogEntry>> }
    | Array<Partial<LogEntry>>;
  const list = Array.isArray(data) ? data : (data.logs ?? []);

  return list.slice(0, opts.limit).map((item, idx) => ({
    id: item.id ?? `custom-${idx}`,
    timestamp: item.timestamp ?? new Date().toISOString(),
    service: item.service ?? opts.serviceName,
    platform: opts.platform,
    level: normalizeLevel(item.level),
    message: redactLogMessage(item.message ?? JSON.stringify(item)),
    traceId: item.traceId,
    metadata: item.metadata,
  }));
}

export const vpsAdapter: LogProviderAdapter = {
  provider: "vps",

  async getLiveLogs(opts) {
    if (
      opts.platform === "custom" &&
      (opts.logUrl || (opts.platformConfig as Record<string, unknown> | null)?.logUrl)
    ) {
      return queryCustomUrlLogs(opts);
    }
    return queryBufferedVpsLogs(opts);
  },

  async getLogsByTimestamp(opts) {
    if (
      opts.platform === "custom" &&
      (opts.logUrl || (opts.platformConfig as Record<string, unknown> | null)?.logUrl)
    ) {
      return queryCustomUrlLogs(opts);
    }
    return queryBufferedVpsLogs(opts);
  },

  async testConnection(opts): Promise<TestConnectionResult> {
    const started = Date.now();
    const pc = (opts.platformConfig ?? {}) as Record<string, unknown>;
    const targetUrl = (opts.logUrl ?? (pc.logUrl as string | undefined) ?? "").trim();

    if (opts.platform === "custom" || targetUrl) {
      try {
        if (!targetUrl) {
          return {
            ok: false,
            provider: "custom",
            message: "Custom platform requires a valid external logUrl.",
            latencyMs: Date.now() - started,
          };
        }
        const entries = await queryCustomUrlLogs({
          ...opts,
          startTimeMs: Date.now() - 15 * 60_000,
          endTimeMs: Date.now(),
          limit: 1,
        });
        return {
          ok: true,
          provider: "custom",
          message: "Connected to custom log URL (SSRF-verified).",
          sampleCount: entries.length,
          latencyMs: Date.now() - started,
        };
      } catch (err) {
        return {
          ok: false,
          provider: "custom",
          message:
            err instanceof Error ? err.message : "Failed to reach custom log URL.",
          latencyMs: Date.now() - started,
        };
      }
    }

    const recent = opts.serviceId
      ? await queryBufferedVpsLogs({
          ...opts,
          startTimeMs: Date.now() - 24 * 60 * 60_000,
          endTimeMs: Date.now(),
          limit: 5,
        })
      : [];

    return {
      ok: true,
      provider: "vps",
      message:
        recent.length > 0
          ? `VPS push buffer active (${recent.length}+ recent log entries received).`
          : "VPS push buffer ready. Ship logs to POST /api/ingest/logs with your X-Vigil-Ingest-Key.",
      sampleCount: recent.length,
      latencyMs: Date.now() - started,
    };
  },
};
