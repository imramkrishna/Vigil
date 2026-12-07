"use client";

import { useEffect, useRef, useState, type DragEvent, type SubmitEvent } from "react";
import {
  Boxes,
  CircleCheck,
  CircleX,
  Clock,
  Cloud,
  FileKey,
  FileUp,
  Flame,
  Globe,
  Hash,
  KeyRound,
  LoaderCircle,
  MapPin,
  Pencil,
  Plus,
  RefreshCw,
  Rocket,
  Tag,
  Terminal,
  Trash,
  Triangle,
  User,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field, TextArea, TextInput } from "@/components/ui/form";
import { Notice } from "@/components/ui/Notice";
import { VigilLoader } from "@/components/VigilLoader";
import {
  createIntegration,
  deleteIntegration,
  listIntegrations,
  testIntegration,
  updateIntegration,
} from "@/lib/api";
import { formatRelativeTime } from "@/lib/format";
import type { IntegrationProvider, IntegrationStatus, OrgIntegrationRow } from "@/types/vigil";

interface PublicFieldSpec {
  key: string;
  label: string;
  placeholder: string;
  icon: LucideIcon;
  hint?: string;
  optional?: boolean;
  defaultValue?: string;
}

interface SecretSpec {
  label: string;
  pluralLabel: string;
  kind: "password" | "json_file" | "pem_file";
  placeholder: string;
  dropLabel?: string;
  accept?: string;
}

interface ProviderSpec {
  title: string;
  description: string;
  icon: LucideIcon;
  emptyTitle: string;
  emptyDescription: string;
  namePlaceholder: string;
  steps: string[];
  fields: PublicFieldSpec[];
  secret: SecretSpec;
  summary: (config: OrgIntegrationRow["publicConfig"]) => string;
}

