"use client";

import Image from "next/image";
import Link from "next/link";
import {
  BookOpen,
  History,
  LogOut,
  MessageSquare,
  PanelLeftClose,
  Settings,
  Siren,
  SquarePen,
  Trash,
  X,
  type LucideIcon,
} from "lucide-react";
import type { AuthUser } from "@/lib/api";
import type { ChatThread } from "@/lib/chatHistory";

export type TabId = "ask" | "history" | "incident" | "ops" | "settings";

const NAV: { id: TabId; label: string; icon: LucideIcon }[] = [
  { id: "history", label: "History", icon: History },
  { id: "incident", label: "Incidents", icon: Siren },
  { id: "ops", label: "Runbooks", icon: BookOpen },
];

const RECENT_LIMIT = 8;

interface SidebarProps {
  variant: "desktop" | "mobile";
  tab: TabId;
  onSelectTab: (tab: TabId) => void;
  threads: ChatThread[];
  activeConversationId: string | null;
  onNewChat: () => void;
  onSelectThread: (thread: ChatThread) => void;
  onDeleteThread: (id: string) => void;
  user: AuthUser;
  onSignOut: () => void;
  /** Collapses the desktop sidebar or closes the mobile drawer. */
  onDismiss: () => void;
}

function initials(name: string) {
  return (
    name
      .split(" ")
      .map((part) => part[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "V"
  );
}

export function Sidebar({
  variant,
  tab,
  onSelectTab,
  threads,
  activeConversationId,
  onNewChat,
  onSelectThread,
  onDeleteThread,
  user,
  onSignOut,
  onDismiss,
}: SidebarProps) {
  const DismissIcon = variant === "mobile" ? X : PanelLeftClose;
  const recent = threads.slice(0, RECENT_LIMIT);

  return (
    <div className="flex h-full flex-col bg-sidebar">
      <div className="flex h-[60px] shrink-0 items-center justify-between px-3.5">
        <Link href="/" className="flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-white/[0.04]">
          <Image src="/vigil.svg" alt="" width={20} height={20} className="h-5 w-5" />
          <span className="text-[14.5px] font-semibold tracking-[-0.015em] text-fg-strong">Vigil</span>
        </Link>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={variant === "mobile" ? "Close navigation" : "Collapse sidebar"}
          title={variant === "mobile" ? undefined : "Collapse sidebar"}
          className="btn btn-ghost btn-icon btn-sm"
        >
          <DismissIcon className="h-4 w-4" />
        </button>
      </div>

      <div className="px-2.5 pb-3">
        <button
          type="button"
          onClick={onNewChat}
          className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-xl border border-line bg-white/[0.03] px-3 text-[13.5px] font-medium text-fg-strong transition-colors hover:border-line-strong hover:bg-white/[0.06]"
        >
          <SquarePen className="h-4 w-4 shrink-0 text-accent" />
          New evaluation
        </button>
      </div>

      <nav aria-label="Dashboard" className="dash-scroll flex-1 space-y-0.5 overflow-y-auto px-2.5">
        {NAV.map(({ id, label, icon: Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              aria-current={active ? "page" : undefined}
              className={`group flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] font-medium transition-colors ${
                active
                  ? "bg-white/[0.08] text-fg-strong"
                  : "text-muted hover:bg-white/[0.04] hover:text-fg-strong"
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${active ? "text-fg-strong" : "text-subtle group-hover:text-fg"}`}
              />
              <span className="flex-1 truncate">{label}</span>
              {id === "history" && threads.length > 0 && (
                <span className="rounded-full bg-white/[0.07] px-1.5 py-px font-mono text-[11px] tabular-nums text-muted">
                  {threads.length}
                </span>
              )}
            </button>
          );
        })}

        <div className="mt-5 border-t border-line pt-4">
          <div className="flex items-center justify-between px-2.5 pb-1.5">
            <span className="text-[11.5px] font-medium text-subtle">Recent</span>
            {threads.length > RECENT_LIMIT && (
              <button
                type="button"
                onClick={() => onSelectTab("history")}
                className="cursor-pointer text-[11.5px] text-subtle transition-colors hover:text-fg"
              >
                View all
              </button>
            )}
          </div>

          {recent.length === 0 ? (
            <p className="px-2.5 py-1.5 text-[12.5px] text-subtle">Your evaluations will appear here.</p>
          ) : (
            <ul className="space-y-0.5">
              {recent.map((thread) => {
                const current = tab === "ask" && activeConversationId === thread.id;
                return (
                  <li
                    key={thread.id}
                    className={`group flex items-center rounded-lg transition-colors ${
                      current
                        ? "bg-white/[0.08] text-fg-strong"
                        : "text-muted hover:bg-white/[0.04] hover:text-fg-strong"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectThread(thread)}
                      aria-current={current ? "page" : undefined}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-[13px]"
                    >
                      <MessageSquare className="h-3.5 w-3.5 shrink-0 text-subtle" />
                      <span className="truncate">{thread.title}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteThread(thread.id)}
                      aria-label={`Delete ${thread.title}`}
                      className="mr-1 cursor-pointer rounded p-1 text-subtle opacity-0 transition-opacity group-hover:opacity-100 hover:bg-white/[0.06] hover:text-fg focus-visible:opacity-100"
                    >
                      <Trash className="h-3 w-3" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </nav>

      <div className="shrink-0 border-t border-line p-2.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onSelectTab("settings")}
            className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
              tab === "settings" ? "bg-white/[0.08]" : "hover:bg-white/[0.04]"
            }`}
          >
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent/20 text-[11px] font-semibold text-accent-fg">
              {initials(user.name)}
            </span>
            <span className="min-w-0 leading-tight">
              <span className="block truncate text-[13px] font-medium text-fg">{user.name || "Account"}</span>
              <span className="block truncate text-[11.5px] text-subtle">{user.email}</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => onSelectTab("settings")}
            aria-label="Settings"
            title="Settings"
            className={`btn btn-ghost btn-icon btn-sm ${tab === "settings" ? "bg-white/[0.08] text-fg-strong" : ""}`}
          >
            <Settings className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onSignOut}
            aria-label="Sign out"
            title="Sign out"
            className="btn btn-ghost btn-icon btn-sm"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
