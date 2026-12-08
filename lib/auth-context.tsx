"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import type { UserPayload } from "@/types/api";

interface AuthState {
  token: string | null;
  user: UserPayload | null;
}

interface AuthContextValue extends AuthState {
  /** True once the initial localStorage read has completed on the client. */
  hydrated: boolean;
  isAuthenticated: boolean;
  /** Profile photo as a data URL, or null to show initials. */
  avatar: string | null;
  /** Update the cached photo after an upload or removal. */
  setAvatar: (avatar: string | null) => void;
  login: (token: string, user: UserPayload) => void;
  logout: () => void;
  /**
   * `fetch` wrapper for authenticated API calls. Attaches the current bearer
   * token and, on a 401 (expired/invalid session), logs out and sends the
   * user to /login. Pages should use this instead of calling `fetch` with a
   * hand-built Authorization header.
   */
  authFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

const AVATAR_KEY = "avatar";

/**
 * True when a JWT is absent, unreadable, or past its `exp`. We only need the
 * expiry claim, so we decode the payload locally rather than verifying the
 * signature (the server still does that on every request). A token we cannot
 * parse is treated as expired so a corrupt value never keeps the app "logged
 * in" with a session the API will reject.
 */
export function isTokenExpired(token: string | null): boolean {
  if (!token) return true;
  try {
    const payload = token.split(".")[1];
    if (!payload) return true;
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const { exp } = JSON.parse(json) as { exp?: number };
    if (typeof exp !== "number") return false; // no expiry claim: let it ride
    return exp * 1000 <= Date.now();
  } catch {
    return true;
  }
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<AuthState>({ token: null, user: null });
  const [hydrated, setHydrated] = useState(false);
  const [avatar, setAvatarState] = useState<string | null>(null);

  // Always read the live token from a ref so authFetch never closes over a
  // stale value between renders.
  const tokenRef = useRef<string | null>(null);
  tokenRef.current = state.token;

  // Read persisted auth after mount so server and first client render match.
  // An expired token is discarded here (and wiped from storage) so the app
  // never renders as "logged in" with a session the API will reject.
  useEffect(() => {
    try {
      const token = localStorage.getItem("token");
      if (token && isTokenExpired(token)) {
        localStorage.removeItem("token");
        localStorage.removeItem("user");
        localStorage.removeItem(AVATAR_KEY);
      } else if (token) {
        const userRaw = localStorage.getItem("user");
        setState({
          token,
          user: userRaw ? (JSON.parse(userRaw) as UserPayload) : null,
        });
        setAvatarState(localStorage.getItem(AVATAR_KEY));
      }
    } catch {
      // ignore malformed storage
    }
    setHydrated(true);
  }, []);

  const setAvatar = useCallback((value: string | null) => {
    setAvatarState(value);
    try {
      if (value) localStorage.setItem(AVATAR_KEY, value);
      else localStorage.removeItem(AVATAR_KEY);
    } catch {
      // Storage full or blocked: the photo still shows for this session.
    }
  }, []);

  // The photo is too big for the JWT, so fetch it once per session. The
  // localStorage copy shows instantly meanwhile.
  useEffect(() => {
    if (!state.token) return;
    let cancelled = false;
    fetch("/api/settings/avatar", {
      headers: { Authorization: `Bearer ${state.token}` },
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { avatar?: string | null } | null) => {
        if (!cancelled && data) setAvatar(data.avatar ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [state.token, setAvatar]);

  const login = useCallback((token: string, user: UserPayload) => {
    // A different account must not inherit the previous one's photo.
    try {
      const previous = JSON.parse(localStorage.getItem("user") || "null");
      if (previous?._id !== user._id) {
        localStorage.removeItem(AVATAR_KEY);
        setAvatarState(null);
      }
    } catch {
      localStorage.removeItem(AVATAR_KEY);
      setAvatarState(null);
    }
    localStorage.setItem("token", token);
    localStorage.setItem("user", JSON.stringify(user));
    setState({ token, user });
  }, []);

  const logout = useCallback(() => {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    localStorage.removeItem(AVATAR_KEY);
    setAvatarState(null);
    setState({ token: null, user: null });
  }, []);

  const authFetch = useCallback(
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const token = tokenRef.current;
      const headers = new Headers(init.headers);
      if (token) headers.set("Authorization", `Bearer ${token}`);

      const res = await fetch(input, { ...init, headers });

      // An expired or invalid session: drop it and send the user to login
      // rather than leaving them on a page that silently fails every call.
      if (res.status === 401) {
        logout();
        router.replace("/login");
      }
      return res;
    },
    [logout, router]
  );

  return (
    <AuthContext.Provider
      value={{
        ...state,
        hydrated,
        isAuthenticated: !!state.token,
        avatar,
        setAvatar,
        login,
        logout,
        authFetch,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
