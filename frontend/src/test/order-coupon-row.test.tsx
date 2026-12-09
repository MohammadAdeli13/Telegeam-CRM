import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { StorefrontOrderDetailPage } from '@/features/storefront/StorefrontOrderDetailPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatMoney } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.3.0-b4 W3 — the «کد تخفیف» invoice row on both order-detail surfaces
 * (request §5.8): the row renders (code + −amount, isolated and tabular) only
 * when `OrderDetailDto.couponCode` is present, and is absent for `null` — in
 * light and dark, through the same localized `orders.coupon` label.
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

const storefrontShop = {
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
  cardNumber: '6037991122334455',
  cardHolderName: 'سارا محمدی',
  bankName: 'بانک ملی',
  paymentExpiryMinutes: 60,
  miniAppUrl: null,
};

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
};

const merchantSession = {
  accessToken: 'header.payload.signature-for-tests',
  expiresAt: '2099-01-01T00:00:00Z',
  user: {
    id: '00000000-0000-0000-0000-000000000001',
    telegramUserId: 1001,
    username: 'noor',
    firstName: 'Noor',
    lastName: null,
    languageCode: 'fa',
  },
  tenants: [activeTenant],
  activeTenant,
} as unknown as StoredSession;

const ORDER_ID = 'abcdef12-3456-7890-abcd-ef1234567890';

function baseOrder() {
  return {
    id: ORDER_ID,
    orderNumber: 1001,
    customerId: '22222222-2222-2222-2222-222222222222',
    customerDisplayName: 'سارا محمدی',
    status: 'Confirmed',
    subtotalAmount: 240000,
    shippingAmount: 50000,
    totalAmount: 230000,
    currency: 'IRT',
    shippingMethodNameSnapshot: 'پست پیشتاز',
    isShippingPayAtDestination: false,
    recipientName: 'سارا محمدی',
    recipientPhone: '+155****0001',
    shippingProvince: 'تهران',
    shippingCity: 'تهران',
    shippingAddressSnapshot: 'خیابان ولیعصر، پلاک ۱۲',
    shippingPostalCode: '1234567890',
    paymentMethod: 'CardToCard',
    paymentStatus: 'Verified',
    receiptUrl: '/files/receipt-1.jpg',
    receiptSubmittedAt: '2026-11-19T10:00:00Z',
    paymentVerifiedAt: '2026-11-19T11:00:00Z',
    paymentRejectionReason: null,
    paymentExpiresAt: null,
    carrierName: 'پست پیشتاز',
    trackingCode: '12345678901234567890',
    shippedAt: null,
    note: null,
    placedAt: '2026-11-19T09:00:00Z',
    rowVersion: 1,
    items: [
      {
        id: 'item-1',
        productId: '00000000-0000-0000-0000-000000000101',
        productNameSnapshot: 'قهوه اسپرسو',
        unitPrice: 120000,
        quantity: 2,
        lineTotal: 240000,
      },
    ],
    statusHistory: [
      {
        id: 'hist-1',
        fromStatus: null,
        toStatus: 'Pending',
        actorUserId: null,
        actorRole: 'Customer',
        reason: null,
        occurredAt: '2026-11-19T09:00:00Z',
      },
      {
        id: 'hist-2',
        fromStatus: 'Pending',
        toStatus: 'Confirmed',
        actorUserId: null,
        actorRole: 'System',
        reason: 'payment_verified',
        occurredAt: '2026-11-19T11:00:00Z',
      },
    ],
  };
}

const couponedOrder = { ...baseOrder(), couponCode: 'NOWRUZ25', couponDiscountAmount: 60000 };
const plainOrder = { ...baseOrder(), couponCode: null, couponDiscountAmount: 0 };

const getMock = vi.mocked(apiClient.GET);

function LayoutStub() {
  return <Outlet context={storefrontShop} />;
}

