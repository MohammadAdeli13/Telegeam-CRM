import { focusManager } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontCartPage } from '@/features/storefront/StorefrontCartPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { useStorefrontCart } from '@/features/storefront/cart-context';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { formatMoney } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.3.0-b4 W3 — the buyer coupon box above the cart totals (request §5.7).
 *
 * One apply request seeds the preview cache; the totals, the discount row and the
 * placement body all re-price from `CouponPreviewDto`. Error paths assert the
 * allow-listed `errors.coupon_*` copy for the four live outcomes (unknown code,
 * expired, usage limit, min order), removal restores the server totals, an
 * emptied cart drops the code from the cart context, and `POST /orders` carries
 * `couponCode`.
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

const shop = {
  id: '11111111-1111-1111-1111-111111111111',
  slug: 'demo-shop',
  name: 'فروشگاه نمایشی',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  requireOrderApproval: false,
  // Pay-on-delivery only, so the submit path has no receipt gate and the
  // payment method is auto-selected.
  enableCardToCard: false,
  enablePayOnDelivery: true,
  cardNumber: null,
  cardHolderName: null,
  bankName: null,
  miniAppUrl: null,
};

const shippingMethods = [
  {
    id: 'ship-1',
    name: 'پست پیشتاز',
    description: null,
    price: 0,
    freeAboveAmount: null,
    isPayAtDestination: false,
    requiresAddress: false,
    estimatedDaysText: null,
    sortOrder: 0,
    isActive: true,
  },
];

const cartLine = {
  productId: '00000000-0000-0000-0000-000000000101',
  name: 'قهوه اسپرسو',
  nameEn: null,
  unitPrice: 120000,
  stock: 10,
  imageUrl: null,
  quantity: 2,
};

const IDEMPOTENCY_KEY = 'ord-coupon-key';
const SUBTOTAL = 240000;

const couponPreview = {
  code: 'NOWRUZ25',
  type: 'percent',
  value: 25,
  discountAmount: 60000,
  subtotalAmount: SUBTOTAL,
  shippingAmount: 0,
  totalAmount: 180000,
  currency: 'IRT',
};

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

/** Per-test knob for `POST …/coupons/validate`. */
let couponResponse: { data?: unknown; error?: { code: string; detail: string } } = {
  data: couponPreview,
};

function CouponProbe() {
  const { couponCode, addItem, removeItem } = useStorefrontCart();
  return (
    <>
      <p data-testid="coupon-probe">{couponCode ?? 'none'}</p>
      <button type="button" data-testid="swap-variant" onClick={() => {
        addItem({ ...cartLine, variantId: 'variant-b', variantLabel: 'B' } as never, 1);
        removeItem(cartLine.productId, 'variant-a');
      }}>swap</button>
    </>
  );
}

function LayoutStub() {
  return (
    <>
      <Outlet context={shop} />
      <CouponProbe />
    </>
  );
}

function signIn() {
  setSession({
    accessToken: 'test-access-token',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    user: {
      id: '22222222-2222-2222-2222-222222222222',
      telegramUserId: 777,
      username: null,
      firstName: 'سارا',
      lastName: null,
      languageCode: 'fa',
    },
    tenants: [],
    activeTenant: null,
  });
}

function seedCart(items = [cartLine]) {
  window.sessionStorage.setItem(
    'telegram-crm:cart:demo-shop',
    JSON.stringify({ items, idempotencyKey: IDEMPOTENCY_KEY }),
  );
}

