"use client";

import { useEffect, useState, type ComponentType, type SubmitEvent } from "react";
import {
  Activity,
  Box,
  Boxes,
  Check,
  ChevronRight,
  Cloud,
  Flame,
  GitBranch,
  Hash,
  LoaderCircle,
  MapPin,
  Plus,
  Rocket,
  Server,
  Terminal,
  Triangle,
  Users,
  Zap,
} from "lucide-react";
import { GitHubIcon } from "@/components/Icons";
import { Field, Select, TextInput } from "@/components/ui/form";
import { Modal } from "@/components/ui/Modal";
import { Notice } from "@/components/ui/Notice";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import {
  listIntegrations,
  registerService,
  testServiceLogs,
  type ConnectionTestResult,
  type ServiceRow,
} from "@/lib/api";
import { parseRepoSlug } from "@/lib/github";
import type { DeploymentPlatform, IntegrationProvider, OrgIntegrationRow, PlatformConfig } from "@/types/vigil";

const PLATFORMS = [
  { value: "cloud_run" as const, label: "Cloud Run", icon: Cloud },
  { value: "gcp_vm" as const, label: "GCP VM", icon: Server },
  { value: "vercel" as const, label: "Vercel", icon: Triangle },
  { value: "render" as const, label: "Render", icon: Rocket },
  { value: "lambda" as const, label: "AWS Lambda", icon: Zap },
  { value: "cloudflare_worker" as const, label: "Cloudflare", icon: Flame },
  { value: "vps" as const, label: "VPS (SSH)", icon: Terminal },
];

/** Platforms that need only a connection: its project or service ID comes from there. */
const CONNECTION_ONLY: DeploymentPlatform[] = ["vercel", "render"];

const PLATFORM_PROVIDER: Record<DeploymentPlatform, IntegrationProvider> = {
  cloud_run: "gcp",
  gcp_vm: "gcp",
  vercel: "vercel",
  render: "render",
  lambda: "aws",
  cloudflare_worker: "cloudflare",
  vps: "ssh",
};

const PROVIDER_LABELS: Record<DeploymentPlatform, string> = {
  cloud_run: "GCP",
  gcp_vm: "GCP",
  vercel: "Vercel",
  render: "Render",
  lambda: "AWS",
  cloudflare_worker: "Cloudflare",
  vps: "VPS (SSH)",
};

const SETTINGS_TAB: Record<DeploymentPlatform, string> = {
  cloud_run: "Google Cloud",
  gcp_vm: "Google Cloud",
  vercel: "Vercel",
  render: "Render",
  lambda: "AWS Lambda",
  cloudflare_worker: "Cloudflare",
  vps: "VPS (SSH)",
};

type ConfigKey = "projectId" | "serviceName" | "region" | "instanceName" | "zone";

interface ConfigField {
  key: ConfigKey;
  label: string;
  placeholder: string;
  icon: ComponentType<{ className?: string }>;
  optional?: boolean;
  hint?: string;
}

/** The fields each platform needs to locate its logs. */
const PLATFORM_FIELDS: Record<DeploymentPlatform, ConfigField[]> = {
  cloud_run: [
    { key: "projectId", label: "Project ID", placeholder: "my-gcp-production", icon: Boxes },
    { key: "serviceName", label: "Cloud Run service", placeholder: "checkout-api", icon: Box },
    { key: "region", label: "Region", placeholder: "us-central1", icon: MapPin, optional: true },
  ],
  gcp_vm: [
    { key: "projectId", label: "Project ID", placeholder: "my-gcp-production", icon: Boxes },
    { key: "instanceName", label: "Instance name", placeholder: "api-vm-01", icon: Server },
    { key: "zone", label: "Zone", placeholder: "us-central1-a", icon: MapPin, optional: true },
  ],
  vercel: [],
  render: [],
  lambda: [
    { key: "projectId", label: "Function name", placeholder: "checkout-api", icon: Zap },
    { key: "region", label: "Region", placeholder: "Default from connection", icon: MapPin, optional: true },
  ],
  cloudflare_worker: [
    {
      key: "projectId",
      label: "Worker script name",
      placeholder: "checkout-worker",
      icon: Flame,
      hint: "Requires Workers Logs enabled ([observability] enabled = true in wrangler.toml).",
    },
  ],
  vps: [
    {
      key: "projectId",
      label: "Systemd unit or log file",
      placeholder: "checkout-api or /var/log/app/error.log",
      icon: Terminal,
      hint: "Enter a systemd service name (read with journalctl) or an absolute log file path.",
    },
  ],
};

