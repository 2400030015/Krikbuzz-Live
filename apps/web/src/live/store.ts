import { useEffect } from 'react';
import { create } from 'zustand';
import { getScorecard, queryClient, keys } from '../lib/queries';
import { useChat } from '../stores/chat';
import { MATCH_ID } from './match-id';
import { loadSaved, save } from './saved';
import { LiveConnection, initialView, type LiveView } from './connection';

export { MATCH_ID };

export const useLive = create<LiveView>()(() => initialView);

let connection: LiveConnection | null = null;
let users = 0;

/** How often the scorecard is read and kept for a time without a connection. */
const SAVE_MS = 20_000;

async function keepForOffline(): Promise<void> {
  if (useLive.getState().status !== 'live') return;
  // Also puts it in the cache, so the Scorecard tab opens at once.
  const scorecard = await getScorecard(MATCH_ID).catch(() => null);
  if (scorecard === null) return;
  queryClient.setQueryData(keys.scorecard, scorecard);
  const { match, updatedAt, status } = useLive.getState();
  if (match === null || updatedAt === null || status !== 'live') return;
  save(updatedAt, match, scorecard);
}

/** Keeps one live connection open while any mounted page needs it. */
export function useLiveConnection(): void {
  useEffect(() => {
    users++;
    if (connection === null) {
      connection = new LiveConnection({
        matchId: MATCH_ID,
        restore: () => {
          const saved = loadSaved();
          if (saved !== null && saved.scorecard !== null) {
            queryClient.setQueryData(keys.scorecard, saved.scorecard, { updatedAt: saved.at });
          }
          return saved;
        },
        update: (change) => {
          useLive.setState(change);
        },
        onEvent: (ev) => {
          if (ev.type === 'chat') {
            const { chatSeq, matchId, user, text, createdAt } = ev;
            const id = ev.id.replace(/^m:/, '');
            useChat.getState().add({ id, chatSeq, matchId, user, text, createdAt });
          } else if (ev.type === 'innings_summary') {
            void queryClient.invalidateQueries({ queryKey: keys.summary });
          } else if (ev.type === 'leaderboard') {
            void queryClient.invalidateQueries({ queryKey: keys.leaderboard });
          } else if (
            ev.type === 'prediction_window' &&
            (ev.status === 'settled' || ev.status === 'void')
          ) {
            void queryClient.invalidateQueries({ queryKey: keys.myPredictions });
          }
        },
        onReconcile: () => {
          void queryClient.invalidateQueries();
          void useChat.getState().catchUp();
        },
      });
      connection.start();
    }
    const first = setTimeout(() => void keepForOffline(), 3_000);
    const timer = setInterval(() => void keepForOffline(), SAVE_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      users--;
      if (users > 0) return;
      connection?.stop();
      connection = null;
      useLive.setState(initialView);
    };
  }, []);
}

export const live = {
  retry: () => connection?.retry(),
  loadEarlier: () => connection?.loadEarlier() ?? Promise.resolve(),
  dismissNotice: () => connection?.dismissNotice(),
};
