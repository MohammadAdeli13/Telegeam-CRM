import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { useStorefrontCart } from '@/features/storefront/cart-context';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { StorefrontOrderDetailPage } from '@/features/storefront/StorefrontOrderDetailPage';
import { StorefrontOrdersPage } from '@/features/storefront/StorefrontOrdersPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.3.0-b W2 — «تکرار سفارش» (D-W2).
 *
 * Reorder is a client-only cart merge: the order's snapshot lines are re-validated
 * through `POST …/cart/validate` **once**, and only the current
 * name/price/stock/image from that answer reach the cart — never
 * `OrderItemDto.unitPrice` / `productNameSnapshot`. Unavailable lines are counted
 * and reported, a failed validation leaves the cart untouched, and the request
 * cannot be submitted twice from one button.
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
  miniAppUrl: null,
};

const P1 = '00000000-0000-0000-0000-000000000101';
const P2 = '00000000-0000-0000-0000-000000000102';

/** Historical snapshot prices — must never reach the cart. */
const SNAPSHOT_PRICE_P1 = 120000;
const SNAPSHOT_PRICE_P2 = 50000;
/** Current, server-validated prices for the same two products. */
const CURRENT_PRICE_P1 = 140000;

const order = {
  id: 'abcdef12-3456-7890-abcd-ef1234567890',
  orderNumber: 1001,
  customerId: '22222222-2222-2222-2222-222222222222',
  customerDisplayName: 'سارا محمدی',
  status: 'Delivered',
  subtotalAmount: 290000,
  shippingAmount: 0,
  totalAmount: 290000,
  currency: 'IRT',
  shippingMethodNameSnapshot: null,
  isShippingPayAtDestination: false,
  recipientName: null,
  recipientPhone: null,
  shippingProvince: null,
  shippingCity: null,
  shippingAddressSnapshot: null,
  shippingPostalCode: null,
  paymentMethod: 'CardToCard',
  paymentStatus: 'Verified',
  receiptUrl: null,
  receiptSubmittedAt: null,
  paymentVerifiedAt: null,
  paymentRejectionReason: null,
  paymentExpiresAt: null,
  carrierName: null,
  trackingCode: null,
  shippedAt: null,
  note: null,
  placedAt: '2026-11-19T09:00:00Z',
  rowVersion: 1,
  items: [
    {
      id: 'item-1',
      productId: P1,
      productNameSnapshot: 'قهوه اسپرسو (نسخه قدیمی)',
      unitPrice: SNAPSHOT_PRICE_P1,
      quantity: 2,
      lineTotal: 240000,
    },
    {
      id: 'item-2',
      productId: P2,
      productNameSnapshot: 'قهوه ترک (نسخه قدیمی)',
      unitPrice: SNAPSHOT_PRICE_P2,
      quantity: 1,
      lineTotal: 50000,
    },
  ],
  statusHistory: [],
};

const orderSummary = {
  id: order.id,
  orderNumber: order.orderNumber,
  customerId: order.customerId,
  customerDisplayName: order.customerDisplayName,
  status: order.status,
  subtotalAmount: order.subtotalAmount,
  shippingAmount: order.shippingAmount,
  totalAmount: order.totalAmount,
  currency: order.currency,
  paymentMethod: order.paymentMethod,
  paymentStatus: order.paymentStatus,
  placedAt: order.placedAt,
  shippingCity: null,
  trackingCode: null,
};

function validatedLine(overrides: Record<string, unknown>) {
  return {
    productId: P1,
    productName: 'قهوه اسپرسو',
    nameEn: 'Espresso',
    unitPrice: CURRENT_PRICE_P1,
    requestedQuantity: 2,
    availableStock: 9,
    lineTotal: CURRENT_PRICE_P1 * 2,
    isAvailable: true,
    issue: null,
    primaryImageUrl: '/files/espresso.jpg',
    ...overrides,
  };
}

function validationResponse(items: unknown[], isValid = true) {
  return {
    isValid,
    subtotalAmount: 0,
    shippingAmount: 0,
    isShippingPayAtDestination: false,
    currency: 'IRT',
    items,
  };
}

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

/** Reads the live cart straight from the provider — no storage parsing, no spy on internals. */
function CartProbe() {
  const { items } = useStorefrontCart();
  return <pre data-testid="cart-probe">{JSON.stringify(items)}</pre>;
}

function readCart() {
  return JSON.parse(screen.getByTestId('cart-probe').textContent ?? '[]') as {
    productId: string;
    name: string;
    nameEn: string | null;
    unitPrice: number;
    stock: number;
    imageUrl: string | null;
    quantity: number;
    variantId?: string;
    variantLabel?: string | null;
    variantImageUrl?: string | null;
    variantOptions?: { name: string; value: string }[];
  }[];
}

