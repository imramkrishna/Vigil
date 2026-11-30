"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";

interface CopyButtonProps {
  text: string;
  label?: string;
  /** Show the text label next to the icon (otherwise icon-only). */
  showLabel?: boolean;
  className?: string;
}

export function CopyButton({
  text,
  label = "Copy",
  showLabel = true,
  className = "",
}: CopyButtonProps) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard access can be blocked; nothing useful to show.
    }
  };

  const Icon = copied ? Check : Copy;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        void copy();
      }}
      aria-label={showLabel ? undefined : copied ? "Copied" : label}
      title={showLabel ? undefined : label}
      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-subtle transition-colors hover:bg-white/[0.06] hover:text-fg ${className}`}
    >
      <Icon
        className={`h-3.5 w-3.5 ${copied ? "text-emerald-400" : ""}`}
        aria-hidden="true"
      />
      {showLabel && (
        <span className={copied ? "text-emerald-400" : undefined}>
          {copied ? "Copied" : label}
        </span>
      )}
    </button>
  );
}
