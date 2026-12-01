"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Image from "next/image";
import {
  BookOpen,
  Flame,
  History,
  Layers,
  Server,
  SquarePen,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import { ServicePlatformModal } from "@/components/ops/ServicePlatformModal";
import { CopyButton } from "@/components/ui/CopyButton";
import { Notice } from "@/components/ui/Notice";
import { VigilLoader } from "@/components/VigilLoader";
import { createChat, createIncident, type EvaluationResult } from "@/lib/api";
import { formatClockTime } from "@/lib/format";
import type { ChatTurn, Citation, Severity } from "@/types/vigil";
import { AgentTimelineTrace } from "./AgentTimelineTrace";
import { CitationCards } from "./CitationCards";
import { EvidenceDrawer } from "./EvidenceDrawer";
import { IncidentHypothesisPanel } from "./IncidentHypothesisPanel";
import { MarkdownProse } from "./MarkdownProse";
import { PromptComposer } from "./PromptComposer";

interface StarterPrompt {
  label: string;
  hint: string;
  query: string;
  severity: Severity;
  icon: LucideIcon;
}

const STARTER_PROMPTS: StarterPrompt[] = [
  {
    label: "Investigate 502s",
    hint: "Trace recent deploy diffs & live logs",
    query:
      "Why is checkout-api returning 502s after the latest deploy? Check commit diffs, live logs, and runbooks for a fix.",
    severity: "SEV-1",
    icon: Flame,
  },
  {
    label: "Crash after deploy",
    hint: "Inspect error logs & rollback steps",
    query:
      "Our latest deployment is crashing on startup. Inspect live error logs and recent commits, and suggest the safest rollback or patch.",
    severity: "SEV-1",
    icon: Terminal,
  },
  {
    label: "Latency spike",
    hint: "Correlate config changes & runbooks",
    query:
      "Latency spiked right after our last push. Check recent deploy diffs, service logs, and runbooks for root cause and fixes.",
    severity: "SEV-2",
    icon: Layers,
  },
];

// ─── Turns ───────────────────────────────────────────────────────────

function userTurn(content: string): ChatTurn {
  return {
    id: `usr_${Date.now()}`,
    role: "user",
    content,
    createdAt: formatClockTime(new Date()),
  };
}

function assistantTurn(result: EvaluationResult): ChatTurn {
  return {
    id: `asst_${Date.now()}`,
    role: "assistant",
    content: result.answer,
    createdAt: formatClockTime(new Date()),
    confidence: result.confidence,
    grounded: true, // The API saves every evaluation as grounded in its citations.
    timeline: result.timeline,
    citations: result.citations,
    hypotheses: result.hypotheses,
    suggestedFixes: result.suggestedFixes,
  };
}

/** Citations from every turn, each source once. */
function uniqueCitations(turns: ChatTurn[]): Citation[] {
  const bySource = new Map<string, Citation>();
  for (const turn of turns) {
    for (const citation of turn.citations ?? []) {
      if (!bySource.has(citation.sourceId)) bySource.set(citation.sourceId, citation);
    }
  }
  return [...bySource.values()];
}

function errorMessage(err: unknown) {
  // fetch() rejects with a TypeError when the server can't be reached.
  if (err instanceof TypeError) {
    return "Couldn't reach the Vigil API. Check that it's running and that you're signed in.";
  }
  return err instanceof Error ? err.message : "The evaluation failed. Try again.";
}

// ─── Pieces ──────────────────────────────────────────────────────────

interface HeaderButtonProps {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  count?: number;
  /** For toggles: whether the panel it controls is open. */
  pressed?: boolean;
}

function HeaderButton({ icon: Icon, label, onClick, count = 0, pressed }: HeaderButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      className={`btn btn-ghost btn-sm ${pressed ? "bg-white/[0.08] text-fg-strong" : ""}`}
    >
      <Icon className="h-4 w-4" />
      <span className="sr-only sm:not-sr-only">{label}</span>
      {count > 0 && (
        <span className="rounded-full bg-white/[0.08] px-1.5 py-px font-mono text-[10.5px] text-muted">
          {count}
        </span>
      )}
    </button>
  );
}

