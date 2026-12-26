import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '@/features/auth/AuthProvider';
import { useAuth, type AuthContextValue } from '@/features/auth/auth-context';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { useStorefrontCart } from '@/features/storefront/cart-context';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';

const { postMock } = vi.hoisted(() => ({ postMock: vi.fn() }));
vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return { ...actual, apiClient: { GET: vi.fn(), POST: postMock, PATCH: vi.fn(), DELETE: vi.fn() } };
});

const tenant = {
  id: 'tenant-1', slug: 'demo', name: 'Demo', role: 'MerchantOwner', defaultLanguage: 'en',
  currency: 'IRT', logoUrl: null, defaultProductImageUrl: null, miniAppUrl: null,
  permissions: [], accessExpiresAtUtc: null, isExpired: false,
};
const authData = (id: string, activeTenant: typeof tenant | null = null) => ({
  accessToken: `token-${id}`,
  expiresAt: '2099-01-01T00:00:00Z',
  user: { id, telegramUserId: 1, username: null, firstName: id, lastName: null, languageCode: 'en' },
  tenants: activeTenant ? [activeTenant] : [],
  activeTenant,
});
const telegram = { inTelegram: false, initDataRaw: null, startParam: null, colorScheme: 'dark' as const, userLanguageCode: null };
let auth: AuthContextValue;
let queryClient: QueryClient;

function Probe() {
  auth = useAuth();
  return <p data-testid="auth-state">{auth.status}:{auth.session?.user.id ?? 'none'}:{auth.session?.activeTenant?.id ?? 'none'}:{auth.authError?.code ?? 'none'}</p>;
}
function CartProbe() {
  const cart = useStorefrontCart();
  return <p data-testid="cart-count">{cart.totalCount}</p>;
}
function renderAuth(withCart = false) {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider telegram={telegram}>
        <Probe />
        {withCart ? <StorefrontCartProvider shopSlug="demo"><CartProbe /></StorefrontCartProvider> : null}
      </AuthProvider>
    </QueryClientProvider>,
  );
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const ok = (data: ReturnType<typeof authData>) => ({ data, error: undefined, response: new Response() });

beforeEach(() => {
  postMock.mockReset();
  clearSession();
  window.sessionStorage.clear();
});

describe('audit fix package 2 — auth races', () => {
  it('dedupes parallel sign-in with the same initData', async () => {
    const call = deferred<ReturnType<typeof ok>>();
    postMock.mockReturnValue(call.promise);
    renderAuth();
    let first!: Promise<StoredSession | null>;
    let second!: Promise<StoredSession | null>;
    act(() => { first = auth.signInWithInitData('init'); second = auth.signInWithInitData('init'); });
    expect(postMock).toHaveBeenCalledTimes(1);
    await act(async () => { call.resolve(ok(authData('user-a'))); await Promise.all([first, second]); });
    expect(screen.getByTestId('auth-state')).toHaveTextContent('authenticated:user-a');
  });

  it('does not let a late sign-in resurrect a signed-out session', async () => {
    const call = deferred<ReturnType<typeof ok>>();
    postMock.mockReturnValue(call.promise);
    renderAuth();
    let pending!: Promise<StoredSession | null>;
    act(() => { pending = auth.signInWithInitData('init'); });
    act(() => auth.signOut());
    await act(async () => { call.resolve(ok(authData('user-a'))); await pending; });
    expect(screen.getByTestId('auth-state')).toHaveTextContent('unauthenticated:none');
  });

  it('does not let a slow sign-in overwrite a newer tenant switch', async () => {
    setSession(authData('user-a') as StoredSession);
    const signIn = deferred<ReturnType<typeof ok>>();
    const switching = deferred<ReturnType<typeof ok>>();
    postMock.mockImplementation((path: string) => path.includes('switch') ? switching.promise : signIn.promise);
    renderAuth();
    let signInPromise!: Promise<StoredSession | null>;
    let switchPromise!: Promise<StoredSession | null>;
    act(() => { signInPromise = auth.signInWithInitData('init'); });
    act(() => { switchPromise = auth.switchTenant(tenant.id); });
    await act(async () => { switching.resolve(ok(authData('user-a', tenant))); await switchPromise; });
    await act(async () => { signIn.resolve(ok(authData('user-a'))); await signInPromise; });
    expect(screen.getByTestId('auth-state')).toHaveTextContent('authenticated:user-a:tenant-1');
  });

  it('turns a switch-tenant transport failure into authError', async () => {
    setSession(authData('user-a') as StoredSession);
    postMock.mockRejectedValue(new TypeError('offline'));
    renderAuth();
    await act(async () => { await auth.switchTenant(tenant.id); });
    expect(screen.getByTestId('auth-state')).toHaveTextContent('switch_shop');
  });

  it('clears user query cache and cart when a different user signs in', async () => {
    setSession(authData('user-a') as StoredSession);
    window.sessionStorage.setItem('telegram-crm:cart-owner', 'user-a');
    window.sessionStorage.setItem('telegram-crm:cart:demo', JSON.stringify({
      items: [{ productId: 'p1', name: 'A', nameEn: null, unitPrice: 10, stock: 5, imageUrl: null, quantity: 2 }],
      idempotencyKey: 'key-a',
    }));
    postMock.mockResolvedValue(ok(authData('user-b')));
    renderAuth(true);
    queryClient.setQueryData(['storefront-orders', 'demo'], ['private-a']);
    expect(screen.getByTestId('cart-count')).toHaveTextContent('2');

    await act(async () => { await auth.signInWithInitData('init-b'); });

    await waitFor(() => expect(screen.getByTestId('cart-count')).toHaveTextContent('0'));
    expect(queryClient.getQueryData(['storefront-orders', 'demo'])).toBeUndefined();
    expect(window.sessionStorage.getItem('telegram-crm:cart:demo')).toBeNull();
    expect(window.sessionStorage.getItem('telegram-crm:cart-owner')).toBe('user-b');
  });
});
