// Admin session: sign in with an employee account, then confirm the account
// really is an admin (the backend also enforces this on every /api/admin
// call — the check here is just so non-admins get a clear message).
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, getToken, setToken, setUnauthorizedHandler } from './api';
import type { AdminUser } from './types';

type AuthState = {
  user: AdminUser | null;
  token: string | null;
  checking: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signOut: () => void;
};

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string | null>(() => getToken());
  const [user, setUser] = useState<AdminUser | null>(null);
  const [checking, setChecking] = useState(Boolean(getToken()));

  const signOut = useCallback(() => {
    setToken(null);
    setTokenState(null);
    setUser(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(signOut);
  }, [signOut]);

  // Restore a saved session on page load.
  useEffect(() => {
    if (!token || user) {
      setChecking(false);
      return;
    }
    let cancelled = false;
    api<{ user: AdminUser }>('/api/auth/me', { token })
      .then(({ user: me }) => {
        if (cancelled) return;
        if (me.role === 'admin') setUser(me);
        else signOut();
      })
      .catch(() => !cancelled && signOut())
      .finally(() => !cancelled && setChecking(false));
    return () => {
      cancelled = true;
    };
  }, [token, user, signOut]);

  const signIn = useCallback(async (email: string, password: string) => {
    const login = await api<{ token: string; user: AdminUser }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
      token: null,
    });
    if (login.user.role !== 'admin') {
      throw new ApiError(403, 'This account is not an admin. Ask an existing admin to give you access.');
    }
    setToken(login.token);
    setTokenState(login.token);
    setUser(login.user);
  }, []);

  return <AuthContext.Provider value={{ user, token, checking, signIn, signOut }}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthState {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>');
  return value;
}