function VigilAvatar({ size }: { size: "sm" | "lg" }) {
  const large = size === "lg";
  return (
    <span
      className={`flex shrink-0 items-center justify-center border border-line bg-white/[0.04] ${
        large ? "h-11 w-11 rounded-2xl" : "h-7 w-7 rounded-lg"
      }`}
    >
      <Image
        src="/vigil.svg"
        alt=""
        width={large ? 24 : 16}
        height={large ? 24 : 16}
        className={large ? "h-6 w-6" : "h-4 w-4"}
      />
    </span>
  );
}

function UserMessage({ turn }: { turn: ChatTurn }) {
  return (
    <div className="dash-rise flex justify-end">
      <p className="max-w-[85%] rounded-2xl bg-raised px-4 py-2.5 text-[14.5px] leading-relaxed whitespace-pre-wrap text-fg-strong [overflow-wrap:anywhere] sm:max-w-[78%]">
        {turn.content}
      </p>
    </div>
  );
}

function AssistantMessage({ turn }: { turn: ChatTurn }) {
  return (
    <article className="dash-rise flex items-start gap-3.5">
      <span className="mt-0.5 hidden sm:block">
        <VigilAvatar size="sm" />
      </span>
      <div className="min-w-0 flex-1">
        {turn.timeline?.length ? <AgentTimelineTrace timeline={turn.timeline} /> : null}
        <MarkdownProse content={turn.content} />
        <IncidentHypothesisPanel hypotheses={turn.hypotheses} suggestedFixes={turn.suggestedFixes} />
        {turn.citations?.length ? (
          <CitationCards citations={turn.citations} confidence={turn.confidence} grounded={turn.grounded} />
        ) : null}
        <CopyButton text={turn.content} className="mt-2.5 -ml-2" />
      </div>
    </article>
  );
}

