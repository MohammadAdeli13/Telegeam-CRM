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
      // ADR-0020 §2 — the icon box is `size-6` (24 px) and the badge hangs off the
      // inline-end corner with 4 px of vertical room, so it cannot clip.
      expect(iconWrapper).toHaveClass('size-6');
      expect(badge).toHaveClass('top-0');
      expect(badge).toHaveClass('min-h-4');
      expect(badge?.className).not.toMatch(/-top-/);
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

    // The two ~44 px controls sit in the bar itself, not behind the menu.
    const languageToggle = within(header).getByRole('button', { name: 'تغییر زبان' });
    const themeToggle = within(header).getByRole('button', { name: 'تغییر پوسته روشن/تیره' });
    expect(languageToggle.textContent).toBe('EN');
    // v0.4.1 §B.1 — a toggle, not a disclosure: no trigger hook, no aria-expanded.
    expect(themeToggle).toHaveAttribute('data-theme-toggle');
    expect(themeToggle).not.toHaveAttribute('aria-expanded');
    expect(themeToggle).toHaveAttribute('aria-pressed', 'true');

    await user.click(languageToggle);
    expect(document.documentElement.dir).toBe('ltr');
    expect(within(header).getByRole('button', { name: 'Switch language' }).textContent).toBe('فا');

    // One click is the whole interaction now: the mode flips, the `.dark`
    // projection follows it, and nothing opens.
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    await user.click(themeToggle);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(themeToggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(themeToggle).toHaveFocus();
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

  it('ADR-0020 §2 — the menu sheet no longer carries a palette switch', async () => {
    const user = userEvent.setup();
    renderLayout();
    await screen.findByText('catalog-stub');

    await user.click(screen.getByRole('button', { name: 'باز کردن منو' }));
    const menu = await screen.findByRole('dialog', { name: 'منو' });

    // v0.6.0 put a boolean "colorblind-safe palette" switch in this sheet. ADR-0020
    // moved the palette out of the sheet; v0.4.1 §B retired it altogether, so the
    // sheet is purely a navigation list again: no switch, no extra control rows.
    const linkCount = within(menu).getAllByRole('link').length;
    expect(within(menu).queryByRole('switch')).toBeNull();
    expect(menu.textContent).not.toContain('تم مناسب کوررنگی');
    expect(menu.textContent).not.toContain('رنگ‌های پرکنتراست');
    expect(within(menu).getAllByRole('link')).toHaveLength(linkCount);
  });

  it('v0.4.1 §B.1 — the header toggle flips light ⇄ dark and persists the pick', async () => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    document.documentElement.classList.remove('dark');
    const user = userEvent.setup();
    renderLayout();
    await screen.findByText('catalog-stub');

    const header = screen.getByRole('banner');
    const toggle = within(header).getByRole('button', { name: 'تغییر پوسته روشن/تیره' });

    // Exactly two states, expressed on the button itself: no disclosure, no panel,
    // no third option. `aria-pressed` reports "dark is in force".
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).not.toHaveAttribute('aria-expanded');
    expect(header.querySelector('[data-theme-picker-trigger]')).toBeNull();
    expect(document.documentElement.dataset.theme).toBe('dark');

    await user.click(toggle);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(window.localStorage.getItem('theme_mode')).toBe('light');

    await user.click(toggle);
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem('theme_mode')).toBe('dark');

    // Nothing in the page can reach a third mode any more.
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('radio', { name: 'کنتراست بالا' })).toBeNull();
    expect(screen.queryByText('کنتراست بالا')).toBeNull();
    // The tab bar is untouched: no new destination appears anywhere.
    expect(screen.getAllByRole('link', { name: 'سبد خرید' }).length).toBeGreaterThanOrEqual(2);
  });

  it('v0.4.1 §B.3 — a persisted contrast value boots as dark, never as contrast', async () => {
    window.localStorage.clear();
    window.localStorage.setItem('theme_mode', 'contrast');
    delete document.documentElement.dataset.theme;
    document.documentElement.classList.remove('dark');
    renderLayout();
    await screen.findByText('catalog-stub');

    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.theme).not.toBe('contrast');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    // The migration is written back, so the retired value cannot come back.
    expect(window.localStorage.getItem('theme_mode')).toBe('dark');
    expect(
      within(screen.getByRole('banner')).getByRole('button', { name: 'تغییر پوسته روشن/تیره' }),
    ).toHaveAttribute('aria-pressed', 'true');
  });
});
