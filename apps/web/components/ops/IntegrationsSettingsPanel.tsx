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
  LoaderCircle,
  Plus,
  RefreshCw,
  Tag,
  Trash,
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
} from "@/lib/api";
import { formatRelativeTime } from "@/lib/format";
import type { IntegrationStatus, OrgIntegrationRow } from "@/types/vigil";

const SETUP_STEPS = [
  "Create a service account in the project that runs your services.",
  "Grant it the Logs Viewer role (roles/logging.viewer).",
  "Create a JSON key for it and add it below.",
];

const EMPTY_FORM = { name: "", projectId: "", serviceAccountKey: "" };

type NoticeState = { tone: "success" | "error"; text: string } | null;

/** The key file's `project_id`, used to pre-fill the project field. */
function projectIdFromKey(json: string): string {
  try {
    const id = (JSON.parse(json) as { project_id?: unknown }).project_id;
    return typeof id === "string" ? id : "";
  } catch {
    return "";
  }
}

export function IntegrationsSettingsPanel() {
  const [integrations, setIntegrations] = useState<OrgIntegrationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(EMPTY_FORM);
  const [keyFileName, setKeyFileName] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);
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

  const readKeyFile = async (file: File) => {
    const text = await file.text();
    setForm((f) => ({
      ...f,
      serviceAccountKey: text,
      projectId: f.projectId || projectIdFromKey(text),
    }));
    setKeyFileName(file.name);
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) void readKeyFile(file);
  };

  const handleSave = async (e: SubmitEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const { integration, testResult } = await createIntegration({
        name: form.name.trim(),
        projectId: form.projectId.trim(),
        serviceAccountKey: form.serviceAccountKey.trim(),
      });
      setIntegrations((prev) => [integration, ...prev]);
      setForm(EMPTY_FORM);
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
    !saving && form.name.trim() && form.projectId.trim() && form.serviceAccountKey.trim();

  return (
    <div className="space-y-5">
      {notice && (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Notice>
      )}

      <Card
        title="Connect Google Cloud"
        description="Vigil reads Cloud Run and VM logs with a read-only service account key."
        icon={Cloud}
      >
        <ol className="mb-5 space-y-2 rounded-xl border border-line bg-field p-4">
          {SETUP_STEPS.map((step, i) => (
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
            <Field label="Connection name" htmlFor="gcp-name">
              <TextInput
                id="gcp-name"
                icon={Tag}
                required
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="GCP Production"
              />
            </Field>
            <Field label="Project ID" htmlFor="gcp-project" hint="Filled in from the key file.">
              <TextInput
                id="gcp-project"
                icon={Boxes}
                required
                value={form.projectId}
                onChange={(e) => setForm((f) => ({ ...f, projectId: e.target.value }))}
                placeholder="my-gcp-project"
                aria-describedby="gcp-project-hint"
              />
            </Field>
          </div>

          <Field
            label="Service account key"
            htmlFor="gcp-key"
            hint="Encrypted with AES-256-GCM before it's stored, and never shown again."
          >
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
                  {keyFileName ?? "Drop the JSON key file here"}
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
                accept="application/json,.json"
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void readKeyFile(file);
                  e.target.value = "";
                }}
              />
            </div>
            <TextArea
              id="gcp-key"
              required
              rows={4}
              spellCheck={false}
              autoComplete="off"
              value={form.serviceAccountKey}
              onChange={(e) => {
                setKeyFileName(null);
                setForm((f) => ({ ...f, serviceAccountKey: e.target.value }));
              }}
              placeholder='{"type": "service_account", "project_id": "…", "private_key": "…"}'
              aria-describedby="gcp-key-hint"
              className="font-mono sm:text-[12px]"
            />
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
        description="Keys are write-only: the API never returns them."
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
          <EmptyState
            icon={Cloud}
            title="No GCP connection yet"
            description="Add one above so Vigil can read your Cloud Run and VM logs."
          />
        ) : (
          <ul className="divide-y divide-line">
            {integrations.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14px] font-medium text-fg-strong">{item.name}</span>
                    <StatusBadge status={item.status} />
                  </div>
                  <p className="mt-1 truncate font-mono text-[12px] text-subtle">
                    {[item.publicConfig.projectId, item.publicConfig.clientEmail]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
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
                      onClick={() => setConfirmDeleteId(item.id)}
                      aria-label={`Delete ${item.name}`}
                      title="Delete"
                      className="btn btn-ghost btn-icon btn-sm hover:text-rose-300"
                    >
                      <Trash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </li>
            ))}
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
