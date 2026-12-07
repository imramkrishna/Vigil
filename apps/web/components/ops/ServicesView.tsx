"use client";

import { useEffect, useState } from "react";
import {
  Activity,
  Cloud,
  Flame,
  GitBranch,
  Hash,
  Pencil,
  Plus,
  Rocket,
  Search,
  SearchX,
  Server,
  Terminal,
  Trash2,
  Triangle,
  TriangleAlert,
  Users,
  Zap,
} from "lucide-react";
import { GitHubIcon } from "@/components/Icons";
import { ServicePlatformModal } from "@/components/ops/ServicePlatformModal";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { TextInput } from "@/components/ui/form";
import { Notice } from "@/components/ui/Notice";
import { SkeletonList } from "@/components/ui/SkeletonList";
import { deleteService, listServices, type ServiceRow } from "@/lib/api";
import { parseRepoSlug } from "@/lib/github";
import type { PlatformConfig } from "@/types/vigil";

/** Where a service runs, for display. Null when its logs aren't set up. */
function runtimeOf(config: PlatformConfig | null) {
  if (config?.platform === "cloud_run") {
    return {
      icon: Cloud,
      label: "Cloud Run",
      resource: config.serviceName,
      location: config.region,
      projectId: config.projectId,
    };
  }
  if (config?.platform === "gcp_vm") {
    return {
      icon: Server,
      label: "Compute Engine VM",
      resource: config.instanceName,
      location: config.zone,
      projectId: config.projectId,
    };
  }
  if (config?.platform === "vercel") {
    return {
      icon: Triangle,
      label: "Vercel",
      resource: "Production",
      location: undefined,
      projectId: config.projectId,
    };
  }
  if (config?.platform === "render") {
    return {
      icon: Rocket,
      label: "Render",
      resource: "Web service",
      location: undefined,
      projectId: config.projectId,
    };
  }
  if (config?.platform === "lambda") {
    return {
      icon: Zap,
      label: "AWS Lambda",
      resource: config.projectId,
      location: config.region,
      projectId: undefined,
    };
  }
  if (config?.platform === "cloudflare_worker") {
    return {
      icon: Flame,
      label: "Cloudflare Worker",
      resource: config.projectId,
      location: undefined,
      projectId: undefined,
    };
  }
  if (config?.platform === "vps") {
    return {
      icon: Terminal,
      label: "VPS (SSH)",
      resource: config.projectId,
      location: undefined,
      projectId: undefined,
    };
  }
  return null;
}

/** Whether the service's name, owner, repository or project contains the (lowercase) query. */
function matches(service: ServiceRow, query: string) {
  return [service.name, service.owner, service.repoUrl, service.platformConfig?.projectId].some((value) =>
    value?.toLowerCase().includes(query)
  );
}

function Separator() {
  return (
    <span aria-hidden="true" className="text-faint">
      ·
    </span>
  );
}

interface ServiceItemProps {
  service: ServiceRow;
  onEdit: () => void;
  /** Called once the user has confirmed. */
  onDelete: () => void;
}

