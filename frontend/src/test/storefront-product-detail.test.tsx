import { fireEvent, render, screen, within } from '@testing-library/react';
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
  showStockCount: false,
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

/**
 * jsdom ships no `PointerEvent` constructor, so `fireEvent.pointerDown` would drop the
 * coordinates and every gesture would read as (0,0). React's synthetic pointer handlers
 * only need the event type + `clientX/clientY`, so a `MouseEvent` of the same type drives
 * them faithfully.
 */
function swipe(element: Element, from: { x: number; y: number }, to: { x: number; y: number }) {
  fireEvent(
    element,
    new MouseEvent('pointerdown', { bubbles: true, clientX: from.x, clientY: from.y }),
  );
  fireEvent(
    element,
    new MouseEvent('pointerup', { bubbles: true, clientX: to.x, clientY: to.y }),
  );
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
    setAppLanguage('fa', { explicit: false });
    getMock.mockReset();
    getMock.mockImplementation(
      async () =>
        ({
          data: product,
          response: new Response(),
        }) as never,
    );
  });

  it('frames the gallery as a centred square, covers the image and keeps the vertical pan with the page', async () => {
    renderProductDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const track = screen.getByRole('group', { name: 'گالری تصاویر محصول' });
    // Wave 2 item 4: a centred 260 px square instead of a full-width grey mat; the
    // frame height is unchanged so title + price stay above the fold on 375x812.
    const frame = track.parentElement as HTMLElement;
    expect(frame).not.toBeNull();
    expect(frame.className).toContain('aspect-square');
    expect(frame.className).toContain('max-w-[260px]');
    expect(frame.className).toContain('mx-auto');
    expect(frame.className).toContain('overflow-hidden');
    expect(frame.className).toContain('rounded-card');
    expect(track.className).not.toContain('h-[260px]');
    expect(track).toHaveClass('touch-pan-y');
    // The vertical axis belongs to the page: nothing may claim pan-x / touch-none.
    expect(track.className).not.toContain('touch-pan-x');
    expect(track.className).not.toContain('touch-none');
    expect(track.className).not.toContain('overflow-x-auto');

    const slide = within(track).getByRole('button', { name: /تصویر ۱/ });
    expect(slide).toHaveAttribute('data-testid', 'product-gallery-slide');
    const image = within(track).getByRole('img');
    expect(image.className).toContain('object-cover');
    expect(image.className).not.toContain('object-contain');

    // One image is on screen at a time; the counter says how many the product has.
    expect(within(track).getAllByRole('button', { name: /بزرگنمایی تصویر/ })).toHaveLength(1);
    expect(screen.getByText('۱ / ۲')).toBeInTheDocument();

    // Price and the sticky-bar total both come from `formatMoney`.
    const bar = screen.getByRole('group', { name: 'عملیات' });
    expect(within(bar).getByText(formatMoney(product.price, shop.currency, 'fa'))).toBeInTheDocument();
  });

  it('switches slides on a horizontal swipe but ignores a vertical gesture', async () => {
    renderProductDetail();

    const track = await screen.findByRole('group', { name: 'گالری تصاویر محصول' });

    // A vertical (scroll) gesture must never change the slide.
    swipe(track, { x: 100, y: 100 }, { x: 118, y: 260 });
    expect(screen.getByText('۱ / ۲')).toBeInTheDocument();

    // In RTL the next image is the one reached by swiping toward larger x.
    swipe(track, { x: 100, y: 200 }, { x: 170, y: 206 });
    expect(screen.getByText('۲ / ۲')).toBeInTheDocument();
    expect(
      within(track).getByRole('button', { name: 'بزرگنمایی تصویر ۲' }),
    ).toBeInTheDocument();
  });

  it('opens the LightboxImage on tap with the live counter', async () => {
    const user = userEvent.setup();
    renderProductDetail();

    const track = await screen.findByRole('group', { name: 'گالری تصاویر محصول' });
    await user.click(
      within(track).getByRole('button', { name: 'بزرگنمایی تصویر ۱' }),
    );

    const dialog = screen.getByRole('dialog', { name: 'قهوه اسپرسو' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    // Close control stays the shared `common.close` copy.
    expect(within(dialog).getByRole('button', { name: 'بستن' })).toBeInTheDocument();
    expect(screen.getByText('1 / 2', { selector: '[aria-live="polite"]' })).toBeInTheDocument();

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
