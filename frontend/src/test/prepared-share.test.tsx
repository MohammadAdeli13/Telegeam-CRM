import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { buildOpenInTelegramUrl, buildProductMiniAppLink } from '@/app/tma-entry';
import { MerchantDashboardPage } from '@/features/merchant/MerchantDashboardPage';
import { StorefrontProductDetailPage } from '@/features/storefront/StorefrontProductDetailPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * W2-3 / D-W2-3, D-W2-4 — clean Telegram share.
 *
 * Happy path: `POST /api/v1/telegram/prepared-share` with the session bearer (no
 * `initData` in the body), then `WebApp.shareMessage(preparedMessageId)` and a
 * success haptic. Every failure — 503, a thrown request, or a client without
 * `shareMessage` — falls back silently to the legacy `t.me/share/url` path and
 * never surfaces an error.
 */
const { shareProductSpy } = vi.hoisted(() => ({ shareProductSpy: vi.fn() }));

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

/**
 * The real bridge stays in place (so `canShareMessage` is genuinely evaluated);
 * only `shareProduct` is observed, to prove the silent fallback actually runs it.
 */
vi.mock('@/shared/lib/telegram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/telegram')>();
  return {
    ...actual,
    shareProduct: (url: string, text: string) => {
      shareProductSpy(url, text);
      actual.shareProduct(url, text);
    },
  };
});

const INIT_DATA = 'query_id=AAH&auth_date=1733000000&hash=deadbeef';

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

function installMiniApp(overrides: { withShareMessage?: boolean } = {}) {
  const shareMessage = vi.fn();
  const openTelegramLink = vi.fn();
  const notificationOccurred = vi.fn();

  window.Telegram = {
    WebApp: {
      initData: INIT_DATA,
      isVersionAtLeast: () => true,
      openTelegramLink,
      HapticFeedback: { notificationOccurred },
      ...(overrides.withShareMessage === false ? {} : { shareMessage }),
    },
  };

  return { shareMessage, openTelegramLink, notificationOccurred };
}

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

/* ------------------------------------------------------------------ dashboard */

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'نور گالری',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
};

const session = {
  accessToken: 'header.payload.signature-for-tests',
  expiresAt: '2099-01-01T00:00:00Z',
  user: {
    id: '00000000-0000-0000-0000-000000000001',
    telegramUserId: 1001,
    username: 'noor',
    firstName: 'Noor',
    lastName: null,
    languageCode: 'fa',
  },
  tenants: [activeTenant],
  activeTenant,
} as unknown as StoredSession;

function emptyPage() {
  return { items: [], total: 0, page: 1, pageSize: 10 };
}

function renderDashboard() {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/products' || path === '/api/v1/merchant/customers') {
      return { data: emptyPage(), response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/orders') {
      return { data: emptyPage(), response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });

  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant']}>
        <Routes>
          <Route path="/merchant" element={<MerchantDashboardPage />} />
        </Routes>
      </MemoryRouter>
    </AppProviders>,
  );
}

/* ---------------------------------------------------------------- storefront */

const shop = {
  id: '11111111-1111-1111-1111-111111111111',
  slug: 'demo-shop',
  name: 'فروشگاه نمایشی',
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
  paymentExpiryMinutes: 60,
  miniAppUrl: null,
  showStockCount: false,
};

const product = {
  id: '00000000-0000-0000-0000-000000000101',
  categoryId: 'cat-coffee',
  name: 'قهوه اسپرسو',
  nameEn: 'Espresso',
  description: 'ترکیب عربیکا و روبوستا با رُست متوسط.',
  price: 120000,
  stock: 5,
  images: [
    { id: 'img-1', url: '/img/espresso-1.jpg', altText: null, sortOrder: 0, isPrimary: true },
  ],
  shortId: 'AbCdEfGhIjKlMnOpQrStUv',
  miniAppProductUrl: null,
};

function LayoutStub() {
  return <Outlet context={shop} />;
}

