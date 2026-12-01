"use client";

import { Suspense, useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Menu, PanelLeft, Plus } from "lucide-react";
import { ChatHistoryView } from "@/components/ChatHistoryView";
import { VigilCopilotChat } from "@/components/chat/VigilCopilotChat";
import { NewIncidentModal } from "@/components/dashboard/NewIncidentModal";
import { Sidebar, type TabId } from "@/components/dashboard/Sidebar";
import { DocsAdminAndOpsView } from "@/components/DocsAdminAndOpsView";
import { IncidentRoomView } from "@/components/IncidentRoomView";
import { SettingsView } from "@/components/SettingsView";
import { Notice } from "@/components/ui/Notice";
import { VigilLoader } from "@/components/VigilLoader";
import { getMe, signOut, type AuthUser, type EvaluationResult } from "@/lib/api";
import {
  clearChatThreads,
  deleteChatThread,
  loadChatThreadMessages,
  loadChatThreads,
  renameChatThread,
  resetChatHistoryCache,
  upsertChatThread,
  useChatHistory,
  type ChatThread,
} from "@/lib/chatHistory";
import type { ChatTurn } from "@/types/vigil";

const TABS: TabId[] = ["ask", "history", "incident", "ops", "settings"];

const VIEWS: Record<Exclude<TabId, "ask">, { title: string; description: string }> = {
  history: { title: "History", description: "Your past evaluations, newest first." },
  incident: {
    title: "Incidents",
    description: "Failures Vigil has evaluated, with ranked causes and fixes.",
  },
  ops: { title: "Runbooks", description: "PDF runbooks Vigil searches when it evaluates a failure." },
  settings: { title: "Settings", description: "Your profile and connected accounts." },
};

/** The conversation shown in the chat tab. Changing `key` remounts the chat. */
interface ActiveChat {
  key: number;
  conversationId: string | null;
  threadId: string;
  turns: ChatTurn[];
  loading: boolean;
}

