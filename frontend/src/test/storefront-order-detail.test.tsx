import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { StorefrontOrderDetailPage } from '@/features/storefront/StorefrontOrderDetailPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { formatMoney, formatOrderCode } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard } from '@/shared/lib/telegram';

/**
 * Wave 2B — order tracking (`TASKS.md` row 2.6).
 *
 * The order number only ever comes from `formatOrderCode`, every amount from
 * `formatMoney(order.currency)`, the tracking code is copied through the shared clipboard
 * helper, and the read-only tracker marks the stage the real status maps to.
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
    copyTextToClipboard: vi.fn(async () => true),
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
  cardNumber: '6037991122334455',
  cardHolderName: 'سارا محمدی',
  bankName: 'بانک ملی',
  miniAppUrl: null,
};

const trackingCode = '12345678901234567890';

const order = {
  id: 'abcdef12-3456-7890-abcd-ef1234567890',
  orderNumber: 1001,
  customerId: '22222222-2222-2222-2222-222222222222',
  customerDisplayName: 'سارا محمدی',
  status: 'Shipped',
  subtotalAmount: 240000,
  shippingAmount: 50000,
  totalAmount: 290000,
  currency: 'IRT',
  shippingMethodNameSnapshot: 'پست پیشتاز',
  isShippingPayAtDestination: false,
  recipientName: 'سارا محمدی',
  recipientPhone: '+15550000001',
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
  trackingCode,
  shippedAt: '2026-11-20T10:00:00Z',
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
      actorRole: 'MerchantOwner',
      reason: 'payment_verified',
      occurredAt: '2026-11-19T11:00:00Z',
    },
    {
      id: 'hist-3',
      fromStatus: 'Confirmed',
      toStatus: 'Shipped',
      actorUserId: null,
      actorRole: 'MerchantOwner',
      reason: 'تحویل به پست شد',
      occurredAt: '2026-11-20T10:00:00Z',
    },
  ],
};

const getMock = vi.mocked(apiClient.GET);
const copyMock = vi.mocked(copyTextToClipboard);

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

function renderOrderDetail(state?: unknown) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter
        initialEntries={[{ pathname: `/s/demo-shop/orders/${order.id}`, state }]}
      >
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

describe('StorefrontOrderDetailPage (v0.2.5 Wave 2B)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    getMock.mockReset();
    copyMock.mockClear();
    copyMock.mockImplementation(async () => true);

    getMock.mockImplementation(
      async () =>
        ({
          data: order,
          response: new Response(),
        }) as never,
    );
  });

  it('renders the order number through formatOrderCode in the #1001 style', async () => {
    signIn();
    renderOrderDetail();

    const heading = await screen.findByRole('heading', { level: 1 });
    const code = formatOrderCode(order.id, order.orderNumber, 'fa');

    // `useGrouping: false` ⇒ ۱۰۰۱, never ۱٬۰۰۱.
    expect(code).toBe('۱۰۰۱');
    expect(heading.textContent).toContain(code);
    expect(heading.textContent).toContain('#');
    expect(heading.className).toContain('tabular-nums');

    // Regression pin (chunk 3 CI): the `aria-label` overrides the element text in the
    // accessible-name computation, so the `#` must be part of the label itself. Building it
    // as label-word + bare digits made the name "سفارش ۱۰۰۱" / "Order 1001" and broke the
    // e2e locator `/^Order #\d+$/`. The visible text is asserted above, the name here.
    expect(screen.getByRole('heading', { level: 1, name: `سفارش #${code}` })).toBe(heading);
  });

  it('formats every amount with order.currency', async () => {
    signIn();
    renderOrderDetail();

    await screen.findByRole('heading', { level: 1 });

    // Total, item line and unit price are all `formatMoney(order.currency)` output.
    expect(
      screen.getAllByText(formatMoney(order.totalAmount, order.currency, 'fa')).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText(formatMoney(240000, order.currency, 'fa')).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('290000')).toBeNull();
  });

  // W5-2 — the order snapshot's `recipientPhone` is nullable; the recipient line renders
  // the phone run only when it is a non-empty string.
  it('renders the recipient phone only when the order snapshot carries one (W5-2)', async () => {
    signIn();
    renderOrderDetail();

    await screen.findByRole('heading', { level: 1 });

    const recipientLine = screen.getByText(
      (_, element) =>
        element?.tagName === 'P' && element.textContent?.startsWith('گیرنده') === true,
    );
    expect(recipientLine).toHaveTextContent('سارا محمدی');
    expect(recipientLine).toHaveTextContent(order.recipientPhone);
  });

  it('omits the recipient phone run when the order snapshot phone is null (W5-2)', async () => {
    getMock.mockImplementation(
      async () =>
        ({
          data: { ...order, recipientPhone: null },
          response: new Response(),
        }) as never,
    );

    signIn();
    renderOrderDetail();

    await screen.findByRole('heading', { level: 1 });

    const recipientLine = screen.getByText(
      (_, element) =>
        element?.tagName === 'P' && element.textContent?.startsWith('گیرنده') === true,
    );
    expect(recipientLine).toHaveTextContent('سارا محمدی');
    expect(recipientLine).not.toHaveTextContent(order.recipientPhone);
    expect(screen.queryByText(order.recipientPhone)).toBeNull();
    // Structural pin, not just text absence: an unconditional `{order.recipientPhone}` would
    // render an empty run here and still satisfy the assertions above (M1).
    expect(recipientLine.querySelector('span.tabular-nums')).toBeNull();
    expect(recipientLine.textContent?.trim()).toBe('گیرنده: سارا محمدی');
  });

  it('marks the stage the real status maps to as the current step', async () => {
    signIn();
    renderOrderDetail();

    const timeline = await screen.findByRole('list', { name: 'روند سفارش' });
    const steps = within(timeline).getAllByRole('listitem');

    expect(steps).toHaveLength(4);
    expect(steps.map((step) => step.getAttribute('data-stage'))).toEqual([
      'placed',
      'processing',
      'shipped',
      'delivered',
    ]);
    // Shipped ⇒ placed and processing are done, delivery is still upcoming.
    expect(steps.map((step) => step.getAttribute('data-stage-state'))).toEqual([
      'done',
      'done',
      'current',
      'upcoming',
    ]);
    expect(
      steps
        .filter((step) => step.getAttribute('aria-current') === 'step')
        .map((step) => step.getAttribute('data-stage')),
    ).toEqual(['shipped']);
    expect(timeline.textContent).toContain('ارسال');
    expect(timeline.textContent).toContain('مرحله فعلی');
    // No raw English status anywhere in the tracker.
    expect(timeline.textContent).not.toContain('Shipped');
  });

  it('copies the postal tracking code with the shared clipboard helper', async () => {
    const user = userEvent.setup();
    signIn();
    renderOrderDetail();

    const copyButton = await screen.findByRole('button', { name: 'کپی کد رهگیری' });
    await user.click(copyButton);

    expect(copyMock).toHaveBeenCalledWith(trackingCode);
    expect(await screen.findByRole('button', { name: 'کپی کد رهگیری' })).toHaveTextContent(
      'کد رهگیری کپی شد',
    );
  });

  it('opens the payment receipt in the LightboxImage', async () => {
    const user = userEvent.setup();
    signIn();
    renderOrderDetail();

    const receipt = await screen.findByRole('button', {
      name: 'مشاهده تصویر فیش در اندازه کامل',
    });
    await user.click(receipt);

    const dialog = screen.getByRole('dialog', { name: 'تصویر فیش واریزی' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('1 / 1', { selector: '[aria-live="polite"]' })).toBeInTheDocument();
  });

  it('labels the creation row "order placed" when the API omits fromStatus', async () => {
    const user = userEvent.setup();
    signIn();

    // The API serialises with `DefaultIgnoreCondition = WhenWritingNull`, so the creation
    // row arrives with no `fromStatus` key at all (undefined — not the explicit `null` the
    // DTO type declares). The auto-confirm row keeps its `reason`.
    getMock.mockImplementation(
      async () =>
        ({
          data: {
            ...order,
            status: 'Confirmed',
            statusHistory: [
              {
                id: 'hist-1',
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
                actorRole: 'MerchantOwner',
                reason: 'auto_confirmed',
                occurredAt: '2026-11-19T11:00:00Z',
              },
            ],
          },
          response: new Response(),
        }) as never,
    );

    renderOrderDetail();

    const historyTitle = await screen.findByRole('heading', {
      level: 2,
      name: 'تاریخچه وضعیت',
    });
    const disclosure = historyTitle.closest('details');
    expect(disclosure).not.toBeNull();
    const summary = (disclosure as HTMLElement).querySelector('summary');
    expect(summary).not.toBeNull();
    // 3.4 — the row is a disclosure, so it now carries the same chevron as the merchant
    // panel instead of hiding the affordance behind hover/instinct.
    expect(summary?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    await user.click(summary as HTMLElement);

    const rows = within(disclosure as HTMLElement).getAllByRole('listitem');
    expect(rows).toHaveLength(2);

    // Creation row: no previous status ⇒ the explanatory note must still render.
    // Auto-confirm row: reason path unchanged.
    const rowNotes = rows.map((row) => row.querySelector('p')?.textContent ?? null);
    expect(rowNotes).toEqual(['سفارش ثبت شد', 'سفارش خودکار تأیید شد']);
  });

  // W4-2 — when the cart's receipt upload half fails, the order page is still reached
  // and the inline alert explains how to recover. The re-upload block stays untouched.
  it('explains a failed receipt upload and keeps the re-upload form as the recovery path', async () => {
    getMock.mockImplementation(
      async () =>
        ({
          data: {
            ...order,
            status: 'Pending',
            paymentStatus: 'AwaitingReceipt',
            receiptUrl: null,
            receiptSubmittedAt: null,
            paymentVerifiedAt: null,
            paymentExpiresAt: '2099-01-01T00:00:00Z',
          },
          response: new Response(),
        }) as never,
    );

    signIn();
    renderOrderDetail({ receiptUploadFailed: true });

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'سفارش ثبت شد اما ارسال تصویر فیش انجام نشد؛ دوباره از همین صفحه فیش را بارگذاری کنید.',
    );
    // The recovery path is unchanged: the receipt form is rendered below the alert.
    expect(screen.getByRole('button', { name: 'ارسال فیش واریزی' })).toBeInTheDocument();
  });
});
