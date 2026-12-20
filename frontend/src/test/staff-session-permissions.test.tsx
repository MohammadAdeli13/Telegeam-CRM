import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearSession,
  getSession,
  setSession,
  type StoredSession,
  type TenantSummary,
} from '@/shared/api/session';
import { hasPermission } from '@/features/auth/permissions';

/**
 * v0.8.0 §6.5 (contract F5) — `TenantSummary.permissions` is new in this wave.
 * A session stored by a pre-wave build has no field, so it must normalize to `[]`
 * at read time (never on disk), and the owner must still resolve from `Role`.
 */
const SESSION_KEY = 'telegram-crm:session';

function tenant(overrides: Partial<TenantSummary> = {}): TenantSummary {
  return {
    id: '00000000-0000-0000-0000-000000000010',
    slug: 'noor-gallery',
    name: 'گالری نور',
    role: 'MerchantStaff',
    defaultLanguage: 'fa',
    currency: 'IRT',
    logoUrl: null,
    defaultProductImageUrl: null,
    miniAppUrl: null,
    permissions: [],
    accessExpiresAtUtc: null,
    isExpired: false,
    ...overrides,
  };
}

function session(activeTenant: TenantSummary | null): StoredSession {
  return {
    accessToken: 'jwt-test-token',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '00000000-0000-0000-0000-000000000001',
      telegramUserId: 123456,
      username: 'amin_dev',
      firstName: 'Amin',
      lastName: null,
      languageCode: 'fa',
    },
    tenants: activeTenant ? [activeTenant] : [],
    activeTenant,
  };
}

describe('session permissions (v0.8.0 §6.5)', () => {
  beforeEach(() => {
    clearSession();
    window.sessionStorage.clear();
  });

  it('round-trips the permissions array through the session store', () => {
    const active = tenant({ permissions: ['orders.read', 'orders.manage'] });
    setSession(session(active));

    const raw = window.sessionStorage.getItem(SESSION_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw ?? '{}') as StoredSession;
    expect(parsed.activeTenant?.permissions).toEqual(['orders.read', 'orders.manage']);

    expect(getSession()?.activeTenant?.permissions).toEqual(['orders.read', 'orders.manage']);
    expect(getSession()?.tenants[0]?.permissions).toEqual(['orders.read', 'orders.manage']);
  });

  it('restores a pre-wave session without the field verbatim and grants no code', () => {
    const legacyTenant = tenant();
    delete (legacyTenant as { permissions?: string[] }).permissions;
    const legacy = session(legacyTenant);
    delete (legacy as { activeTenant?: { permissions?: string[] } }).activeTenant?.permissions;
    delete (legacy.tenants[0] as { permissions?: string[] }).permissions;

    // Written directly, exactly as a previous release left it on disk.
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(legacy));

    expect(() => getSession()).not.toThrow();
    const restored = getSession();
    // The store is a pure store: it hands back the bytes it holds. The `[]` default is
    // applied at the reading edge (`useActiveMembership`), so nothing about the stored
    // shape — and therefore nothing about the fixtures that assert it — changes.
    expect(restored?.activeTenant?.permissions).toBeUndefined();
    expect(restored?.tenants[0]?.permissions).toBeUndefined();
    // …and that absence denies, fail-closed.
    expect(hasPermission(restored?.activeTenant?.permissions, 'orders.read')).toBe(false);
    expect(window.sessionStorage.getItem(SESSION_KEY)).toBe(JSON.stringify(legacy));
    expect(Object.keys(window.sessionStorage)).toEqual([SESSION_KEY]);
  });

  it('never trusts a malformed permissions value, and denies on it', () => {
    const broken = tenant({ permissions: 'orders.manage' as unknown as string[] });
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session(broken)));
    const restored = getSession();
    expect(hasPermission(restored?.activeTenant?.permissions as unknown as string[], 'orders.manage')).toBe(false);
  });

  it('still resolves the owner role and keeps a populated tenant object intact', () => {
    const owner = tenant({ role: 'MerchantOwner', permissions: ['products.read'] });
    setSession(session(owner));
    const restored = getSession();
    expect(restored?.activeTenant?.role).toBe('MerchantOwner');
    expect(restored?.activeTenant?.permissions).toEqual(['products.read']);
  });

  it('leaves a session with no active tenant alone', () => {
    setSession(session(null));
    expect(getSession()?.activeTenant).toBeNull();
    expect(getSession()?.tenants).toEqual([]);
  });
});
