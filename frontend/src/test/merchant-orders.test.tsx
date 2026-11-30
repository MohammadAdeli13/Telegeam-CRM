import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatMoney, formatOrderCode } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * TASKS.md row 3.10 — merchant orders: receipt review, two status axes, filters.
 *
 * Layout is never asserted (jsdom has no layout engine); the 360 px contract is
 * asserted through the chip container's roles and its `snap-x`/`overflow-x-auto`
 * classes, which is what actually produces the horizontal scroll on a narrow screen.
 */

const { hapticMock, clipboardMock } = vi.hoisted(() => ({
  hapticMock: vi.fn(),
  clipboardMock: vi.fn(),
}));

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
    copyTextToClipboard: clipboardMock,
    triggerHaptic: hapticMock,
  };
});

const ORDER_ID = '11111111-1111-1111-1111-111111111111';

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'نور گالری',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: 'https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_noor-gallery',
};

const session = {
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

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const orderSummary = {
  id: ORDER_ID,
  orderNumber: 1042,
  customerId: '00000000-0000-0000-0000-0000000000aa',
  customerDisplayName: 'سارا محمدی',
  status: 'Pending',
  subtotalAmount: 850_000,
  shippingAmount: 50_000,
  totalAmount: 900_000,
  currency: 'IRT',
  paymentMethod: 'CardToCard',
  paymentStatus: 'ReceiptSubmitted',
  shippingCity: 'تهران',
  carrierName: null,
  trackingCode: null,
  note: null,
  placedAt: '2026-11-29T09:30:00Z',
  rowVersion: '1',
};

const orderDetail = {
  ...orderSummary,
  shippingMethodNameSnapshot: 'پست پیشتاز',
  isShippingPayAtDestination: false,
  recipientName: 'سارا محمدی',
  recipientPhone: '09121234567',
  shippingProvince: 'تهران',
  shippingAddressSnapshot: 'خیابان ولیعصر، پلاک ۱۲',
  shippingPostalCode: '1234567890',
  receiptUrl: '/receipts/1042.jpg',
  receiptSubmittedAt: '2026-11-29T10:00:00Z',
  paymentVerifiedAt: null,
  paymentRejectionReason: null,
  paymentExpiresAt: null,
  shippedAt: null,
  items: [
    {
      id: '00000000-0000-0000-0000-0000000000b1',
      productId: '00000000-0000-0000-0000-0000000000b2',
      productNameSnapshot: 'کفش چرم',
      unitPrice: 850_000,
      quantity: 1,
      lineTotal: 850_000,
    },
  ],
  statusHistory: [
    {
      id: '00000000-0000-0000-0000-0000000000c1',
      fromStatus: null,
      toStatus: 'Pending',
      actorUserId: null,
      actorRole: 'Customer',
      reason: null,
      occurredAt: '2026-11-29T09:30:00Z',
    },
  ],
};

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

function page<T>(items: T[], total: number) {
  return { items, total, page: 1, pageSize: 20 };
}

function mockApi() {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/orders') {
      return { data: page([orderSummary], 1), response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/orders/{id}') {
      return { data: orderDetail, response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });
  postMock.mockImplementation(
    async () => ({ data: orderDetail, response: new Response() }) as never,
  );
}

function renderPage() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/orders']}>
        <MerchantOrdersPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** Opens the detail modal of the only order in the fixture. */
async function openDetail(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'جزئیات' }));
  await screen.findByRole('button', { name: 'مشاهده تصویر فیش در اندازه کامل' });
}

