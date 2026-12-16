import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import Constants, { ExecutionEnvironment } from "expo-constants";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { useQueryClient } from "@tanstack/react-query";
import { apiFetch, onAuthExpired, setToken } from "./api";
import type { AuthUser } from "./types";

WebBrowser.maybeCompleteAuthSession();

export type { AuthUser };

type AuthCtx = {
  user: AuthUser | null;
  loading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  logout: (everywhere?: boolean) => Promise<void>;
  deleteAccount: () => Promise<void>;
  refresh: () => Promise<void>;
};

const Ctx = createContext<AuthCtx>({
  user: null,
  loading: true,
  authError: null,
  signInWithGoogle: async () => {},
  logout: async () => {},
  deleteAccount: async () => {},
  refresh: async () => {},
});

export function useAuth() {
  return useContext(Ctx);
}

function extractSessionId(url: string | null | undefined): string | null {
  if (!url) return null;
  const m = url.match(/[?#&]session_id=([^&#]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

function getAuthRedirectUrl(): string {
  const isExpoGo =
    Constants.appOwnership === "expo" ||
    Constants.executionEnvironment === ExecutionEnvironment.StoreClient ||
    Boolean(Constants.expoGoConfig);
  if (isExpoGo) {
    const hostUri =
      Constants.expoGoConfig?.debuggerHost ||
      Constants.expoConfig?.hostUri;
    if (hostUri) {
      return `exp://${hostUri}`;
    }
    return Linking.createURL("", { scheme: "exp" });
  }
  return Linking.createURL("");
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const inFlightRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const capturedUrlRef = useRef<string | null>(null);
  const qc = useQueryClient();

  const signedOut = useCallback(() => {
    setUser(null);
    qc.clear();
  }, [qc]);

  useEffect(() => onAuthExpired(signedOut), [signedOut]);

  const refresh = useCallback(async () => {
    try {
      const u = await apiFetch<AuthUser>("/auth/me");
      setUser(u);
    } catch {
      setUser(null);
    }
  }, []);

  const exchangeSession = useCallback(async (sessionId: string): Promise<boolean> => {
    const existing = inFlightRef.current.get(sessionId);
    if (existing) return existing;
    const job = (async () => {
      try {
        setAuthError(null);
        const data = await apiFetch<{ session_token: string; user: AuthUser }>("/auth/session", {
          method: "POST",
          body: JSON.stringify({ session_id: sessionId }),
        });
        await setToken(data.session_token);
        qc.clear();
        setUser(data.user);
        return true;
      } catch (e: any) {
        console.warn("session exchange failed", e);
        setAuthError(e?.message || "Sign-in failed. Please try again.");
        inFlightRef.current.delete(sessionId);
        return false;
      }
    })();
    inFlightRef.current.set(sessionId, job);
    return job;
  }, [qc]);

  // Web: parse URL on mount
  useEffect(() => {
    (async () => {
      if (Platform.OS === "web" && typeof window !== "undefined") {
        const url = window.location.href;
        const sid = extractSessionId(url);
        if (sid) {
          await exchangeSession(sid);
          try {
            const u = new URL(window.location.href);
            u.hash = u.hash.replace(/([#&])session_id=[^&]+/g, "$1").replace(/[#&]$/, "");
            u.searchParams.delete("session_id");
            window.history.replaceState(window.history.state, "", u.toString());
          } catch {}
        }
      } else {
        const initial = await Linking.getInitialURL();
        const sid = extractSessionId(initial);
        if (sid) await exchangeSession(sid);
      }
      await refresh();
      setLoading(false);
    })();
  }, [exchangeSession, refresh]);

  // Native: listen for hot deep links
  useEffect(() => {
    if (Platform.OS === "web") return;
    const sub = Linking.addEventListener("url", (ev) => {
      capturedUrlRef.current = ev.url;
      const sid = extractSessionId(ev.url);
      if (sid) {
        exchangeSession(sid).then((ok) => {
          if (ok) refresh();
        });
      }
    });
    return () => sub.remove();
  }, [exchangeSession, refresh]);

  const signInWithGoogle = useCallback(async () => {
    if (Platform.OS === "web") {
      const redirectUrl = window.location.origin + "/";
      const authUrl = `https://auth.emergentagent.com/?redirect=${encodeURIComponent(redirectUrl)}`;
      window.location.href = authUrl;
      return;
    }
    setAuthError(null);
    const redirectUrl = getAuthRedirectUrl();
    const authUrl = `https://auth.emergentagent.com/?redirect=${encodeURIComponent(redirectUrl)}`;
    capturedUrlRef.current = null;
    const result = await WebBrowser.openAuthSessionAsync(authUrl, redirectUrl);
    let returned: string | null = (result as any).url ?? null;
    if (!returned) returned = capturedUrlRef.current;
    if (!returned) returned = await Linking.getInitialURL();
    const sid = extractSessionId(returned);
    if (sid) {
      const ok = await exchangeSession(sid);
      if (ok) await refresh();
    } else if ((result as any)?.type && (result as any).type !== "cancel" && (result as any).type !== "dismiss") {
      setAuthError("Sign-in did not return a session. Please try again.");
    }
  }, [exchangeSession, refresh]);

  const logout = useCallback(async (everywhere = false) => {
    try {
      await apiFetch(everywhere ? "/auth/logout-all" : "/auth/logout", { method: "POST" });
    } catch {}
    await setToken(null);
    signedOut();
  }, [signedOut]);

  const deleteAccount = useCallback(async () => {
    await apiFetch("/auth/me", { method: "DELETE", body: JSON.stringify({ confirm: "DELETE" }) });
    await setToken(null);
    signedOut();
  }, [signedOut]);

  return (
    <Ctx.Provider value={{ user, loading, authError, signInWithGoogle, logout, deleteAccount, refresh }}>
      {children}
    </Ctx.Provider>
  );
}
