import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { buildProductMiniAppLink } from '@/app/tma-entry';
import { StorefrontProductDetailPage } from '@/features/storefront/StorefrontProductDetailPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { formatMoney } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { storageKeys } from './helpers/storage-keys';

/**
 * Wave 2B — storefront product detail (TASKS.md row 2.3).
 *
 * The gallery, the lightbox counter, the share link (`buildProductMiniAppLink` only) and
 * the sticky primary action are asserted through roles and accessible names, never
 * through component internals.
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
    { id: 'img-1', url: '/img/espresso-1.jpg', altText: 'نمای جلوی بسته', sortOrder: 0, isPrimary: true },
    { id: 'img-2', url: '/img/espresso-2.jpg', altText: 'نمای پشت بسته', sortOrder: 1, isPrimary: false },
  ],
  shortId: 'short1',
  miniAppProductUrl: null,
};

const getMock = vi.mocked(apiClient.GET);

function LayoutStub() {
  return <Outlet context={shop} />;
}

function renderProductDetail(path = `/s/demo-shop/products/${product.id}`) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[path]}>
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

describe('StorefrontProductDetailPage (v0.2.5 Wave 2B)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    getMock.mockReset();
    getMock.mockImplementation(
      async () =>
        ({
          data: product,
          response: new Response(),
        }) as never,
    );
  });

  it('renders one gallery slide per product image, in the snapped scroll track', async () => {
    renderProductDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const track = screen.getByRole('group', { name: 'گالری تصاویر محصول' });
    const slides = within(track).getAllByRole('button', { name: /بزرگنمایی تصویر/ });
    expect(slides).toHaveLength(product.images.length);
    expect(track.className).toContain('snap-x');
    expect(slides[0]).toHaveAttribute('aria-label', 'بزرگنمایی تصویر ۱');
    expect(screen.getByText('۱ / ۲')).toBeInTheDocument();

    // Price and the sticky-bar total both come from `formatMoney`.
    const bar = screen.getByRole('group', { name: 'عملیات' });
    expect(within(bar).getByText(formatMoney(product.price, shop.currency, 'fa'))).toBeInTheDocument();
  });

  it('opens the LightboxImage on tap with the live counter', async () => {
    const user = userEvent.setup();
    renderProductDetail();

    const track = await screen.findByRole('group', { name: 'گالری تصاویر محصول' });
    await user.click(
      within(track).getByRole('button', { name: 'بزرگنمایی تصویر ۲' }),
    );

    const dialog = screen.getByRole('dialog', { name: 'قهوه اسپرسو' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('2 / 2', { selector: '[aria-live="polite"]' })).toBeInTheDocument();

    // The sticky primary action hides while the overlay owns the screen (ADR §3.4 O-9).
    expect(screen.queryByRole('button', { name: /افزودن به سبد/ })).toBeNull();
  });

  it('shares the product through buildProductMiniAppLink, never a hand-composed URL', async () => {
    renderProductDetail();

    const share = await screen.findByRole('link', { name: 'اشتراک‌گذاری' });
    expect(share).toHaveAttribute(
      'href',
      buildProductMiniAppLink('demo-shop', product.shortId),
    );
    expect(share.getAttribute('href')).toBe(
      `https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_demo-shop__p_${product.shortId}`,
    );
  });

  it('adds to the cart from the sticky bar and then links to it', async () => {
    const user = userEvent.setup();
    renderProductDetail();

    const addButton = await screen.findByRole('button', { name: 'افزودن به سبد' });
    await user.click(addButton);

    // The cart context is the single owner: the bar now reflects the line quantity.
    const viewCart = await screen.findByRole('link', { name: /مشاهده سبد خرید/ });
    expect(viewCart).toHaveAttribute('href', '/s/demo-shop/cart');
    expect(viewCart.textContent).toContain('۱');
    expect(screen.getByText('۱ در سبد')).toBeInTheDocument();
    expect(screen.getByText('به سبد خرید اضافه شد')).toBeInTheDocument();
    // The cart lives in context, not storage. L-4 legitimately persists the theme
    // pair in `localStorage`, so nothing else may be written.
    expect(
      storageKeys(window.localStorage).filter((key) => !key.startsWith('telegram-crm:theme')),
    ).toEqual([]);
  });

  it('steps the cart quantity through the cart context once the line exists', async () => {
    const user = userEvent.setup();
    renderProductDetail();

    const addButton = await screen.findByRole('button', { name: 'افزودن به سبد' });
    await user.click(addButton);
    await user.click(screen.getByRole('button', { name: 'افزایش تعداد' }));

    // 2 in the cart proves the stepper wrote through `setQuantity`, not local state.
    const viewCart = await screen.findByRole('link', { name: /مشاهده سبد خرید/ });
    expect(viewCart.textContent).toContain('۲');

    await user.click(screen.getByRole('button', { name: 'کاهش تعداد' }));
    expect(
      screen.getByRole('link', { name: /مشاهده سبد خرید/ }).textContent,
    ).toContain('۱');

    // The last unit is never removed from the detail page — that stays a cart action.
    expect(screen.getByRole('button', { name: 'کاهش تعداد' })).toBeDisabled();
  });

  it('disables the primary action when the product is out of stock', async () => {
    getMock.mockImplementation(
      async () =>
        ({
          data: { ...product, stock: 0 },
          response: new Response(),
        }) as never,
    );

    renderProductDetail();

    const cta = await screen.findByRole('button', { name: 'ناموجود' });
    expect(cta).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'افزودن به سبد' })).toBeNull();
  });
});
