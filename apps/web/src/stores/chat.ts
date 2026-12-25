import { create } from 'zustand';
import type { ChatMessage } from '@krikbuzz/shared';
import { messageOf } from '../lib/api';
import { getChat } from '../lib/queries';
import { MATCH_ID } from '../live/match-id';

interface ChatState {
  /** Null until the chat was opened once. */
  messages: ChatMessage[] | null;
  hasMore: boolean;
  error: string | null;
  /** First load, and also the retry button. */
  open: () => Promise<void>;
  loadEarlier: () => Promise<void>;
  /** A message from the live connection, or our own from the server's reply. */
  add: (m: ChatMessage) => void;
  /** Reads what was sent while we were not connected. */
  catchUp: () => Promise<void>;
}

const KEPT = 300;
const CATCH_UP = 200;

/** Joins lists by `chatSeq`, oldest first, each message once. */
export function mergeChat(a: ChatMessage[], b: ChatMessage[]): ChatMessage[] {
  const all = new Map([...a, ...b].map((m) => [m.chatSeq, m]));
  return [...all.values()].sort((x, y) => x.chatSeq - y.chatSeq);
}

/** Highest seq up to which nothing is missing. */
const unbrokenUntil = (list: ChatMessage[]): number => {
  let i = 0;
  while (i + 1 < list.length && list[i + 1]?.chatSeq === (list[i]?.chatSeq ?? 0) + 1) i++;
  return list[i]?.chatSeq ?? 0;
};

let catching = false;

export const useChat = create<ChatState>((set, get) => ({
  messages: null,
  hasMore: false,
  error: null,
  open: async () => {
    if (get().messages !== null) return;
    set({ error: null });
    try {
      const page = await getChat(MATCH_ID);
      set({ messages: mergeChat(page.messages, get().messages ?? []), hasMore: page.hasMore });
    } catch (err) {
      set({ error: messageOf(err) });
    }
  },
  loadEarlier: async () => {
    const first = get().messages?.[0]?.chatSeq;
    if (first === undefined) return;
    const page = await getChat(MATCH_ID, `?beforeSeq=${String(first)}`);
    set({ messages: mergeChat(page.messages, get().messages ?? []), hasMore: page.hasMore });
  },
  add: (m) => {
    const { messages, catchUp } = get();
    if (messages === null) return;
    const all = mergeChat(messages, [m]);
    const cut = all.length > KEPT;
    set({ messages: cut ? all.slice(-KEPT) : all, ...(cut ? { hasMore: true } : {}) });
    if (unbrokenUntil(all) !== all.at(-1)?.chatSeq) void catchUp();
  },
  catchUp: async () => {
    const list = get().messages;
    if (list === null || catching) return;
    catching = true;
    try {
      const page = await getChat(
        MATCH_ID,
        `?afterSeq=${String(unbrokenUntil(list))}&limit=${String(CATCH_UP)}`,
      );
      if (page.hasMore) {
        // Away for a long time: start again from the newest page.
        const newest = await getChat(MATCH_ID);
        set({ messages: newest.messages, hasMore: newest.hasMore });
      } else set({ messages: mergeChat(get().messages ?? [], page.messages) });
    } catch {
      // The next message or reconnect tries again.
    } finally {
      catching = false;
    }
  },
}));