function signInAsBuyer() {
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

function renderStorefrontOrderDetail(order: Record<string, unknown>) {
  getMock.mockImplementation(async () => {
    return { data: order, response: new Response() } as never;
  });

  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[`/s/demo-shop/orders/${ORDER_ID}`]}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<LayoutStub />}>
              <Route path="orders/:orderId" element={<StorefrontOrderDetailPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

function renderMerchantOrders(detail: Record<string, unknown>) {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/orders') {
      // Also serves the six pageSize=1 status-count queries — the list is the
      // same scope, so the counts stay consistent.
      return {
        data: {
          items: [
            {
              id: ORDER_ID,
              orderNumber: 1001,
              customerId: '22222222-2222-2222-2222-222222222222',
              customerDisplayName: 'سارا محمدی',
              status: 'Confirmed',
              subtotalAmount: 240000,
              shippingAmount: 50000,
              totalAmount: 230000,
              currency: 'IRT',
              paymentMethod: 'CardToCard',
              paymentStatus: 'Verified',
              shippingCity: 'تهران',
              carrierName: 'پست پیشتاز',
              trackingCode: '12345678901234567890',
              note: null,
              placedAt: '2026-11-19T09:00:00Z',
              rowVersion: 1,
            },
          ],
          total: 1,
          page: 1,
          pageSize: 20,
        },
        response: new Response(),
      } as never;
    }
    if (path === '/api/v1/merchant/orders/{id}') {
      return { data: detail, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/orders/{id}/history') {
      return { data: [], response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });

  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/orders']}>
        <MerchantOrdersPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

describe('storefront order detail coupon row (v0.3.0-b4 W3)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    getMock.mockReset();
  });

  it('renders the coupon row with the code and the −amount when a coupon was used', async () => {
    signInAsBuyer();
    renderStorefrontOrderDetail(couponedOrder);

    await screen.findByRole('heading', { level: 1 });

    const summary = screen.getByText('مبلغ کل').closest('dl') as HTMLElement;
    const row = within(summary).getByText('کد تخفیف').closest('div') as HTMLElement;
    expect(row).toHaveTextContent('NOWRUZ25');
    expect(row).toHaveTextContent(`−${formatMoney(60000, 'IRT', 'fa')}`);
    // The code is an LTR-isolated run; the money run is its own <bdi>.
    expect(within(row).getByText('NOWRUZ25').closest('bdi')).toHaveAttribute('dir', 'ltr');
    expect(row.querySelector('bdi.tabular-nums, bdi')).not.toBeNull();
  });

  it('renders no coupon row when the order has no coupon', async () => {
    signInAsBuyer();
    renderStorefrontOrderDetail(plainOrder);

    await screen.findByRole('heading', { level: 1 });

    const summary = screen.getByText('مبلغ کل').closest('dl') as HTMLElement;
    expect(within(summary).queryByText('کد تخفیف')).not.toBeInTheDocument();
  });
});

describe('merchant order detail coupon row (v0.3.0-b4 W3)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    setSession(merchantSession);
    getMock.mockReset();
  });

  it('renders the coupon row inside the expanded invoice block', async () => {
    const user = userEvent.setup();
    renderMerchantOrders(couponedOrder);

    await user.click(await screen.findByRole('button', { name: 'جزئیات' }));

    // The invoice block keeps its subtotal/shipping rows and gains the coupon row.
    expect(await screen.findByText('جمع کالاها')).toBeInTheDocument();
    const couponLabel = screen.getAllByText('کد تخفیف')[0] as HTMLElement;
    const row = couponLabel.closest('div') as HTMLElement;
    expect(row).toHaveTextContent('NOWRUZ25');
    expect(row).toHaveTextContent(`−${formatMoney(60000, 'IRT', 'fa')}`);
  });

  it('renders no coupon row when the order has no coupon', async () => {
    const user = userEvent.setup();
    renderMerchantOrders(plainOrder);

    await user.click(await screen.findByRole('button', { name: 'جزئیات' }));

    expect(await screen.findByText('جمع کالاها')).toBeInTheDocument();
    expect(screen.queryByText('کد تخفیف')).not.toBeInTheDocument();
  });
});
