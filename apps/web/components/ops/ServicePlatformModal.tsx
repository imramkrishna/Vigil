"use client";

import React, { useEffect, useState } from "react";
import { X, Loader2, ChevronRight } from "lucide-react";
import {
  listIntegrations,
  testServiceLogs,
  type ConnectionTestResult,
} from "@/lib/api";
import type {
  DeploymentPlatform,
  OrgIntegrationRow,
  ServiceRegistrationPayload,
} from "../../types/vigil";

interface ServicePlatformModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRegisterService: (
    service: ServiceRegistrationPayload
  ) => Promise<boolean> | void;
  initialService?: Partial<ServiceRegistrationPayload>;
}

const PLATFORMS: { id: DeploymentPlatform; label: string }[] = [
  { id: "cloud_run", label: "Cloud Run" },
  { id: "gcp_vm", label: "GCP VM" },
];

/** The fields each platform needs to find its logs in Cloud Logging. */
const PLATFORM_FIELDS: Record<
  DeploymentPlatform,
  { key: string; label: string; placeholder: string; optional?: boolean }[]
> = {
  cloud_run: [
    { key: "projectId", label: "Project ID", placeholder: "my-gcp-production" },
    { key: "serviceName", label: "Cloud Run service", placeholder: "checkout-api" },
    { key: "region", label: "Region (optional)", placeholder: "us-central1", optional: true },
  ],
  gcp_vm: [
    { key: "projectId", label: "Project ID", placeholder: "my-gcp-production" },
    { key: "instanceName", label: "Instance name", placeholder: "api-vm-01" },
    { key: "zone", label: "Zone (optional)", placeholder: "us-central1-a", optional: true },
  ],
};

