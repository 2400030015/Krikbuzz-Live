import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AuthResponse, PublicUser } from '@krikbuzz/shared';

interface AuthState {
  token: string | null;
  user: PublicUser | null;
  /** Watching without an account, until this browser tab is closed. */
  guest: boolean;
  watch: () => void;
  signIn: (auth: AuthResponse) => void;
  signOut: () => void;
}

const GUEST = 'krikbuzz.guest';
const setGuest = (on: boolean) => {
  try {
    if (on) sessionStorage.setItem(GUEST, '1');
    else sessionStorage.removeItem(GUEST);
  } catch {
    // Storage is turned off: the choice lasts until the page is reloaded.
  }
};
const wasGuest = () => {
  try {
    return sessionStorage.getItem(GUEST) !== null;
  } catch {
    return false;
  }
};

export const useAuth = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      guest: wasGuest(),
      watch: () => {
        setGuest(true);
        set({ guest: true });
      },
      signIn: ({ token, user }) => {
        set({ token, user });
      },
      signOut: () => {
        setGuest(false);
        set({ token: null, user: null, guest: false });
      },
    }),
    { name: 'krikbuzz-auth', partialize: ({ token, user }) => ({ token, user }) },
  ),
);
