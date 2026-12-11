import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { useCartCoupon } from '@/features/storefront/cart-coupon';
import { CartCouponBox } from '@/features/storefront/CartCouponBox';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import type { CartItem } from '@/features/storefront/cart-store';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.3.0-c §2.6 / §3.4 — the two new coupon gates on the buyer's cart.
 *
 * `coupon_customer_tag_required` and `coupon_not_allowed_on_discounted` are
 * already allow-listed in `PROBLEM_CODE_KEYS` and localised in both locales, so
 * this surface owes nothing new: the requirement is that they render their
 * localized sentence through the existing problem-code path, that the raw server
 * `detail` only ever travels in `data-error-detail` (never as visible text), and
 * that a code outside the allow-list still degrades to the generic sentence.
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

vi.mock('@/shared/lib/telegram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/telegram')>();
  return {
    ...actual,
    canRequestContact: () => false,
    requestContact: vi.fn(async () => null),
  };
});

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const cartLine: CartItem = {
  productId: '22222222-2222-4222-8222-222222222201',
  name: 'کوسن دست‌ساز',
  nameEn: 'Handmade cushion',
  unitPrice: 120_000,
  stock: 10,
  imageUrl: null,
  quantity: 2,
};

const TAG_REQUIRED_COPY = 'این کد تخفیف فقط برای مشتریان دارای برچسب مشخصی قابل استفاده است.';
const NO_DISCOUNTED_COPY = 'این کد تخفیف روی سبدی که کالای تخفیف‌دار دارد قابل استفاده نیست.';
const GENERIC_COPY = 'ارتباط برقرار نشد. یک بار دیگر امتحان کنید.';
const RAW_DETAIL = 'customer 4711 has no tag v ip in tenant 9';

const postMock = vi.mocked(apiClient.POST);
const getMock = vi.mocked(apiClient.GET);

const successPreview = {
  data: {
    code: 'save10',
    type: 'percent',
    value: 10,
    discountAmount: 24_000,
    subtotalAmount: 240_000,
    shippingAmount: 0,
    totalAmount: 216_000,
    currency: 'IRT',
  },
  response: new Response(),
} as never;

/** The real hook, so the mapping under test is the one the cart page uses. */
function CouponHarness({ items }: { items: CartItem[] }) {
  const coupon = useCartCoupon({
    shopSlug: 'demo-shop',
    items,
    shippingMethodId: null,
  });
  return <CartCouponBox coupon={coupon} currency="IRT" />;
}

function renderBox(items: CartItem[] = [cartLine]) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <StorefrontCartProvider shopSlug="demo-shop">
        <CouponHarness items={items} />
      </StorefrontCartProvider>
    </AppProviders>,
  );
}

async function applyCode(code: string, items: CartItem[] = [cartLine]) {
  const user = userEvent.setup();
  renderBox(items);
  await user.type(await screen.findByTestId('cart-coupon-input'), code);
  await user.click(screen.getByTestId('cart-coupon-apply'));
  return user;
}

beforeEach(() => {
  setAppLanguage('fa');
  window.sessionStorage.clear();
  postMock.mockReset();
  getMock.mockReset();
  getMock.mockImplementation(async () => ({ data: null, response: new Response() }) as never);
});

