import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontLayout } from '@/features/storefront/StorefrontLayout';
import { apiClient } from '@/shared/api/client';
import { setAppLanguage } from '@/shared/lib/i18n';
import { storefrontShopFixture } from './helpers/storefront-fixtures';

/**
 * v0.6.0 F1b — the storefront chrome: §11.4's four-tab bar and §1.4's
 * "save this shop" row in the menu.
 *
 * The session is stubbed at the module boundary (the shell is only ever mounted
 * inside an authenticated in-Telegram session); everything else is the real
 * layout, the real router and the real copy bundles.
 */
const auth = vi.hoisted(() => ({
  current: { status: 'authenticated', session: { tenants: [] } } as unknown as {
    status: string;
    session: unknown;
  },
}));

vi.mock('@/features/auth/auth-context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/auth/auth-context')>();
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

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const deleteMock = vi.mocked(apiClient.DELETE);

const ok = (data: unknown) => ({ data, response: new Response() }) as never;

function serveShell({ isFavoriteShop = true, count = 3 } = {}) {
  getMock.mockImplementation((async (path: string) => {
    if (path.includes('/favorites/summary')) {
      return ok({ isFavoriteShop, favoriteProductCount: count });
    }
    if (path.includes('/favorites/')) return ok({ items: [], total: 0, productIds: [] });
    if (path.includes('/back-in-stock')) return ok({ subscribed: false });
    return ok({ ...storefrontShopFixture({ slug: 'demo-shop' }), allowPublicWebCatalog: false });
  }) as never);
}

function renderShell(entry = '/s/demo-shop') {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/s/:shopSlug" element={<StorefrontLayout />}>
            <Route index element={<p>catalog-stub</p>} />
            <Route path="favorites" element={<p>favorites-stub</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AppProviders>,
  );
}

/** The bottom bar is the only `ul` laid out as four equal columns. */
function tabBar() {
  const list = document.querySelector('ul.grid-cols-4');
  if (!list) throw new Error('four-column tab bar not found');
  return list;
}

describe('storefront tab bar + shop save (v0.6.0 F1b)', () => {
  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
    deleteMock.mockReset();
    serveShell();
  });

  it('renders the four Persian tabs with one active link and equal no-clip cells', async () => {
    setAppLanguage('fa', { explicit: false });
    renderShell();

    await screen.findByText('catalog-stub');
    const list = tabBar();

    const labels = Array.from(list.querySelectorAll('a > span:last-child')).map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(['فروشگاه', 'علاقه‌مندی', 'سبد خرید', 'سفارش‌ها']);

    // Equal columns at 360 px: 4 × 25 % = 90 px each, every cell shrinkable and
    // every cell the same 56 px tall, so no label can push the bar out of shape.
    const cells = Array.from(list.children);
    expect(cells).toHaveLength(4);
    for (const cell of cells) {
      expect(cell.className).toContain('min-w-0');
      const link = cell.querySelector('a');
      expect(link?.className).toContain('min-h-14');
      expect(link?.lastElementChild?.className).toContain('min-w-0');
    }

    const active = list.querySelectorAll('a[aria-current="page"]');
    expect(active).toHaveLength(1);
    expect(active[0]).toHaveTextContent('فروشگاه');

    await userEvent.setup().click(screen.getByRole('link', { name: 'علاقه‌مندی' }));

    await screen.findByText('favorites-stub');
    const nowActive = tabBar().querySelectorAll('a[aria-current="page"]');
    expect(nowActive).toHaveLength(1);
    expect(nowActive[0]).toHaveTextContent('علاقه‌مندی');
  });

  it('renders the four English tabs', async () => {
    setAppLanguage('en', { explicit: true });
    renderShell();

    await screen.findByText('catalog-stub');
    const labels = Array.from(tabBar().querySelectorAll('a > span:last-child')).map(
      (node) => node.textContent,
    );
    expect(labels).toEqual(['Shop', 'Saved', 'Cart', 'Orders']);
  });

  it('shows the saved state on mount and toggles it with POST then DELETE', async () => {
    setAppLanguage('fa', { explicit: false });
    postMock.mockResolvedValue(ok({ isFavorite: true }));
    deleteMock.mockResolvedValue(ok(null));
    const user = userEvent.setup();
    renderShell();

    const openMenu = await screen.findByRole('button', { name: 'باز کردن منو' });
    await user.click(openMenu);

    const unsave = await screen.findByRole('button', { name: 'حذف از فروشگاه‌های محبوب' });
    expect(unsave).toHaveAttribute('aria-pressed', 'true');

    await user.click(unsave);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'ذخیره این فروشگاه' })).toHaveAttribute(
        'aria-pressed',
        'false',
      );
    });
    expect(deleteMock).toHaveBeenCalledWith('/api/v1/storefront/demo-shop/favorite');

    await user.click(screen.getByRole('button', { name: 'ذخیره این فروشگاه' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'حذف از فروشگاه‌های محبوب' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });
    expect(postMock).toHaveBeenCalledWith('/api/v1/storefront/demo-shop/favorite');
  });
});
