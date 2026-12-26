import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  apiClient,
  extractProblemCode,
  extractProblemMessage,
  registerAuthHandlers,
} from '@/shared/api/client';
import {
  clearSession,
  getSession,
  patchActiveTenantInSession,
  setSession,
  type AuthSessionPayload,
  type StoredSession,
} from '@/shared/api/session';
import {
  hasExplicitLanguagePreference,
  normalizeLanguage,
  setAppLanguage,
} from '@/shared/lib/i18n';
import type { TelegramEnvironment } from '@/shared/lib/telegram';
import {
  AuthContext,
  type ActiveTenantPatch,
  type AuthErrorState,
  type AuthStatus,
} from './auth-context';

export function AuthProvider({
  telegram,
  children,
}: {
  telegram: TelegramEnvironment;
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const [session, setSessionState] = useState<StoredSession | null>(() => getSession());
  const [status, setStatus] = useState<AuthStatus>(() => {
    if (getSession()) return 'authenticated';
    return telegram.initDataRaw ? 'bootstrapping' : 'unauthenticated';
  });
  const [authError, setAuthError] = useState<AuthErrorState | null>(null);
  const lastInitDataRef = useRef<string | null>(telegram.initDataRaw);
  const generationRef = useRef(0);
  const signInRef = useRef<{ key: string; promise: Promise<StoredSession | null> } | null>(null);

  const invalidateAuth = useCallback(() => {
    generationRef.current += 1;
    signInRef.current = null;
    queryClient.clear();
  }, [queryClient]);
  const applySession = useCallback((next: StoredSession) => {
    if (session && session.user.id !== next.user.id) queryClient.clear();
    setSession(next);
    setSessionState(next);
    setStatus('authenticated');
    void queryClient.invalidateQueries();
  }, [queryClient, session]);

  const runAuth = useCallback(async (
    generation: number,
    call: Promise<{ data?: AuthSessionPayload; error?: unknown }>,
    fail: (error: unknown) => void,
  ): Promise<StoredSession | null> => {
    try {
      const { data, error } = await call;
      if (generation !== generationRef.current) return getSession();
      if (error || !data) throw error ?? new Error();
      const next: StoredSession = { ...data, activeTenant: data.activeTenant ?? null };
      applySession(next);
      return next;
    } catch (thrown) {
      if (generation !== generationRef.current) return getSession();
      fail(thrown);
      return null;
    }
  }, [applySession]);

  const signInWithInitData = useCallback(
    (rawInitData: string): Promise<StoredSession | null> => {
      const trimmed = rawInitData.trim();
      if (!trimmed) return Promise.resolve(null);
      if (signInRef.current?.key === trimmed) return signInRef.current.promise;
      lastInitDataRef.current = trimmed;
      const generation = ++generationRef.current;
      setAuthError(null);
      setStatus('bootstrapping');
      const promise = runAuth(
        generation,
        apiClient.POST('/api/v1/auth/telegram', { body: { initData: trimmed } }),
        (thrown) => {
          clearSession();
          queryClient.clear();
          setSessionState(null);
          setStatus('unauthenticated');
          setAuthError({ code: 'sign_in', detail: extractProblemMessage(thrown, '') || null });
        },
      ).finally(() => {
        if (generation === generationRef.current) signInRef.current = null;
      });
      signInRef.current = { key: trimmed, promise };
      return promise;
    },
    [queryClient, runAuth],
  );

  const switchTenant = useCallback(
    (tenantId: string): Promise<StoredSession | null> => {
      const generation = ++generationRef.current;
      setAuthError(null);
      return runAuth(
        generation,
        apiClient.POST('/api/v1/auth/switch-tenant', { body: { tenantId } }),
        (thrown) => {
          const code = extractProblemCode(thrown);
          setAuthError({ code: code === 'staff_access_expired' ? code : 'switch_shop', detail: null });
        },
      );
    },
    [runAuth],
  );

  const updateActiveTenant = useCallback((patch: ActiveTenantPatch) => {
    const updated = patchActiveTenantInSession(patch);
    if (updated) {
      setSessionState(updated);
    }
  }, []);

  const signOut = useCallback(() => {
    invalidateAuth();
    clearSession();
    setSessionState(null);
    setStatus('unauthenticated');
    setAuthError(null);
  }, [invalidateAuth]);

  useEffect(() => {
    if (!hasExplicitLanguagePreference() && telegram.userLanguageCode) {
      setAppLanguage(normalizeLanguage(telegram.userLanguageCode), { explicit: false });
    }
  }, [telegram.userLanguageCode]);

  useEffect(() => {
    registerAuthHandlers({
      reauthenticate: async () => {
        const initData = lastInitDataRef.current;
        if (!initData) {
          return null;
        }
        return signInWithInitData(initData);
      },
      onSessionExpired: () => {
        invalidateAuth();
        setSessionState(null);
        setStatus(telegram.inTelegram ? 'reopen_required' : 'unauthenticated');
      },
      onTmaAuthRequired: () => {
        // The gate rejected a non-Telegram identity. Retrying is pointless and
        // unrelated state must survive; surface a translated explanation only.
        setAuthError({ code: 'tma_required', detail: null });
      },
    });

    return () => {
      registerAuthHandlers({
        reauthenticate: null,
        onSessionExpired: null,
        onTmaAuthRequired: null,
      });
    };
  }, [invalidateAuth, signInWithInitData, telegram.inTelegram]);

  useEffect(() => {
    if (status === 'bootstrapping' && telegram.initDataRaw) {
      // v0.8.1 §C1 — the guard lives at the call site too: a late transport
      // rejection must not surface as an unhandled rejection out of cold start.
      void signInWithInitData(telegram.initDataRaw).catch(() => undefined);
    }
  }, [status, signInWithInitData, telegram.initDataRaw]);

  const value = useMemo(
    () => ({
      status,
      session,
      telegram,
      authError,
      signInWithInitData,
      switchTenant,
      refreshSessionAfterShopCreated: switchTenant,
      updateActiveTenant,
      signOut,
    }),
    [
      status,
      session,
      telegram,
      authError,
      signInWithInitData,
      switchTenant,
      updateActiveTenant,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
