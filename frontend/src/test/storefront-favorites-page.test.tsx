import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontFavoritesPage } from '@/features/storefront/StorefrontFavoritesPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { setAppLanguage } from '@/shared/lib/i18n';
import { storefrontShopFixture } from './helpers/storefront-fixtures';

/**
 * v0.6.0 F1b — the `/s/:shopSlug/favorites` page (contract §8.1 route 3).
 *
 * The session is mocked at the module boundary because this page is only ever
 * reachable behind an authenticated in-Telegram session; the shell hands it
 * `wishlistEnabled` on the outlet context, exactly like the catalogue.
 */
const auth = vi.hoisted(() => ({
  current: { status: 'authenticated', session: { tenants: [] } } as unknown as {
    status: string;
    session: unknown;
  },
}));

vi.mock('@/features/auth/auth-context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/auth/auth-context')>();
  // Keep the real context object (AuthProvider renders it) and stub only the
  // reader the page uses, so the shell still boots.
  return { ...actual, useAuth: () => auth.current };
});

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
  };
});

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const favourite = {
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

const getMock = vi.mocked(apiClient.GET);
const deleteMock = vi.mocked(apiClient.DELETE);

const ok = (data: unknown) => ({ data, response: new Response() }) as never;

function serveFavorites({ items = [favourite] as typeof favourite[] } = {}) {
  getMock.mockImplementation((async (path: string) => {
    if (path.includes('/favorites/products')) {
      return ok({
        items,
        total: items.length,
        page: 1,
        pageSize: 50,
        productIds: items.map((item) => item.id),
      });
    }
    if (path.includes('/favorites/shops')) return ok({ items: [], total: 0 });
    if (path.includes('/back-in-stock')) return ok({ subscribed: false });
    return ok({});
  }) as never);
}

function renderFavorites() {
  const context = {
    ...storefrontShopFixture({ slug: 'demo-shop' }),
    webMode: false,
    orderInTelegramHref: null,
    wishlistEnabled: true,
  };
  function Layout() {
    return <Outlet context={context} />;
  }
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/s/demo-shop/favorites']}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<Layout />}>
              <Route path="favorites" element={<StorefrontFavoritesPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

describe('favourites page (v0.6.0 F1b)', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    getMock.mockReset();
    deleteMock.mockReset();
  });

  it('offers both segments and switches the panel to the saved shops', async () => {
    const user = userEvent.setup();
    serveFavorites({ items: [] });
    renderFavorites();

    const group = await screen.findByRole('radiogroup', { name: 'بخش‌های علاقه‌مندی' });
    const products = screen.getByRole('radio', { name: 'محصولات این فروشگاه' });
    const shops = screen.getByRole('radio', { name: 'فروشگاه‌های محبوب من' });
    expect(group).toContainElement(products);
    expect(products).toHaveAttribute('aria-checked', 'true');

    expect(await screen.findByText('هنوز محصولی نشان نکرده‌اید')).toBeInTheDocument();

    await user.click(shops);

    expect(shops).toHaveAttribute('aria-checked', 'true');
    expect(products).toHaveAttribute('aria-checked', 'false');
    expect(await screen.findByText('هنوز فروشگاهی ذخیره نشده')).toBeInTheDocument();
  });

  it('removes a favourite card with a single DELETE and no reload', async () => {
    const user = userEvent.setup();
    serveFavorites();
    deleteMock.mockResolvedValue(ok(null));
    renderFavorites();

    const card = await screen.findByRole('link', { name: /قهوه ترک/ });
    expect(card).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'حذف از علاقه‌مندی‌ها قهوه ترک' }));

    await waitFor(() => {
      expect(screen.queryByRole('link', { name: /قهوه ترک/ })).toBeNull();
    });
    expect(deleteMock).toHaveBeenCalledTimes(1);
    expect(deleteMock).toHaveBeenCalledWith(
      '/api/v1/storefront/demo-shop/favorites/products/p-1',
    );
  });
});
