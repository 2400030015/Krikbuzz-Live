import { useEffect } from 'react';
import { create } from 'zustand';
import { queryClient, keys } from '../lib/queries';
import { useChat } from '../stores/chat';
import { MATCH_ID } from './match-id';
import { LiveConnection, initialView, type LiveView } from './connection';

export { MATCH_ID };

export const useLive = create<LiveView>()(() => initialView);

let connection: LiveConnection | null = null;
let users = 0;

/** Keeps one live connection open while any mounted page needs it. */
export function useLiveConnection(): void {
  useEffect(() => {
    users++;
    if (connection === null) {
      connection = new LiveConnection({
        matchId: MATCH_ID,
        update: (change) => {
          useLive.setState(change);
        },
        onEvent: (ev) => {
          if (ev.type === 'chat') {
            const { chatSeq, matchId, user, text, createdAt } = ev;
            const id = ev.id.replace(/^m:/, '');
            useChat.getState().add({ id, chatSeq, matchId, user, text, createdAt });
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
    return () => {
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