const PROVIDERS: Record<IntegrationProvider, ProviderSpec> = {
  gcp: {
    title: "Connect Google Cloud",
    description: "Vigil reads Cloud Run and VM logs with a read-only service account key.",
    icon: Cloud,
    emptyTitle: "No GCP connection yet",
    emptyDescription: "Add one above so Vigil can read your Cloud Run and VM logs.",
    namePlaceholder: "GCP Production",
    steps: [
      "Create a service account in the project that runs your services.",
      "Grant it the Logs Viewer role (roles/logging.viewer).",
      "Create a JSON key for it and add it below.",
    ],
    fields: [
      {
        key: "projectId",
        label: "Project ID",
        placeholder: "my-gcp-project",
        icon: Boxes,
        hint: "Filled in from the key file.",
      },
    ],
    secret: {
      label: "Service account key",
      pluralLabel: "Keys",
      kind: "json_file",
      placeholder: '{"type": "service_account", "project_id": "…", "private_key": "…"}',
      dropLabel: "Drop the JSON key file here",
      accept: "application/json,.json",
    },
    summary: (c) => [c.projectId, c.clientEmail].filter(Boolean).join(" · "),
  },
  vercel: {
    title: "Connect Vercel",
    description: "Vigil reads a project's production runtime logs with a Vercel access token.",
    icon: Triangle,
    emptyTitle: "No Vercel connection yet",
    emptyDescription: "Add a project ID and access token above so Vigil can read your Vercel logs.",
    namePlaceholder: "Vercel Production",
    steps: [
      "In Vercel, open Account Settings → Tokens and create an access token (scoped to the team that owns the project).",
      "Copy the project's ID from Project Settings → General.",
      "Add both below. You can replace the token later without recreating the connection.",
    ],
    fields: [{ key: "projectId", label: "Project ID", placeholder: "prj_XXXXXXXXXXXXXXXXXXXX", icon: Boxes }],
    secret: {
      label: "Access token",
      pluralLabel: "Access tokens",
      kind: "password",
      placeholder: "vcp_…",
    },
    summary: (c) => c.projectId ?? "",
  },
  render: {
    title: "Connect Render",
    description: "Vigil reads a Render service's logs with an API key.",
    icon: Rocket,
    emptyTitle: "No Render connection yet",
    emptyDescription: "Add a service ID and API key above so Vigil can read your Render logs.",
    namePlaceholder: "Render Production",
    steps: [
      "In Render, open Account Settings → API Keys and create an API key.",
      "Open your service and copy its ID (srv-…) from the URL or Settings page.",
      "Add both below. You can replace the key later without recreating the connection.",
    ],
    fields: [{ key: "projectId", label: "Service ID", placeholder: "srv-XXXXXXXXXXXXXXXXXXXX", icon: Boxes }],
    secret: {
      label: "API key",
      pluralLabel: "API keys",
      kind: "password",
      placeholder: "rnd_…",
    },
    summary: (c) => c.projectId ?? "",
  },
  aws: {
    title: "Connect AWS Lambda",
    description: "Vigil reads Lambda logs from CloudWatch using a read-only IAM access key.",
    icon: Zap,
    emptyTitle: "No AWS connection yet",
    emptyDescription: "Add an IAM access key and region above so Vigil can read your Lambda logs.",
    namePlaceholder: "AWS Production",
    steps: [
      "Create an IAM user with read-only CloudWatch permissions (logs:FilterLogEvents and logs:DescribeLogGroups on arn:aws:logs:*:*:log-group:/aws/lambda/*).",
      "Create an access key for that user and copy the access key ID and secret access key.",
      "Add them below with the default region. Individual Lambda services can override the region.",
    ],
    fields: [
      { key: "accessKeyId", label: "Access key ID", placeholder: "AKIAIOSFODNN7EXAMPLE", icon: KeyRound },
      { key: "region", label: "Default region", placeholder: "us-east-1", icon: MapPin },
    ],
    secret: {
      label: "Secret access key",
      pluralLabel: "Secret access keys",
      kind: "password",
      placeholder: "wJalrXUtnFEMI/K7MDENG/…",
    },
    summary: (c) => [c.accessKeyId, c.region].filter(Boolean).join(" · "),
  },
  cloudflare: {
    title: "Connect Cloudflare Workers",
    description: "Vigil queries Workers Logs with an account-scoped Cloudflare API token.",
    icon: Flame,
    emptyTitle: "No Cloudflare connection yet",
    emptyDescription: "Add your account ID and API token above so Vigil can read Workers Logs.",
    namePlaceholder: "Cloudflare Production",
    steps: [
      "Enable Workers Logs on your Workers ([observability] enabled = true in wrangler.toml).",
      "In Cloudflare, create an API token with the account-level Workers Observability permission.",
      "Copy your 32-character Account ID from Workers & Pages → Overview and add both below.",
    ],
    fields: [
      { key: "accountId", label: "Account ID", placeholder: "023e105f4ecef8ad9ca31a8372d0c353", icon: Boxes },
    ],
    secret: {
      label: "API token",
      pluralLabel: "API tokens",
      kind: "password",
      placeholder: "Cloudflare API token",
    },
    summary: (c) => c.accountId ?? "",
  },
  ssh: {
    title: "Connect VPS (SSH)",
    description: "Vigil reads systemd journal or log files on any Linux VPS (Hostinger, DigitalOcean, Hetzner, …) over SSH.",
    icon: Terminal,
    emptyTitle: "No VPS connection yet",
    emptyDescription: "Add your server's host, username and a dedicated SSH private key above.",
    namePlaceholder: "Production VPS",
    steps: [
      "Create a dedicated read-only user on the server (no sudo) and add it to the systemd-journal group: sudo usermod -aG systemd-journal vigil.",
      "Generate a dedicated Ed25519 key pair without a passphrase and add the public key to ~vigil/.ssh/authorized_keys.",
      "Add the server details and private key below. Vigil scans and pins the server's host key on save.",
    ],
    fields: [
      { key: "host", label: "Host or IP", placeholder: "203.0.113.10 or prod.example.com", icon: Globe },
      { key: "port", label: "Port", placeholder: "22", icon: Hash, defaultValue: "22" },
      { key: "username", label: "SSH username", placeholder: "vigil", icon: User },
    ],
    secret: {
      label: "SSH private key",
      pluralLabel: "Private keys",
      kind: "pem_file",
      placeholder: "-----BEGIN OPENSSH PRIVATE KEY-----\n…\n-----END OPENSSH PRIVATE KEY-----",
      dropLabel: "Drop the private key file here",
      accept: ".pem,.key,text/plain",
    },
    summary: (c) =>
      [c.username && c.host ? `${c.username}@${c.host}:${c.port ?? 22}` : c.host, c.fingerprint]
        .filter(Boolean)
        .join(" · "),
  },
};

type NoticeState = { tone: "success" | "error"; text: string } | null;

function defaultConfigFor(spec: ProviderSpec): Record<string, string> {
  return Object.fromEntries(spec.fields.map((f) => [f.key, f.defaultValue ?? ""]));
}

/** The key file's `project_id`, used to pre-fill the GCP project field. */
function projectIdFromKey(json: string): string {
  try {
    const id = (JSON.parse(json) as { project_id?: unknown }).project_id;
    return typeof id === "string" ? id : "";
  } catch {
    return "";
  }
}

