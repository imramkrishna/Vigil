"use client";

import { useSyncExternalStore } from "react";
import {
  clearChats,
  deleteChat,
  getChat,
  listChats,
  renameChat,
  type ConversationMessageRow,
  type ConversationRow,
  type IncidentRow,
} from "./api";
import { formatClockTime } from "./format";
import type { ChatTurn } from "../types/vigil";

/** A saved conversation, shared by the sidebar and the history view. */
export interface ChatThread {
  /** Database conversation UUID */
  id: string;
  /** LangGraph checkpoint thread_id */
  threadId: string;
  title: string;
  turns: ChatTurn[];
  messageCount: number;
  lastMessagePreview?: string | null;
  /** False until the full message list has been fetched. */
  messagesLoaded: boolean;
  /** The incident the conversation is about, once known. */
  incident: IncidentRow | null;
  createdAt: number;
  updatedAt: number;
}

// ─── Store ───────────────────────────────────────────────────────────

const EMPTY: ChatThread[] = [];
const listeners = new Set<() => void>();
let threads: ChatThread[] = EMPTY;

function setThreads(next: ChatThread[]) {
  threads = [...next].sort((a, b) => b.updatedAt - a.updatedAt);
  listeners.forEach((notify) => notify());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** All saved conversations, newest first. */
export function useChatHistory(): ChatThread[] {
  return useSyncExternalStore(
    subscribe,
    () => threads,
    () => EMPTY
  );
}

// ─── Helpers ─────────────────────────────────────────────────────────

/** One-line plain-text preview of a markdown message. */
export function toPreviewText(markdown: string, maxLength = 140): string {
  return markdown
    .replace(/```[\s\S]*?```/g, "[code]")
    .replace(/[#>*`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function toTurn(msg: ConversationMessageRow): ChatTurn {
  const meta = msg.metadata ?? {};
  return {
    id: msg.id,
    role: msg.role,
    content: msg.content,
    createdAt: formatClockTime(msg.createdAt),
    confidence: msg.confidence ?? undefined,
    grounded: msg.grounded ?? undefined,
    timeline: meta.timeline,
    citations: meta.citations,
    hypotheses: meta.hypotheses,
    suggestedFixes: meta.suggestedFixes,
  };
}

function toThread(row: ConversationRow, existing?: ChatThread): ChatThread {
  return {
    id: row.id,
    threadId: row.threadId,
    title: row.title || "New evaluation",
    turns: existing?.turns ?? [],
    messageCount: row.messageCount ?? existing?.turns.length ?? 0,
    lastMessagePreview: row.lastMessagePreview ?? existing?.lastMessagePreview,
    messagesLoaded: existing?.messagesLoaded ?? false,
    incident: existing?.incident ?? null,
    createdAt: new Date(row.createdAt).getTime(),
    updatedAt: new Date(row.updatedAt).getTime(),
  };
}

// ─── Actions ─────────────────────────────────────────────────────────

export async function loadChatThreads(): Promise<void> {
  try {
    const rows = await listChats();
    const existingById = new Map(threads.map((t) => [t.id, t]));
    setThreads(rows.map((row) => toThread(row, existingById.get(row.id))));
  } catch {
    // Keep whatever is already loaded.
  }
}

export async function loadChatThreadMessages(conversationId: string): Promise<ChatThread> {
  const { conversation, messages, incident } = await getChat(conversationId);
  const turns = messages.map(toTurn);
  const loaded: ChatThread = {
    ...toThread(conversation),
    turns,
    messageCount: Math.max(conversation.messageCount, turns.length),
    messagesLoaded: true,
    incident,
  };
  setThreads([loaded, ...threads.filter((t) => t.id !== loaded.id)]);
  return loaded;
}

/** Saves the latest turns of a conversation to the in-memory store. */
export function upsertChatThread(params: {
  id: string;
  threadId: string;
  turns: ChatTurn[];
  title?: string;
  incident: IncidentRow | null;
}) {
  const now = Date.now();
  const existing = threads.find((t) => t.id === params.id);
  const lastTurn = params.turns.at(-1);

  const next: ChatThread = {
    id: params.id,
    threadId: params.threadId,
    title: params.title?.trim() || existing?.title || "New evaluation",
    turns: params.turns,
    messageCount: Math.max(params.turns.length, existing?.messageCount ?? 0),
    lastMessagePreview: lastTurn ? toPreviewText(lastTurn.content) : existing?.lastMessagePreview,
    messagesLoaded: true,
    incident: params.incident ?? existing?.incident ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  setThreads([next, ...threads.filter((t) => t.id !== params.id)]);
}

/** Updates a conversation's incident (e.g. after resolving it) without moving it in the list. */
export function setChatThreadIncident(conversationId: string, incident: IncidentRow) {
  setThreads(threads.map((t) => (t.id === conversationId ? { ...t, incident } : t)));
}

/** Applies a change optimistically and rolls it back if the request fails. */
async function optimistic(next: ChatThread[], request: () => Promise<unknown>) {
  const previous = threads;
  setThreads(next);
  try {
    await request();
  } catch {
    setThreads(previous);
  }
}

export function renameChatThread(id: string, title: string) {
  const clean = title.trim();
  if (!clean) return;
  void optimistic(
    threads.map((t) => (t.id === id ? { ...t, title: clean } : t)),
    () => renameChat(id, clean)
  );
}

export function deleteChatThread(id: string) {
  void optimistic(
    threads.filter((t) => t.id !== id),
    () => deleteChat(id)
  );
}

export function clearChatThreads() {
  void optimistic(EMPTY, clearChats);
}

/** Forgets cached conversations (on sign-out). */
export function resetChatHistoryCache() {
  setThreads(EMPTY);
}
