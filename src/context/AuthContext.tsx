"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { User, Session } from "@supabase/supabase-js";
import { getBrowserSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  isConfigured: boolean;
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  signUp: (
    email: string,
    password: string
  ) => Promise<{ error: Error | null; user?: User | null; session?: Session | null }>;
  resendConfirmation: (email: string) => Promise<{ error: Error | null }>;
  signInAsGuest: (email?: string) => void;
  signOut: () => Promise<void>;
}

const GUEST_STORAGE_KEY = "flowboard_guest_user";
const guestListeners = new Set<() => void>();

function notifyGuestListeners() {
  for (const listener of guestListeners) {
    listener();
  }
}

function subscribeGuestStore(listener: () => void) {
  guestListeners.add(listener);
  const handleStorage = (e: StorageEvent) => {
    if (e.key === GUEST_STORAGE_KEY) listener();
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", handleStorage);
  }
  return () => {
    guestListeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", handleStorage);
    }
  };
}

function getGuestSnapshot(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(GUEST_STORAGE_KEY);
}

function getGuestServerSnapshot(): string | null {
  return null;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  session: null,
  loading: true,
  isConfigured: false,
  signIn: async () => ({ error: new Error("Auth not initialized") }),
  signUp: async () => ({ error: new Error("Auth not initialized") }),
  resendConfirmation: async () => ({ error: new Error("Auth not initialized") }),
  signInAsGuest: () => {},
  signOut: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const configured = useMemo(
    () => isSupabaseConfigured() && Boolean(getBrowserSupabaseClient()),
    []
  );

  // BUG-26 fix: Read local guest state via useSyncExternalStore (no setState in effect, hydration-safe).
  const rawGuestJson = useSyncExternalStore(
    subscribeGuestStore,
    getGuestSnapshot,
    getGuestServerSnapshot
  );

  const guestUser = useMemo<User | null>(() => {
    // Only allow guest users when Supabase Auth is NOT configured
    if (configured || !rawGuestJson) return null;
    try {
      return JSON.parse(rawGuestJson) as User;
    } catch {
      return null;
    }
  }, [configured, rawGuestJson]);

  const [supabaseUser, setSupabaseUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState<boolean>(() => configured);

  useEffect(() => {
    if (!configured) return;

    const supabase = getBrowserSupabaseClient();
    if (!supabase) return;

    // Clear any stale local guest session whenever Supabase Auth is configured
    if (typeof window !== "undefined") {
      localStorage.removeItem(GUEST_STORAGE_KEY);
      notifyGuestListeners();
    }

    supabase.auth.getSession().then(({ data: { session: supabaseSession }, error }) => {
      if (!error && supabaseSession) {
        setSession(supabaseSession);
        setSupabaseUser(supabaseSession.user);
      } else {
        setSession(null);
        setSupabaseUser(null);
      }
      setLoading(false);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, newSession) => {
      if (typeof window !== "undefined") {
        localStorage.removeItem(GUEST_STORAGE_KEY);
        notifyGuestListeners();
      }
      setSession(newSession);
      setSupabaseUser(newSession?.user ?? null);
      setLoading(false);
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [configured]);

  const signIn = async (email: string, password: string) => {
    if (!configured) {
      return {
        error: new Error(
          "Supabase Auth is not configured. Please define NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY."
        ),
      };
    }

    const supabase = getBrowserSupabaseClient();
    if (!supabase) {
      return { error: new Error("Supabase client unavailable") };
    }

    const { error, data } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      return { error };
    }

    if (typeof window !== "undefined") {
      localStorage.removeItem(GUEST_STORAGE_KEY);
      notifyGuestListeners();
    }

    setSupabaseUser(data.user);
    setSession(data.session);
    return { error: null };
  };

  const signUp = async (email: string, password: string) => {
    if (!configured) {
      return {
        error: new Error(
          "Supabase Auth is not configured. Please define NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY."
        ),
      };
    }

    const supabase = getBrowserSupabaseClient();
    if (!supabase) {
      return { error: new Error("Supabase client unavailable") };
    }

    const redirectTo =
      typeof window !== "undefined"
        ? `${window.location.origin}/dashboard`
        : undefined;

    const { error, data } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: redirectTo,
      },
    });

    if (error) {
      return { error };
    }

    if (typeof window !== "undefined") {
      localStorage.removeItem(GUEST_STORAGE_KEY);
      notifyGuestListeners();
    }

    setSupabaseUser(data.session ? data.user : null);
    setSession(data.session);
    return { error: null, user: data.user, session: data.session };
  };

  const resendConfirmation = async (email: string) => {
    if (!configured) {
      return {
        error: new Error(
          "Supabase Auth is not configured. Please define NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY."
        ),
      };
    }

    const supabase = getBrowserSupabaseClient();
    if (!supabase) {
      return { error: new Error("Supabase client unavailable") };
    }

    const redirectTo =
      typeof window !== "undefined"
        ? `${window.location.origin}/dashboard`
        : undefined;

    const { error } = await supabase.auth.resend({
      type: "signup",
      email,
      options: {
        emailRedirectTo: redirectTo,
      },
    });

    if (error) {
      return { error };
    }

    return { error: null };
  };

  const signInAsGuest = (email?: string) => {
    // Never create a guest session when real Supabase Auth is enabled
    if (configured) return;

    const targetEmail = email?.trim() || "architect@flowboard.dev";
    const uniqueId =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `guest-${crypto.randomUUID()}`
        : `guest-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

    const guest = {
      id: uniqueId,
      email: targetEmail,
      aud: "authenticated",
      role: "authenticated",
      created_at: new Date().toISOString(),
      app_metadata: { provider: "local" },
      user_metadata: { name: targetEmail.split("@")[0] },
    } as unknown as User;

    if (typeof window !== "undefined") {
      localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(guest));
      notifyGuestListeners();
    }
  };

  const signOut = async () => {
    if (typeof window !== "undefined") {
      localStorage.removeItem(GUEST_STORAGE_KEY);
      notifyGuestListeners();
    }

    if (!configured) {
      setSupabaseUser(null);
      setSession(null);
      return;
    }

    const supabase = getBrowserSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    setSupabaseUser(null);
    setSession(null);
  };

  const user = configured ? supabaseUser : guestUser;

  return (
    <AuthContext.Provider
      value={{
        user,
        session,
        loading,
        isConfigured: configured,
        signIn,
        signUp,
        resendConfirmation,
        signInAsGuest,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
