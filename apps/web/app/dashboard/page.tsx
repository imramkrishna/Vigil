"use client";

import { Suspense, useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Menu, PanelLeft } from "lucide-react";
import { ChatHistoryView } from "@/components/ChatHistoryView";
import { VigilCopilotChat } from "@/components/chat/VigilCopilotChat";
import { NewIncidentModal } from "@/components/dashboard/NewIncidentModal";
import { Sidebar } from "@/components/dashboard/Sidebar";
import { TABS, VIEWS, type TabId } from "@/components/dashboard/views";
import { DocsAdminAndOpsView } from "@/components/DocsAdminAndOpsView";
import { IncidentsView } from "@/components/IncidentsView";
import { ServicesView } from "@/components/ops/ServicesView";
import { SettingsView } from "@/components/SettingsView";
import { Notice } from "@/components/ui/Notice";
import { VigilLoader } from "@/components/VigilLoader";
import { getMe, signOut, type AuthUser, type EvaluationResult, type IncidentRow } from "@/lib/api";
import {
  clearChatThreads,
  deleteChatThread,
  loadChatThreadMessages,
  loadChatThreads,
  renameChatThread,
  resetChatHistoryCache,
  setChatThreadIncident,
  upsertChatThread,
  useChatHistory,
  type ChatThread,
} from "@/lib/chatHistory";
import type { ChatTurn } from "@/types/vigil";

/** The conversation shown in the chat tab. Changing `key` remounts the chat. */
interface ActiveChat {
  key: number;
  conversationId: string | null;
  turns: ChatTurn[];
  /** The incident the conversation is about; null until its first evaluation. */
  incident: IncidentRow | null;
  loading: boolean;
}

const EMPTY_CHAT: Omit<ActiveChat, "key"> = {
  conversationId: null,
  turns: [],
  incident: null,
  loading: false,
};

function chatFromThread(thread: ChatThread): Omit<ActiveChat, "key"> {
  return {
    conversationId: thread.id,
    turns: thread.turns,
    incident: thread.incident,
    loading: false,
  };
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
  const [chat, setChat] = useState<ActiveChat>({ key: 0, ...EMPTY_CHAT });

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
    setChat((prev) => ({ key: prev.key + 1, ...EMPTY_CHAT }));
  }, []);

  const openChat = useCallback((next: Omit<ActiveChat, "key">) => {
    setChat((prev) => ({ ...next, key: prev.key + 1 }));
    setTab("ask");
    setMobileMenuOpen(false);
  }, []);

  const handleNewChat = useCallback(() => {
    openChat(EMPTY_CHAT);
  }, [openChat]);

  /** Opens a saved conversation in the chat tab, loading its messages first if needed. */
  const openConversation = useCallback(
    async (conversationId: string) => {
      const cached = threads.find((t) => t.id === conversationId);
      if (cached?.messagesLoaded) {
        openChat(chatFromThread(cached));
        return;
      }
      openChat({
        ...EMPTY_CHAT,
        conversationId,
        incident: cached?.incident ?? null,
        loading: true,
      });
      try {
        openChat(chatFromThread(await loadChatThreadMessages(conversationId)));
      } catch {
        setChat((prev) => ({ ...prev, loading: false }));
        setNotice({ tone: "error", text: `Couldn't load "${cached?.title ?? "that evaluation"}". Try again.` });
      }
    },
    [threads, openChat]
  );

  const handleSelectThread = useCallback(
    (thread: ChatThread) => void openConversation(thread.id),
    [openConversation]
  );

  const handleConversationSync = useCallback(
    (params: {
      conversationId: string;
      threadId: string;
      turns: ChatTurn[];
      title?: string;
      incident: IncidentRow | null;
    }) => {
      setChat((prev) => ({ ...prev, conversationId: params.conversationId, incident: params.incident }));
      upsertChatThread({
        id: params.conversationId,
        threadId: params.threadId,
        turns: params.turns,
        title: params.title,
        incident: params.incident,
      });
    },
    []
  );

  /** Keeps the open chat and the history in step after an incident's status changes. */
  const handleIncidentChange = useCallback((incident: IncidentRow) => {
    setChat((prev) => (prev.incident?.id === incident.id ? { ...prev, incident } : prev));
    if (incident.conversationId) setChatThreadIncident(incident.conversationId, incident);
  }, []);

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
  const ViewIcon = view?.icon;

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
            initialTurns={chat.turns}
            loadingThread={chat.loading}
            incident={chat.incident}
            onIncidentChange={handleIncidentChange}
            sidebarToggle={sidebarToggle}
            historyCount={threads.length}
            onOpenHistory={() => handleSelectTab("history")}
            onOpenServices={() => handleSelectTab("services")}
            onNewChat={handleNewChat}
            onConversationSync={handleConversationSync}
          />
        </div>

        {view && (
          <>
            <header className="flex h-[60px] shrink-0 items-center gap-3 border-b border-line px-4 sm:px-6">
              <div className="flex min-w-0 items-center gap-2">
                {sidebarToggle}
                {ViewIcon && (
                  <span className="icon-tile hidden h-8 w-8 sm:inline-flex">
                    <ViewIcon className="h-4 w-4" />
                  </span>
                )}
                <div className="min-w-0 sm:ml-1">
                  <h1 className="truncate text-[14.5px] font-semibold text-fg-strong">{view.title}</h1>
                  <p className="hidden truncate text-[12px] text-subtle sm:block">{view.description}</p>
                </div>
              </div>
            </header>

            <main className="dash-scroll flex-1 overflow-y-auto">
              <div className={`mx-auto px-4 py-7 sm:px-8 ${view.wide ? "max-w-[1120px]" : "max-w-[960px]"}`}>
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
                  <IncidentsView
                    latest={latestIncident}
                    onNewIncident={() => setShowNewIncident(true)}
                    onOpenConversation={(id) => void openConversation(id)}
                    onIncidentChange={handleIncidentChange}
                  />
                )}
                {tab === "services" && <ServicesView />}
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
