import { createContext, useContext } from 'react';
import type { StoredSession, TenantSummary } from '@/shared/api/session';
import type { TelegramEnvironment } from '@/shared/lib/telegram';

export type AuthStatus =
  | 'bootstrapping'
  | 'authenticated'
  | 'unauthenticated'
  | 'reopen_required';

export type ActiveTenantPatch = Partial<
  Pick<
    TenantSummary,
    'name' | 'defaultLanguage' | 'currency' | 'logoUrl' | 'defaultProductImageUrl'
  >
>;

/**
 * Chunk 1 defect (c) — auth failures are stored as a *code*, never as prose.
 *
 * The UI translates the code at render time (`auth.errors.<code>`), so switching
 * language re-renders the banner in the new language, and a raw English backend
 * `detail` can only ever reach a `data-error-detail` attribute.
 */
export type AuthErrorCode = 'sign_in' | 'switch_shop' | 'tma_required' | 'staff_access_expired';

export interface AuthErrorState {
  code: AuthErrorCode;
  /** Raw server problem detail (diagnostics only — never user-visible copy). */
  detail: string | null;
}

export interface AuthContextValue {
  status: AuthStatus;
  session: StoredSession | null;
  telegram: TelegramEnvironment;
  authError: AuthErrorState | null;
  signInWithInitData: (rawInitData: string) => Promise<StoredSession | null>;
  switchTenant: (tenantId: string) => Promise<StoredSession | null>;
  refreshSessionAfterShopCreated: (tenantId: string) => Promise<StoredSession | null>;
  updateActiveTenant: (patch: ActiveTenantPatch) => void;
  signOut: () => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }
  return value;
}
