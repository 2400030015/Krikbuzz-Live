import { create } from 'zustand';
import type { AskResponse } from '@krikbuzz/shared';
import { ApiError, messageOf } from '../lib/api';
import { postQuestion } from '../lib/queries';
import { MATCH_ID } from '../live/match-id';

export interface Asked {
  id: number;
  question: string;
  at: number;
  reply: AskResponse | null;
  error: string | null;
}

interface AskState {
  asked: Asked[];
  busy: boolean;
  ask: (question: string) => Promise<void>;
}

const KEPT = 20;

const errorText = (err: unknown): string => {
  if (err instanceof ApiError && err.status === 429) {
    const s = Number(err.details.retryAfterSec) || 60;
    return `Too many questions. Try again in ${String(s)} ${s === 1 ? 'second' : 'seconds'}.`;
  }
  return messageOf(err);
};

/** Kept outside the tab, so the answers are still there after looking at another one. */
export const useAsk = create<AskState>((set, get) => ({
  asked: [],
  busy: false,
  ask: async (question) => {
    if (get().busy) return;
    const id = (get().asked[0]?.id ?? 0) + 1;
    const entry: Asked = { id, question, at: Date.now(), reply: null, error: null };
    set({ busy: true, asked: [entry, ...get().asked].slice(0, KEPT) });
    let done: Partial<Asked>;
    try {
      done = { reply: await postQuestion(MATCH_ID, { question }) };
    } catch (err) {
      done = { error: errorText(err) };
    }
    set({
      busy: false,
      asked: get().asked.map((a) => (a.id === id ? { ...a, ...done, at: Date.now() } : a)),
    });
  },
}));
