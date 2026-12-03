import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * TASKS.md C4-5..C4-9 (chunk-4 wave C4-B) — merchant orders LIST surface.
 *
 * Covers the status tab strip (real `role="tab"` semantics, per-status counts
 * from the six cached `pageSize=1` queries, "All" from the unfiltered list
 * total, RTL arrow navigation with roving tabIndex), the two chip filter axes,
 * and the list-level states (skeleton, error + retry, filtered empty state).
 *
 * The expanded-row detail grid, receipt lightbox, payment decisions and the
 * optimistic status transitions live in `merchant-orders-detail.test.tsx`.
 *
 * Layout is never asserted (jsdom has no layout engine); the 360 px contract is
 * asserted through the strip containers' roles and their `snap-x`/
 * `overflow-x-auto` classes, which is what actually produces the horizontal
 * scroll on a narrow screen.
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

const getMock = vi.mocked(apiClient.GET);

function page<T>(items: T[], total: number) {
  return { items, total, page: 1, pageSize: 20 };
}

/** Query options the page sends to `GET /api/v1/merchant/orders`. */
type OrdersQueryOptions = { params?: { query?: { pageSize?: number; status?: string } } };

/** Per-status totals served to the six `pageSize=1` count queries (C4-A3). */
const COUNTS: Record<string, number> = {
  Pending: 3,
  Confirmed: 5,
  Preparing: 2,
  Shipped: 4,
  Delivered: 8,
  Cancelled: 1,
};

function mockApi() {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/orders') {
      return { data: page([orderSummary], 1), response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });
}

