import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { api, getStoredToken, setStoredToken, setUnauthorizedHandler } from "./api";
import type { MeResponse } from "./types";

interface AuthContextValue {
  user: MeResponse | null;
  loading: boolean;
  unreadPriorityCount: number;
  hasMoreUnread: boolean;
  refreshUnreadCount: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string) => Promise<void>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(() => Boolean(getStoredToken()));
  const [unreadPriorityCount, setUnreadPriorityCount] = useState<number>(0);
  const [hasMoreUnread, setHasMoreUnread] = useState<boolean>(false);

  const logout = useCallback(() => {
    setStoredToken(null);
    setUser(null);
    setUnreadPriorityCount(0);
    setHasMoreUnread(false);
  }, []);

  const refreshUnreadCount = useCallback(async () => {
    if (!getStoredToken()) {
      setUnreadPriorityCount(0);
      setHasMoreUnread(false);
      return;
    }
    try {
      const res = await api.changes.list({
        verdict: "priority",
        unread_only: true,
        limit: 50,
      });
      setUnreadPriorityCount(res.items.length);
      setHasMoreUnread(Boolean(res.next_cursor));
    } catch {
      // Fall back quietly if unread count fails
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      logout();
    });
    return () => setUnauthorizedHandler(null);
  }, [logout]);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    api.auth
      .me()
      .then((me) => {
        if (!cancelled) {
          setUser(me);
          void refreshUnreadCount();
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStoredToken(null);
          setUser(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [refreshUnreadCount]);

  const login = useCallback(
    async (email: string, password: string) => {
      const tokenRes = await api.auth.login(email, password);
      setStoredToken(tokenRes.access_token);
      const me = await api.auth.me();
      setUser(me);
      await refreshUnreadCount();
    },
    [refreshUnreadCount]
  );

  const register = useCallback(
    async (email: string, password: string) => {
      const tokenRes = await api.auth.register(email, password);
      setStoredToken(tokenRes.access_token);
      const me = await api.auth.me();
      setUser(me);
      setUnreadPriorityCount(0);
      setHasMoreUnread(false);
    },
    []
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      loading,
      unreadPriorityCount,
      hasMoreUnread,
      refreshUnreadCount,
      login,
      register,
      logout,
    }),
    [
      user,
      loading,
      unreadPriorityCount,
      hasMoreUnread,
      refreshUnreadCount,
      login,
      register,
      logout,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
