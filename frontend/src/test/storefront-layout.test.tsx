import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontLayout } from '@/features/storefront/StorefrontLayout';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Storefront chrome (Chunk 2 + Wave 8 item 2/4).
 *
 * The chrome carries the shop name, the language and theme controls and the menu
 * trigger. Wave 8 removed the header search (the catalogue owns its own field)
 * and the phone's cart icon (the bottom tab bar owns that destination); desktop
 * keeps a cart entry because the tab bar is phone-only, and the menu sheet keeps
 * everything reachable on 360–375 px.
 *
 * Assertions stay on roles and accessible names, never on component internals.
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
    setAppLanguage('fa', { explicit: false });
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
    expect(header.className).toContain('pt-[var(--app-safe-top)]');
    expect(header.className).toContain('sticky');
    expect(header.className).toContain('z-30');

    const chromeText = header.textContent ?? '';
    expect(chromeText).not.toContain('/s/');
    expect(chromeText).not.toContain('noor-gallery');
  });

  // The seeded-cart badge case. The storage key is the slug's `cartStorageKey`.
  function seedBadgeCart(quantity: number) {
    window.sessionStorage.setItem(
      'telegram-crm:cart:noor-gallery',
      JSON.stringify({
        items: [{ productId: 'p1', name: 'Product', unitPrice: 10, stock: 1000, quantity }],
        idempotencyKey: 'test',
      }),
    );
  }

  it.each([1, 99, 100])(
    'keeps the cart badge %i inside an unclipped icon wrapper',
    async (quantity) => {
      seedBadgeCart(quantity);
      renderLayout();
      await screen.findByText('catalog-stub');
      const bottomNav = screen.getByRole('navigation', { name: 'منوی فروشگاه' });
      const badge = bottomNav.querySelector('span[aria-hidden="true"].absolute');
      expect(badge).not.toBeNull();
      const iconWrapper = badge?.parentElement as HTMLElement;
      expect(iconWrapper).toHaveClass('h-6');
      let ancestor: HTMLElement | null = iconWrapper;
      while (ancestor && ancestor !== bottomNav) {
        expect(ancestor.className).not.toMatch(/(?:^|\s)overflow-hidden(?:\s|$)/);
        ancestor = ancestor.parentElement;
      }
    },
  );

  it('replaces the search and cart icons with the language and theme controls', async () => {
    const user = userEvent.setup();
    renderLayout();
    await screen.findByText('catalog-stub');

    const header = screen.getByRole('banner');

    // Wave 8 item 2 — the header search (open state, icon trigger and inline
    // desktop form) is gone: the catalogue owns the only search field.
    expect(within(header).queryByRole('searchbox')).toBeNull();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(within(header).queryByRole('button', { name: 'جست‌وجو' })).toBeNull();

    // ...and so is the phone's cart icon button. The surviving cart entry is
    // desktop-only (`hidden` + `lg:flex`), because the tab bar covers the phone.
    const headerCart = within(header).getByRole('link', { name: 'سبد خرید' });
    expect(headerCart).toHaveClass('hidden');
    expect(headerCart).toHaveClass('lg:flex');
    expect(headerCart).toHaveAttribute('href', '/s/noor-gallery/cart');

    // The two 44 px controls sit in the bar itself, not behind the menu.
    const languageToggle = within(header).getByRole('button', { name: 'تغییر زبان' });
    const themeToggle = within(header).getByRole('button', { name: 'تغییر پوسته روشن/تیره' });
    expect(languageToggle.textContent).toBe('EN');

    await user.click(languageToggle);
    expect(document.documentElement.dir).toBe('ltr');
    expect(within(header).getByRole('button', { name: 'Switch language' }).textContent).toBe('فا');

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    await user.click(themeToggle);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('keeps the cart reachable from the desktop row and from the menu sheet', async () => {
    const user = userEvent.setup();
    renderLayout();
    await screen.findByText('catalog-stub');

    const cartLinks = screen.getAllByRole('link', { name: 'سبد خرید' });
    expect(cartLinks.length).toBeGreaterThanOrEqual(2);
    for (const cartLink of cartLinks) {
      expect(cartLink).toHaveAttribute('href', '/s/noor-gallery/cart');
    }

    await user.click(screen.getByRole('button', { name: 'باز کردن منو' }));
    const menu = await screen.findByRole('dialog', { name: 'منو' });
    expect(within(menu).getByRole('link', { name: 'سبد خرید' })).toHaveAttribute(
      'href',
      '/s/noor-gallery/cart',
    );
  });

  it('menu sheet drops the shop name and the theme/language block (Wave 8 item 4)', async () => {
    const user = userEvent.setup();
    renderLayout();
    await screen.findByText('catalog-stub');

    await user.click(screen.getByRole('button', { name: 'باز کردن منو' }));
    const menu = await screen.findByRole('dialog', { name: 'منو' });

    // The sheet is the navigation list: title, then one row per destination.
    expect(menu.textContent).not.toContain('نور گالری');
    expect(within(menu).queryByRole('button', { name: 'تغییر زبان' })).toBeNull();
    expect(within(menu).queryByRole('button', { name: 'تغییر پوسته روشن/تیره' })).toBeNull();
    expect(menu.textContent).not.toContain('تغییر پوسته روشن/تیره');

    for (const entry of ['فروشگاه', 'سبد خرید', 'سفارش‌های من']) {
      expect(within(menu).getAllByRole('link', { name: entry }).length).toBeGreaterThanOrEqual(1);
    }

    // W3-5 — the About & Support page stays reachable from the sheet, exactly once.
    const about = within(menu).getByRole('link', { name: 'معرفی و ارتباط' });
    expect(about).toHaveAttribute('href', '/s/noor-gallery/about');
    expect(screen.getAllByRole('link', { name: 'معرفی و ارتباط' })).toHaveLength(1);
  });

  it('v0.6.0 — the menu carries the colorblind-safe palette switch', async () => {
    const user = userEvent.setup();
    renderLayout();
    await screen.findByText('catalog-stub');

    await user.click(screen.getByRole('button', { name: 'باز کردن منو' }));
    const menu = await screen.findByRole('dialog', { name: 'منو' });

    const toggle = within(menu).getByRole('switch', { name: 'تم مناسب کوررنگی' });
    // The switch adds no destination to the sheet or the tab bar.
    const linkCount = within(menu).getAllByRole('link').length;
    // Off by default: the default palette is the only one that ships pre-paint.
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).not.toHaveAttribute('aria-disabled');
    expect(toggle).toHaveClass('min-h-11');
    // The row is a control, not a destination — it must not be a link.
    expect(within(menu).queryByRole('link', { name: 'تم مناسب کوررنگی' })).toBeNull();
    expect(menu.textContent).toContain('تم مناسب کوررنگی');
    expect(menu.textContent).toContain('رنگ‌های پرکنتراست');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(document.documentElement.dataset.a11yPalette).toBe('colorblind');
    expect(window.localStorage.getItem('a11y_palette')).toBe('colorblind');
    // The sheet stays open so the shopper can see the palette change.
    expect(screen.getByRole('dialog', { name: 'منو' })).toBe(menu);

    await user.click(within(menu).getByRole('switch', { name: 'تم مناسب کوررنگی' }));
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(document.documentElement.hasAttribute('data-a11y-palette')).toBe(false);
    expect(window.localStorage.getItem('a11y_palette')).toBeNull();
    // The tab bar is untouched: no new destination appears anywhere.
    expect(within(menu).getAllByRole('link')).toHaveLength(linkCount);
  });
});
