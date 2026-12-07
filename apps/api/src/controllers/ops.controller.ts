import type { Request, Response } from "express";
import {
  createOrgIntegration,
  deleteOpsService,
  deleteOrgIntegration,
  fetchGitHubDeploysForOrg,
  getRecentDeploys,
  INTEGRATION_PROVIDERS,
  InvalidInputError,
  listOpsServices,
  listOrgIntegrations,
  LOG_LEVELS,
  parsePlatformTarget,
  queryServiceLogs,
  testIntegrationConnection,
  testServiceConnection,
  updateOrgIntegration,
  upsertOpsService,
  type IntegrationProvider,
  type LogLevel,
} from "@vigil/core";
import { syncMonitoring } from "@vigil/worker/queue";

/** 400 for bad input, 500 for anything else. */
function sendError(res: Response, error: unknown, fallback: string) {
  const status = error instanceof InvalidInputError ? 400 : 500;
  res.status(status).json({ error: error instanceof Error ? error.message : fallback });
}

// GET /api/ops/services — List all registered services for the active org
export async function listServicesController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const services = await listOpsServices(orgId);
    res.json({ services });
  } catch (error) {
    sendError(res, error, "Failed to fetch services");
  }
}

// POST /api/ops/services — Create or update a service and where its logs live (GCP, Vercel, Render, Lambda, Cloudflare or a VPS)
export async function upsertServiceController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const body = req.body as {
      name?: string;
      integrationId?: string | null;
      tier?: number;
      owner?: string;
      slackChannel?: string;
      repoUrl?: string;
      githubBranch?: string;
      platform?: string;
      platformConfig?: Record<string, unknown>;
      monitoringEnabled?: boolean;
    };
    if (!body.name?.trim()) {
      throw new InvalidInputError("Service name is required.");
    }

    const service = await upsertOpsService({
      orgId,
      name: body.name,
      integrationId: body.integrationId || null,
      tier: body.tier,
      owner: body.owner,
      slackChannel: body.slackChannel,
      repoUrl: body.repoUrl,
      githubBranch: body.githubBranch,
      platformConfig: parsePlatformTarget(body.platform, body.platformConfig),
      monitoringEnabled: body.monitoringEnabled === true,
    });
    await syncMonitoring(orgId);
    res.status(201).json({ service });
  } catch (error) {
    sendError(res, error, "Failed to save service");
  }
}

// DELETE /api/ops/services/:id — Delete a service (admin/lead only). Its incidents are kept.
export async function deleteServiceController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const id = String(req.params.id ?? "").trim();
    if (!id) {
      throw new InvalidInputError("Service ID is required.");
    }

    const deleted = await deleteOpsService(orgId, id);
    if (!deleted) {
      res.status(404).json({ error: "Service not found." });
      return;
    }
    await syncMonitoring(orgId); // it may have been the org's last monitored service
    res.json({ deleted: true, id });
  } catch (error) {
    sendError(res, error, "Failed to delete service");
  }
}

// POST /api/ops/services/test-logs — "Test connection" in the Add service dialog
export async function testServiceLogsController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const { platform, platformConfig, integrationId } = req.body as {
      platform?: string;
      platformConfig?: Record<string, unknown>;
      integrationId?: string | null;
    };
    const target = parsePlatformTarget(platform, platformConfig);
    res.json(await testServiceConnection(orgId, integrationId || null, target));
  } catch (error) {
    sendError(res, error, "Connection test failed");
  }
}

// GET /api/ops/logs?service=&startTime=&endTime=&level=&keyword=&limit=
// Without startTime, returns the last 5 minutes (live tail).
export async function getLogsController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const query = req.query as Record<string, string | undefined>;
    if (!query.service?.trim()) {
      throw new InvalidInputError("Query parameter 'service' is required.");
    }
    if (query.level && !LOG_LEVELS.includes(query.level as LogLevel)) {
      throw new InvalidInputError(`level must be one of: ${LOG_LEVELS.join(", ")}.`);
    }

    const logs = await queryServiceLogs({
      orgId,
      service: query.service,
      start: query.startTime ? new Date(query.startTime) : undefined,
      end: query.endTime ? new Date(query.endTime) : undefined,
      level: query.level as LogLevel | undefined,
      keyword: query.keyword,
      limit: query.limit ? Number(query.limit) : undefined,
    });
    res.json({ logs });
  } catch (error) {
    sendError(res, error, "Failed to fetch logs");
  }
}

// GET /api/ops/integrations — List the org's connections (keys and tokens are never returned)
export async function listIntegrationsController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const integrations = await listOrgIntegrations(orgId);
    res.json({ integrations });
  } catch (error) {
    sendError(res, error, "Failed to fetch integrations");
  }
}