const EMPTY_CONFIG: Record<ConfigKey, string> = {
  projectId: "",
  serviceName: "",
  region: "",
  instanceName: "",
  zone: "",
};

/** The form's values for a saved platform config (empty for a new service). */
function toConfigFields(config: PlatformConfig | null | undefined): Record<ConfigKey, string> {
  if (config?.platform === "cloud_run") {
    return {
      ...EMPTY_CONFIG,
      projectId: config.projectId,
      serviceName: config.serviceName,
      region: config.region ?? "",
    };
  }
  if (config?.platform === "gcp_vm") {
    return {
      ...EMPTY_CONFIG,
      projectId: config.projectId,
      instanceName: config.instanceName,
      zone: config.zone ?? "",
    };
  }
  if (config?.platform === "lambda") {
    return {
      ...EMPTY_CONFIG,
      projectId: config.projectId,
      region: config.region ?? "",
    };
  }
  if (
    config?.platform === "vercel" ||
    config?.platform === "render" ||
    config?.platform === "cloudflare_worker" ||
    config?.platform === "vps"
  ) {
    return { ...EMPTY_CONFIG, projectId: config.projectId };
  }
  return EMPTY_CONFIG;
}

function connectionDetail(integration: OrgIntegrationRow): string {
  const c = integration.publicConfig;
  if (integration.provider === "aws") return c.region ?? c.accessKeyId ?? "";
  if (integration.provider === "cloudflare") return c.accountId ? `${c.accountId.slice(0, 8)}…` : "";
  if (integration.provider === "ssh") return c.host ? `${c.username}@${c.host}` : "";
  return c.projectId ?? "";
}

function toTier(tier: number | undefined): 1 | 2 | 3 {
  return tier === 2 || tier === 3 ? tier : 1;
}

interface ServicePlatformModalProps {
  /** The service to edit. Omit it to add a new one. */
  service?: ServiceRow;
  onClose: () => void;
}

