import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { buildProductMiniAppLink, setMiniAppBaseLink } from '@/app/tma-entry';
import { OnboardingPage } from '@/features/auth/OnboardingPage';
import { MerchantProductsPage } from '@/features/merchant/MerchantProductsPage';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

const { mockRoutes } = vi.hoisted(() => ({
  mockRoutes: {} as Record<string, unknown>,
}));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async (path: string) => ({
        data: mockRoutes[path] ?? null,
        response: new Response(),
      })),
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

const SHOP_SLUG = 'noor-gallery';
const PRODUCT_SHORT_ID = 'AbCdEfGhIjKlMnOpQrStUv';
const PRODUCT_NAME = 'Handmade mug';
const SHOP_BASE = 'https://t.me/example_bot/shop';

const product = {
  id: '00000000-0000-0000-0000-000000000020',
  categoryId: '00000000-0000-0000-0000-000000000010',
  name: PRODUCT_NAME,
  nameEn: null,
  description: null,
  price: 250000,
  stock: 7,
  isActive: true,
  primaryImageUrl: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  shortId: PRODUCT_SHORT_ID,
  miniAppProductUrl: `${SHOP_BASE}?startapp=shop_${SHOP_SLUG}__p_${PRODUCT_SHORT_ID}`,
};

const category = {
  id: '00000000-0000-0000-0000-000000000010',
  name: 'لیوان',
  nameEn: 'Mugs',
  slug: 'mugs',
  sortOrder: 0,
  isActive: true,
};

const expectedProductUrl = `${SHOP_BASE}?startapp=shop_${SHOP_SLUG}__p_${PRODUCT_SHORT_ID}`;

function seedMerchantSession() {
  setSession({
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
    tenants: [
      {
        id: '00000000-0000-0000-0000-000000000002',
        slug: SHOP_SLUG,
        name: 'Noor Gallery',
        role: 'MerchantOwner',
        defaultLanguage: 'fa',
        currency: 'IRT',
        logoUrl: null,
        defaultProductImageUrl: null,
        miniAppUrl: `${SHOP_BASE}?startapp=shop_${SHOP_SLUG}`,
        permissions: [],
        accessExpiresAtUtc: null,
        isExpired: false,
      },
    ],
    activeTenant: {
      id: '00000000-0000-0000-0000-000000000002',
      slug: SHOP_SLUG,
      name: 'Noor Gallery',
      role: 'MerchantOwner',
      defaultLanguage: 'fa',
      currency: 'IRT',
      logoUrl: null,
      defaultProductImageUrl: null,
      miniAppUrl: `${SHOP_BASE}?startapp=shop_${SHOP_SLUG}`,
      permissions: [],
        accessExpiresAtUtc: null,
        isExpired: false,
    },
  });
}

function renderRoute(ui: ReactElement) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>{ui}</MemoryRouter>
    </AppProviders>,
  );
}

describe('merchant product native share/copy links (ADR-0003 §3.2)', () => {
  beforeEach(() => {
    setAppLanguage('en');
    mockRoutes['/api/v1/merchant/categories'] = { items: [category] };
    mockRoutes['/api/v1/merchant/products'] = {
      items: [product],
      page: 1,
      pageSize: 20,
      total: 1,
    };
    window.Telegram = { WebApp: { initData: 'query_id=AAH&hash=deadbeef' } };
    setMiniAppBaseLink(SHOP_BASE);
    seedMerchantSession();
  });

  afterEach(() => {
    delete window.Telegram;
    setMiniAppBaseLink(null);
    clearSession();
  });

  it('derives the deep link from setMiniAppBaseLink and the API fields', () => {
    expect(buildProductMiniAppLink(SHOP_SLUG, PRODUCT_SHORT_ID)).toBe(expectedProductUrl);
    expect(expectedProductUrl.startsWith(`${SHOP_BASE}?startapp=`)).toBe(true);

    setMiniAppBaseLink(null);
    expect(buildProductMiniAppLink(SHOP_SLUG, PRODUCT_SHORT_ID)).toBeNull();
  });

  it('copies the native Mini App product link from the product row', async () => {
    const user = userEvent.setup();
    renderRoute(<MerchantProductsPage />);

    // W6-7 — copy lives in the row's «⋯» sheet.
    await user.click(await screen.findByRole('button', { name: `More: ${PRODUCT_NAME}` }));
    await user.click(await screen.findByRole('button', { name: 'Copy product link' }));

    await waitFor(async () => {
      expect(await navigator.clipboard.readText()).toBe(expectedProductUrl);
    });
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('keeps the row’s image action and offers no Telegram share action (F4)', async () => {
    window.Telegram = {
      WebApp: { initData: 'query_id=AAH&hash=deadbeef', openTelegramLink: vi.fn() },
    };
    const user = userEvent.setup();
    renderRoute(<MerchantProductsPage />);

    const card = (await screen.findByText(PRODUCT_NAME)).closest('li') as HTMLElement;
    const images = within(card).getByRole('button', { name: 'Images' });
    expect(images).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Share product' })).toBeNull();

    await user.click(within(card).getByRole('button', { name: `More: ${PRODUCT_NAME}` }));
    const sheet = await screen.findByRole('dialog');
    // Exactly five secondary actions remain: stock history, copy link, product QR,
    // prepared post, delete. The drag handle and close icon are dismissal controls.
    const closeControls = within(sheet).getAllByRole('button', { name: 'Close' });
    expect(closeControls).toHaveLength(2);
    const secondaryActions = within(sheet).getAllByRole('button').filter(
      (button) => !closeControls.includes(button),
    );
    expect(secondaryActions).toHaveLength(5);
    expect(within(sheet).getByRole('button', { name: 'Copy product link' })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Product QR code' })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Prepared product post' })).toBeInTheDocument();
    expect(within(sheet).getByRole('button', { name: 'Delete product' })).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Images' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: 'Manage images' })).toBeNull();
    expect(within(sheet).queryByRole('button', { name: /share/i })).toBeNull();
  });

  it('never offers the Telegram share action outside Telegram', async () => {
    delete window.Telegram;
    const user = userEvent.setup();
    renderRoute(<MerchantProductsPage />);

    await user.click(await screen.findByRole('button', { name: `More: ${PRODUCT_NAME}` }));
    expect(await screen.findByRole('button', { name: 'Copy product link' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share product' })).toBeNull();
  });

  it('never renders a shop-address preview on the onboarding form', async () => {
    const user = userEvent.setup();
    renderRoute(<OnboardingPage />);

    await user.type(screen.getByLabelText('Shop web address'), SHOP_SLUG);

    // Wave 1 item 7: the owner removed the raw link preview and its hint — the
    // merchant dashboard's shop-link card is now the single place a shop address
    // is offered. This test pins that removal so the block is not restored.
    expect(
      screen.queryByText(`${SHOP_BASE}?startapp=shop_${SHOP_SLUG}`),
    ).toBeNull();
    expect(
      screen.queryByText(/This link opens your shop inside Telegram/),
    ).toBeNull();
    // …and the form still never fabricates a relative storefront path or an origin URL.
    expect(document.body.innerHTML).not.toContain(`/s/${SHOP_SLUG}`);
    expect(document.body.innerHTML).not.toContain('window.location.origin');
  });
});