function renderDetail() {
  getMock.mockImplementation(
    async () => ({ data: product, response: new Response() }) as never,
  );

  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[`/s/demo-shop/products/${product.id}`]}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<LayoutStub />}>
              <Route path="products/:productId" element={<StorefrontProductDetailPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

beforeEach(() => {
  setAppLanguage('fa', { explicit: false });
  getMock.mockReset();
  postMock.mockReset();
  shareProductSpy.mockReset();
  clearSession();
});

afterEach(() => {
  delete window.Telegram;
  clearSession();
});

describe('prepared share — merchant dashboard shop link', () => {
  beforeEach(() => {
    setSession(session);
  });

  it('posts the shop kind with the bearer session and shares the returned id', async () => {
    const user = userEvent.setup();
    const { shareMessage, openTelegramLink, notificationOccurred } = installMiniApp();
    postMock.mockResolvedValue({
      data: { preparedMessageId: 'pm-shop-1' },
      response: new Response(),
    } as never);

    renderDashboard();
    await user.click(await screen.findByRole('button', { name: 'اشتراک در تلگرام' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const [path, init] = postMock.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/telegram/prepared-share');
    expect((init as unknown as { body: Record<string, unknown> }).body).toEqual({
      kind: 'shop',
      shopSlug: 'noor-gallery',
    });
    // The session bearer is the auth; initData must never travel in the body.
    expect((init as unknown as { body: Record<string, unknown> }).body).not.toHaveProperty('initData');

    expect(shareMessage).toHaveBeenCalledWith('pm-shop-1', expect.any(Function));
    expect(notificationOccurred).toHaveBeenCalledWith('success');
    expect(openTelegramLink).not.toHaveBeenCalled();
  });

  it('falls back to the t.me share sheet on a 503 without any error surface', async () => {
    const user = userEvent.setup();
    const { shareMessage, openTelegramLink, notificationOccurred } = installMiniApp();
    postMock.mockResolvedValue({
      data: undefined,
      error: { code: 'share_unavailable' },
      response: new Response(null, { status: 503 }),
    } as never);

    renderDashboard();
    const shareButton = await screen.findByRole('button', { name: 'اشتراک در تلگرام' });
    await user.click(shareButton);

    await waitFor(() => expect(openTelegramLink).toHaveBeenCalledTimes(1));
    const url = String(openTelegramLink.mock.calls[0]?.[0]);
    expect(url.startsWith('https://t.me/share/url?')).toBe(true);
    expect(decodeURIComponent(url)).toContain(buildOpenInTelegramUrl('noor-gallery'));
    expect(shareMessage).not.toHaveBeenCalled();
    expect(notificationOccurred).toHaveBeenCalledWith('error');
    expect(shareProductSpy).toHaveBeenCalledWith(buildOpenInTelegramUrl('noor-gallery'), 'نور گالری');

    // No dead button, no error copy.
    await waitFor(() => expect(shareButton).not.toBeDisabled());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('falls back when the request throws', async () => {
    const user = userEvent.setup();
    const { shareMessage, openTelegramLink } = installMiniApp();
    postMock.mockRejectedValue(new Error('network down'));

    renderDashboard();
    await user.click(await screen.findByRole('button', { name: 'اشتراک در تلگرام' }));

    await waitFor(() => expect(openTelegramLink).toHaveBeenCalledTimes(1));
    expect(shareMessage).not.toHaveBeenCalled();
    expect(shareProductSpy).toHaveBeenCalledWith(buildOpenInTelegramUrl('noor-gallery'), 'نور گالری');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never posts when the client has no shareMessage', async () => {
    const user = userEvent.setup();
    const { openTelegramLink } = installMiniApp({ withShareMessage: false });

    renderDashboard();
    await user.click(await screen.findByRole('button', { name: 'اشتراک در تلگرام' }));

    await waitFor(() => expect(openTelegramLink).toHaveBeenCalledTimes(1));
    expect(postMock).not.toHaveBeenCalled();
    expect(shareProductSpy).toHaveBeenCalledTimes(1);
  });
});

describe('prepared share — storefront product', () => {
  it('posts the product kind and shares the returned id', async () => {
    const user = userEvent.setup();
    const { shareMessage, openTelegramLink } = installMiniApp();
    postMock.mockResolvedValue({
      data: { preparedMessageId: 'pm-product-1' },
      response: new Response(),
    } as never);

    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    await user.click(screen.getByRole('link', { name: 'اشتراک‌گذاری' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const [path, init] = postMock.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/telegram/prepared-share');
    expect((init as unknown as { body: Record<string, unknown> }).body).toEqual({
      kind: 'product',
      shopSlug: 'demo-shop',
      productId: product.id,
    });
    expect((init as unknown as { body: Record<string, unknown> }).body).not.toHaveProperty('initData');

    expect(shareMessage).toHaveBeenCalledWith('pm-product-1', expect.any(Function));
    expect(openTelegramLink).not.toHaveBeenCalled();
  });

  it('falls back to the legacy product share link on a 503', async () => {
    const user = userEvent.setup();
    const { shareMessage, openTelegramLink } = installMiniApp();
    postMock.mockResolvedValue({
      data: undefined,
      error: { code: 'share_unavailable' },
      response: new Response(null, { status: 503 }),
    } as never);

    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    const share = screen.getByRole('link', { name: 'اشتراک‌گذاری' });
    await user.click(share);

    await waitFor(() => expect(openTelegramLink).toHaveBeenCalledTimes(1));
    const url = String(openTelegramLink.mock.calls[0]?.[0]);
    expect(decodeURIComponent(url)).toContain(
      buildProductMiniAppLink('demo-shop', product.shortId),
    );
    expect(shareMessage).not.toHaveBeenCalled();
    // PDP text is the resolved product title, and the URL is builder-owned.
    expect(shareProductSpy).toHaveBeenCalledWith(
      buildProductMiniAppLink('demo-shop', product.shortId),
      'قهوه اسپرسو',
    );
    // Never an error, and the control returns to its idle label.
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() =>
      expect(within(share).getByText('اشتراک‌گذاری')).toBeInTheDocument(),
    );
  });
});
