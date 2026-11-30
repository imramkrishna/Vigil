import { redactLogMessage } from "../../security";
import {
  fetchWithTimeout,
  normalizeLevel,
  ProviderAuthError,
  type AdapterQueryOptions,
  type LogEntry,
  type LogProviderAdapter,
  type TestConnectionResult,
} from "../types";

const RENDER_LOGS_ENDPOINT = "https://api.render.com/v1/logs";

function resolveRenderToken(opts: { decryptedSecret?: string | null }): string {
  const token = (opts.decryptedSecret ?? process.env.RENDER_API_KEY ?? "").trim();
  if (!token) {
    throw new ProviderAuthError(
      "No Render API key configured. Connect Render in Settings → Integrations."
    );
  }
  return token;
}

async function queryRenderLogs(opts: AdapterQueryOptions): Promise<LogEntry[]> {
  const pc = (opts.platformConfig ?? {}) as Record<string, unknown>;
  const ic = (opts.integration?.publicConfig ?? {}) as Record<string, unknown>;
  const serviceId = String(pc.serviceId ?? "").trim();
  const ownerId = String(pc.ownerId ?? ic.ownerId ?? "").trim();

  if (!serviceId) {
    throw new Error("Render serviceId is required to fetch logs.");
  }

  const apiKey = resolveRenderToken({ decryptedSecret: opts.decryptedSecret });
  const url = new URL(opts.logUrl || RENDER_LOGS_ENDPOINT);
  url.searchParams.set("resource", serviceId);
  if (ownerId) url.searchParams.set("ownerId", ownerId);
  url.searchParams.set("startTime", new Date(opts.startTimeMs).toISOString());
  url.searchParams.set("endTime", new Date(opts.endTimeMs).toISOString());
  url.searchParams.set("limit", String(opts.limit));
  if (opts.level) url.searchParams.set("level", opts.level);
  if (opts.keyword?.trim()) url.searchParams.set("text", opts.keyword.trim());

  const res = await fetchWithTimeout(url.toString(), {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
  });

  if (res.status === 401 || res.status === 403) {
    throw new ProviderAuthError(
      `Render API authentication failed (${res.status}): check your Render API key.`
    );
  }

  if (!res.ok) {
    throw new Error(`Render logs error (${res.status} ${res.statusText})`);
  }

  const data = (await res.json()) as {
    logs?: Array<{
      id?: string;
      timestamp?: string;
      level?: string;
      message?: string;
    }>;
  };

  return (data.logs ?? []).map((row, idx) => ({
    id: row.id ?? `render-${idx}`,
    timestamp: row.timestamp ?? new Date().toISOString(),
    service: opts.serviceName,
    platform: "render",
    level: normalizeLevel(row.level),
    message: redactLogMessage(row.message ?? ""),
  }));
}

export const renderAdapter: LogProviderAdapter = {
  provider: "render",

  async getLiveLogs(opts) {
    return queryRenderLogs(opts);
  },

  async getLogsByTimestamp(opts) {
    return queryRenderLogs(opts);
  },

  async testConnection(opts): Promise<TestConnectionResult> {
    const started = Date.now();
    try {
      const apiKey = resolveRenderToken({ decryptedSecret: opts.decryptedSecret });
      const pc = (opts.platformConfig ?? {}) as Record<string, unknown>;
      const serviceId = String(pc.serviceId ?? "").trim();

      if (serviceId) {
        const entries = await queryRenderLogs({
          ...opts,
          startTimeMs: Date.now() - 60 * 60_000,
          endTimeMs: Date.now(),
          limit: 1,
        });
        return {
          ok: true,
          provider: "render",
          message: `Connected to Render logs for service ${serviceId}.`,
          sampleCount: entries.length,
          latencyMs: Date.now() - started,
        };
      }

      const res = await fetchWithTimeout("https://api.render.com/v1/owners?limit=1", {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
      });
      if (res.status === 401 || res.status === 403) {
        throw new ProviderAuthError("Render API key is invalid or revoked.");
      }
      if (!res.ok) {
        throw new Error(`Render API error (${res.status} ${res.statusText})`);
      }
      return {
        ok: true,
        provider: "render",
        message: "Connected to Render API successfully.",
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        ok: false,
        provider: "render",
        authError: err instanceof ProviderAuthError,
        message:
          err instanceof Error ? err.message : "Failed to connect to Render API.",
        latencyMs: Date.now() - started,
      };
    }
  },
};
