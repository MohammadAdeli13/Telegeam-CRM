import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontCatalogPage } from '@/features/storefront/StorefrontCatalogPage';
import { StorefrontProductDetailPage } from '@/features/storefront/StorefrontProductDetailPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { storefrontShopFixture } from './helpers/storefront-fixtures';

/**
 * v0.6.0 F1b — the wishlist heart, end to end through the real pages.
 *
 * Two rules are pinned here, and both are about *requests*, not markup:
 *  1. in Telegram every heart is optimistic and rolls back on a failed write,
 *     with the live region saying so (contract §1.1);
 *  2. in public web (no `initData`, `allowPublicWebCatalog`) there is no
 *     authenticated `/favorites` or `/back-in-stock` traffic at all — the heart
 *     opens the boundary sheet with the deep link the shell already resolved.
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

const summaryProduct = {
  id: 'p-1',
  categoryId: 'cat-1',
  name: 'قهوه ترک',
  nameEn: 'Turkish coffee',
  price: 125000,
  compareAtPrice: null,
  stock: 5,
  primaryImageUrl: null,
  shortId: 'short-1',
};

const detailProduct = {
  id: 'p-1',
  categoryId: 'cat-1',
  name: 'قهوه ترک',
  nameEn: 'Turkish coffee',
  description: 'قهوه آسیاب‌شده برای دم‌آوری سنتی.',
  price: 125000,
  compareAtPrice: null,
  stock: 0,
  images: [],
  shortId: 'short-1',
  miniAppProductUrl: null,
  categoryPath: [],
  specifications: [],
};

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const deleteMock = vi.mocked(apiClient.DELETE);

const ok = (data: unknown) => ({ data, response: new Response() }) as never;

/** One router-shaped mock for every storefront read the two pages issue. */
function serveStorefront() {
  getMock.mockImplementation((async (path: string) => {
    if (path.includes('/favorites/products')) {
      return ok({ items: [], total: 0, page: 1, pageSize: 50, productIds: [] });
    }
    if (path.includes('/back-in-stock')) {
      return ok({ subscribed: false });
    }
    if (path.includes('/categories')) {
      return ok([]);
    }
    if (path.includes('/products')) {
      // The PDP asks for one product; the catalogue asks for a page.
      if (/\/products\/[^/]+$/.test(path)) return ok(detailProduct);
      return ok({ items: [summaryProduct], total: 1, page: 1, pageSize: 24, hasMore: false });
    }
    return ok({});
  }) as never);
}

function shopContext({ wishlistEnabled, webMode }: { wishlistEnabled: boolean; webMode: boolean }) {
  return {
    ...storefrontShopFixture({ slug: 'demo-shop' }),
    webMode,
    orderInTelegramHref: 'https://t.me/example_bot/shop?startapp=shop_demo-shop',
    wishlistEnabled,
  };
}