function renderCart() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/s/demo-shop/cart']}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<LayoutStub />}>
              <Route path="cart" element={<StorefrontCartPage />} />
              <Route path="orders/:orderId" element={<p data-testid="order-detail-stub" />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

function validateBody(): { items: { productId: string; quantity: number }[] } {
  const call = postMock.mock.calls.find((call) => call[0] === '/api/v1/storefront/{shopSlug}/cart/validate');
  return (
    call?.[1] as unknown as { body: { items: { productId: string; quantity: number }[] } }
  ).body;
}

beforeEach(() => {
  setAppLanguage('fa');
  clearSession();
  window.sessionStorage.clear();
  couponResponse = { data: couponPreview };
  getMock.mockReset();
  postMock.mockReset();

  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/storefront/{shopSlug}/shipping-methods') {
      return { data: shippingMethods, response: new Response() } as never;
    }
    if (path === '/api/v1/storefront/{shopSlug}/addresses') {
      return { data: [], response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });

  postMock.mockImplementation(async (path) => {
    if (path === '/api/v1/storefront/{shopSlug}/cart/validate') {
      return {
        data: {
          isValid: true,
          items: [
            {
              productId: cartLine.productId,
              quantity: cartLine.quantity,
              unitPrice: 120000,
              availableStock: 10,
              isAvailable: true,
              issue: null,
            },
          ],
          subtotalAmount: SUBTOTAL,
          shippingAmount: 0,
          isShippingPayAtDestination: false,
          totalAmount: SUBTOTAL,
          currency: 'IRT',
        },
        response: new Response(),
      } as never;
    }
    if (path === '/api/v1/storefront/{shopSlug}/coupons/validate') {
      return couponResponse as never;
    }
    if (path === '/api/v1/storefront/{shopSlug}/orders') {
      return {
        data: { id: 'order-1', orderNumber: 1001, status: 'Pending' },
        response: new Response(),
      } as never;
    }
    return { data: null, response: new Response() } as never;
  });
});

