"use client";

import { useState } from "react";
import { BookOpen, ExternalLink, FileText, ShieldCheck, TriangleAlert } from "lucide-react";
import type { Citation, Confidence } from "@/types/vigil";

const CONFIDENCE_LABEL: Record<Confidence, string> = {
  high: "High confidence",
  medium: "Medium confidence",
  low: "Low confidence",
};

function isRunbook(citation: Citation) {
  return (
    citation.sourceUrl?.endsWith(".pdf") ||
    citation.sourceId.includes(".pdf") ||
    citation.title.toLowerCase().includes("runbook")
  );
}

interface CitationCardsProps {
  citations: Citation[];
  /** Hidden when unknown. */
  confidence?: Confidence;
  grounded?: boolean;
}

/** Source chips under an answer; selecting one shows the excerpt Vigil relied on. */
export function CitationCards({ citations, confidence, grounded = true }: CitationCardsProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const openCitation = citations.find((c) => c.sourceId === openId);
  const GroundedIcon = grounded ? ShieldCheck : TriangleAlert;

  return (
    <div className="mt-4 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 inline-flex items-center gap-1.5 text-[12px] text-subtle">
          <GroundedIcon
            className={`h-3.5 w-3.5 ${grounded ? "text-emerald-400/80" : "text-amber-400/80"}`}
          />
          {grounded ? "Verified" : "Needs review"}
          {confidence && (
            <>
              <span aria-hidden="true">·</span>
              {CONFIDENCE_LABEL[confidence]}
            </>
          )}
        </span>

        {citations.map((citation, i) => {
          const selected = citation.sourceId === openId;
          const Icon = isRunbook(citation) ? BookOpen : FileText;
          return (
            <button
              key={citation.sourceId}
              type="button"
              onClick={() => setOpenId(selected ? null : citation.sourceId)}
              aria-expanded={selected}
              className={`inline-flex max-w-[260px] cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-colors ${
                selected
                  ? "border-line-strong bg-white/[0.09] text-fg-strong"
                  : "border-line bg-white/[0.025] text-muted hover:border-line-strong hover:text-fg-strong"
              }`}
            >
              <span className="font-mono text-[10.5px] text-subtle">{i + 1}</span>
              <Icon className="h-3 w-3 shrink-0 text-subtle" />
              <span className="truncate">{citation.title}</span>
            </button>
          );
        })}
      </div>

      {openCitation && (
        <div className="dash-rise mt-2.5 rounded-xl border border-line bg-surface p-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="truncate text-[13px] font-medium text-fg-strong">{openCitation.title}</p>
              <p className="truncate font-mono text-[11px] text-subtle">{openCitation.sourceId}</p>
            </div>
            {openCitation.sourceUrl && (
              <a
                href={openCitation.sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-ghost btn-sm shrink-0"
              >
                Open
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
          <blockquote className="mt-2.5 border-l-2 border-accent/60 pl-3 text-[13px] leading-relaxed text-muted">
            {openCitation.snippet}
          </blockquote>
        </div>
      )}
    </div>
  );
}
