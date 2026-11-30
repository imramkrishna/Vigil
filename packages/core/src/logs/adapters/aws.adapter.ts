import {
  CloudWatchLogsClient,
  DescribeLogStreamsCommand,
  FilterLogEventsCommand,
} from "@aws-sdk/client-cloudwatch-logs";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";
import { redactLogMessage } from "../../security";
import {
  inferLevelFromMessage,
  PROVIDER_TIMEOUT_MS,
  ProviderAuthError,
  type AdapterQueryOptions,
  type LogEntry,
  type LogProviderAdapter,
  type TestConnectionResult,
} from "../types";

interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

function resolveAwsConfig(opts: {
  platform: string;
  platformConfig?: Record<string, unknown> | null;
  integration?: { publicConfig?: Record<string, unknown> } | null;
}) {
  const pc = (opts.platformConfig ?? {}) as Record<string, unknown>;
  const ic = (opts.integration?.publicConfig ?? {}) as Record<string, unknown>;
  const region = String(pc.region ?? ic.region ?? "us-east-1").trim();
  const functionName = String(pc.functionName ?? "").trim();
  const logGroupName = String(
    pc.logGroupName ??
      (opts.platform === "aws_lambda" && functionName
        ? `/aws/lambda/${functionName}`
        : "")
  ).trim();
  const instanceId = String(pc.instanceId ?? "").trim();
  const roleArn = String(ic.roleArn ?? "").trim();
  const externalId = String(ic.externalId ?? "").trim();

  return { region, functionName, logGroupName, instanceId, roleArn, externalId };
}

async function resolveAwsCredentials(opts: {
  region: string;
  roleArn: string;
  externalId: string;
  integration?: { authMethod?: string } | null;
  decryptedSecret?: string | null;
}): Promise<AwsCredentials | undefined> {
  if (opts.integration?.authMethod === "sts_assume_role") {
    if (!opts.roleArn) {
      throw new ProviderAuthError(
        "AWS IAM Role ARN is missing on this integration."
      );
    }
    const sts = new STSClient({ region: opts.region });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
    try {
      const assumed = await sts.send(
        new AssumeRoleCommand({
          RoleArn: opts.roleArn,
          RoleSessionName: `vigil-logs-${Date.now()}`,
          DurationSeconds: 900,
          ...(opts.externalId ? { ExternalId: opts.externalId } : {}),
        }),
        { abortSignal: controller.signal }
      );
      if (
        !assumed.Credentials?.AccessKeyId ||
        !assumed.Credentials?.SecretAccessKey
      ) {
        throw new ProviderAuthError("AWS STS AssumeRole returned empty credentials.");
      }
      return {
        accessKeyId: assumed.Credentials.AccessKeyId,
        secretAccessKey: assumed.Credentials.SecretAccessKey,
        sessionToken: assumed.Credentials.SessionToken,
      };
    } catch (err) {
      if (err instanceof ProviderAuthError) throw err;
      throw new ProviderAuthError(
        `AWS STS AssumeRole failed: ${err instanceof Error ? err.message : "check IAM trust policy and ExternalId"}`
      );
    } finally {
      clearTimeout(timer);
    }
  }

  if (opts.integration?.authMethod === "api_key" && opts.decryptedSecret) {
    try {
      const parsed = JSON.parse(opts.decryptedSecret) as {
        accessKeyId?: string;
        secretAccessKey?: string;
      };
      if (parsed.accessKeyId && parsed.secretAccessKey) {
        return {
          accessKeyId: parsed.accessKeyId,
          secretAccessKey: parsed.secretAccessKey,
        };
      }
    } catch {
      const [accessKeyId, secretAccessKey] = opts.decryptedSecret.split(":");
      if (accessKeyId && secretAccessKey) {
        return { accessKeyId: accessKeyId.trim(), secretAccessKey: secretAccessKey.trim() };
      }
    }
    throw new ProviderAuthError(
      'Invalid AWS credential format. Provide JSON {"accessKeyId","secretAccessKey"} or "ACCESS_KEY:SECRET_KEY".'
    );
  }

  if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
    return {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    };
  }

  throw new ProviderAuthError(
    "No AWS credentials configured. Connect an AWS integration in Settings → Integrations."
  );
}