function LayoutStub() {
  return <Outlet context={shop} />;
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

function renderSurface(path: string) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[path]}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <CartProbe />
          <Routes>
            <Route path="/s/:shopSlug" element={<LayoutStub />}>
              <Route path="orders" element={<StorefrontOrdersPage />} />
              <Route path="orders/:orderId" element={<StorefrontOrderDetailPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

function renderOrderDetail() {
  return renderSurface(`/s/demo-shop/orders/${order.id}`);
}

function renderOrdersList() {
  return renderSurface('/s/demo-shop/orders');
}

function respondWithValidation(items: unknown[], isValid = true) {
  postMock.mockImplementation(
    async () => ({ data: validationResponse(items, isValid), response: new Response() }) as never,
  );
}

describe('storefront reorder (v0.3.0-b W2 / D-W2)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    window.sessionStorage.clear();
    getMock.mockReset();
    postMock.mockReset();

    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/storefront/{shopSlug}/orders/{id}') {
        return { data: order, response: new Response() } as never;
      }
      if (path === '/api/v1/storefront/{shopSlug}/orders') {
        return {
          data: { items: [orderSummary], page: 1, pageSize: 20, total: 1 },
          response: new Response(),
        } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    respondWithValidation([
      validatedLine({}),
      validatedLine({
        productId: P2,
        productName: 'قهوه ترک',
        nameEn: 'Turkish coffee',
        unitPrice: 60000,
        requestedQuantity: 1,
        availableStock: 0,
        lineTotal: 0,
        isAvailable: false,
        issue: 'product_not_available',
        primaryImageUrl: null,
      }),
    ]);
  });

  it('validates the order lines once and merges the current price, name and image', async () => {
    const user = userEvent.setup();
    signIn();
    renderOrderDetail();

    const button = await screen.findByRole('button', { name: 'تکرار سفارش' });
    await user.click(button);

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe('/api/v1/storefront/{shopSlug}/cart/validate');
    expect(postMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        params: { path: { shopSlug: 'demo-shop' } },
        body: {
          items: [
            { productId: P1, quantity: 2 },
            { productId: P2, quantity: 1 },
          ],
        },
      }),
    );

    await screen.findByText('۱ قلم به سبد خرید اضافه شد.');

    const cart = readCart();
    expect(cart).toHaveLength(1);
    expect(cart[0]).toEqual({
      productId: P1,
      name: 'قهوه اسپرسو',
      nameEn: 'Espresso',
      unitPrice: CURRENT_PRICE_P1,
      stock: 9,
      imageUrl: '/files/espresso.jpg',
      quantity: 2,
    });
    // The historical snapshot price and name never reach the cart.
    expect(cart[0]?.unitPrice).not.toBe(SNAPSHOT_PRICE_P1);
    expect(cart[0]?.unitPrice).not.toBe(SNAPSHOT_PRICE_P2);
    expect(cart.some((line) => line.name.includes('نسخه قدیمی'))).toBe(false);
  });

  it('reports the unavailable lines and keeps the cart link with them', async () => {
    const user = userEvent.setup();
    signIn();
    renderOrderDetail();

    await user.click(await screen.findByRole('button', { name: 'تکرار سفارش' }));

    expect(await screen.findByText('۱ قلم دیگر موجود نیست.')).toBeInTheDocument();
    expect(screen.getByText('۱ قلم به سبد خرید اضافه شد.')).toBeInTheDocument();
    expect(readCart().map((line) => line.productId)).toEqual([P1]);

    const cartLink = screen.getByRole('link', { name: 'مشاهده سبد خرید' });
    expect(cartLink).toHaveAttribute('href', '/s/demo-shop/cart');
  });

  it('renders the localized failure and adds nothing when validation fails', async () => {
    const user = userEvent.setup();
    postMock.mockImplementation(
      async () =>
        ({
          data: null,
          error: { code: 'cart_unexpected_state', detail: 'Unhandled cart state' },
          response: new Response(),
        }) as never,
    );

    signIn();
    renderOrderDetail();

    await user.click(await screen.findByRole('button', { name: 'تکرار سفارش' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('تکرار سفارش انجام نشد. دوباره تلاش کنید.');
    // A raw English server string never reaches visible text.
    expect(alert).not.toHaveTextContent('Unhandled cart state');
    expect(screen.queryByText('مشاهده سبد خرید')).toBeNull();
    expect(readCart()).toEqual([]);
  });

  it('disables the button while the request is in flight (no double submit)', async () => {
    signIn();
    renderOrderDetail();

    // A promise that never settles keeps the mutation in its busy phase.
    postMock.mockImplementation(() => new Promise(() => {}) as never);

    const button = await screen.findByRole('button', { name: 'تکرار سفارش' });
    fireEvent.click(button);

    const busyButton = await screen.findByRole('button', { name: 'در حال بررسی موجودی…' });
    expect(busyButton).toBeDisabled();
    // A forced second click on the disabled control cannot queue another request.
    fireEvent.click(busyButton);
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
  });

  it('reads the order detail from the list surface before validating', async () => {
    const user = userEvent.setup();
    signIn();
    renderOrdersList();

    const row = (await screen.findAllByTestId('order-row'))[0] as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'تکرار سفارش' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(getMock).toHaveBeenCalledWith(
      '/api/v1/storefront/{shopSlug}/orders/{id}',
      expect.objectContaining({ params: { path: { shopSlug: 'demo-shop', id: order.id } } }),
    );
    expect(postMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        body: {
          items: [
            { productId: P1, quantity: 2 },
            { productId: P2, quantity: 1 },
          ],
        },
      }),
    );

    expect(await within(row).findByText('۱ قلم به سبد خرید اضافه شد.')).toBeInTheDocument();
    expect(within(row).getByText('۱ قلم دیگر موجود نیست.')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'مشاهده سبد خرید' })).toHaveAttribute(
      'href',
      '/s/demo-shop/cart',
    );
    expect(readCart().map((line) => line.productId)).toEqual([P1]);
  });

  it('resolves the action and its report in the English locale', async () => {
    const user = userEvent.setup();
    setAppLanguage('en');
    signIn();
    renderOrderDetail();

    await user.click(await screen.findByRole('button', { name: 'Reorder' }));

    expect(await screen.findByText('1 item(s) added to your cart.')).toBeInTheDocument();
    expect(screen.getByText('1 item(s) are no longer available.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View cart' })).toHaveAttribute(
      'href',
      '/s/demo-shop/cart',
    );
  });

  it('repeats a variant line with its variantId and never substitutes an unavailable option', async () => {
    const user = userEvent.setup();
    const variantOrder = {
      ...order,
      items: [
        {
          id: 'item-1',
          productId: P1,
          productNameSnapshot: 'تیشرت نخی',
          unitPrice: SNAPSHOT_PRICE_P1,
          quantity: 2,
          lineTotal: 240000,
          variantId: 'v-red-s',
          variantLabel: 'قرمز / S',
          variantOptions: [
            {
              name: 'رنگ',
              value: 'قرمز',
              attributeCode: 'color',
              optionValueCode: 'red',
              unitCode: null,
            },
            { name: 'سایز', value: 'S', attributeCode: 'size', optionValueCode: 's', unitCode: null },
          ],
        },
        {
          id: 'item-2',
          productId: P2,
          productNameSnapshot: 'تیشرت نخی',
          unitPrice: 150000,
          quantity: 1,
          lineTotal: 150000,
          variantId: 'v-blue-m',
          variantLabel: 'آبی / M',
          variantOptions: null,
        },
      ],
    };
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/storefront/{shopSlug}/orders/{id}') {
        return { data: variantOrder, response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    respondWithValidation([
      validatedLine({
        productId: P1,
        productName: 'تیشرت نخی',
        nameEn: 'Cotton tee',
        unitPrice: CURRENT_PRICE_P1,
        requestedQuantity: 2,
        availableStock: 9,
        lineTotal: CURRENT_PRICE_P1 * 2,
        primaryImageUrl: '/files/tee.jpg',
        variantId: 'v-red-s',
        variantLabel: 'قرمز / S',
        variantImageUrl: '/files/red.jpg',
      }),
      validatedLine({
        productId: P2,
        productName: 'تیشرت نخی',
        nameEn: 'Cotton tee',
        unitPrice: 150000,
        requestedQuantity: 1,
        availableStock: 0,
        lineTotal: 0,
        isAvailable: false,
        issue: 'variant_unavailable',
        primaryImageUrl: null,
        variantId: 'v-blue-m',
        variantLabel: 'آبی / M',
        variantImageUrl: null,
      }),
    ]);

    signIn();
    renderOrderDetail();

    await user.click(await screen.findByRole('button', { name: 'تکرار سفارش' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe('/api/v1/storefront/{shopSlug}/cart/validate');
    expect(postMock.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        params: { path: { shopSlug: 'demo-shop' } },
        body: {
          items: [
            { productId: P1, quantity: 2, variantId: 'v-red-s' },
            { productId: P2, quantity: 1, variantId: 'v-blue-m' },
          ],
        },
      }),
    );

    await screen.findByText('۱ قلم به سبد خرید اضافه شد.');
    expect(screen.getByText('۱ قلم دیگر موجود نیست.')).toBeInTheDocument();

    const cart = readCart();
    expect(cart).toHaveLength(1);
    expect(cart[0]).toEqual(
      expect.objectContaining({
        productId: P1,
        name: 'تیشرت نخی',
        unitPrice: CURRENT_PRICE_P1,
        quantity: 2,
        stock: 9,
        imageUrl: '/files/tee.jpg',
        variantId: 'v-red-s',
        variantLabel: 'قرمز / S',
        variantImageUrl: '/files/red.jpg',
        variantOptions: [
          { name: 'رنگ', value: 'قرمز' },
          { name: 'سایز', value: 'S' },
        ],
      }),
    );
    // The vanished option is skipped, never downgraded to a plain product line.
    expect(cart.some((line) => line.productId === P2)).toBe(false);
  });
});