function renderCatalog(context: ReturnType<typeof shopContext>) {
  function Layout() {
    return <Outlet context={context} />;
  }
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/s/demo-shop']}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<Layout />}>
              <Route index element={<StorefrontCatalogPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

function renderDetail(context: ReturnType<typeof shopContext>) {
  function Layout() {
    return <Outlet context={context} />;
  }
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[`/s/demo-shop/products/${detailProduct.id}`]}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<Layout />}>
              <Route path="products/:productId" element={<StorefrontProductDetailPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

const ADD_CARD = 'افزودن به علاقه‌مندی‌ها قهوه ترک';
const REMOVE_CARD = 'حذف از علاقه‌مندی‌ها قهوه ترک';
const FAILED = 'ذخیره نشد؛ دوباره تلاش کنید.';

describe('wishlist heart (v0.6.0 F1b)', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    getMock.mockReset();
    postMock.mockReset();
    deleteMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('paints the optimistic heart on a catalogue card, then rolls it back on a 500', async () => {
    const user = userEvent.setup();
    serveStorefront();

    let fail: (value: unknown) => void = () => {};
    postMock.mockReturnValue(
      new Promise((resolve) => {
        fail = resolve;
      }) as never,
    );

    renderCatalog(shopContext({ wishlistEnabled: true, webMode: false }));

    const heart = await screen.findByRole('button', { name: ADD_CARD });
    expect(heart).toHaveAttribute('aria-pressed', 'false');

    await user.click(heart);

    // One POST to the shop-scoped write route, and the heart is already pressed.
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/storefront/demo-shop/favorites/products/p-1');
    });
    const optimistic = await screen.findByRole('button', { name: REMOVE_CARD });
    expect(optimistic).toHaveAttribute('aria-pressed', 'true');

    fail({ error: { status: 500 }, data: undefined, response: new Response(null, { status: 500 }) });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: ADD_CARD })).toHaveAttribute('aria-pressed', 'false');
    });
    expect(await screen.findByText(FAILED)).toBeInTheDocument();
  });

  it('keeps a successful PDP add pressed and cancels it with DELETE', async () => {
    const user = userEvent.setup();
    serveStorefront();
    postMock.mockResolvedValue(ok({ isFavorite: true }));
    deleteMock.mockResolvedValue(ok(null));

    renderDetail(shopContext({ wishlistEnabled: true, webMode: false }));

    const remove = await screen.findByRole('button', { name: ADD_CARD });
    expect(remove).toHaveAttribute('aria-pressed', 'false');

    await user.click(remove);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: REMOVE_CARD })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });
    expect(screen.queryByText(FAILED)).toBeNull();

    await user.click(screen.getByRole('button', { name: REMOVE_CARD }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: ADD_CARD })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    });
    expect(deleteMock).toHaveBeenCalledWith(
      '/api/v1/storefront/demo-shop/favorites/products/p-1',
    );
  });

  it('subscribes and cancels the restock bell from a sold-out PDP', async () => {
    const user = userEvent.setup();
    serveStorefront();
    postMock.mockResolvedValue(ok({ subscribed: true }));
    deleteMock.mockResolvedValue(ok(null));

    renderDetail(shopContext({ wishlistEnabled: true, webMode: false }));

    const subscribe = await screen.findByRole('button', { name: 'خبرم کن موجود شد قهوه ترک' });
    await user.click(subscribe);

    const cancel = await screen.findByRole('button', { name: 'لغو اطلاع‌رسانی موجودی قهوه ترک' });
    // Same control, flipped: the visible label is the queue state, the accessible
    // name is the cancel action (what a screen reader hears before tapping).
    expect(cancel).toHaveAttribute('aria-pressed', 'true');
    expect(cancel).toHaveTextContent('در صف اطلاع‌رسانی');
    expect(postMock).toHaveBeenCalledWith(
      '/api/v1/storefront/demo-shop/products/p-1/back-in-stock',
    );

    await user.click(cancel);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'خبرم کن موجود شد قهوه ترک' })).toBeInTheDocument();
    });
    expect(deleteMock).toHaveBeenCalledWith(
      '/api/v1/storefront/demo-shop/products/p-1/back-in-stock',
    );
  });

  it('issues zero authenticated wishlist requests in public web and opens the sheet', async () => {
    const user = userEvent.setup();
    serveStorefront();

    renderDetail(shopContext({ wishlistEnabled: false, webMode: true }));

    const heart = await screen.findByRole('button', { name: ADD_CARD });
    await user.click(heart);

    const sheet = await screen.findByRole('dialog', { name: 'علاقه‌مندی‌ها در تلگرام' });
    const cta = screen.getByRole('link', { name: 'باز کردن فروشگاه در تلگرام' });
    expect(cta).toHaveAttribute(
      'href',
      'https://t.me/example_bot/shop?startapp=shop_demo-shop',
    );
    expect(sheet).toBeInTheDocument();

    // The sold-out PDP hides the restock bell entirely outside Telegram.
    expect(screen.queryByRole('button', { name: /خبرم کن موجود شد/ })).toBeNull();

    const requested = getMock.mock.calls.map((call) => String(call[0]));
    expect(requested.some((path) => path.includes('/favorites'))).toBe(false);
    expect(requested.some((path) => path.includes('/back-in-stock'))).toBe(false);
    expect(postMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
  });
});