async function queryCloudWatchLogs(opts: AdapterQueryOptions): Promise<LogEntry[]> {
  const cfg = resolveAwsConfig({
    platform: opts.platform,
    platformConfig: opts.platformConfig as Record<string, unknown> | null,
    integration: opts.integration,
  });

  if (!cfg.logGroupName) {
    throw new Error(
      "AWS CloudWatch logGroupName (or Lambda functionName) is required."
    );
  }

  const credentials = await resolveAwsCredentials({
    region: cfg.region,
    roleArn: cfg.roleArn,
    externalId: cfg.externalId,
    integration: opts.integration,
    decryptedSecret: opts.decryptedSecret,
  });

  const client = new CloudWatchLogsClient({
    region: cfg.region,
    credentials,
  });

  const filterTerms = [
    opts.level && opts.level !== "info" && opts.level !== "debug"
      ? opts.level.toUpperCase()
      : undefined,
    opts.keyword?.trim(),
  ].filter(Boolean);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);

  try {
    const res = await client.send(
      new FilterLogEventsCommand({
        logGroupName: cfg.logGroupName,
        startTime: opts.startTimeMs,
        endTime: opts.endTimeMs,
        limit: opts.limit,
        ...(cfg.instanceId ? { logStreamNamePrefix: cfg.instanceId } : {}),
        ...(filterTerms.length > 0
          ? { filterPattern: filterTerms.join(" ") }
          : {}),
      }),
      { abortSignal: controller.signal }
    );

    const events = res.events ?? [];
    events.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));

    return events.slice(0, opts.limit).map((ev, idx) => {
      const rawMessage = (ev.message ?? "").trim();
      return {
        id: ev.eventId ?? `cw-${idx}`,
        timestamp: ev.timestamp
          ? new Date(ev.timestamp).toISOString()
          : new Date().toISOString(),
        service: opts.serviceName,
        platform: opts.platform,
        level: inferLevelFromMessage(rawMessage, opts.level),
        message: redactLogMessage(rawMessage),
        metadata: {
          region: cfg.region,
          logGroupName: cfg.logGroupName,
          logStreamName: ev.logStreamName,
        },
      };
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.includes("AccessDenied") ||
      msg.includes("UnrecognizedClientException") ||
      msg.includes("InvalidClientTokenId")
    ) {
      throw new ProviderAuthError(`AWS CloudWatch access denied: ${msg}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export const awsAdapter: LogProviderAdapter = {
  provider: "aws",

  async getLiveLogs(opts) {
    return queryCloudWatchLogs(opts);
  },

  async getLogsByTimestamp(opts) {
    return queryCloudWatchLogs(opts);
  },

  async testConnection(opts): Promise<TestConnectionResult> {
    const started = Date.now();
    try {
      const cfg = resolveAwsConfig({
        platform: opts.platform,
        platformConfig: opts.platformConfig as Record<string, unknown> | null,
        integration: opts.integration,
      });

      const credentials = await resolveAwsCredentials({
        region: cfg.region,
        roleArn: cfg.roleArn,
        externalId: cfg.externalId,
        integration: opts.integration,
        decryptedSecret: opts.decryptedSecret,
      });

      if (!cfg.logGroupName) {
        return {
          ok: true,
          provider: "aws",
          message: `AWS credentials verified in ${cfg.region}. Select a log group on a service to tail logs.`,
          latencyMs: Date.now() - started,
        };
      }

      const client = new CloudWatchLogsClient({
        region: cfg.region,
        credentials,
      });
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
      try {
        const res = await client.send(
          new DescribeLogStreamsCommand({
            logGroupName: cfg.logGroupName,
            orderBy: "LastEventTime",
            descending: true,
            limit: 1,
          }),
          { abortSignal: controller.signal }
        );
        return {
          ok: true,
          provider: "aws",
          message: `Connected to CloudWatch log group "${cfg.logGroupName}" (${cfg.region}).`,
          sampleCount: res.logStreams?.length ?? 0,
          latencyMs: Date.now() - started,
        };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return {
        ok: false,
        provider: "aws",
        authError: err instanceof ProviderAuthError,
        message:
          err instanceof Error
            ? err.message
            : "Failed to connect to AWS CloudWatch Logs.",
        latencyMs: Date.now() - started,
      };
    }
  },
};
