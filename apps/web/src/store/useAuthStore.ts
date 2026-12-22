import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { User, UserRole } from '@/types';

interface AuthState {
  user: User | null;
  accessToken: string | null;
  isAuthenticated: boolean;
  setAuth: (user: User, accessToken: string) => void;
  clearAuth: () => void;
  updateUser: (user: User) => void;
}

const setSessionCookie = (token: string | null) => {
  if (typeof document === 'undefined') return;
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  if (token) {
    document.cookie = `nexus_token=${encodeURIComponent(token)}; path=/; max-age=604800; SameSite=Lax${secure}`;
  } else {
    document.cookie = `nexus_token=; path=/; max-age=0; SameSite=Lax${secure}`;
  }
};

/**
 * Global Auth Store
 * Manages user state and access tokens
 */
export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      accessToken: null,
      isAuthenticated: false,
      setAuth: (user, accessToken) => {
        setSessionCookie(accessToken);
        set({ user, accessToken, isAuthenticated: true });
      },
      clearAuth: () => {
        setSessionCookie(null);
        set({ user: null, accessToken: null, isAuthenticated: false });
      },
      updateUser: (user) => set({ user }),
    }),
    {
      name: 'nexus-auth-storage',
      // Only persist user info, let refreshToken handle session restoration
      partialize: (state) => ({ user: state.user, accessToken: state.accessToken, isAuthenticated: state.isAuthenticated }),
      onRehydrateStorage: () => (state) => {
        if (state?.accessToken) {
          setSessionCookie(state.accessToken);
        }
      },
    }
  )
);

