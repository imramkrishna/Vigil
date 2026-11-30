"use client";

import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  createIntegration,
  deleteIntegration,
  listIntegrations,
  testIntegration,
} from "@/lib/api";
import type { IntegrationStatus, OrgIntegrationRow } from "@/types/vigil";

export function IntegrationsSettingsPanel({
  onNotice,
}: {
  onNotice: (msg: string) => void;
}) {
  const [integrations, setIntegrations] = useState<OrgIntegrationRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState("");
  const [serviceAccountKey, setServiceAccountKey] = useState("");

  const [creating, setCreating] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadIntegrations = async () => {
    try {
      setIntegrations(await listIntegrations());
    } catch {
      // Offline or unauthenticated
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

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setErrorMsg(null);
    try {
      const res = await createIntegration({
        name: name.trim(),
        projectId: projectId.trim(),
        serviceAccountKey: serviceAccountKey.trim(),
      });
      setIntegrations((prev) => [res.integration, ...prev]);
      setName("");
      setProjectId("");
      setServiceAccountKey("");
      onNotice(
        res.testResult.ok
          ? `Connected "${res.integration.name}".`
          : `Saved "${res.integration.name}", but the test failed: ${res.testResult.message}`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save the connection."
      );
    } finally {
      setCreating(false);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    setErrorMsg(null);
    try {
      const res = await testIntegration(id);
      if (res.integration) {
        setIntegrations((prev) =>
          prev.map((item) => (item.id === id ? res.integration! : item))
        );
      }
      onNotice(res.result.message);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Test failed.");
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setIntegrations((prev) => prev.filter((item) => item.id !== id));
    try {
      await deleteIntegration(id);
      onNotice("GCP connection deleted.");
    } catch {
      loadIntegrations();
    }
  };

  const labelClass = "mb-1.5 block text-[12px] font-medium text-[#b5b7be]";
  const canSave =
    !creating && name.trim() && projectId.trim() && serviceAccountKey.trim();

  return (
    <div className="space-y-5">
      <section className="dash-card p-6">
        <div className="flex items-center gap-2.5">
          <Cloud className="h-4 w-4 text-[#e56b4e]" aria-hidden="true" />
          <h3 className="text-[15px] font-semibold text-[#ececef]">
            Connect Google Cloud
          </h3>
        </div>
        <p className="mt-1 text-[13px] text-[#8a8c95]">
          Vigil reads Cloud Run and VM logs with a service account key that has
          the Logs Viewer role (roles/logging.viewer). The key is encrypted at
          rest and never sent back to the browser or to the LLM.
        </p>

        <form onSubmit={handleCreate} className="mt-5 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="int-name" className={labelClass}>
                Connection name
              </label>
              <input
                id="int-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="GCP Production"
                className="dash-input"
              />
            </div>
            <div>
              <label htmlFor="int-gcp-proj" className={labelClass}>
                GCP project ID
              </label>
              <input
                id="int-gcp-proj"
                required
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                placeholder="my-gcp-project-id"
                className="dash-input"
              />
            </div>
          </div>

          <div>
            <label htmlFor="int-gcp-key" className={labelClass}>
              Service account JSON key
            </label>
            <textarea
              id="int-gcp-key"
              required
              rows={4}
              spellCheck={false}
              autoComplete="off"
              value={serviceAccountKey}
              onChange={(e) => setServiceAccountKey(e.target.value)}
              placeholder='{"type":"service_account","project_id":"...","private_key":"..."}'
              className="dash-input font-mono-only text-[12px]"
            />
          </div>

          {errorMsg && (
            <p className="rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-[12.5px] text-rose-300">
              {errorMsg}
            </p>
          )}

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={!canSave}
              className="dash-btn-primary"
            >
              {creating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Save &amp; test</span>
            </button>
          </div>
        </form>
      </section>

      <section className="dash-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-white/[0.06] px-6 py-4">
          <div>
            <h3 className="text-[15px] font-semibold text-[#ececef]">
              GCP connections ({integrations.length})
            </h3>
            <p className="mt-0.5 text-[12.5px] text-[#8a8c95]">
              Keys are write-only and never returned by the API.
            </p>
          </div>
          <button
            type="button"
            onClick={loadIntegrations}
            className="dash-btn-ghost !py-1.5 !text-[12px]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>

        {loading ? (
          <div className="px-6 py-10 text-center text-[13px] text-[#7f828d]">
            Loading connections…
          </div>
        ) : integrations.length === 0 ? (
          <div className="px-6 py-10 text-center text-[13px] text-[#7f828d]">
            No GCP connection yet. Add one above to read live logs.
          </div>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {integrations.map((item) => {
              const details = [item.publicConfig.projectId, item.publicConfig.clientEmail]
                .filter(Boolean)
                .join(" · ");

              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-4 px-6 py-4"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-medium text-[#f2f2f4]">
                        {item.name}
                      </span>
                      <StatusBadge status={item.status} />
                    </div>
                    {details && (
                      <div className="mt-1 truncate font-mono-only text-[11.5px] text-[#848791]">
                        {details}
                      </div>
                    )}
                    {item.lastError && (
                      <div className="mt-1 text-[12px] text-rose-300/90">
                        {item.lastError}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      disabled={testingId === item.id}
                      onClick={() => handleTest(item.id)}
                      className="dash-btn-ghost !py-1.5 !text-[12px]"
                    >
                      {testingId === item.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      <span>Test</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(item.id)}
                      aria-label={`Delete ${item.name}`}
                      className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#7f828d] transition-colors hover:bg-rose-500/12 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

function StatusBadge({ status }: { status: IntegrationStatus }) {
  if (status === "connected") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
        Connected
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/12 px-2 py-0.5 text-[11px] font-medium text-rose-300">
        <XCircle className="h-3 w-3" aria-hidden="true" />
        Error
      </span>
    );
  }
  return (
    <span className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-300">
      Pending
    </span>
  );
}