function StarterPrompts({ onPick }: { onPick: (prompt: StarterPrompt) => void }) {
  return (
    <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
      {STARTER_PROMPTS.map((prompt) => {
        const Icon = prompt.icon;
        return (
          <button
            key={prompt.label}
            type="button"
            onClick={() => onPick(prompt)}
            className="group flex cursor-pointer items-start gap-2.5 rounded-2xl border border-line bg-white/[0.02] px-3.5 py-3 text-left transition-colors hover:border-line-strong hover:bg-white/[0.05]"
          >
            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-subtle transition-colors group-hover:text-accent" />
            <span className="min-w-0">
              <span className="block text-[13px] font-medium text-fg-strong">{prompt.label}</span>
              <span className="mt-0.5 block truncate text-[12px] text-subtle">{prompt.hint}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

// ─── Chat ────────────────────────────────────────────────────────────

interface ConversationSync {
  conversationId: string;
  threadId: string;
  turns: ChatTurn[];
  title?: string;
}

interface VigilCopilotChatProps {
  initialConversationId: string | null;
  initialThreadId: string;
  initialTurns: ChatTurn[];
  loadingThread: boolean;
  /** Buttons that open the sidebar, shown before the title. */
  sidebarToggle: ReactNode;
  historyCount: number;
  onOpenHistory: () => void;
  onNewChat: () => void;
  /** Saves the conversation to history when it is created and after each answer. */
  onConversationSync: (sync: ConversationSync) => void;
}

/** The evaluation chat. Remount it (change its `key`) to switch conversations. */
export function VigilCopilotChat({
  initialConversationId,
  initialThreadId,
  initialTurns,
  loadingThread,
  sidebarToggle,
  historyCount,
  onOpenHistory,
  onNewChat,
  onConversationSync,
}: VigilCopilotChatProps) {
  const [conversationId, setConversationId] = useState(initialConversationId);
  const [threadId, setThreadId] = useState(initialThreadId);
  const [turns, setTurns] = useState(initialTurns);
  const [severity, setSeverity] = useState<Severity>("SEV-1");
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [addingService, setAddingService] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns.length, isGenerating]);

  /** Creates the conversation first, so it shows in the sidebar while the evaluation runs. */
  const startConversation = async (pending: ChatTurn[]) => {
    const created = await createChat();
    setConversationId(created.id);
    setThreadId(created.threadId);
    onConversationSync({
      conversationId: created.id,
      threadId: created.threadId,
      turns: pending,
      title: created.title,
    });
    return created.id;
  };

  const evaluate = async (content: string, chosenSeverity: Severity) => {
    const asked = [...turns, userTurn(content)];
    setTurns(asked);
    setError(null);
    setIsGenerating(true);
    try {
      const id = conversationId ?? (await startConversation(asked));
      const result = await createIncident({
        title: content.slice(0, 100),
        severity: chosenSeverity,
        symptomSummary: content,
        conversationId: id,
      });
      const answered = [...asked, assistantTurn(result)];
      setTurns(answered);
      setConversationId(result.conversationId);
      setThreadId(result.threadId);
      onConversationSync({
        conversationId: result.conversationId,
        threadId: result.threadId,
        turns: answered,
        title: result.title,
      });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setIsGenerating(false);
    }
  };

  const citations = uniqueCitations(turns);
  const isEmpty = turns.length === 0;

  const composer = (
    <PromptComposer
      severity={severity}
      onChangeSeverity={setSeverity}
      onSubmit={(content) => void evaluate(content, severity)}
      isGenerating={isGenerating}
      showDisclaimer={!isEmpty}
    />
  );

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-canvas text-fg">
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <header className="flex h-[54px] shrink-0 items-center justify-between gap-2 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            {sidebarToggle}
            <span className="text-[14.5px] font-semibold tracking-[-0.01em] text-fg-strong">Vigil</span>
            {!isEmpty && threadId && (
              <span className="hidden min-w-0 items-center sm:flex">
                <span className="max-w-[140px] truncate font-mono text-[11.5px] text-subtle">{threadId}</span>
                <CopyButton text={threadId} label="Copy thread ID" showLabel={false} />
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <HeaderButton icon={History} label="History" count={historyCount} onClick={onOpenHistory} />
            <HeaderButton icon={Server} label="Services" onClick={() => setAddingService(true)} />
            <HeaderButton
              icon={BookOpen}
              label="Evidence"
              count={citations.length}
              pressed={evidenceOpen}
              onClick={() => setEvidenceOpen((open) => !open)}
            />
            {!isEmpty && <HeaderButton icon={SquarePen} label="New evaluation" onClick={onNewChat} />}
          </div>
        </header>

        {loadingThread ? (
          <main className="flex flex-1 items-center justify-center">
            <VigilLoader variant="section" label="Loading evaluation…" />
          </main>
        ) : isEmpty ? (
          <main className="dash-scroll flex flex-1 flex-col items-center justify-center overflow-y-auto px-4 pb-16 sm:px-6">
            <div className="dash-fade w-full max-w-[740px]">
              <div className="mb-8 flex flex-col items-center text-center">
                <span className="mb-4">
                  <VigilAvatar size="lg" />
                </span>
                <h1 className="text-[25px] font-semibold tracking-[-0.025em] text-fg-strong sm:text-[30px]">
                  What deployment failure are we evaluating?
                </h1>
              </div>
              {composer}
              <StarterPrompts
                onPick={(prompt) => {
                  setSeverity(prompt.severity);
                  void evaluate(prompt.query, prompt.severity);
                }}
              />
            </div>
          </main>
        ) : (
          <>
            <main className="dash-scroll flex-1 overflow-y-auto px-4 pt-4 pb-8 sm:px-6">
              <div className="mx-auto w-full max-w-[740px] space-y-8">
                {turns.map((turn) =>
                  turn.role === "user" ? (
                    <UserMessage key={turn.id} turn={turn} />
                  ) : (
                    <AssistantMessage key={turn.id} turn={turn} />
                  )
                )}
                {isGenerating && (
                  <VigilLoader
                    variant="inline"
                    label="Checking deploys, live logs and runbooks…"
                    className="dash-fade py-1"
                  />
                )}
                {error && (
                  <Notice tone="error" onDismiss={() => setError(null)}>
                    {error}
                  </Notice>
                )}
                <div ref={endRef} />
              </div>
            </main>
            <footer className="shrink-0 bg-gradient-to-t from-canvas via-canvas to-transparent px-4 pt-2 pb-4 sm:px-6">
              {composer}
            </footer>
          </>
        )}
      </div>

      {evidenceOpen && <EvidenceDrawer citations={citations} onClose={() => setEvidenceOpen(false)} />}
      {addingService && <ServicePlatformModal onClose={() => setAddingService(false)} />}
    </div>
  );
}
