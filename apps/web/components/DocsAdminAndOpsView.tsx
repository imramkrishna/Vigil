"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  CircleCheck,
  CircleX,
  ExternalLink,
  FileText,
  FileUp,
  LoaderCircle,
  RefreshCw,
  Search,
  Trash,
  Upload,
} from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { TextInput } from "@/components/ui/form";
import { Notice } from "@/components/ui/Notice";
import { VigilLoader } from "@/components/VigilLoader";
import { deleteDoc, listDocs, uploadDocPdf, type DocumentRow } from "@/lib/api";
import { formatRelativeTime } from "@/lib/format";

const POLL_MS = 4000;

type NoticeState = { tone: "success" | "error"; text: string } | null;

/** Runbook library: upload PDFs, watch them get indexed, delete them. */
export function DocsAdminAndOpsView() {
  const [docs, setDocs] = useState<DocumentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [uploading, setUploading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = async () => {
    setRefreshing(true);
    try {
      setDocs(await listDocs());
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Couldn't load runbooks." });
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  };

  useEffect(() => {
    let active = true;
    listDocs()
      .then((rows) => {
        if (active) setDocs(rows);
      })
      .catch((err) => {
        if (active) setNotice({ tone: "error", text: err instanceof Error ? err.message : "Couldn't load runbooks." });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // While anything is still being indexed, check back until it finishes.
  const hasPending = docs.some((d) => d.status === "pending");
  useEffect(() => {
    if (!hasPending) return;
    const timer = setInterval(() => {
      listDocs().then(setDocs).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [hasPending]);

  const upload = async (files: File[]) => {
    const pdfs = files.filter((f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf"));
    if (pdfs.length === 0) {
      setNotice({ tone: "error", text: "Only PDF files can be uploaded." });
      return;
    }
    setUploading(true);
    setNotice(null);
    try {
      for (const file of pdfs) {
        const res = await uploadDocPdf(file);
        setDocs((prev) => [
          {
            id: res.documentId,
            name: file.name,
            sourceUrl: res.documentUrl,
            status: "pending",
            createdAt: new Date().toISOString(),
          },
          ...prev,
        ]);
      }
      setNotice({
        tone: "success",
        text: `Uploaded ${pdfs.length === 1 ? `"${pdfs[0]!.name}"` : `${pdfs.length} runbooks`}. Indexing in the background.`,
      });
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Upload failed." });
    } finally {
      setUploading(false);
    }
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void upload(Array.from(e.dataTransfer.files));
  };

  const handleDelete = async (id: string) => {
    setConfirmDeleteId(null);
    const previous = docs;
    setDocs((prev) => prev.filter((d) => d.id !== id));
    try {
      await deleteDoc(id);
    } catch (err) {
      setDocs(previous);
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Couldn't delete the runbook." });
    }
  };

  const search = query.trim().toLowerCase();
  const filtered = docs.filter((d) => d.name.toLowerCase().includes(search));

  return (
    <div className="space-y-5">
      {notice && (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Notice>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[200px] flex-1 sm:max-w-[320px]">
          <TextInput
            icon={Search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter runbooks…"
            aria-label="Filter runbooks"
          />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button type="button" onClick={() => void refresh()} disabled={refreshing} className="btn btn-ghost">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <button type="button" disabled={uploading} onClick={() => fileRef.current?.click()} className="btn btn-primary">
            {uploading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            {uploading ? "Uploading…" : "Upload PDF"}
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf"
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              void upload(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </div>
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`card overflow-hidden transition-colors ${dragging ? "border-accent bg-accent/5" : ""}`}
      >
        {loading ? (
          <VigilLoader variant="section" label="Loading runbooks…" />
        ) : docs.length === 0 ? (
          <EmptyState
            icon={FileUp}
            title="Drop PDF runbooks here"
            description="Upload runbooks and architecture docs (up to 20 MB each). Vigil searches them when it evaluates a failure."
            action={
              <button type="button" onClick={() => fileRef.current?.click()} className="btn btn-outline">
                <Upload className="h-4 w-4" />
                Choose files
              </button>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState icon={Search} title="No matching runbooks" description="Try a different search." />
        ) : (
          <ul className="divide-y divide-line">
            {filtered.map((doc) => (
              <li key={doc.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/[0.04] text-subtle">
                  <FileText className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium text-fg-strong" title={doc.name}>
                    {doc.name}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-subtle">
                    <DocStatus status={doc.status} />
                    <span>Added {formatRelativeTime(doc.createdAt)}</span>
                  </div>
                  {doc.status === "failed" && doc.errorMessage && (
                    <p className="mt-1 text-[12.5px] text-rose-300">{doc.errorMessage}</p>
                  )}
                </div>

                {confirmDeleteId === doc.id ? (
                  <div className="flex items-center gap-2">
                    <span className="text-[12.5px] text-muted">Delete this runbook?</span>
                    <button type="button" onClick={() => void handleDelete(doc.id)} className="btn btn-danger btn-sm">
                      Delete
                    </button>
                    <button type="button" onClick={() => setConfirmDeleteId(null)} className="btn btn-ghost btn-sm">
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1">
                    {doc.sourceUrl && (
                      <a
                        href={doc.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open ${doc.name}`}
                        title="Open PDF"
                        className="btn btn-ghost btn-icon btn-sm"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(doc.id)}
                      aria-label={`Delete ${doc.name}`}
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
      </div>
    </div>
  );
}

function DocStatus({ status }: { status: DocumentRow["status"] }) {
  if (status === "indexed") {
    return (
      <Badge tone="success" icon={CircleCheck}>
        Indexed
      </Badge>
    );
  }
  if (status === "failed") {
    return (
      <Badge tone="danger" icon={CircleX}>
        Failed
      </Badge>
    );
  }
  return (
    <Badge tone="warning" icon={LoaderCircle} spin>
      Indexing
    </Badge>
  );
}
