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
    if (getSession()) {
      return 'authenticated';
    }
    return telegram.initDataRaw ? 'bootstrapping' : 'unauthenticated';
  });
  const [authError, setAuthError] = useState<AuthErrorState | null>(null);
  const lastInitDataRef = useRef<string | null>(telegram.initDataRaw);
  const bootstrappedRef = useRef(false);

  const signInWithInitData = useCallback(
    async (rawInitData: string): Promise<StoredSession | null> => {
      const trimmed = rawInitData.trim();
      if (!trimmed) {
        return null;
      }
      lastInitDataRef.current = trimmed;
      setAuthError(null);
      setStatus('bootstrapping');

      const fail = (error: unknown): null => {
        clearSession();
        setSessionState(null);
        setStatus('unauthenticated');
        // Chunk 1 defect (c) — store a code, not the raw English problem detail.
        setAuthError({ code: 'sign_in', detail: extractProblemMessage(error, '') || null });
        return null;
      };

      try {
        const { data, error } = await apiClient.POST('/api/v1/auth/telegram', {
          body: { initData: trimmed },
        });

        if (error || !data) {
          return fail(error);
        }

        const nextSession: StoredSession = {
          accessToken: data.accessToken,
          expiresAt: data.expiresAt,
          user: data.user,
          tenants: data.tenants,
          activeTenant: data.activeTenant ?? null,
        };

        setSession(nextSession);
        setSessionState(nextSession);
        setStatus('authenticated');
        void queryClient.invalidateQueries();
        return nextSession;
      } catch (thrown) {
        // v0.8.1 §C1 — cold start owns its failure. A rejected transport promise
        // (offline WebView, DNS, abort) used to escape the bootstrap effect and
        // leave `status === 'bootstrapping'` on screen forever; `fail` resets the
        // app to `unauthenticated` with the translatable error code.
        return fail(thrown);
      }
    },
    [queryClient],
  );

  const switchTenant = useCallback(
    async (tenantId: string): Promise<StoredSession | null> => {
      setAuthError(null);
      const { data, error } = await apiClient.POST('/api/v1/auth/switch-tenant', {
        body: { tenantId },
      });

      if (error || !data) {
        const code = extractProblemCode(error);
        setAuthError({ code: code === 'staff_access_expired' ? code : 'switch_shop', detail: null });
        return null;
      }

      const nextSession: StoredSession = {
        accessToken: data.accessToken,
        expiresAt: data.expiresAt,
        user: data.user,
        tenants: data.tenants,
        activeTenant: data.activeTenant ?? null,
      };

      setSession(nextSession);
      setSessionState(nextSession);
      setStatus('authenticated');
      void queryClient.invalidateQueries();
      return nextSession;
    },
    [queryClient],
  );

  const updateActiveTenant = useCallback((patch: ActiveTenantPatch) => {
    const updated = patchActiveTenantInSession(patch);
    if (updated) {
      setSessionState(updated);
    }
  }, []);

  const signOut = useCallback(() => {
    clearSession();
    setSessionState(null);
    setStatus('unauthenticated');
    setAuthError(null);
    queryClient.clear();
  }, [queryClient]);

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
  }, [signInWithInitData, telegram.inTelegram]);

  useEffect(() => {
    if (bootstrappedRef.current) {
      return;
    }
    bootstrappedRef.current = true;

    if (!session && telegram.initDataRaw) {
      // v0.8.1 §C1 — the guard lives at the call site too: a late transport
      // rejection must not surface as an unhandled rejection out of cold start.
      void signInWithInitData(telegram.initDataRaw).catch(() => undefined);
    }
  }, [session, signInWithInitData, telegram.initDataRaw]);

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
