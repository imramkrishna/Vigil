"use client";

import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { ArrowUp, FileText, LoaderCircle, Paperclip, X } from "lucide-react";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { SEVERITY_INFO, SEVERITY_OPTIONS } from "@/components/ui/severity";
import { uploadDocPdf } from "@/lib/api";
import type { Severity } from "@/types/vigil";

/** A PDF picked in the composer. It is added to Runbooks as soon as it is picked. */
interface Attachment {
  id: number;
  name: string;
  status: "uploading" | "uploaded" | "failed";
}

const STATUS_LABEL: Record<Attachment["status"], string> = {
  uploading: "Uploading…",
  uploaded: "Added to runbooks",
  failed: "Upload failed",
};

let nextAttachmentId = 0;

interface PromptComposerProps {
  severity: Severity;
  onChangeSeverity: (severity: Severity) => void;
  onSubmit: (content: string) => void;
  isGenerating: boolean;
}

export function PromptComposer({
  severity,
  onChangeSeverity,
  onSubmit,
  isGenerating,
}: PromptComposerProps) {
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Grow with the text, up to 200px.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
  }, [input]);

  const canSend = input.trim().length > 0 && !isGenerating;

  const send = () => {
    if (!canSend) return;
    onSubmit(input.trim());
    setInput("");
    setAttachments([]);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter adds a line. Ignore Enter while an IME is composing.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  const setStatus = (id: number, status: Attachment["status"]) => {
    setAttachments((prev) => prev.map((a) => (a.id === id ? { ...a, status } : a)));
  };

  const uploadFiles = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    for (const file of files) {
      const id = nextAttachmentId++;
      setAttachments((prev) => [...prev, { id, name: file.name, status: "uploading" }]);
      try {
        await uploadDocPdf(file);
        setStatus(id, "uploaded");
      } catch {
        setStatus(id, "failed");
      }
    }
  };

  const dismiss = (id: number) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  return (
    <div className="mx-auto w-full max-w-[740px]">
      <div className="rounded-[22px] border border-line-strong bg-surface shadow-[0_10px_32px_-12px_rgba(0,0,0,0.6)] transition-colors focus-within:border-white/25">
        {attachments.length > 0 && (
          <ul className="flex flex-wrap gap-2 border-b border-line px-4 pt-3 pb-2.5">
            {attachments.map((a) => {
              const failed = a.status === "failed";
              return (
                <li
                  key={a.id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-white/[0.04] py-1 pr-1 pl-2.5 text-[12px] text-fg"
                >
                  {a.status === "uploading" ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin text-subtle" />
                  ) : (
                    <FileText className={`h-3.5 w-3.5 ${failed ? "text-rose-300" : "text-subtle"}`} />
                  )}
                  <span className="max-w-[160px] truncate">{a.name}</span>
                  <span className={`text-[11px] ${failed ? "text-rose-300" : "text-subtle"}`}>
                    {STATUS_LABEL[a.status]}
                  </span>
                  <button
                    type="button"
                    onClick={() => dismiss(a.id)}
                    aria-label={`Dismiss ${a.name}`}
                    className="cursor-pointer rounded p-0.5 text-subtle transition-colors hover:bg-white/[0.08] hover:text-fg"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <textarea
          ref={textareaRef}
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Describe the failure, paste an error, or name a service…"
          aria-label="Describe the deployment failure"
          className="dash-scroll block max-h-[200px] min-h-[52px] w-full resize-none bg-transparent px-5 pt-4 pb-1 text-[15px] leading-[1.6] text-fg-strong outline-none placeholder:text-subtle"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-1 pb-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach a PDF runbook"
              title="Attach a PDF runbook"
              className="btn btn-ghost btn-icon btn-sm"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf"
              multiple
              hidden
              onChange={uploadFiles}
            />
            <SegmentedControl
              label="Severity"
              size="sm"
              options={SEVERITY_OPTIONS}
              value={severity}
              onChange={onChangeSeverity}
            />
          </div>

          <button
            type="button"
            onClick={send}
            disabled={!canSend}
            aria-label="Evaluate failure"
            title="Evaluate (Enter)"
            className="btn btn-primary btn-icon btn-sm rounded-full"
          >
            {isGenerating ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <ArrowUp className="h-4 w-4" strokeWidth={2.25} />
            )}
          </button>
        </div>
      </div>

      <p aria-live="polite" className="mt-2.5 px-2 text-center text-[12px] text-subtle">
        <span className="font-medium text-muted">
          {severity} · {SEVERITY_INFO[severity].label}:
        </span>{" "}
        {SEVERITY_INFO[severity].summary}
      </p>
    </div>
  );
}