function DashboardContent() {
  const router = useRouter();

  // ?tab=… deep-links into a view (e.g. back from GitHub to Settings).
  const urlTab = useSearchParams().get("tab") as TabId | null;
  const tabFromUrl = urlTab && TABS.includes(urlTab) ? urlTab : null;
  const [tab, setTab] = useState<TabId>(tabFromUrl ?? "ask");
  const [syncedUrlTab, setSyncedUrlTab] = useState(tabFromUrl);
  if (tabFromUrl !== syncedUrlTab) {
    setSyncedUrlTab(tabFromUrl);
    if (tabFromUrl) setTab(tabFromUrl);
  }

  const [user, setUser] = useState<AuthUser | null>(null);
  const threads = useChatHistory();
  const [chat, setChat] = useState<ActiveChat>({
    key: 0,
    conversationId: null,
    threadId: "",
    turns: [],
    loading: false,
  });

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showNewIncident, setShowNewIncident] = useState(false);
  const [latestIncident, setLatestIncident] = useState<EvaluationResult | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    getMe().then((me) => {
      if (!active) return;
      if (!me) {
        router.replace("/login");
        return;
      }
      setUser(me);
      void loadChatThreads();
    });
    return () => {
      active = false;
    };
  }, [router]);

  // Next.js keeps this page mounted (hidden) after navigating away;
  // don't bring the mobile drawer back open.
  useLayoutEffect(() => () => setMobileMenuOpen(false), []);

  /** Starts an empty conversation without leaving the current tab. */
  const resetChat = useCallback(() => {
    setChat((prev) => ({ key: prev.key + 1, conversationId: null, threadId: "", turns: [], loading: false }));
  }, []);

  const openChat = useCallback((next: Omit<ActiveChat, "key">) => {
    setChat((prev) => ({ ...next, key: prev.key + 1 }));
    setTab("ask");
    setMobileMenuOpen(false);
  }, []);

  const handleNewChat = useCallback(() => {
    openChat({ conversationId: null, threadId: "", turns: [], loading: false });
  }, [openChat]);

  const handleSelectThread = useCallback(
    async (thread: ChatThread) => {
      if (thread.messagesLoaded) {
        openChat({ conversationId: thread.id, threadId: thread.threadId, turns: thread.turns, loading: false });
        return;
      }
      openChat({ conversationId: thread.id, threadId: thread.threadId, turns: [], loading: true });
      try {
        const loaded = await loadChatThreadMessages(thread.id);
        openChat({ conversationId: loaded.id, threadId: loaded.threadId, turns: loaded.turns, loading: false });
      } catch {
        setChat((prev) => ({ ...prev, loading: false }));
        setNotice({ tone: "error", text: `Couldn't load "${thread.title}". Try again.` });
      }
    },
    [openChat]
  );

  const handleConversationSync = useCallback(
    (params: { conversationId: string; threadId: string; turns: ChatTurn[]; title?: string }) => {
      setChat((prev) => ({ ...prev, conversationId: params.conversationId, threadId: params.threadId }));
      upsertChatThread({
        id: params.conversationId,
        threadId: params.threadId,
        turns: params.turns,
        title: params.title,
      });
    },
    []
  );

  const handleDeleteThread = useCallback(
    (id: string) => {
      deleteChatThread(id);
      if (chat.conversationId === id) resetChat();
    },
    [chat.conversationId, resetChat]
  );

  const handleClearHistory = useCallback(() => {
    clearChatThreads();
    resetChat();
  }, [resetChat]);

  const handleSelectTab = (next: TabId) => {
    setTab(next);
    setMobileMenuOpen(false);
  };

  const handleIncidentCreated = (result: EvaluationResult) => {
    setLatestIncident(result);
    setShowNewIncident(false);
    setTab("incident");
    setNotice({ tone: "success", text: `Evaluated "${result.incident.title}" (${result.incident.severity}).` });
  };

  const handleSignOut = async () => {
    resetChatHistoryCache();
    await signOut();
    router.replace("/login");
  };

  if (!user) {
    return <VigilLoader variant="fullscreen" label="Loading workspace…" className="bg-canvas" />;
  }

  const sidebarProps = {
    tab,
    onSelectTab: handleSelectTab,
    threads,
    activeConversationId: chat.conversationId,
    onNewChat: handleNewChat,
    onSelectThread: handleSelectThread,
    onDeleteThread: handleDeleteThread,
    user,
    onSignOut: handleSignOut,
  };

  const sidebarToggle = (
    <div className="flex items-center">
      <button
        type="button"
        onClick={() => setMobileMenuOpen(true)}
        aria-label="Open navigation"
        className="btn btn-ghost btn-icon btn-sm mr-1 lg:hidden"
      >
        <Menu className="h-4 w-4" />
      </button>
      {!sidebarOpen && (
        <button
          type="button"
          onClick={() => setSidebarOpen(true)}
          aria-label="Expand sidebar"
          title="Expand sidebar"
          className="btn btn-ghost btn-icon btn-sm mr-1 hidden lg:inline-flex"
        >
          <PanelLeft className="h-4 w-4" />
        </button>
      )}
    </div>
  );

  const view = tab === "ask" ? null : VIEWS[tab];

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-canvas text-fg">
      <aside
        className={`hidden h-full shrink-0 overflow-hidden border-r border-line transition-[width] duration-200 ease-out lg:block ${
          sidebarOpen ? "w-[256px]" : "w-0 border-r-0"
        }`}
      >
        <div className="h-full w-[256px]">
          <Sidebar variant="desktop" onDismiss={() => setSidebarOpen(false)} {...sidebarProps} />
        </div>
      </aside>

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="dash-fade fixed inset-0 bg-black/60 backdrop-blur-[2px]"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative h-full w-[272px] border-r border-line shadow-2xl">
            <Sidebar variant="mobile" onDismiss={() => setMobileMenuOpen(false)} {...sidebarProps} />
          </aside>
        </div>
      )}

      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        {/* The chat stays mounted while other tabs are open, so a running evaluation isn't lost. */}
        <div className={tab === "ask" ? "h-full w-full overflow-hidden" : "hidden"}>
          <VigilCopilotChat
            key={chat.key}
            initialConversationId={chat.conversationId}
            initialThreadId={chat.threadId}
            initialTurns={chat.turns}
            loadingThread={chat.loading}
            sidebarToggle={sidebarToggle}
            historyCount={threads.length}
            onOpenHistory={() => handleSelectTab("history")}
            onNewChat={handleNewChat}
            onConversationSync={handleConversationSync}
          />
        </div>

        {view && (
          <>
            <header className="flex h-[60px] shrink-0 items-center justify-between gap-3 border-b border-line px-4 sm:px-6">
              <div className="flex min-w-0 items-center gap-2">
                {sidebarToggle}
                <div className="min-w-0">
                  <h1 className="truncate text-[14.5px] font-semibold text-fg-strong">{view.title}</h1>
                  <p className="hidden truncate text-[12px] text-subtle sm:block">{view.description}</p>
                </div>
              </div>
              {tab === "incident" && (
                <button type="button" onClick={() => setShowNewIncident(true)} className="btn btn-primary btn-sm">
                  <Plus className="h-3.5 w-3.5" />
                  New incident
                </button>
              )}
            </header>

            <main className="dash-scroll flex-1 overflow-y-auto">
              <div className="mx-auto max-w-[960px] px-4 py-7 sm:px-8">
                {notice && (
                  <Notice tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-6">
                    {notice.text}
                  </Notice>
                )}
                {tab === "history" && (
                  <ChatHistoryView
                    threads={threads}
                    activeConversationId={chat.conversationId}
                    onSelectThread={handleSelectThread}
                    onNewChat={handleNewChat}
                    onRenameThread={renameChatThread}
                    onDeleteThread={handleDeleteThread}
                    onClearAll={handleClearHistory}
                  />
                )}
                {tab === "incident" && (
                  <IncidentRoomView
                    latest={latestIncident}
                    onNewIncident={() => setShowNewIncident(true)}
                  />
                )}
                {tab === "ops" && <DocsAdminAndOpsView />}
                {tab === "settings" && <SettingsView user={user} />}
              </div>
            </main>
          </>
        )}
      </div>

      {showNewIncident && (
        <NewIncidentModal
          onClose={() => setShowNewIncident(false)}
          onCreated={handleIncidentCreated}
        />
      )}
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={<VigilLoader variant="fullscreen" label="Loading workspace…" className="bg-canvas" />}
    >
      <DashboardContent />
    </Suspense>
  );
}
