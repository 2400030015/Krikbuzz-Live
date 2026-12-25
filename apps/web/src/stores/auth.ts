import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AuthResponse, PublicUser } from '@krikbuzz/shared';

interface AuthState {
  token: string | null;
  user: PublicUser | null;
  signIn: (auth: AuthResponse) => void;
  signOut: () => void;
}

export const useAuth = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      signIn: ({ token, user }) => {
        set({ token, user });
      },
      signOut: () => {
        set({ token: null, user: null });
      },
    }),
    { name: 'krikbuzz-auth', partialize: ({ token, user }) => ({ token, user }) },
  ),
);
