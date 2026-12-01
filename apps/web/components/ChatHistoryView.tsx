"use client";

import { useState, type SubmitEvent } from "react";
import {
  Check,
  History,
  MessageSquare,
  Pencil,
  Search,
  SearchX,
  SquarePen,
  Trash2,
  X,
} from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { TextInput } from "@/components/ui/form";
import { toPreviewText, type ChatThread } from "@/lib/chatHistory";
import { formatRelativeTime } from "@/lib/format";

const GROUPS = ["Today", "Yesterday", "Previous 7 days", "Older"] as const;
type Group = (typeof GROUPS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

function groupOf(timestamp: number): Group {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (timestamp >= startOfToday) return "Today";
  if (timestamp >= startOfToday - DAY_MS) return "Yesterday";
  if (timestamp >= startOfToday - 7 * DAY_MS) return "Previous 7 days";
  return "Older";
}

/** Whether the title, preview or any loaded message contains the (lowercase) query. */
function matches(thread: ChatThread, query: string) {
  return (
    thread.title.toLowerCase().includes(query) ||
    Boolean(thread.lastMessagePreview?.toLowerCase().includes(query)) ||
    thread.turns.some((turn) => turn.content.toLowerCase().includes(query))
  );
}

interface ThreadRowProps {
  thread: ChatThread;
  active: boolean;
  onSelect: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
}

function ThreadRow({ thread, active, onSelect, onRename, onDelete }: ThreadRowProps) {
  /** The title being edited, or null when not renaming. */
  const [draft, setDraft] = useState<string | null>(null);
  const lastTurn = thread.turns.at(-1);
  const preview = lastTurn ? toPreviewText(lastTurn.content) : thread.lastMessagePreview;
  const messageCount = thread.messageCount || thread.turns.length;

  const saveTitle = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (draft?.trim()) onRename(draft);
    setDraft(null);
  };

  return (
    <li
      className={`group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-white/[0.03] ${
        active ? "bg-white/[0.035]" : ""
      }`}
    >
      <span className="icon-tile h-8 w-8">
        <MessageSquare className="h-4 w-4" />
      </span>

      {draft !== null ? (
        <form onSubmit={saveTitle} className="flex min-w-0 flex-1 items-center gap-1">
          <TextInput
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setDraft(null);
            }}
            aria-label="Evaluation title"
            className="h-9 min-w-0 flex-1"
          />
          <button type="submit" aria-label="Save title" className="btn btn-ghost btn-icon btn-sm text-emerald-300">
            <Check className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setDraft(null)}
            aria-label="Cancel rename"
            className="btn btn-ghost btn-icon btn-sm"
          >
            <X className="h-4 w-4" />
          </button>
        </form>
      ) : (
        <>
          <button
            type="button"
            onClick={onSelect}
            aria-current={active ? "page" : undefined}
            className="min-w-0 flex-1 cursor-pointer text-left"
          >
            <span className="block truncate text-[14px] font-medium text-fg-strong">{thread.title}</span>
            {preview && <span className="mt-0.5 block truncate text-[12.5px] text-subtle">{preview}</span>}
          </button>

          <span className="hidden shrink-0 text-right text-[12px] text-subtle sm:block">
            <span className="block">{formatRelativeTime(thread.updatedAt)}</span>
            <span className="block text-[11.5px]">
              {messageCount} {messageCount === 1 ? "message" : "messages"}
            </span>
          </span>

          <div className="flex shrink-0 items-center gap-0.5 sm:opacity-0 sm:transition-opacity sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
            <button
              type="button"
              onClick={() => setDraft(thread.title)}
              aria-label={`Rename ${thread.title}`}
              title="Rename"
              className="btn btn-ghost btn-icon btn-sm"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onDelete}
              aria-label={`Delete ${thread.title}`}
              title="Delete"
              className="btn btn-ghost btn-icon btn-sm hover:bg-rose-500/12 hover:text-rose-300"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </>
      )}
    </li>
  );
}

interface ChatHistoryViewProps {
  threads: ChatThread[];
  activeConversationId: string | null;
  onSelectThread: (thread: ChatThread) => void;
  onNewChat: () => void;
  onRenameThread: (id: string, title: string) => void;
  onDeleteThread: (id: string) => void;
  onClearAll: () => void;
}

/** Past evaluations grouped by day, with search, rename and delete. */
export function ChatHistoryView({
  threads,
  activeConversationId,
  onSelectThread,
  onNewChat,
  onRenameThread,
  onDeleteThread,
  onClearAll,
}: ChatHistoryViewProps) {
  const [query, setQuery] = useState("");
  const [confirmingClear, setConfirmingClear] = useState(false);

  if (threads.length === 0) {
    return (
      <div className="card">
        <EmptyState
          icon={History}
          title="No evaluations yet"
          description="Your failure evaluations and suggested fixes are saved here, so you can come back to them."
          action={
            <button type="button" onClick={onNewChat} className="btn btn-primary">
              <SquarePen className="h-4 w-4" />
              Start an evaluation
            </button>
          }
        />
      </div>
    );
  }

  const q = query.trim().toLowerCase();
  const visible = q ? threads.filter((thread) => matches(thread, q)) : threads;
  const groups = GROUPS.map((label) => ({
    label,
    items: visible.filter((thread) => groupOf(thread.updatedAt) === label),
  })).filter((group) => group.items.length > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="max-w-[380px] min-w-[220px] flex-1">
          <TextInput
            icon={Search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search evaluations"
            aria-label="Search evaluations"
          />
        </div>

        <div className="flex items-center gap-2">
          {confirmingClear ? (
            <>
              <button
                type="button"
                onClick={() => {
                  onClearAll();
                  setConfirmingClear(false);
                }}
                className="btn btn-danger btn-sm"
              >
                Delete all {threads.length}
              </button>
              <button type="button" onClick={() => setConfirmingClear(false)} className="btn btn-ghost btn-sm">
                Cancel
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setConfirmingClear(true)} className="btn btn-ghost btn-sm">
              <Trash2 className="h-3.5 w-3.5" />
              Clear all
            </button>
          )}
          <button type="button" onClick={onNewChat} className="btn btn-primary btn-sm">
            <SquarePen className="h-3.5 w-3.5" />
            New evaluation
          </button>
        </div>
      </div>

      {groups.length === 0 ? (
        <div className="card">
          <EmptyState icon={SearchX} title="No matching evaluations" description="Try a different search." />
        </div>
      ) : (
        groups.map((group) => (
          <section key={group.label}>
            <h2 className="mb-2.5 px-1 text-[12px] font-medium text-subtle">{group.label}</h2>
            <ul className="card divide-y divide-line overflow-hidden">
              {group.items.map((thread) => (
                <ThreadRow
                  key={thread.id}
                  thread={thread}
                  active={thread.id === activeConversationId}
                  onSelect={() => onSelectThread(thread)}
                  onRename={(title) => onRenameThread(thread.id, title)}
                  onDelete={() => onDeleteThread(thread.id)}
                />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
