"use client";

import { useEffect, useState, type ComponentType, type SubmitEvent } from "react";
import {
  Activity,
  Box,
  Boxes,
  ChevronRight,
  Cloud,
  GitBranch,
  Hash,
  LoaderCircle,
  MapPin,
  Plus,
  Server,
  Users,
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
} from "@/lib/api";
import type { DeploymentPlatform, OrgIntegrationRow } from "@/types/vigil";

const PLATFORMS = [
  { value: "cloud_run" as const, label: "Cloud Run", icon: Cloud },
  { value: "gcp_vm" as const, label: "GCP VM", icon: Server },
];

type ConfigKey = "projectId" | "serviceName" | "region" | "instanceName" | "zone";

interface ConfigField {
  key: ConfigKey;
  label: string;
  placeholder: string;
  icon: ComponentType<{ className?: string }>;
  optional?: boolean;
}

/** The fields each platform needs to find its logs in Cloud Logging. */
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
};

const EMPTY_CONFIG: Record<ConfigKey, string> = {
  projectId: "",
  serviceName: "",
  region: "",
  instanceName: "",
  zone: "",
};

/** "org/repo" from a GitHub URL, if it is one. */
function parseRepoSlug(url: string): string | undefined {
  return url.match(/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1];
}

/** Registers a service: its repository, owner, and where its logs live in GCP. */
export function ServicePlatformModal({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [tier, setTier] = useState<1 | 2 | 3>(1);
  const [repoUrl, setRepoUrl] = useState("");
  const [githubBranch, setGithubBranch] = useState("main");
  const [owner, setOwner] = useState("");
  const [slackChannel, setSlackChannel] = useState("");
  const [platform, setPlatform] = useState<DeploymentPlatform>("cloud_run");
  const [integrationId, setIntegrationId] = useState("");
  const [config, setConfig] = useState(EMPTY_CONFIG);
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

  const handleRepoChange = (value: string) => {
    setRepoUrl(value);
    const repoName = parseRepoSlug(value)?.split("/")[1];
    if (repoName && !name.trim()) setName(repoName);
  };

  /** The current platform's filled-in fields. */
  const platformConfig = () => {
    const filled: Record<string, string> = {};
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
          integrationId: integrationId || null,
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
        integrationId: integrationId || null,
        tier,
        owner,
        slackChannel,
        repoUrl,
        githubBranch,
        platform,
        platformConfig: platformConfig(),
      });
      onClose();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Couldn't save the service.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title="Add service"
      description="Link a service to its repository and its Google Cloud logs."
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
            {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {saving ? "Saving…" : "Add service"}
          </button>
        </>
      }
    >
      <div className="space-y-6">
        {/* Service */}
        <section className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
            <Field label="Name" htmlFor="svc-name">
              <TextInput
                id="svc-name"
                icon={Box}
                required
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="checkout-api"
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
            onChange={(next) => {
              setPlatform(next);
              setTestResult(null);
            }}
          />

          <Field
            label="GCP connection"
            htmlFor="svc-integration"
            hint="Manage connections in Settings → Google Cloud."
          >
            <Select
              id="svc-integration"
              value={integrationId}
              onChange={(e) => setIntegrationId(e.target.value)}
              aria-describedby="svc-integration-hint"
            >
              <option value="">
                {integrations.length > 0 ? "Default connection" : "No GCP connection yet"}
              </option>
              {integrations.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                  {i.publicConfig.projectId ? ` (${i.publicConfig.projectId})` : ""}
                </option>
              ))}
            </Select>
          </Field>

          <div key={platform} className="dash-fade grid gap-4 sm:grid-cols-3">
            {PLATFORM_FIELDS[platform].map((field) => (
              <Field key={field.key} label={field.label} htmlFor={`svc-${field.key}`} optional={field.optional}>
                <TextInput
                  id={`svc-${field.key}`}
                  icon={field.icon}
                  required={!field.optional}
                  value={config[field.key]}
                  onChange={(e) => setConfig((c) => ({ ...c, [field.key]: e.target.value }))}
                  placeholder={field.placeholder}
                />
              </Field>
            ))}
          </div>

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