describe('MerchantOrdersPage (v0.2.5 Wave 3C)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    setSession(session);
    getMock.mockReset();
    postMock.mockReset();
    hapticMock.mockReset();
    clipboardMock.mockReset();
    clipboardMock.mockResolvedValue(true);
  });

  it('opens the receipt in the lightbox with a counter and closes it on Escape', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await openDetail(user);

    await user.click(
      screen.getByRole('button', { name: 'مشاهده تصویر فیش در اندازه کامل' }),
    );

    const lightbox = await screen.findByRole('dialog', { name: 'تصویر فیش واریزی' });
    expect(lightbox).toHaveAttribute('aria-modal', 'true');

    const counter = screen.getByText('1 / 1');
    expect(counter).toHaveAttribute('aria-live', 'polite');
    expect(counter).toHaveClass('tabular-nums');

    expect(within(lightbox).getByAltText('تصویر فیش واریزی')).toHaveAttribute(
      'src',
      '/receipts/1042.jpg',
    );

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'تصویر فیش واریزی' })).toBeNull();
    });
  });

  it('renders a bank-verification banner with the formatted amount and order number', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await openDetail(user);

    const banner = screen.getByRole('status');
    expect(banner).toHaveTextContent(formatMoney(900_000, 'IRT', 'fa'));
    expect(banner).toHaveTextContent(`#${formatOrderCode(ORDER_ID, 1042, 'fa')}`);
    expect(banner).toHaveTextContent('مبلغ واریز');
    expect(banner).toHaveTextContent('زمان ارسال فیش');

    const amount = within(banner).getByText(formatMoney(900_000, 'IRT', 'fa'));
    expect(amount).toHaveClass('tabular-nums');
  });

  it('keeps fulfilment and payment status on two separately labelled axes', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await openDetail(user);

    expect(screen.getAllByText('وضعیت پردازش').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('وضعیت پرداخت').length).toBeGreaterThanOrEqual(1);
    // "در انتظار تأیید" is the fulfilment status, the receipt text is the payment status.
    expect(screen.getAllByText('در انتظار تأیید').length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText('فیش ارسال‌شده (در انتظار بررسی)').length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('approves the payment through the existing handler with approve=true and no reason', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await openDetail(user);

    await user.click(screen.getByRole('button', { name: 'تأیید پرداخت' }));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/orders/{id}/payment-decision', {
        params: { path: { id: ORDER_ID } },
        body: { approve: true, reason: null },
      });
    });
    expect(hapticMock).toHaveBeenCalledWith('success');
  });

  it('rejects the receipt through the reason flow with approve=false', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await openDetail(user);

    await user.type(screen.getByLabelText('دلیل رد فیش (اختیاری)'), 'مبلغ ناقص است');
    await user.click(screen.getByRole('button', { name: 'رد فیش' }));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/orders/{id}/payment-decision', {
        params: { path: { id: ORDER_ID } },
        body: { approve: false, reason: 'مبلغ ناقص است' },
      });
    });
  });

  it('puts the status and payment filters in snapping chip rows that scroll at 360 px', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await screen.findByRole('button', { name: 'جزئیات' });

    const statusGroup = screen.getByRole('group', { name: 'فیلتر وضعیت پردازش سفارش' });
    expect(statusGroup).toHaveClass('snap-x', 'overflow-x-auto', 'no-scrollbar');
    expect(statusGroup).toHaveAttribute('tabindex', '0');
    expect(within(statusGroup).getAllByRole('radio')).toHaveLength(7);

    const paymentGroup = screen.getByRole('group', { name: 'فیلتر وضعیت پرداخت' });
    expect(paymentGroup).toHaveClass('snap-x', 'overflow-x-auto', 'no-scrollbar');
    expect(within(paymentGroup).getAllByRole('radio')).toHaveLength(2);

    // The payment axis says out loud that it only narrows this page.
    await user.click(
      within(paymentGroup).getByRole('radio', { name: 'فیش ارسال‌شده (در انتظار بررسی)' }),
    );
    expect(screen.getByText(/همین صفحه را محدود/)).toBeInTheDocument();
    expect(
      within(paymentGroup).getByRole('radio', { name: 'فیش ارسال‌شده (در انتظار بررسی)' }),
    ).toHaveAttribute('aria-checked', 'true');

    // The fulfilment filter still drives the server query (unchanged query key).
    await user.click(within(statusGroup).getByRole('radio', { name: 'تأیید شده' }));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/api/v1/merchant/orders', {
        params: { query: { page: 1, pageSize: 20, status: 'Confirmed' } },
      });
    });
  });

  it('labels the creation row "order placed" when the API omits fromStatus', async () => {
    const user = userEvent.setup();

    // The API serialises with `DefaultIgnoreCondition = WhenWritingNull`, so the creation
    // row arrives with no `fromStatus` key at all (undefined — not the explicit `null` the
    // generated DTO type declares). The auto-confirm row keeps its `reason`.
    const detailWithOmittedFromStatus = {
      ...orderDetail,
      status: 'Confirmed',
      statusHistory: [
        {
          id: '00000000-0000-0000-0000-0000000000c1',
          toStatus: 'Pending',
          actorUserId: null,
          actorRole: 'Customer',
          reason: null,
          occurredAt: '2026-11-29T09:30:00Z',
        },
        {
          id: '00000000-0000-0000-0000-0000000000c2',
          fromStatus: 'Pending',
          toStatus: 'Confirmed',
          actorUserId: null,
          actorRole: 'MerchantOwner',
          reason: 'auto_confirmed',
          occurredAt: '2026-11-29T09:31:00Z',
        },
      ],
    };

    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return {
          data: page([{ ...orderSummary, status: 'Confirmed' }], 1),
          response: new Response(),
        } as never;
      }
      if (path === '/api/v1/merchant/orders/{id}') {
        return { data: detailWithOmittedFromStatus, response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    renderPage();
    await openDetail(user);

    const timelineTitle = screen.getByRole('heading', { level: 3, name: 'تاریخچه وضعیت' });
    const timeline = timelineTitle.nextElementSibling;
    expect(timeline?.tagName).toBe('OL');

    const rows = within(timeline as HTMLElement).getAllByRole('listitem');
    expect(rows).toHaveLength(2);

    // Creation row: no previous status ⇒ the explanatory note must still render.
    // Auto-confirm row: reason path unchanged.
    const rowNotes = rows.map((row) => row.querySelector('p')?.textContent ?? null);
    expect(rowNotes).toEqual(['سفارش ثبت شد', 'سفارش خودکار تأیید شد']);
  });

  it('renders an announced skeleton group while the list loads', () => {
    getMock.mockImplementation(() => new Promise(() => {}) as never);
    renderPage();

    const status = screen.getByRole('status', { name: 'در حال بارگذاری...' });
    expect(status).toHaveAttribute('aria-busy', 'true');
  });
});