/** Adds or edits a service: its repository, owner, and where its logs live. */
export function ServicePlatformModal({ service, onClose }: ServicePlatformModalProps) {
  const saved = service?.platformConfig;
  const [name, setName] = useState(service?.name ?? "");
  const [tier, setTier] = useState(toTier(service?.tier));
  const [repoUrl, setRepoUrl] = useState(service?.repoUrl ?? "");
  const [githubBranch, setGithubBranch] = useState(service?.githubBranch || "main");
  const [owner, setOwner] = useState(service?.owner ?? "");
  const [slackChannel, setSlackChannel] = useState(service?.slackChannel ?? "");
  const [platform, setPlatform] = useState<DeploymentPlatform>(
    saved?.platform ? saved.platform : "cloud_run"
  );
  const [integrationId, setIntegrationId] = useState(service?.integrationId ?? "");
  const [config, setConfig] = useState(() => toConfigFields(saved));
  const [monitoringEnabled, setMonitoringEnabled] = useState(service?.monitoringEnabled ?? false);
  const [integrations, setIntegrations] = useState<OrgIntegrationRow[]>([]);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    listIntegrations()
      .then(setIntegrations)
      .catch(() => {});
  }, []);

  const repoSlug = parseRepoSlug(repoUrl);
  const connectionOnly = CONNECTION_ONLY.includes(platform);
  const provider = PLATFORM_PROVIDER[platform];
  const providerLabel = PROVIDER_LABELS[platform];
  const providerIntegrations = integrations.filter((i) => i.provider === provider);
  /** The connection a Vercel/Render service uses: the one picked, else the first of that provider. */
  const pickedConnection = connectionOnly
    ? (providerIntegrations.find((i) => i.id === integrationId) ?? providerIntegrations[0])
    : undefined;
  const effectiveIntegrationId = connectionOnly ? (pickedConnection?.id ?? "") : integrationId;

  const handleRepoChange = (value: string) => {
    setRepoUrl(value);
    const repoName = parseRepoSlug(value)?.split("/")[1];
    if (repoName && !name.trim()) setName(repoName);
  };

  const handlePlatformChange = (next: DeploymentPlatform) => {
    const sameProvider = PLATFORM_PROVIDER[next] === PLATFORM_PROVIDER[platform];
    setPlatform(next);
    if (!sameProvider) {
      setIntegrationId(saved?.platform === next ? (service?.integrationId ?? "") : "");
      setConfig(saved?.platform === next ? toConfigFields(saved) : EMPTY_CONFIG);
    }
    setTestResult(null);
  };

  /** The current platform's filled-in fields. */
  const platformConfig = () => {
    const filled: Record<string, string> = {};
    if (connectionOnly) {
      const projectId = pickedConnection?.publicConfig.projectId ?? config.projectId;
      if (projectId) filled.projectId = projectId.trim();
      return filled;
    }
    for (const { key } of PLATFORM_FIELDS[platform]) {
      const value = config[key].trim();
      if (value) filled[key] = value;
    }
    return filled;
  };

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(
        await testServiceLogs({
          platform,
          integrationId: effectiveIntegrationId || null,
          platformConfig: platformConfig(),
        })
      );
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : "Connection test failed.",
      });
    } finally {
      setTesting(false);
    }
  };

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      await registerService({
        name: name.trim(),
        integrationId: effectiveIntegrationId || null,
        tier,
        owner,
        slackChannel,
        repoUrl,
        githubBranch,
        platform,
        platformConfig: platformConfig(),
        monitoringEnabled,
      });
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Couldn't save the service.");
    } finally {
      setSaving(false);
    }
  };

  const fields = PLATFORM_FIELDS[platform];
  const fieldsGrid =
    fields.length === 1 ? "grid-cols-1" : fields.length === 2 ? "sm:grid-cols-2" : "sm:grid-cols-3";

  return (
    <Modal
      title={service ? `Edit ${service.name}` : "Add service"}
      description={
        service
          ? "Update where this service's logs and code live."
          : "Link a service to its repository and where its logs live."
      }
      icon={Server}
      size="lg"
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button type="button" onClick={onClose} className="btn btn-ghost">
            Cancel
          </button>
          <button type="submit" disabled={saving || !name.trim()} className="btn btn-primary">
            {saving ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : service ? (
              <Check className="h-4 w-4" />
            ) : (
              <Plus className="h-4 w-4" />
            )}
            {saving ? "Saving…" : service ? "Save changes" : "Add service"}
          </button>
        </>
      }
    >
      <div className="space-y-6">
        {/* Service */}
        <section className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
            <Field
              label="Name"
              htmlFor="svc-name"
              hint={service ? "A service's name can't be changed." : undefined}
            >
              <TextInput
                id="svc-name"
                icon={Box}
                required
                autoFocus={!service}
                readOnly={Boolean(service)}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="checkout-api"
                aria-describedby={service ? "svc-name-hint" : undefined}
              />
            </Field>
            <Field label="Tier" htmlFor="svc-tier">
              <Select
                id="svc-tier"
                value={tier}
                onChange={(e) => setTier(Number(e.target.value) as 1 | 2 | 3)}
              >
                <option value={1}>Tier 1 · Critical</option>
                <option value={2}>Tier 2</option>
                <option value={3}>Tier 3</option>
              </Select>
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
            <Field
              label="Repository"
              htmlFor="svc-repo"
              optional
              hint={
                repoSlug ? (
                  <>
                    Detected <span className="font-mono text-emerald-300">{repoSlug}</span>
                  </>
                ) : (
                  "Lets Vigil read the commits behind each deploy."
                )
              }
            >
              <TextInput
                id="svc-repo"
                icon={GitHubIcon}
                value={repoUrl}
                onChange={(e) => handleRepoChange(e.target.value)}
                placeholder="https://github.com/org/repo"
                aria-describedby="svc-repo-hint"
              />
            </Field>
            <Field label="Branch" htmlFor="svc-branch">
              <TextInput
                id="svc-branch"
                icon={GitBranch}
                value={githubBranch}
                onChange={(e) => setGithubBranch(e.target.value)}
                placeholder="main"
              />
            </Field>
          </div>
        </section>

        {/* Logs */}
        <section className="space-y-4 border-t border-line pt-5">
          <div>
            <h3 className="text-[13.5px] font-semibold text-fg-strong">Logs</h3>
            <p className="mt-0.5 text-[12.5px] text-subtle">Where Vigil reads this service&apos;s logs.</p>
          </div>

          <SegmentedControl
            label="Platform"
            options={PLATFORMS}
            value={platform}
            onChange={handlePlatformChange}
            size="sm"
          />

          <Field
            label={`${providerLabel} connection`}
            htmlFor="svc-integration"
            hint={`Manage connections in Settings → ${SETTINGS_TAB[platform]}.`}
          >
            <Select
              id="svc-integration"
              value={effectiveIntegrationId}
              onChange={(e) => setIntegrationId(e.target.value)}
              aria-describedby="svc-integration-hint"
            >
              {!connectionOnly && (
                <option value="">
                  {providerIntegrations.length > 0 ? "Default connection" : `No ${providerLabel} connection yet`}
                </option>
              )}
              {connectionOnly && providerIntegrations.length === 0 && (
                <option value="">No {providerLabel} connection yet</option>
              )}
              {providerIntegrations.map((i) => {
                const detail = connectionDetail(i);
                return (
                  <option key={i.id} value={i.id}>
                    {i.name}
                    {detail ? ` (${detail})` : ""}
                  </option>
                );
              })}
            </Select>
          </Field>

          {!connectionOnly && (
            <div key={platform} className={`dash-fade grid gap-4 ${fieldsGrid}`}>
              {fields.map((field) => (
                <Field
                  key={field.key}
                  label={field.label}
                  htmlFor={`svc-${field.key}`}
                  optional={field.optional}
                  hint={field.hint}
                >
                  <TextInput
                    id={`svc-${field.key}`}
                    icon={field.icon}
                    required={!field.optional}
                    value={config[field.key]}
                    onChange={(e) => setConfig((c) => ({ ...c, [field.key]: e.target.value }))}
                    placeholder={field.placeholder}
                    aria-describedby={field.hint ? `svc-${field.key}-hint` : undefined}
                  />
                </Field>
              ))}
            </div>
          )}

          <div className="space-y-3">
            <button
              type="button"
              onClick={testConnection}
              disabled={testing}
              className="btn btn-outline btn-sm"
            >
              {testing ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Activity className="h-3.5 w-3.5" />
              )}
              {testing ? "Testing…" : "Test connection"}
            </button>
            {testResult && (
              <Notice tone={testResult.ok ? "success" : "error"}>{testResult.message}</Notice>
            )}
          </div>

          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-line p-3.5">
            <input
              type="checkbox"
              checked={monitoringEnabled}
              onChange={(e) => setMonitoringEnabled(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-accent"
            />
            <span>
              <span className="block text-[13px] font-medium text-fg">
                Watch logs and open incidents automatically
              </span>
              <span className="mt-0.5 block text-[12.5px] leading-relaxed text-subtle">
                Vigil checks this service&apos;s errors every minute. It opens an incident on a crash,
                or on 10 or more errors within 5 minutes.
              </span>
            </span>
          </label>
        </section>

        {/* Ownership (optional) */}
        <details className="group border-t border-line pt-5">
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 rounded-md text-[13px] font-medium text-muted hover:text-fg [&::-webkit-details-marker]:hidden">
            <ChevronRight className="h-4 w-4 transition-transform group-open:rotate-90" />
            Owner and Slack channel
            <span className="font-normal text-subtle">· optional</span>
          </summary>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Owner" htmlFor="svc-owner">
              <TextInput
                id="svc-owner"
                icon={Users}
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
                placeholder="payments-team"
              />
            </Field>
            <Field label="Slack channel" htmlFor="svc-slack">
              <TextInput
                id="svc-slack"
                icon={Hash}
                value={slackChannel}
                onChange={(e) => setSlackChannel(e.target.value)}
                placeholder="incidents"
              />
            </Field>
          </div>
        </details>

        {saveError && <Notice tone="error">{saveError}</Notice>}
      </div>
    </Modal>
  );
}