export const ServicePlatformModal: React.FC<ServicePlatformModalProps> = ({
  isOpen,
  onClose,
  onRegisterService,
  initialService,
}) => {
  const [name, setName] = useState(initialService?.name || "");
  const [tier, setTier] = useState<1 | 2 | 3>(initialService?.tier || 1);
  const [owner, setOwner] = useState(initialService?.owner || "");
  const [slackChannel, setSlackChannel] = useState(
    initialService?.slackChannel || ""
  );
  const [repoUrl, setRepoUrl] = useState(initialService?.repoUrl || "");
  const [githubBranch, setGithubBranch] = useState(
    initialService?.githubBranch || "main"
  );
  const [platform, setPlatform] = useState<DeploymentPlatform>(
    initialService?.platform || "cloud_run"
  );
  const [integrationId, setIntegrationId] = useState<string>(
    initialService?.integrationId || ""
  );
  const [integrations, setIntegrations] = useState<OrgIntegrationRow[]>([]);

  const [platformConfig, setPlatformConfig] = useState<Record<string, string>>({
    projectId: "",
    serviceName: "",
    region: "",
    instanceName: "",
    zone: "",
    ...initialService?.platformConfig,
  });

  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [showMore, setShowMore] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    listIntegrations()
      .then(setIntegrations)
      .catch(() => {});

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleConfigChange = (key: string, value: string) => {
    setPlatformConfig((prev) => ({ ...prev, [key]: value }));
  };

  /** The current platform's filled-in fields. */
  const buildPlatformConfig = () => {
    const config: Record<string, string> = {};
    for (const { key } of PLATFORM_FIELDS[platform]) {
      const value = (platformConfig[key] || "").trim();
      if (value) config[key] = value;
    }
    return config;
  };

  const handleTestConnection = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      setTestResult(
        await testServiceLogs({
          platform,
          integrationId: integrationId || null,
          platformConfig: buildPlatformConfig(),
        })
      );
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : "Connection test failed.",
      });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setIsSaving(true);
    try {
      const saved = await onRegisterService({
        name: name.trim(),
        integrationId: integrationId || null,
        tier,
        owner,
        slackChannel,
        repoUrl,
        githubBranch,
        platform,
        platformConfig: buildPlatformConfig(),
      });
      if (saved === false) {
        setTestResult({
          ok: false,
          message: "Couldn't save the service. Check the fields and try again.",
        });
        return;
      }
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  const repoMatch = repoUrl.match(
    /github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/
  );
  const canSubmit = name.trim().length > 0 && !isSaving;

  const onRepoChange = (v: string) => {
    setRepoUrl(v);
    const m = v.match(/github\.com\/[\w.-]+\/([\w.-]+?)(?:\.git)?\/?$/);
    if (m && !name.trim()) setName(m[1]);
  };

  const labelClass = "mb-1.5 block text-[12px] font-medium text-[#94969e]";

  return (
    <div
      className="dash-fade fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-service-title"
        className="dash-pop flex max-h-[90vh] w-full max-w-[540px] flex-col overflow-hidden rounded-2xl border border-white/[0.09] bg-[#1d1f24] shadow-[0_24px_64px_-16px_rgba(0,0,0,0.85)]"
      >
        <div className="flex items-start justify-between border-b border-white/[0.06] px-6 py-4">
          <div>
            <h3
              id="add-service-title"
              className="text-[15.5px] font-semibold text-[#ececef]"
            >
              Add service
            </h3>
            <p className="mt-0.5 text-[12.5px] text-[#8a8c95]">
              Link a service to a GCP connection for live &amp; historical logs.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="-mr-1 flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#8a8c95] transition-colors hover:bg-white/[0.06] hover:text-[#ececef]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="dash-scroll flex-1 space-y-4 overflow-y-auto px-6 py-5">
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label htmlFor="svc-name" className={labelClass}>
                Name
              </label>
              <input
                id="svc-name"
                required
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="checkout-api"
                className="dash-input"
              />
            </div>
            <div>
              <label htmlFor="svc-tier" className={labelClass}>
                Tier
              </label>
              <select
                id="svc-tier"
                value={tier}
                onChange={(e) => setTier(Number(e.target.value) as 1 | 2 | 3)}
                className="dash-input"
              >
                <option value={1}>Tier 1</option>
                <option value={2}>Tier 2</option>
                <option value={3}>Tier 3</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label
                htmlFor="svc-repo"
                className={`${labelClass} flex items-center justify-between`}
              >
                <span>Repository</span>
                {repoMatch && (
                  <span className="font-mono-only text-[11px] font-normal text-emerald-400">
                    {repoMatch[1]}
                  </span>
                )}
              </label>
              <input
                id="svc-repo"
                value={repoUrl}
                onChange={(e) => onRepoChange(e.target.value)}
                placeholder="https://github.com/org/repo"
                className="dash-input"
              />
            </div>
            <div>
              <label htmlFor="svc-branch" className={labelClass}>
                Branch
              </label>
              <input
                id="svc-branch"
                value={githubBranch}
                onChange={(e) => setGithubBranch(e.target.value)}
                placeholder="main"
                className="dash-input"
              />
            </div>
          </div>

          <div>
            <span className={labelClass}>Platform</span>
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-white/[0.07] bg-[#141519] p-1">
              {PLATFORMS.map((p) => {
                const active = platform === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setPlatform(p.id);
                      setTestResult(null);
                    }}
                    className={`cursor-pointer rounded-lg py-1.5 text-[12px] font-medium transition-colors ${
                      active
                        ? "bg-white/[0.11] text-[#ececef]"
                        : "text-[#8a8c95] hover:text-[#d8dae0]"
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label htmlFor="svc-integration" className={labelClass}>
              GCP connection
            </label>
            <select
              id="svc-integration"
              value={integrationId}
              onChange={(e) => setIntegrationId(e.target.value)}
              className="dash-input"
            >
              <option value="">
                {integrations.length > 0
                  ? "Use the default GCP connection"
                  : "No GCP connection yet (add one in Settings → Integrations)"}
              </option>
              {integrations.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} · {i.publicConfig.projectId ?? "no project"} · {i.status}
                </option>
              ))}
            </select>
          </div>

          <div
            key={platform}
            className="dash-fade grid grid-cols-1 gap-3 sm:grid-cols-3"
          >
            {PLATFORM_FIELDS[platform].map((field) => (
              <div key={field.key}>
                <label htmlFor={`svc-cfg-${field.key}`} className={labelClass}>
                  {field.label}
                </label>
                <input
                  id={`svc-cfg-${field.key}`}
                  required={!field.optional}
                  value={platformConfig[field.key] || ""}
                  onChange={(e) => handleConfigChange(field.key, e.target.value)}
                  placeholder={field.placeholder}
                  className="dash-input"
                />
              </div>
            ))}
          </div>

          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowMore((v) => !v)}
              aria-expanded={showMore}
              className="inline-flex cursor-pointer items-center gap-1.5 text-[12.5px] text-[#8a8c95] transition-colors hover:text-[#ececef]"
            >
              <ChevronRight
                className={`h-3.5 w-3.5 transition-transform ${
                  showMore ? "rotate-90" : ""
                }`}
                aria-hidden="true"
              />
              <span>Owner &amp; Slack channel</span>
            </button>

            {showMore && (
              <div className="dash-rise mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="svc-owner" className={labelClass}>
                    Owner
                  </label>
                  <input
                    id="svc-owner"
                    value={owner}
                    onChange={(e) => setOwner(e.target.value)}
                    placeholder="payments-core"
                    className="dash-input"
                  />
                </div>
                <div>
                  <label htmlFor="svc-slack" className={labelClass}>
                    Slack channel
                  </label>
                  <input
                    id="svc-slack"
                    value={slackChannel}
                    onChange={(e) => setSlackChannel(e.target.value)}
                    placeholder="#incidents"
                    className="dash-input"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] px-6 py-4">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <button
              type="button"
              disabled={isTesting}
              onClick={handleTestConnection}
              className="dash-btn-ghost shrink-0"
            >
              {isTesting && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              <span>{isTesting ? "Testing…" : "Test connection"}</span>
            </button>
            {testResult && (
              <span
                className={`truncate text-[12px] ${
                  testResult.ok ? "text-emerald-400" : "text-rose-400"
                }`}
                title={testResult.message}
              >
                {testResult.message}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="dash-btn-ghost">
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="dash-btn-primary"
            >
              {isSaving && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              )}
              <span>Add service</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};