describe('cart coupon — advanced-condition errors (v0.3.0-c)', () => {
  it('renders the localized copy for coupon_customer_tag_required', async () => {
    postMock.mockResolvedValue({
      error: { code: 'coupon_customer_tag_required', detail: RAW_DETAIL },
      response: new Response(),
    } as never);

    await applyCode('vip25');

    const alert = await screen.findByTestId('cart-coupon-error');
    expect(alert).toHaveTextContent(TAG_REQUIRED_COPY);
    expect(alert).toHaveAttribute('data-error-detail', RAW_DETAIL);
    expect(alert).not.toHaveTextContent(RAW_DETAIL);
    expect(screen.getByTestId('cart-coupon-input')).toHaveAttribute('aria-invalid', 'true');
    // The refused code never becomes the applied code.
    expect(screen.queryByTestId('cart-coupon-applied')).not.toBeInTheDocument();
  });

  it('renders the localized copy for coupon_not_allowed_on_discounted', async () => {
    postMock.mockResolvedValue({
      error: { code: 'coupon_not_allowed_on_discounted', detail: RAW_DETAIL },
      response: new Response(),
    } as never);

    await applyCode('nowruz25');

    const alert = await screen.findByTestId('cart-coupon-error');
    expect(alert).toHaveTextContent(NO_DISCOUNTED_COPY);
    expect(alert).toHaveAttribute('data-error-detail', RAW_DETAIL);
    expect(alert).not.toHaveTextContent(RAW_DETAIL);
  });

  it('falls back to the generic sentence for an unmapped problem code', async () => {
    postMock.mockResolvedValue({
      error: { code: 'some_unmapped_code', detail: RAW_DETAIL },
      response: new Response(),
    } as never);

    await applyCode('mystery');

    const alert = await screen.findByTestId('cart-coupon-error');
    expect(alert).toHaveTextContent(GENERIC_COPY);
    expect(alert).not.toHaveTextContent(RAW_DETAIL);
    expect(alert).toHaveAttribute('data-error-detail', RAW_DETAIL);
  });

  it('drops the code and shows the same copy when a cart change re-prices the coupon', async () => {
    // The classic v0.3.0-c case: the code applied fine, then the buyer adds a
    // discounted line — the preview re-prices, the server refuses, the inline
    // copy must be localized and the code cleared (never checked out).
    postMock.mockResolvedValue({
      error: { code: 'coupon_not_allowed_on_discounted', detail: RAW_DETAIL },
      response: new Response(),
    } as never);
    postMock.mockResolvedValueOnce(successPreview);

    const user = userEvent.setup();
    const view = renderBox([cartLine]);
    await user.type(await screen.findByTestId('cart-coupon-input'), 'save10');
    await user.click(screen.getByTestId('cart-coupon-apply'));
    await screen.findByTestId('cart-coupon-applied');

    // A second line changes the cart signature, so the preview re-prices.
    view.rerender(
      <AppProviders telegram={browserTelegramEnv}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <CouponHarness
            items={[
              cartLine,
              {
                ...cartLine,
                productId: '22222222-2222-4222-8222-222222222202',
                unitPrice: 90_000,
                quantity: 1,
              },
            ]}
          />
        </StorefrontCartProvider>
      </AppProviders>,
    );

    // The preview query retries once before it reports failure, so allow for it.
    const alert = await screen.findByTestId('cart-coupon-error', undefined, { timeout: 4_000 });
    expect(alert).toHaveTextContent(NO_DISCOUNTED_COPY);
    expect(alert).not.toHaveTextContent(RAW_DETAIL);
    expect(alert).toHaveAttribute('data-error-detail', RAW_DETAIL);
    expect(screen.queryByTestId('cart-coupon-applied')).not.toBeInTheDocument();
  });

  it('still sends the lowercase code verbatim and clears the error on success', async () => {
    postMock.mockResolvedValue(successPreview);
    postMock.mockResolvedValueOnce({
      error: { code: 'coupon_customer_tag_required', detail: RAW_DETAIL },
      response: new Response(),
    } as never);
    postMock.mockResolvedValueOnce(successPreview);

    const user = await applyCode('save10');
    await screen.findByTestId('cart-coupon-error');

    await user.click(screen.getByTestId('cart-coupon-apply'));

    await waitFor(() =>
      expect(postMock).toHaveBeenLastCalledWith(
        '/api/v1/storefront/{shopSlug}/coupons/validate',
        expect.objectContaining({ body: expect.objectContaining({ code: 'save10' }) }),
      ),
    );
    expect(await screen.findByTestId('cart-coupon-applied')).toBeInTheDocument();
    expect(screen.queryByTestId('cart-coupon-error')).not.toBeInTheDocument();
  });
});
