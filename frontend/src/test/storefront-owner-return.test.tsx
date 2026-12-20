import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontLayout } from '@/features/storefront/StorefrontLayout';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { storageKeys } from './helpers/storage-keys';

/**
 * Wave 1 item 6 — storefront → merchant panel return bar.
 *
 * The bar is a role gate, not a decoration: only a session that holds THIS shop with
 * `MerchantOwner` / `MerchantStaff` renders it. A customer, a merchant of another shop,
 * and a `Customer`-role tenant with a matching slug all render nothing at all — no empty
 * placeholder, no disabled control, and no storage write of their own.
 */
vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PATCH: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const shop = {
  id: '11111111-1111-1111-1111-111111111111',
  slug: 'noor-gallery',
  name: 'نور گالری',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  requireOrderApproval: false,
  enableCardToCard: true,
  enablePayOnDelivery: true,
  cardNumber: null,
  cardHolderName: null,
  bankName: null,
  miniAppUrl: null,
};

const BACK_LABEL = 'بازگشت به پنل فروشگاه';
const getMock = vi.mocked(apiClient.GET);

function tenant(slug: string, role: string) {
  return {
    id: `00000000-0000-0000-0000-0000000000${role === 'MerchantOwner' ? '01' : '02'}`,
    slug,
    name: 'Noor Gallery',
    role,
    defaultLanguage: 'fa',
    currency: 'IRT',
    logoUrl: null,
    defaultProductImageUrl: null,
    miniAppUrl: null,
    permissions: [],
    accessExpiresAtUtc: null,
    isExpired: false,
  };
}

function seedSession(tenants: ReturnType<typeof tenant>[]): void {
  const session: StoredSession = {
    accessToken: 'test-token',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '00000000-0000-0000-0000-0000000000ff',
      telegramUserId: 1001,
      username: 'noor',
      firstName: 'Noor',
      lastName: null,
      languageCode: 'fa',
    },
    tenants,
    activeTenant: tenants[0] ?? null,
  };
  setSession(session);
}

function renderLayout() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/s/noor-gallery']}>
        <Routes>
          <Route path="/s/:shopSlug" element={<StorefrontLayout />}>
            <Route index element={<p>catalog-stub</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AppProviders>,
  );
}

describe('Storefront → merchant panel return bar (owner/admin only)', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    getMock.mockReset();
    getMock.mockImplementation(
      async () => ({ data: shop, response: new Response() }) as never,
    );
  });

  afterEach(() => {
    clearSession();
  });

  it('renders a back-to-panel link for the owner of this shop', async () => {
    seedSession([tenant('noor-gallery', 'MerchantOwner')]);
    renderLayout();

    await screen.findByText('catalog-stub');

    const link = screen.getByRole('link', { name: BACK_LABEL });
    expect(link).toHaveAttribute('href', '/merchant');
    // Compact but still a 44 px target, on a real outline surface.
    expect(link.className).toContain('min-h-11');
    expect(link.className).toContain('border');
    expect(screen.getByTestId('storefront-panel-return')).toBeInTheDocument();

    // The bar introduces no storage of its own; only the L-4 theme pair may exist.
    expect(
      storageKeys(window.localStorage).filter((key) => !key.startsWith('telegram-crm:theme')),
    ).toEqual([]);
  });

  it('renders the link for merchant staff as well', async () => {
    seedSession([tenant('noor-gallery', 'MerchantStaff')]);
    renderLayout();

    await screen.findByText('catalog-stub');
    expect(screen.getByRole('link', { name: BACK_LABEL })).toHaveAttribute(
      'href',
      '/merchant',
    );
  });

  it('renders nothing for a customer without a session', async () => {
    renderLayout();

    await screen.findByText('catalog-stub');
    expect(screen.queryByRole('link', { name: BACK_LABEL })).toBeNull();
    expect(screen.queryByTestId('storefront-panel-return')).toBeNull();
  });

  it('renders nothing for a merchant who owns a different shop', async () => {
    seedSession([tenant('other-shop', 'MerchantOwner')]);
    renderLayout();

    await screen.findByText('catalog-stub');
    expect(screen.queryByRole('link', { name: BACK_LABEL })).toBeNull();
    expect(screen.queryByTestId('storefront-panel-return')).toBeNull();
  });

  it('renders nothing for a Customer-role tenant that matches the slug', async () => {
    seedSession([tenant('noor-gallery', 'Customer')]);
    renderLayout();

    await screen.findByText('catalog-stub');
    await waitFor(() => expect(screen.queryByTestId('storefront-panel-return')).toBeNull());
    expect(screen.queryByRole('link', { name: BACK_LABEL })).toBeNull();
  });
});
