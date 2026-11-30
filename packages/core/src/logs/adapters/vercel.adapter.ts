import { redactLogMessage } from "../../security";
import {
  fetchWithTimeout,
  inferLevelFromMessage,
  ProviderAuthError,
  type AdapterQueryOptions,
  type LogEntry,
  type LogProviderAdapter,
  type TestConnectionResult,
} from "../types";

function resolveVercelToken(opts: { decryptedSecret?: string | null }): string {
  const token = (opts.decryptedSecret ?? process.env.VERCEL_TOKEN ?? "").trim();
  if (!token) {
    throw new ProviderAuthError(
      "No Vercel token configured. Connect Vercel in Settings → Integrations."
    );
  }
  return token;
}

async function resolveLatestDeploymentId(
  token: string,
  projectId: string,
  teamId?: string
): Promise<string | null> {
  const url = new URL("https://api.vercel.com/v6/deployments");
  url.searchParams.set("projectId", projectId);
  url.searchParams.set("limit", "1");
  if (teamId) url.searchParams.set("teamId", teamId);

  const res = await fetchWithTimeout(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401 || res.status === 403) {
    throw new ProviderAuthError(
      `Vercel API authentication failed (${res.status}): check your Vercel token.`
    );
  }
  if (!res.ok) return null;
  const data = (await res.json()) as {
    deployments?: Array<{ uid?: string; id?: string }>;
  };
  return data.deployments?.[0]?.uid ?? data.deployments?.[0]?.id ?? null;
}

async function queryVercelLogs(opts: AdapterQueryOptions): Promise<LogEntry[]> {
  const pc = (opts.platformConfig ?? {}) as Record<string, unknown>;
  const ic = (opts.integration?.publicConfig ?? {}) as Record<string, unknown>;
  const projectId = String(pc.projectId ?? "").trim();
  const teamId = String(pc.teamId ?? ic.teamId ?? "").trim() || undefined;
  let deploymentId = String(pc.deploymentId ?? "").trim();

  const token = resolveVercelToken({ decryptedSecret: opts.decryptedSecret });

  if (!deploymentId && projectId) {
    deploymentId = (await resolveLatestDeploymentId(token, projectId, teamId)) ?? "";
  }

  const baseEndpoint =
    opts.logUrl ||
    (deploymentId
      ? `https://api.vercel.com/v3/deployments/${deploymentId}/events`
      : null);

  if (!baseEndpoint) {
    throw new Error(
      "Vercel projectId or deploymentId is required to fetch logs."
    );
  }

  const url = new URL(baseEndpoint);
  if (teamId) url.searchParams.set("teamId", teamId);
  url.searchParams.set("since", String(opts.startTimeMs));
  url.searchParams.set("until", String(opts.endTimeMs));
  url.searchParams.set("limit", String(opts.limit));

  const res = await fetchWithTimeout(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (res.status === 401 || res.status === 403) {
    throw new ProviderAuthError(
      `Vercel API authentication failed (${res.status}): check your Vercel token.`
    );
  }

  if (!res.ok) {
    throw new Error(`Vercel logs error (${res.status} ${res.statusText})`);
  }

  const events = (await res.json()) as Array<{
    id?: string;
    created?: number;
    type?: string;
    payload?: { text?: string; statusCode?: number };
  }>;

  return (Array.isArray(events) ? events : [])
    .map((ev, idx) => {
      const text = ev.payload?.text ?? "";
      return {
        id: ev.id ?? `vercel-${idx}`,
        timestamp: ev.created
          ? new Date(ev.created).toISOString()
          : new Date().toISOString(),
        service: opts.serviceName,
        platform: "vercel" as const,
        level: inferLevelFromMessage(text, opts.level),
        message: redactLogMessage(text),
        metadata: ev.payload?.statusCode
          ? { statusCode: ev.payload.statusCode, deploymentId }
          : { deploymentId },
      };
    })
    .filter((entry) => {
      if (opts.level && entry.level !== opts.level) return false;
      if (
        opts.keyword &&
        !entry.message.toLowerCase().includes(opts.keyword.toLowerCase())
      ) {
        return false;
      }
      return true;
    })
    .slice(0, opts.limit);
}

export const vercelAdapter: LogProviderAdapter = {
  provider: "vercel",

  async getLiveLogs(opts) {
    return queryVercelLogs(opts);
  },

  async getLogsByTimestamp(opts) {
    return queryVercelLogs(opts);
  },

  async testConnection(opts): Promise<TestConnectionResult> {
    const started = Date.now();
    try {
      const token = resolveVercelToken({ decryptedSecret: opts.decryptedSecret });
      const ic = (opts.integration?.publicConfig ?? {}) as Record<string, unknown>;
      const pc = (opts.platformConfig ?? {}) as Record<string, unknown>;
      const teamId = String(pc.teamId ?? ic.teamId ?? "").trim() || undefined;
      const projectId = String(pc.projectId ?? "").trim();

      const url = new URL("https://api.vercel.com/v6/deployments");
      url.searchParams.set("limit", "1");
      if (projectId) url.searchParams.set("projectId", projectId);
      if (teamId) url.searchParams.set("teamId", teamId);

      const res = await fetchWithTimeout(url.toString(), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401 || res.status === 403) {
        throw new ProviderAuthError("Vercel token is invalid or lacks read scope.");
      }
      if (!res.ok) {
        throw new Error(`Vercel API error (${res.status} ${res.statusText})`);
      }
      return {
        ok: true,
        provider: "vercel",
        message: projectId
          ? `Connected to Vercel project "${projectId}".`
          : "Connected to Vercel API successfully.",
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        ok: false,
        provider: "vercel",
        authError: err instanceof ProviderAuthError,
        message:
          err instanceof Error ? err.message : "Failed to connect to Vercel API.",
        latencyMs: Date.now() - started,
      };
    }
  },
};
