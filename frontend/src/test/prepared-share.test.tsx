import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { buildOpenInTelegramUrl, buildProductMiniAppLink, setMiniAppBaseLink } from '@/app/tma-entry';
import { MerchantDashboardPage } from '@/features/merchant/MerchantDashboardPage';
import { StorefrontProductDetailPage } from '@/features/storefront/StorefrontProductDetailPage';
import { resetPreparedShareCache } from '@/features/storefront/prepared-share-cache';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * W2-3 / D-W2-3, D-W2-4 — clean Telegram share, plus the B2 gesture hotfix.
 *
 * The merchant dashboard keeps its asynchronous chain (its button may wait); the
 * PDP must not — the prepared message id is prefetched while the page is idle
 * and the tap hands it to `shareMessage`, or falls back to the legacy
 * `t.me/share/url` path, in the same tick as the click. Every failure stays
 * silent: no toast, no `role="alert"`, no error copy.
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
  miniAppUrl: 'https://t.me/example_bot/shop?startapp=shop_noor-gallery',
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
  setMiniAppBaseLink('https://t.me/example_bot/shop');
  getMock.mockReset();
  postMock.mockReset();
  shareProductSpy.mockReset();
  resetPreparedShareCache();
  clearSession();
});

afterEach(() => {
  delete window.Telegram;
  setMiniAppBaseLink(null);
  resetPreparedShareCache();
  vi.restoreAllMocks();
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

const preparedShareBody = {
  kind: 'product',
  shopSlug: 'demo-shop',
  productId: product.id,
};

function postBodies(): Record<string, unknown>[] {
  const calls = postMock.mock.calls as unknown as Array<
    [string, { body?: Record<string, unknown> }?]
  >;
  return calls.map((call) => call[1]?.body ?? {});
}

describe('prepared share — storefront product (gesture-safe prefetch)', () => {
  it('prefetches the id on mount and spends it on the tap without waiting', async () => {
    const { shareMessage, openTelegramLink } = installMiniApp();
    postMock.mockResolvedValue({
      data: { preparedMessageId: 'pm-product-1' },
      response: new Response(),
    } as never);

    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    // The POST runs while the page is idle — before any click.
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe('/api/v1/telegram/prepared-share');
    expect(postBodies()[0]).toEqual(preparedShareBody);
    // The session bearer is the auth; initData must never travel in the body.
    expect(postBodies()[0]).not.toHaveProperty('initData');

    const share = screen.getByTestId('product-share-link');
    expect(postMock).toHaveBeenCalledTimes(1);

    // fireEvent (not userEvent) keeps the assertion inside the click dispatch:
    // `shareMessage` must run synchronously in the handler, not after a round-trip.
    fireEvent.click(share);

    expect(shareMessage).toHaveBeenCalledTimes(1);
    expect(shareMessage).toHaveBeenCalledWith('pm-product-1', expect.any(Function));
    expect(openTelegramLink).not.toHaveBeenCalled();
    // The re-warm is fire-and-forget: it lands after the sheet opened, for the next tap.
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    expect(postBodies()[1]).toEqual(preparedShareBody);
  });

  it('opens the t.me share sheet on the same click when the prefetch answered 503', async () => {
    const { shareMessage, openTelegramLink } = installMiniApp();
    postMock.mockResolvedValue({
      data: undefined,
      error: { code: 'share_unavailable' },
      response: new Response(null, { status: 503 }),
    } as never);

    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));

    const share = screen.getByTestId('product-share-link');
    fireEvent.click(share);

    // Called inside the click handler — no `await` sits between gesture and bridge.
    expect(openTelegramLink).toHaveBeenCalledTimes(1);
    expect(shareMessage).not.toHaveBeenCalled();

    const url = String(openTelegramLink.mock.calls[0]?.[0]);
    expect(url.startsWith('https://t.me/share/url?')).toBe(true);
    expect(decodeURIComponent(url)).toContain(
      buildProductMiniAppLink('demo-shop', product.shortId),
    );
    // PDP text is the resolved product title, and the URL is builder-owned.
    expect(shareProductSpy).toHaveBeenCalledWith(
      buildProductMiniAppLink('demo-shop', product.shortId),
      'قهوه اسپرسو',
    );
    // The failed prefetch is retried in the background for the next tap.
    await waitFor(() => expect(postMock.mock.calls.length).toBe(2));

    // No error surface, and the control keeps its idle label.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('در حال آماده‌سازی…')).toBeNull();
    expect(within(share).getByText('اشتراک‌گذاری')).toBeInTheDocument();
  });

  it('does not wait for an in-flight prefetch: fallback fires before it resolves', async () => {
    const { shareMessage, openTelegramLink } = installMiniApp();
    // Never resolves: any `await` in front of the bridge call would hang forever.
    postMock.mockReturnValue(new Promise(() => undefined) as never);

    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));

    const share = screen.getByTestId('product-share-link');
    fireEvent.click(share);

    expect(openTelegramLink).toHaveBeenCalledTimes(1);
    expect(shareMessage).not.toHaveBeenCalled();
    expect(decodeURIComponent(String(openTelegramLink.mock.calls[0]?.[0]))).toContain(
      buildProductMiniAppLink('demo-shop', product.shortId),
    );
    // Re-warm de-duplicates against the pending request instead of stacking calls.
    expect(postMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('falls back on the same tap when the bridge refuses the prepared id', async () => {
    const { openTelegramLink } = installMiniApp();
    postMock.mockResolvedValue({
      data: { preparedMessageId: 'pm-throws' },
      response: new Response(),
    } as never);

    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));

    // A bridge that throws must not leave the tap dead: the legacy sheet opens in the same tick.
    window.Telegram!.WebApp!.shareMessage = () => {
      throw new Error('bridge refused');
    };

    fireEvent.click(screen.getByTestId('product-share-link'));

    expect(openTelegramLink).toHaveBeenCalledTimes(1);
    expect(decodeURIComponent(String(openTelegramLink.mock.calls[0]?.[0]))).toContain(
      buildProductMiniAppLink('demo-shop', product.shortId),
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('consumes the id: a second tap while the re-warm is pending falls back', async () => {
    const { shareMessage, openTelegramLink } = installMiniApp();
    postMock.mockResolvedValueOnce({
      data: { preparedMessageId: 'pm-once' },
      response: new Response(),
    } as never);
    // The post-share re-warm hangs, so the cache cannot be refilled in between.
    postMock.mockReturnValue(new Promise(() => undefined) as never);

    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));

    const share = screen.getByTestId('product-share-link');
    fireEvent.click(share);
    expect(shareMessage).toHaveBeenCalledTimes(1);

    // The prepared message is single-use — never hand the same id to the sheet twice.
    fireEvent.click(share);
    expect(shareMessage).toHaveBeenCalledTimes(1);
    expect(openTelegramLink).toHaveBeenCalledTimes(1);
  });

  it('treats an entry older than 60 s as stale, falls back on the tap and re-warms', async () => {
    const { shareMessage, openTelegramLink } = installMiniApp();
    const nowSpy = vi.spyOn(Date, 'now');
    const base = Date.now();
    nowSpy.mockReturnValue(base);

    postMock
      .mockResolvedValueOnce({
        data: { preparedMessageId: 'pm-fresh' },
        response: new Response(),
      } as never)
      .mockResolvedValue({
        data: { preparedMessageId: 'pm-refreshed' },
        response: new Response(),
      } as never);

    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));

    // 61 s later the id may have been consumed/expired server-side.
    nowSpy.mockReturnValue(base + 61_000);

    const share = screen.getByTestId('product-share-link');
    fireEvent.click(share);

    expect(openTelegramLink).toHaveBeenCalledTimes(1);
    expect(shareMessage).not.toHaveBeenCalled();

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    expect(postBodies()[1]).toEqual(preparedShareBody);

    // The re-warm resolves on microtasks (the POST mock is already resolved).
    for (let tick = 0; tick < 5; tick += 1) {
      await Promise.resolve();
    }

    // The re-warm makes the next tap work again.
    fireEvent.click(share);
    expect(shareMessage).toHaveBeenCalledWith('pm-refreshed', expect.any(Function));

    nowSpy.mockRestore();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
