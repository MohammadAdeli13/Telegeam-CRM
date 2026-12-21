import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import '@/shared/lib/i18n';
import { EntryRedirect } from '@/app/EntryRedirect';
import type { AuthContextValue, AuthStatus } from '@/features/auth/auth-context';
import type { StoredSession } from '@/shared/api/session';
import type { TelegramEnvironment } from '@/shared/lib/telegram';

const { auth } = vi.hoisted(() => ({
  auth: { current: null as unknown },
}));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => auth.current,
}));

const TOKEN_22 = 'AbCdEfGhIjKlMnOpQrStUv';

function session(activeTenant: StoredSession['activeTenant']): StoredSession {
  return {
    accessToken: 'test-token',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '00000000-0000-0000-0000-000000000001',
      telegramUserId: 1001,
      username: 'noor',
      firstName: 'Noor',
      lastName: null,
      languageCode: 'fa',
    },
    tenants: activeTenant ? [activeTenant] : [],
    activeTenant,
  };
}

const tenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: 'https://t.me/example_bot/shop?startapp=shop_noor-gallery',
  permissions: [],
  accessExpiresAtUtc: null,
  isExpired: false,
};

function setAuth(options: {
  startParam: string | null;
  status?: AuthStatus;
  activeTenant?: StoredSession['activeTenant'];
}) {
  const telegram: TelegramEnvironment = {
    inTelegram: true,
    initDataRaw: 'query_id=AAH&hash=deadbeef',
    startParam: options.startParam,
    colorScheme: 'dark',
    userLanguageCode: 'fa',
  };

  const status = options.status ?? 'authenticated';
  const stored = status === 'authenticated' ? session(options.activeTenant ?? null) : null;

  auth.current = {
    status,
    session: stored,
    telegram,
    authError: null,
    signInWithInitData: vi.fn(),
    switchTenant: vi.fn(),
    refreshSessionAfterShopCreated: vi.fn(),
    updateActiveTenant: vi.fn(),
    signOut: vi.fn(),
  } satisfies AuthContextValue;
}

function StorefrontStub() {
  const { shopSlug } = useParams();
  return <div>storefront-page:{shopSlug}</div>;
}

function ProductStub() {
  const { shopSlug, productId } = useParams();
  return <div>product-page:{shopSlug}:{productId}</div>;
}

function renderEntry() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<EntryRedirect />} />
        <Route path="/merchant" element={<div>merchant-panel</div>} />
        <Route path="/auth" element={<div>auth-page</div>} />
        <Route path="/onboarding" element={<div>onboarding-page</div>} />
        <Route path="/s/:shopSlug" element={<StorefrontStub />} />
        <Route path="/s/:shopSlug/products/:productId" element={<ProductStub />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('EntryRedirect routing (ADR-0003 §3.2 route table)', () => {
  beforeEach(() => {
    auth.current = null;
  });

  it('routes entry point 1 — no usable start_param — to the merchant panel when signed in', async () => {
    setAuth({ startParam: null, activeTenant: tenant });

    renderEntry();

    expect(await screen.findByText('merchant-panel')).toBeInTheDocument();
  });

  it('falls back to the auth page when no start_param and no session exists', async () => {
    setAuth({ startParam: null, status: 'unauthenticated' });

    renderEntry();

    expect(await screen.findByText('auth-page')).toBeInTheDocument();
  });

  it('routes entry point 2 — shop_{slug} — to the storefront catalogue', async () => {
    setAuth({ startParam: 'shop_noor-gallery' });

    renderEntry();

    expect(await screen.findByText('storefront-page:noor-gallery')).toBeInTheDocument();
  });

  it('routes entry point 3 — shop_{slug}__p_{token} — to the product detail and passes the token through', async () => {
    setAuth({ startParam: `shop_noor-gallery__p_${TOKEN_22}` });

    renderEntry();

    expect(
      await screen.findByText(`product-page:noor-gallery:${TOKEN_22}`),
    ).toBeInTheDocument();
  });

  it('routes a 40-char-slug product link to the product detail (512-char budget, ADR-0003 §8)', async () => {
    setAuth({ startParam: `shop_${'a'.repeat(40)}__p_${TOKEN_22}` });

    renderEntry();

    expect(
      await screen.findByText(`product-page:${'a'.repeat(40)}:${TOKEN_22}`),
    ).toBeInTheDocument();
    expect(screen.queryByText(`storefront-page:${'a'.repeat(40)}`)).toBeNull();
  });

  it('never flashes the merchant shell for a deep link, even while bootstrapping', async () => {
    setAuth({ startParam: 'shop_noor-gallery', status: 'bootstrapping', activeTenant: tenant });

    renderEntry();

    expect(await screen.findByText('storefront-page:noor-gallery')).toBeInTheDocument();
    expect(screen.queryByText('merchant-panel')).toBeNull();
  });
});