describe('cart coupon box (v0.3.0-b4 W3)', () => {
  it('keeps the code input LTR, uncapitalized and unspellchecked (§2.1)', () => {
    signIn();
    seedCart();
    renderCart();

    const input = screen.getByTestId('cart-coupon-input');
    expect(input).toHaveAttribute('dir', 'ltr');
    expect(input).toHaveAttribute('autocapitalize', 'none');
    expect(input).toHaveAttribute('autocorrect', 'off');
    expect(input).toHaveAttribute('spellcheck', 'false');
    expect(input).toHaveClass('text-start');
  });

  it('prints «کد تخفیف» once and keeps the visible label bound to the input (D6)', async () => {
    signIn();
    seedCart();
    renderCart();

    const box = await screen.findByTestId('cart-coupon-box');
    const input = screen.getByTestId('cart-coupon-input');

    // The duplicate card <h2> is gone: the field's <Label> is the only heading.
    expect(within(box).getAllByText('کد تخفیف')).toHaveLength(1);
    expect(screen.getByLabelText('کد تخفیف')).toBe(input);

    const label = within(box).getByText('کد تخفیف');
    expect(label.tagName).toBe('LABEL');
    expect(label).toHaveAttribute('for', input.id);
    expect(label).not.toHaveClass('sr-only');
  });

  it('submits a lowercase code byte-identical without auto-casing or trimming', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    couponResponse = { data: { ...couponPreview, code: 'save10' } };
    renderCart();

    await user.type(await screen.findByTestId('cart-coupon-input'), 'save10');
    await user.click(screen.getByTestId('cart-coupon-apply'));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/api/v1/storefront/{shopSlug}/coupons/validate',
        expect.objectContaining({ body: expect.objectContaining({ code: 'save10' }) }),
      );
    });
  });

  it('blocks whitespace immediately with inline copy and no validate request', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    const input = await screen.findByTestId('cart-coupon-input');
    await user.type(input, 'save 10');

    expect(screen.getByTestId('cart-coupon-error')).toHaveTextContent(
      'کد تخفیف نمی‌تواند فاصله داشته باشد.',
    );
    expect(input).toHaveAttribute('aria-describedby', expect.any(String));
    expect(screen.getByTestId('cart-coupon-apply')).toBeDisabled();
    expect(postMock.mock.calls.filter((call) => call[0] === '/api/v1/storefront/{shopSlug}/coupons/validate')).toHaveLength(0);
  });

  it('maps the server coupon_code_whitespace 422 to the same inline copy', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    couponResponse = { error: { code: 'coupon_code_whitespace', detail: 'raw whitespace detail' } };
    renderCart();

    await user.type(await screen.findByTestId('cart-coupon-input'), 'save10');
    await user.click(screen.getByTestId('cart-coupon-apply'));

    const alert = await screen.findByTestId('cart-coupon-error');
    expect(alert).toHaveTextContent('کد تخفیف نمی‌تواند فاصله داشته باشد.');
    expect(alert).toHaveAttribute('data-error-detail', 'raw whitespace detail');
  });

  it('hides the coupon box from an anonymous shopper', async () => {
    seedCart();
    renderCart();

    await screen.findByTestId('cart-line');
    expect(await screen.findByText('برای ثبت سفارش وارد شوید')).toBeInTheDocument();
    expect(screen.queryByTestId('cart-coupon-box')).not.toBeInTheDocument();
  });

  it('applies a code with one validate request, then re-prices every total', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    const input = await screen.findByTestId('cart-coupon-input');
    await user.type(input, 'nowruz25');
    await user.click(screen.getByTestId('cart-coupon-apply'));

    await waitFor(() =>
      expect(postMock).toHaveBeenCalledWith(
        '/api/v1/storefront/{shopSlug}/coupons/validate',
        expect.objectContaining({
          params: { path: { shopSlug: 'demo-shop' } },
          body: {
            code: 'nowruz25',
            items: [{ productId: cartLine.productId, quantity: 2 }],
            shippingMethodId: 'ship-1',
          },
        }),
      ),
    );

    // The applied row: code + −amount + remove control.
    const applied = await screen.findByTestId('cart-coupon-applied');
    expect(applied).toHaveTextContent('NOWRUZ25');
    expect(applied).toHaveTextContent(`−${formatMoney(60000, 'IRT', 'fa')}`);
    expect(screen.getByRole('button', { name: 'حذف کد' })).toBeInTheDocument();

    // The totals dl re-prices from the preview: subtotal, discount row, total.
    const summary = screen.getByText('خلاصه پرداخت').parentElement as HTMLElement;
    const discountRow = within(summary).getByText('کد تخفیف').closest('div') as HTMLElement;
    expect(discountRow).toHaveTextContent('NOWRUZ25');
    expect(discountRow).toHaveTextContent(`−${formatMoney(60000, 'IRT', 'fa')}`);
    expect(within(summary).getAllByText(formatMoney(180000, 'IRT', 'fa')).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByTestId('coupon-probe')).toHaveTextContent('NOWRUZ25');
  });

  it('sends variantId on apply and revalidates when the variant changes', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart([{ ...cartLine, quantity: 1, variantId: 'variant-a', variantLabel: 'A' } as never]);
    renderCart();
    await user.type(await screen.findByTestId('cart-coupon-input'), 'NOWRUZ25');
    await user.click(screen.getByTestId('cart-coupon-apply'));
    await waitFor(() => expect(postMock).toHaveBeenCalledWith(
      '/api/v1/storefront/{shopSlug}/coupons/validate',
      expect.objectContaining({ body: expect.objectContaining({
        items: [{ productId: cartLine.productId, quantity: 1, variantId: 'variant-a' }],
      }) }),
    ));
    const couponCalls = () => postMock.mock.calls.filter(
      (call) => call[0] === '/api/v1/storefront/{shopSlug}/coupons/validate',
    ).length;
    const beforeFocus = couponCalls();
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() => expect(couponCalls()).toBeGreaterThan(beforeFocus));
    await user.click(screen.getByTestId('swap-variant'));
    await waitFor(() => expect(postMock).toHaveBeenCalledWith(
      '/api/v1/storefront/{shopSlug}/coupons/validate',
      expect.objectContaining({ body: expect.objectContaining({
        items: [{ productId: cartLine.productId, quantity: 1, variantId: 'variant-b' }],
      }) }),
    ));
  });

  it.each([
    ['coupon_not_found', 'کد تخفیف نامعتبر است.'],
    ['coupon_expired', 'این کد تخفیف منقضی شده است.'],
    ['coupon_usage_limit_reached', 'ظرفیت استفاده از این کد تخفیف تکمیل شده است.'],
    ['coupon_min_order_not_met', 'مبلغ سفارش کمتر از حداقل لازم برای این کد تخفیف است.'],
  ])('maps %s to the localized inline copy', async (code, copy) => {
    couponResponse = { error: { code, detail: 'raw server detail' } };
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    await user.type(await screen.findByTestId('cart-coupon-input'), 'NOWRUZ25');
    await user.click(screen.getByTestId('cart-coupon-apply'));

    const alert = await screen.findByTestId('cart-coupon-error');
    expect(alert).toHaveTextContent(copy);
    // Raw server text stays out of visible copy; it only travels as a diagnostic.
    expect(alert).toHaveAttribute('data-error-detail', 'raw server detail');
    expect(screen.queryByTestId('cart-coupon-applied')).not.toBeInTheDocument();
    expect(screen.getByTestId('coupon-probe')).toHaveTextContent('none');
  });

  it('clears the code and surfaces the reason when a cart change breaks the coupon', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    await user.type(await screen.findByTestId('cart-coupon-input'), 'NOWRUZ25');
    await user.click(screen.getByTestId('cart-coupon-apply'));
    expect(await screen.findByTestId('cart-coupon-applied')).toBeInTheDocument();

    // The quantity drop re-prices the preview; the server now refuses the code.
    couponResponse = { error: { code: 'coupon_min_order_not_met', detail: 'raw' } };
    await user.click(screen.getByRole('button', { name: 'کاهش تعداد' }));

    const alert = await screen.findByTestId('cart-coupon-error');
    expect(alert).toHaveTextContent('مبلغ سفارش کمتر از حداقل لازم برای این کد تخفیف است.');
    expect(screen.getByTestId('coupon-probe')).toHaveTextContent('none');
    expect(screen.queryByTestId('cart-coupon-applied')).not.toBeInTheDocument();
  });

  it('removes the code and restores the server totals', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    await user.type(await screen.findByTestId('cart-coupon-input'), 'NOWRUZ25');
    await user.click(screen.getByTestId('cart-coupon-apply'));
    expect(await screen.findByTestId('cart-coupon-applied')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'حذف کد' }));

    await waitFor(() => {
      expect(screen.queryByTestId('cart-coupon-applied')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('coupon-probe')).toHaveTextContent('none');
    // The totals fall back to the validated cart and the discount row disappears.
    const summary = screen.getByText('خلاصه پرداخت').parentElement as HTMLElement;
    expect(within(summary).queryByText('کد تخفیف')).not.toBeInTheDocument();
    expect(within(summary).getAllByText(formatMoney(240000, 'IRT', 'fa')).length).toBeGreaterThanOrEqual(1);
  });

  it('empties the cart together with the applied code', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    await user.type(await screen.findByTestId('cart-coupon-input'), 'NOWRUZ25');
    await user.click(screen.getByTestId('cart-coupon-apply'));
    expect(await screen.findByTestId('cart-coupon-applied')).toBeInTheDocument();
    expect(screen.getByTestId('coupon-probe')).toHaveTextContent('NOWRUZ25');

    await user.click(screen.getByRole('button', { name: 'خالی کردن سبد' }));

    // 3.1 — the destructive button only asks; nothing leaves the cart until the dialog's
    // confirm is pressed. Cancelling must be a complete no-op.
    const clearDialog = await screen.findByRole('dialog', { name: 'سبد خرید پاک شود؟' });
    expect(
      within(clearDialog).getByText('همهٔ کالاهای این سبد حذف می‌شوند. این کار برگشت‌پذیر نیست.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('coupon-probe')).toHaveTextContent('NOWRUZ25');
    expect(screen.queryByText('سبد خرید شما خالی است.')).toBeNull();

    await user.click(within(clearDialog).getByRole('button', { name: 'انصراف' }));
    expect(screen.queryByRole('dialog', { name: 'سبد خرید پاک شود؟' })).toBeNull();
    expect(screen.getByTestId('coupon-probe')).toHaveTextContent('NOWRUZ25');

    await user.click(screen.getByRole('button', { name: 'خالی کردن سبد' }));
    await user.click(
      within(await screen.findByRole('dialog', { name: 'سبد خرید پاک شود؟' })).getByRole('button', {
        name: 'پاک کن',
      }),
    );

    expect(await screen.findByText('سبد خرید شما خالی است.')).toBeInTheDocument();
    expect(screen.getByTestId('coupon-probe')).toHaveTextContent('none');
  });

  it('sends the applied code as PlaceOrderRequest.couponCode', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    await user.type(await screen.findByTestId('cart-coupon-input'), 'NOWRUZ25');
    await user.click(screen.getByTestId('cart-coupon-apply'));
    expect(await screen.findByTestId('cart-coupon-applied')).toBeInTheDocument();

    const submit = screen.getByRole('button', { name: 'ثبت نهایی سفارش' });
    // v0.5.0 — a valid buyer phone is mandatory before the CTA enables.
    await user.type(screen.getByLabelText('شماره موبایل'), '09121234567');
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/api/v1/storefront/{shopSlug}/orders',
        expect.objectContaining({
          body: expect.objectContaining({ couponCode: 'NOWRUZ25' }),
        }),
      );
    });
    expect(await screen.findByTestId('order-detail-stub')).toBeInTheDocument();
    expect(validateBody().items).toHaveLength(1);
  });
});