/** The public fields and secret from a create/update body. Older clients send the named fields. */
function readConnectionBody(body: {
  projectId?: string;
  config?: Record<string, unknown>;
  secret?: string;
  serviceAccountKey?: string;
  accessToken?: string;
}) {
  return {
    config: { ...(body.projectId ? { projectId: body.projectId } : {}), ...(body.config ?? {}) },
    secret: body.secret ?? body.serviceAccountKey ?? body.accessToken ?? "",
  };
}

// POST /api/ops/integrations — Save a connection (admin/lead only), then test it.
// Body: { provider?: "gcp" | "vercel" | "render" | "aws" | "cloudflare" | "ssh", name,
//         config: { …public fields }, secret } (projectId / serviceAccountKey / accessToken
//         are still accepted for GCP, Vercel and Render)
export async function createIntegrationController(req: Request, res: Response) {
  try {
    const { orgId, userId } = req.auth!;
    const body = req.body as {
      provider?: string;
      name?: string;
      projectId?: string;
      config?: Record<string, unknown>;
      secret?: string;
      serviceAccountKey?: string;
      accessToken?: string;
    };
    if (body.provider && !INTEGRATION_PROVIDERS.includes(body.provider as IntegrationProvider)) {
      throw new InvalidInputError(`Provider must be one of: ${INTEGRATION_PROVIDERS.join(", ")}.`);
    }
    const provider = (body.provider ?? "gcp") as IntegrationProvider;
    const { config, secret } = readConnectionBody(body);
    if (!body.name?.trim() || !secret.trim()) {
      throw new InvalidInputError("A name and the credentials are required.");
    }

    const created = await createOrgIntegration({
      orgId,
      createdBy: userId,
      provider,
      name: body.name,
      config,
      secret,
    });
    const { result, integration } = await testIntegrationConnection(orgId, created.id);
    res.status(201).json({ integration: integration ?? created, testResult: result });
  } catch (error) {
    sendError(res, error, "Failed to save the connection");
  }
}

// PATCH /api/ops/integrations/:id — Rename a connection, change its public fields, or replace
// its secret (admin/lead only), then re-test it. Blank fields are kept as they are.
export async function updateIntegrationController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const id = String(req.params.id ?? "").trim();
    if (!id) {
      throw new InvalidInputError("Integration ID is required.");
    }
    const body = req.body as {
      name?: string;
      projectId?: string;
      config?: Record<string, unknown>;
      secret?: string;
      serviceAccountKey?: string;
      accessToken?: string;
    };
    const { config, secret } = readConnectionBody(body);

    const updated = await updateOrgIntegration({
      orgId,
      integrationId: id,
      name: body.name,
      config,
      secret,
    });
    if (!updated) {
      res.status(404).json({ error: "Integration not found." });
      return;
    }
    const { result, integration } = await testIntegrationConnection(orgId, id);
    res.json({ integration: integration ?? updated, testResult: result });
  } catch (error) {
    sendError(res, error, "Failed to update the connection");
  }
}

// POST /api/ops/integrations/:id/test — Re-check a connection and update its status
export async function testIntegrationController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const id = String(req.params.id ?? "").trim();
    if (!id) {
      throw new InvalidInputError("Integration ID is required.");
    }
    res.json(await testIntegrationConnection(orgId, id));
  } catch (error) {
    sendError(res, error, "Failed to test integration");
  }
}

// DELETE /api/ops/integrations/:id — Delete a connection (admin/lead only)
export async function deleteIntegrationController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const id = String(req.params.id ?? "").trim();
    if (!id) {
      throw new InvalidInputError("Integration ID is required.");
    }

    const deleted = await deleteOrgIntegration(orgId, id);
    if (!deleted) {
      res.status(404).json({ error: "Integration not found." });
      return;
    }
    res.json({ deleted: true, id });
  } catch (error) {
    sendError(res, error, "Failed to delete integration");
  }
}

// GET /api/ops/deploys — List recent deploys
export async function listDeploysController(req: Request, res: Response) {
  try {
    const { orgId } = req.auth!;
    const service = req.query.service as string | undefined;

    const [dbDeploys, ghDeploys] = await Promise.all([
      getRecentDeploys(orgId, service, 15),
      fetchGitHubDeploysForOrg(orgId, service, 10),
    ]);

    res.json({ deploys: [...ghDeploys, ...dbDeploys] });
  } catch (error) {
    sendError(res, error, "Failed to fetch deploys");
  }
}