export function IntegrationsSettingsPanel({ provider }: { provider: IntegrationProvider }) {
  const spec = PROVIDERS[provider];
  const isFileSecret = spec.secret.kind !== "password";

  const [allIntegrations, setIntegrations] = useState<OrgIntegrationRow[]>([]);
  const integrations = allIntegrations.filter((item) => item.provider === provider);
  const [loading, setLoading] = useState(true);

  const [formName, setFormName] = useState("");
  const [formConfig, setFormConfig] = useState<Record<string, string>>(() => defaultConfigFor(spec));
  const [formSecret, setFormSecret] = useState("");
  const [keyFileName, setKeyFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editConfig, setEditConfig] = useState<Record<string, string>>({});
  const [editSecret, setEditSecret] = useState("");
  const [rescanHostKey, setRescanHostKey] = useState(false);
  const [updating, setUpdating] = useState(false);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const refresh = async () => {
    try {
      setIntegrations(await listIntegrations());
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Couldn't load connections." });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    listIntegrations()
      .then((rows) => {
        if (active) setIntegrations(rows);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const readSecretFile = async (file: File) => {
    const text = await file.text();
    setFormSecret(text);
    if (spec.secret.kind === "json_file") {
      const detected = projectIdFromKey(text);
      if (detected) {
        setFormConfig((prev) => ({ ...prev, projectId: prev.projectId || detected }));
      }
    }
    setKeyFileName(file.name);
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) void readSecretFile(file);
  };

  const handleSave = async (e: SubmitEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const config = Object.fromEntries(
        spec.fields.map((f) => [f.key, (formConfig[f.key] ?? "").trim()])
      );
      const { integration, testResult } = await createIntegration({
        provider,
        name: formName.trim(),
        config,
        secret: formSecret.trim(),
      });
      setIntegrations((prev) => [integration, ...prev]);
      setFormName("");
      setFormConfig(defaultConfigFor(spec));
      setFormSecret("");
      setKeyFileName(null);
      setNotice(
        testResult.ok
          ? { tone: "success", text: `Connected "${integration.name}". ${testResult.message}` }
          : { tone: "error", text: `Saved "${integration.name}", but the test failed: ${testResult.message}` }
      );
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Couldn't save the connection." });
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (item: OrgIntegrationRow) => {
    setEditingId(item.id);
    setEditName(item.name);
    setEditConfig(
      Object.fromEntries(
        spec.fields.map((f) => {
          const val = (item.publicConfig as Record<string, unknown>)[f.key];
          return [f.key, val === undefined || val === null ? (f.defaultValue ?? "") : String(val)];
        })
      )
    );
    setEditSecret("");
    setRescanHostKey(false);
    setConfirmDeleteId(null);
  };

  const handleUpdate = async (item: OrgIntegrationRow) => {
    setUpdating(true);
    setNotice(null);
    try {
      const changedConfig: Record<string, string | boolean> = {};
      for (const f of spec.fields) {
        const nextVal = (editConfig[f.key] ?? "").trim();
        const prevRaw = (item.publicConfig as Record<string, unknown>)[f.key];
        const prevVal = prevRaw === undefined || prevRaw === null ? "" : String(prevRaw);
        if (nextVal !== prevVal) changedConfig[f.key] = nextVal;
      }
      if (provider === "ssh" && rescanHostKey) {
        changedConfig.rescanHostKey = true;
      }

      const secret = editSecret.trim();
      const { integration, testResult } = await updateIntegration(item.id, {
        name: editName.trim() !== item.name ? editName.trim() : undefined,
        config: Object.keys(changedConfig).length > 0 ? changedConfig : undefined,
        secret: secret || undefined,
      });
      setIntegrations((prev) => prev.map((row) => (row.id === item.id ? integration : row)));
      setEditingId(null);
      setEditSecret("");
      setRescanHostKey(false);
      setNotice(
        testResult.ok
          ? { tone: "success", text: `Updated "${integration.name}". ${testResult.message}` }
          : { tone: "error", text: `Updated "${integration.name}", but the test failed: ${testResult.message}` }
      );
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Couldn't update the connection." });
    } finally {
      setUpdating(false);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    setNotice(null);
    try {
      const { result, integration } = await testIntegration(id);
      if (integration) {
        setIntegrations((prev) => prev.map((item) => (item.id === id ? integration : item)));
      }
      setNotice({ tone: result.ok ? "success" : "error", text: result.message });
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Test failed." });
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setConfirmDeleteId(null);
    setIntegrations((prev) => prev.filter((item) => item.id !== id));
    try {
      await deleteIntegration(id);
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Couldn't delete the connection." });
      void refresh();
    }
  };

  const canSave =
    !saving &&
    Boolean(formName.trim()) &&
    Boolean(formSecret.trim()) &&
    spec.fields.every((f) => f.optional || Boolean((formConfig[f.key] ?? "").trim()));

  return (
    <div className="space-y-5">
      {notice && (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Notice>
      )}

      <Card title={spec.title} description={spec.description} icon={spec.icon}>
        <ol className="mb-5 space-y-2 rounded-xl border border-line bg-field p-4">
          {spec.steps.map((step, i) => (
            <li key={step} className="flex gap-3 text-[13px] text-muted">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/[0.07] font-mono text-[11px] text-fg">
                {i + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Connection name" htmlFor="conn-name">
              <TextInput
                id="conn-name"
                icon={Tag}
                required
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder={spec.namePlaceholder}
              />
            </Field>
            {spec.fields.map((field) => (
              <Field
                key={field.key}
                label={field.label}
                htmlFor={`conn-${field.key}`}
                hint={field.hint}
                optional={field.optional}
              >
                <TextInput
                  id={`conn-${field.key}`}
                  icon={field.icon}
                  required={!field.optional}
                  value={formConfig[field.key] ?? ""}
                  onChange={(e) => setFormConfig((prev) => ({ ...prev, [field.key]: e.target.value }))}
                  placeholder={field.placeholder}
                  aria-describedby={field.hint ? `conn-${field.key}-hint` : undefined}
                />
              </Field>
            ))}
          </div>

          <Field
            label={spec.secret.label}
            htmlFor="conn-secret"
            hint="Encrypted with AES-256-GCM before it's stored, and never shown again."
          >
            {!isFileSecret ? (
              <TextInput
                id="conn-secret"
                type="password"
                icon={KeyRound}
                required
                autoComplete="off"
                spellCheck={false}
                value={formSecret}
                onChange={(e) => setFormSecret(e.target.value)}
                placeholder={spec.secret.placeholder}
                aria-describedby="conn-secret-hint"
                className="font-mono"
              />
            ) : (
              <>
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={handleDrop}
                  className={`mb-2.5 flex flex-wrap items-center gap-3 rounded-xl border border-dashed p-3.5 transition-colors ${
                    dragging ? "border-accent bg-accent/10" : "border-line-strong bg-field"
                  }`}
                >
                  <span className="icon-tile">
                    <FileKey className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-medium text-fg">
                      {keyFileName ?? spec.secret.dropLabel}
                    </p>
                    <p className="text-[12.5px] text-subtle">
                      {keyFileName ? "Loaded. Review it below, then save." : "Or choose it, or paste its contents below."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="btn btn-outline btn-sm"
                  >
                    <FileUp className="h-3.5 w-3.5" />
                    Choose file
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept={spec.secret.accept}
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void readSecretFile(file);
                      e.target.value = "";
                    }}
                  />
                </div>
                <TextArea
                  id="conn-secret"
                  required
                  rows={4}
                  spellCheck={false}
                  autoComplete="off"
                  value={formSecret}
                  onChange={(e) => {
                    setKeyFileName(null);
                    setFormSecret(e.target.value);
                  }}
                  placeholder={spec.secret.placeholder}
                  aria-describedby="conn-secret-hint"
                  className="font-mono sm:text-[12px]"
                />
              </>
            )}
          </Field>

          <div className="flex justify-end">
            <button type="submit" disabled={!canSave} className="btn btn-primary">
              {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {saving ? "Saving and testing…" : "Save and test"}
            </button>
          </div>
        </form>
      </Card>

      <Card
        title={`Connections (${integrations.length})`}
        description={`${spec.secret.pluralLabel} are write-only: the API never returns them.`}
        actions={
          <button type="button" onClick={() => void refresh()} className="btn btn-ghost btn-sm">
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        }
        bodyClassName=""
      >
        {loading ? (
          <VigilLoader variant="section" label="Loading connections…" />
        ) : integrations.length === 0 ? (
          <EmptyState icon={spec.icon} title={spec.emptyTitle} description={spec.emptyDescription} />
        ) : (
          <ul className="divide-y divide-line">
            {integrations.map((item) => {
              const summary = spec.summary(item.publicConfig);
              const canUpdate =
                !updating &&
                Boolean(editName.trim()) &&
                spec.fields.every((f) => f.optional || Boolean((editConfig[f.key] ?? "").trim()));

              return (
                <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-medium text-fg-strong">{item.name}</span>
                      <StatusBadge status={item.status} />
                    </div>
                    {summary && (
                      <p className="mt-1 truncate font-mono text-[12px] text-subtle">{summary}</p>
                    )}
                    {item.lastError ? (
                      <p className="mt-1 text-[12.5px] text-rose-300">{item.lastError}</p>
                    ) : (
                      item.lastVerifiedAt && (
                        <p className="mt-1 text-[12.5px] text-subtle">
                          Verified {formatRelativeTime(item.lastVerifiedAt)}
                        </p>
                      )
                    )}
                  </div>

                  {confirmDeleteId === item.id ? (
                    <div className="flex items-center gap-2">
                      <span className="text-[12.5px] text-muted">Delete this connection?</span>
                      <button type="button" onClick={() => void handleDelete(item.id)} className="btn btn-danger btn-sm">
                        Delete
                      </button>
                      <button type="button" onClick={() => setConfirmDeleteId(null)} className="btn btn-ghost btn-sm">
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={testingId === item.id}
                        onClick={() => void handleTest(item.id)}
                        className="btn btn-outline btn-sm"
                      >
                        {testingId === item.id ? (
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        Test
                      </button>
                      <button
                        type="button"
                        onClick={() => (editingId === item.id ? setEditingId(null) : startEdit(item))}
                        aria-label={`Edit ${item.name}`}
                        title="Edit or replace credentials"
                        className="btn btn-ghost btn-icon btn-sm"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(item.id)}
                        aria-label={`Delete ${item.name}`}
                        title="Delete"
                        className="btn btn-ghost btn-icon btn-sm hover:text-rose-300"
                      >
                        <Trash className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}

                  {editingId === item.id && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleUpdate(item);
                      }}
                      className="w-full space-y-3 rounded-xl border border-line bg-field p-4"
                    >
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Connection name" htmlFor={`edit-name-${item.id}`}>
                          <TextInput
                            id={`edit-name-${item.id}`}
                            icon={Tag}
                            required
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                          />
                        </Field>
                        {spec.fields.map((field) => (
                          <Field
                            key={field.key}
                            label={field.label}
                            htmlFor={`edit-${field.key}-${item.id}`}
                            optional={field.optional}
                          >
                            <TextInput
                              id={`edit-${field.key}-${item.id}`}
                              icon={field.icon}
                              required={!field.optional}
                              value={editConfig[field.key] ?? ""}
                              onChange={(e) =>
                                setEditConfig((prev) => ({ ...prev, [field.key]: e.target.value }))
                              }
                              placeholder={field.placeholder}
                            />
                          </Field>
                        ))}
                      </div>

                      <Field
                        label={`New ${spec.secret.label.toLowerCase()}`}
                        htmlFor={`edit-secret-${item.id}`}
                        optional
                        hint="Leave blank to keep the current one."
                      >
                        {!isFileSecret ? (
                          <TextInput
                            id={`edit-secret-${item.id}`}
                            type="password"
                            icon={KeyRound}
                            autoComplete="off"
                            spellCheck={false}
                            value={editSecret}
                            onChange={(e) => setEditSecret(e.target.value)}
                            placeholder={spec.secret.placeholder}
                            className="font-mono"
                          />
                        ) : (
                          <TextArea
                            id={`edit-secret-${item.id}`}
                            rows={3}
                            autoComplete="off"
                            spellCheck={false}
                            value={editSecret}
                            onChange={(e) => setEditSecret(e.target.value)}
                            placeholder={spec.secret.placeholder}
                            className="font-mono sm:text-[12px]"
                          />
                        )}
                      </Field>

                      {provider === "ssh" && (
                        <label className="flex cursor-pointer items-center gap-2 text-[12.5px] text-muted">
                          <input
                            type="checkbox"
                            checked={rescanHostKey}
                            onChange={(e) => setRescanHostKey(e.target.checked)}
                            className="h-3.5 w-3.5 cursor-pointer accent-accent"
                          />
                          Re-scan and pin the server&apos;s SSH host key (use if you rebuilt the server)
                        </label>
                      )}

                      <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => setEditingId(null)} className="btn btn-ghost btn-sm">
                          Cancel
                        </button>
                        <button type="submit" disabled={!canUpdate} className="btn btn-primary btn-sm">
                          {updating && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                          {updating ? "Saving and testing…" : "Save and test"}
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

function StatusBadge({ status }: { status: IntegrationStatus }) {
  if (status === "connected") {
    return (
      <Badge tone="success" icon={CircleCheck}>
        Connected
      </Badge>
    );
  }
  if (status === "error") {
    return (
      <Badge tone="danger" icon={CircleX}>
        Error
      </Badge>
    );
  }
  return (
    <Badge tone="warning" icon={Clock}>
      Not verified
    </Badge>
  );
}
