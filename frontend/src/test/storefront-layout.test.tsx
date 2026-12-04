import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontLayout } from '@/features/storefront/StorefrontLayout';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Storefront chrome (Chunk 2, `templates/storefront-header.ref.tsx`).
 *
 * The chrome carries the shop name (and nothing else about the shop): no `/s/`
 * path and no shop address in the rendered text. The cart entry point, the
 * theme/language controls (inside the menu overlay) and the search → `?q=`
 * wiring stay in place.
 *
 * Two assertions changed with the Chunk 2 rebuild, both documented in the PR:
 *  1. the brand name uses the DESIGN_SPEC §3 role `text-card-title` instead of the
 *     retired v0.2.5 display class (`header.className` still carries `safe-top`
 *     and `sticky`);
 *  2. the theme/language controls moved into the menu overlay (one row, never a
 *     second toolbar), so the test opens the menu first.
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
  paymentExpiryMinutes: 60,
  miniAppUrl: null,
};

const getMock = vi.mocked(apiClient.GET);

/** Catalog stand-in that exposes the URL the layout navigated to. */
function CatalogStub() {
  const location = useLocation();
  return (
    <p>
      catalog-stub
      <span data-testid="catalog-search">{location.search}</span>
    </p>
  );
}

function renderLayout() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/s/noor-gallery']}>
        <Routes>
          <Route path="/s/:shopSlug" element={<StorefrontLayout />}>
            <Route index element={<CatalogStub />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AppProviders>,
  );
}

describe('StorefrontLayout brand header (Chunk 2)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    getMock.mockReset();
    getMock.mockImplementation(
      async () => ({ data: shop, response: new Response() }) as never,
    );
  });

  it('shows the shop name in the §3 card-title role and never the shop address', async () => {
    renderLayout();

    expect(await screen.findByText('catalog-stub')).toBeInTheDocument();

    const brand = screen.getByRole('link', { name: 'نور گالری' });
    expect(brand).toHaveAttribute('href', '/s/noor-gallery');
    expect(brand.querySelector('.text-card-title')).not.toBeNull();

    const header = screen.getByRole('banner');
    expect(header.className).toContain('safe-top');
    expect(header.className).toContain('sticky');
    expect(header.className).toContain('z-30');

    const chromeText = header.textContent ?? '';
    expect(chromeText).not.toContain('/s/');
    expect(chromeText).not.toContain('noor-gallery');
  });

  it('keeps the cart entry point and holds the theme/language controls in the menu overlay', async () => {
    const user = userEvent.setup();
    renderLayout();
    await screen.findByText('catalog-stub');

    const nav = screen.getAllByRole('navigation', { name: 'منوی فروشگاه' });
    expect(nav.length).toBeGreaterThanOrEqual(1);
    const cartLinks = screen.getAllByRole('link', { name: 'سبد خرید' });
    expect(cartLinks.length).toBeGreaterThanOrEqual(1);
    for (const cartLink of cartLinks) {
      expect(cartLink).toHaveAttribute('href', '/s/noor-gallery/cart');
    }

    // One row: the toolbar controls live behind the menu trigger.
    expect(screen.queryByRole('button', { name: 'تغییر زبان' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'باز کردن منو' }));

    const menu = await screen.findByRole('dialog', { name: 'منو' });
    expect(within(menu).getByRole('button', { name: 'تغییر زبان' })).toBeInTheDocument();
    expect(
      within(menu).getByRole('button', { name: 'تغییر پوسته روشن/تیره' }),
    ).toBeInTheDocument();
    for (const entry of ['فروشگاه', 'سبد خرید', 'سفارش‌های من']) {
      expect(within(menu).getAllByRole('link', { name: entry }).length).toBeGreaterThanOrEqual(1);
    }

    // W3-5 — the About & Support page is reachable from the menu overlay only;
    // the bottom tab bar keeps its three shopping destinations, so the entry
    // exists exactly once in the chrome.
    const about = within(menu).getByRole('link', { name: 'معرفی و ارتباط' });
    expect(about).toHaveAttribute('href', '/s/noor-gallery/about');
    expect(screen.getAllByRole('link', { name: 'معرفی و ارتباط' })).toHaveLength(1);
  });

  it('navigates to ?q= on search submit instead of filtering in the layout', async () => {
    const user = userEvent.setup();
    renderLayout();
    await screen.findByText('catalog-stub');

    const search = screen.getByRole('searchbox', { name: 'جست‌وجوی محصول' });
    await user.type(search, 'coffee{Enter}');

    await waitFor(() => {
      expect(screen.getByTestId('catalog-search')).toHaveTextContent('?q=coffee');
    });
    // The layout itself renders no filtered result set.
    expect(screen.getAllByText('catalog-stub')).toHaveLength(1);
  });
});
