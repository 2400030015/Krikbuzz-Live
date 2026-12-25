import { useEffect } from 'react';
import { create } from 'zustand';
import { queryClient, keys } from '../lib/queries';
import { LiveConnection, initialView, type LiveView } from './connection';

export const MATCH_ID = 'demo';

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
          if (ev.type === 'leaderboard') {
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
