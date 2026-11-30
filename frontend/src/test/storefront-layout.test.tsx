import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontLayout } from '@/features/storefront/StorefrontLayout';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Wave 2A — minimal storefront brand header (`TASKS.md` row 2.1).
 *
 * The chrome carries the shop name (and nothing else about the shop): no `/s/` path
 * and no shop address in the rendered text, while the cart entry point and the
 * Telegram theme / safe-area handling stay in place.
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

describe('StorefrontLayout brand header (v0.2.5 Wave 2A)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    getMock.mockReset();
    getMock.mockImplementation(
      async () => ({ data: shop, response: new Response() }) as never,
    );
  });

  it('shows the shop name in the display style and never the shop address', async () => {
    renderLayout();

    expect(await screen.findByText('catalog-stub')).toBeInTheDocument();

    const brand = screen.getByRole('link', { name: 'نور گالری' });
    expect(brand).toHaveAttribute('href', '/s/noor-gallery');
    expect(brand.querySelector('.type-display')).not.toBeNull();

    const header = screen.getByRole('banner');
    expect(header.className).toContain('safe-top');
    expect(header.className).toContain('sticky');

    const chromeText = header.textContent ?? '';
    expect(chromeText).not.toContain('/s/');
    expect(chromeText).not.toContain('noor-gallery');
  });

  it('keeps the cart entry point and the theme/language controls', async () => {
    renderLayout();
    await screen.findByText('catalog-stub');

    const nav = screen.getAllByRole('navigation', { name: 'منوی فروشگاه' });
    expect(nav.length).toBeGreaterThanOrEqual(1);
    const cartLinks = screen.getAllByRole('link', { name: 'سبد خرید' });
    expect(cartLinks.length).toBeGreaterThanOrEqual(1);
    for (const cartLink of cartLinks) {
      expect(cartLink).toHaveAttribute('href', '/s/noor-gallery/cart');
    }
    expect(screen.getByRole('button', { name: 'تغییر زبان' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'تغییر پوسته روشن/تیره' })).toBeInTheDocument();
  });
});