function ServiceItem({ service, onEdit, onDelete }: ServiceItemProps) {
  const [confirming, setConfirming] = useState(false);
  const runtime = runtimeOf(service.platformConfig);
  const Icon = runtime?.icon ?? Server;
  const repoUrl = service.repoUrl ?? "";

  return (
    <li className="flex items-start gap-3.5 px-5 py-4">
      <span className="icon-tile mt-0.5">
        <Icon className="h-4 w-4" />
      </span>

      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-[14px] font-semibold text-fg-strong [overflow-wrap:anywhere]">{service.name}</h3>
          <Badge tone={service.tier === 1 ? "accent" : "neutral"}>
            {service.tier === 1 ? "Tier 1 · Critical" : `Tier ${service.tier}`}
          </Badge>
          {service.monitoringEnabled && (
            <Badge tone="success" icon={Activity}>
              Watching logs
            </Badge>
          )}
        </div>

        {runtime ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-muted">
            <span>{runtime.label}</span>
            <Separator />
            <span className="font-mono text-[12px]">{runtime.resource}</span>
            {runtime.location && (
              <>
                <Separator />
                <span>{runtime.location}</span>
              </>
            )}
            {runtime.projectId && (
              <>
                <Separator />
                <span className="font-mono text-[12px] text-subtle">
                  {runtime.projectId}
                </span>
              </>
            )}
          </p>
        ) : (
          <Badge tone="warning" icon={TriangleAlert}>
            Logs not set up
          </Badge>
        )}

        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-subtle">
          {repoUrl ? (
            <a
              href={repoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-w-0 items-center gap-1.5 text-muted transition-colors hover:text-fg-strong"
            >
              <GitHubIcon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{parseRepoSlug(repoUrl) ?? repoUrl}</span>
              <span className="inline-flex items-center gap-1 font-mono text-[11.5px] text-subtle">
                <GitBranch className="h-3 w-3" />
                {service.githubBranch || "main"}
              </span>
            </a>
          ) : (
            <span>No repository linked</span>
          )}
          {service.owner && (
            <span className="inline-flex items-center gap-1.5">
              <Users className="h-3.5 w-3.5" />
              {service.owner}
            </span>
          )}
          {service.slackChannel && (
            <span className="inline-flex items-center gap-1">
              <Hash className="h-3.5 w-3.5" />
              {service.slackChannel.replace(/^#/, "")}
            </span>
          )}
        </p>
      </div>

      {confirming ? (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <span className="text-[12.5px] text-muted">Delete this service? Its incidents are kept.</span>
          <button type="button" onClick={onDelete} className="btn btn-danger btn-sm">
            Delete
          </button>
          <button type="button" onClick={() => setConfirming(false)} className="btn btn-ghost btn-sm">
            Cancel
          </button>
        </div>
      ) : (
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={onEdit}
            aria-label={`Edit ${service.name}`}
            className="btn btn-ghost btn-sm"
          >
            <Pencil className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Edit</span>
          </button>
          <button
            type="button"
            onClick={() => setConfirming(true)}
            aria-label={`Delete ${service.name}`}
            title="Delete"
            className="btn btn-ghost btn-icon btn-sm hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </li>
  );
}

/** The org's registered services: where each one's logs and code live. */
export function ServicesView() {
  const [services, setServices] = useState<ServiceRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [query, setQuery] = useState("");
  /** The service being edited, "new" while adding one, or null. */
  const [editing, setEditing] = useState<ServiceRow | "new" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listServices()
      .then((rows) => {
        if (!active) return;
        setServices(rows);
        setError(null);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Couldn't load services.");
      });
    return () => {
      active = false;
    };
  }, [version]);

  const reload = () => setVersion((v) => v + 1);

  /** Removes the row right away, and puts it back if the server refuses. */
  const handleDelete = async (service: ServiceRow) => {
    setActionError(null);
    const previous = services;
    setServices((rows) => rows?.filter((row) => row.id !== service.id) ?? rows);
    try {
      await deleteService(service.id);
    } catch (err) {
      setServices(previous);
      setActionError(err instanceof Error ? err.message : `Couldn't delete ${service.name}.`);
    }
  };

  const q = query.trim().toLowerCase();
  const visible = (services ?? []).filter((service) => !q || matches(service, q));

  const addButton = (
    <button type="button" onClick={() => setEditing("new")} className="btn btn-primary">
      <Plus className="h-4 w-4" />
      Add service
    </button>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[200px] flex-1 sm:max-w-[320px]">
          <TextInput
            icon={Search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter services…"
            aria-label="Filter services"
          />
        </div>
        <div className="ml-auto">{addButton}</div>
      </div>

      {error && (
        <Notice tone="error">
          {error}{" "}
          <button type="button" onClick={reload} className="cursor-pointer font-medium underline underline-offset-2">
            Try again
          </button>
        </Notice>
      )}
      {actionError && (
        <Notice tone="error" onDismiss={() => setActionError(null)}>
          {actionError}
        </Notice>
      )}

      {services === null ? (
        !error && (
          <div className="card overflow-hidden">
            <SkeletonList label="Loading services" />
          </div>
        )
      ) : (
        <div className="card overflow-hidden">
          {services.length === 0 ? (
            <EmptyState
              icon={Server}
              title="No services yet"
              description="Add a service so Vigil can read its logs and the commits behind each deploy."
              action={addButton}
            />
          ) : visible.length === 0 ? (
            <EmptyState icon={SearchX} title="No matching services" description="Try a different search." />
          ) : (
            <ul className="divide-y divide-line">
              {visible.map((service) => (
                <ServiceItem
                  key={service.id}
                  service={service}
                  onEdit={() => setEditing(service)}
                  onDelete={() => void handleDelete(service)}
                />
              ))}
            </ul>
          )}
        </div>
      )}

      {editing && (
        <ServicePlatformModal
          service={editing === "new" ? undefined : editing}
          onClose={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}