function mockApiWithCounts() {
  getMock.mockImplementation(async (path, options) => {
    if (path === '/api/v1/merchant/orders') {
      const query = (options as unknown as OrdersQueryOptions | undefined)?.params?.query;
      if (query?.pageSize === 1 && query.status) {
        return { data: page([], COUNTS[query.status] ?? 0), response: new Response() } as never;
      }
      return { data: page([orderSummary], 7), response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });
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

describe('MerchantOrdersPage (chunk-4 wave C4-B)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    setSession(session);
    getMock.mockReset();
    hapticMock.mockReset();
    clipboardMock.mockReset();
    clipboardMock.mockResolvedValue(true);
  });

  it('renders the status tabs with real counts and full tab semantics', async () => {
    mockApiWithCounts();
    renderPage();

    // Await the data first: the counts render only once their queries resolve.
    await screen.findByText('#۱۰۴۲');
    const tablist = await screen.findByRole('tablist', { name: 'فیلتر وضعیت پردازش سفارش' });
    expect(tablist).toHaveClass('overflow-x-auto', 'no-scrollbar');
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs).toHaveLength(7);

    // "All" is selected by default; its count is the unfiltered list's total.
    const allTab = within(tablist).getByRole('tab', { name: 'همه ۷' });
    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(allTab).toHaveAttribute('tabindex', '0');

    // Per-status counts come from the six real count queries (Persian digits).
    const pendingTab = within(tablist).getByRole('tab', { name: 'در انتظار تأیید ۳' });
    expect(pendingTab).toHaveAttribute('aria-selected', 'false');
    expect(pendingTab).toHaveAttribute('tabindex', '-1');
    expect(within(tablist).getByRole('tab', { name: 'تأیید شده ۵' })).toBeInTheDocument();
    expect(within(tablist).getByRole('tab', { name: 'در حال آماده‌سازی ۲' })).toBeInTheDocument();
    expect(within(tablist).getByRole('tab', { name: 'ارسال شده ۴' })).toBeInTheDocument();
    expect(within(tablist).getByRole('tab', { name: 'تحویل شده ۸' })).toBeInTheDocument();
    expect(within(tablist).getByRole('tab', { name: 'لغو شده ۱' })).toBeInTheDocument();

    // The single tabpanel is labelled by its ACTIVE tab (D-C5-3): the tabs own the
    // state, and every tab points at the one panel it controls.
    for (const tab of tabs) {
      expect(tab).toHaveAttribute('aria-controls', 'orders-status-panel');
    }
    expect(allTab).toHaveAttribute('id', 'orders-tab-all');
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAttribute('id', 'orders-status-panel');
    expect(panel).toHaveAttribute('aria-labelledby', 'orders-tab-all');
    expect(panel).not.toHaveAttribute('aria-label');
    expect(panel).toHaveAccessibleName('همه ۷');
  });

  it('drives the server query from tab selection and moves selection with RTL arrows', async () => {
    const user = userEvent.setup();
    mockApiWithCounts();
    renderPage();

    const tablist = await screen.findByRole('tablist', { name: 'فیلتر وضعیت پردازش سفارش' });
    await screen.findByText('#۱۰۴۲');

    await user.click(within(tablist).getByRole('tab', { name: 'در انتظار تأیید ۳' }));
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/api/v1/merchant/orders', {
        params: { query: { page: 1, pageSize: 20, status: 'Pending' } },
      });
    });
    const pendingTab = within(tablist).getByRole('tab', { name: 'در انتظار تأیید ۳' });
    expect(pendingTab).toHaveAttribute('aria-selected', 'true');
    expect(pendingTab).toHaveAttribute('tabindex', '0');
    // The panel follows the active tab: its id is the selected tab's id.
    const statusPanel = screen.getByRole('tabpanel');
    expect(statusPanel).toHaveAttribute('aria-labelledby', 'orders-tab-Pending');
    expect(statusPanel).toHaveAccessibleName('در انتظار تأیید ۳');
    // The "All" tab keeps the unfiltered total while a status tab is active.
    expect(within(tablist).getByRole('tab', { name: 'همه ۷' })).toBeInTheDocument();

    // Persian is RTL: ArrowLeft is "forward", and focus moves with activation.
    await user.keyboard('{ArrowLeft}');
    const confirmedTab = within(tablist).getByRole('tab', { name: 'تأیید شده ۵' });
    expect(confirmedTab).toHaveAttribute('aria-selected', 'true');
    expect(confirmedTab).toHaveAttribute('tabindex', '0');
    expect(pendingTab).toHaveAttribute('aria-selected', 'false');
    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/api/v1/merchant/orders', {
        params: { query: { page: 1, pageSize: 20, status: 'Confirmed' } },
      });
    });

    // ArrowRight walks back to the previous tab.
    await user.keyboard('{ArrowRight}');
    expect(pendingTab).toHaveAttribute('aria-selected', 'true');
  });

  it('renders a failed count query without a number and never blocks the list', async () => {
    getMock.mockImplementation(async (path, options) => {
      if (path === '/api/v1/merchant/orders') {
        const query = (options as unknown as OrdersQueryOptions | undefined)?.params?.query;
        if (query?.pageSize === 1) {
          throw new Error('count endpoint down');
        }
        return { data: page([orderSummary], 7), response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();

    const tablist = await screen.findByRole('tablist', { name: 'فیلتر وضعیت پردازش سفارش' });
    // The tab renders its label only — never a fabricated zero (C4-A3).
    const pendingTab = await within(tablist).findByRole('tab', { name: 'در انتظار تأیید' });
    expect(pendingTab.textContent).toBe('در انتظار تأیید');

    // And the list is unaffected by the failed count query.
    expect(await screen.findByText('#۱۰۴۲')).toBeInTheDocument();
  });

  it('puts the payment filter in a snapping chip row that scrolls at 360 px', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await screen.findByRole('button', { name: 'جزئیات' });

    // D-C5-1: the count-bearing tab strip is the ONLY status control; the old
    // duplicate status chip row must not come back.
    expect(screen.queryByRole('group', { name: 'فیلتر وضعیت پردازش سفارش' })).toBeNull();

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
  });

  it('keeps fulfilment and payment status on two separately labelled row axes', async () => {
    mockApi();
    renderPage();
    await screen.findByText('#۱۰۴۲');

    expect(screen.getAllByText('وضعیت پردازش').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('وضعیت پرداخت').length).toBeGreaterThanOrEqual(1);
    // "در انتظار تأیید" is the fulfilment status, the receipt text is the payment status.
    expect(screen.getAllByText('در انتظار تأیید').length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText('فیش ارسال‌شده (در انتظار بررسی)').length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('renders EmptyState when a status tab matches no orders', async () => {
    const user = userEvent.setup();
    // The payment chips are derived from the page's own rows, so they can never
    // select themselves into an empty set; the empty-filter case that really
    // occurs is a status tab whose server page is empty (C4-A3).
    getMock.mockImplementation(async (path, options) => {
      if (path === '/api/v1/merchant/orders') {
        const query = (options as unknown as OrdersQueryOptions | undefined)?.params?.query;
        if (query?.pageSize === 1 && query.status) {
          // A real server zero for Delivered — the tab shows ۰, not a blank.
          const total = query.status === 'Delivered' ? 0 : (COUNTS[query.status] ?? 0);
          return { data: page([], total), response: new Response() } as never;
        }
        if (query?.status === 'Delivered') {
          return { data: page([], 0), response: new Response() } as never;
        }
        return { data: page([orderSummary], 2), response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();

    const tablist = await screen.findByRole('tablist', { name: 'فیلتر وضعیت پردازش سفارش' });
    await screen.findByText('#۱۰۴۲');
    await user.click(within(tablist).getByRole('tab', { name: 'تحویل شده ۰' }));

    expect(await screen.findByText('چیزی پیدا نشد')).toBeInTheDocument();
    expect(screen.getByText('سفارشی با این فیلتر پیدا نشد.')).toBeInTheDocument();
    expect(screen.queryByText('#۱۰۴۲')).toBeNull();
  });

  it('renders ErrorState with retry when the list query fails', async () => {
    const user = userEvent.setup();
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        throw new Error('list endpoint down');
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();

    // The app retries once before surfacing the error, hence the wider timeout.
    const retry = await screen.findByRole('button', { name: 'تلاش مجدد' }, { timeout: 3000 });
    const callsBeforeRetry = getMock.mock.calls.length;
    await user.click(retry);

    await waitFor(() => {
      expect(getMock.mock.calls.length).toBeGreaterThan(callsBeforeRetry);
    });
  });

  it('renders an announced skeleton group while the list loads', () => {
    getMock.mockImplementation(() => new Promise(() => {}) as never);
    renderPage();

    const status = screen.getByRole('status', { name: 'در حال بارگذاری...' });
    expect(status).toHaveAttribute('aria-busy', 'true');
  });
});
