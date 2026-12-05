import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatDate, formatMoney } from '@/shared/lib/format';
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
 * W6-5 — rows are standalone cards: the `#code` (LTR-isolated) and the total
 * (isolated `<bdi>` run) bracket the top row, name/date/city are separate
 * isolated runs with a `whitespace-nowrap` date, and the two status axes share
 * one compact badge row with no repeated per-card headings. W6-2 — the paginator
 * is the only footer and renders nothing on a single page.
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
type OrdersListQuery = {
  page?: number;
  pageSize?: number;
  status?: string;
  customerId?: string;
  q?: string;
  paymentStatus?: string;
};

type OrdersQueryOptions = { params?: { query?: OrdersListQuery } };

/** Every `/merchant/orders` query the page has sent so far, in call order. */
function sentQueries(): OrdersListQuery[] {
  const queries: OrdersListQuery[] = [];
  for (const call of getMock.mock.calls) {
    const [path, options] = call as unknown as [string, OrdersQueryOptions | undefined];
    if (path !== '/api/v1/merchant/orders') {
      continue;
    }
    const query = options?.params?.query;
    if (query) {
      queries.push(query);
    }
  }
  return queries;
}

/** The list request only (the per-status counts and the total use `pageSize=1`). */
function sentListQueries(): OrdersListQuery[] {
  return sentQueries().filter((query) => query.pageSize !== 1);
}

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

  it('puts the payment filter in a snapping chip row and sends it to the server', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await screen.findByRole('button', { name: 'جزئیات' });

    // D-C5-1: the count-bearing tab strip is the ONLY status control; the old
    // duplicate status chip row must not come back.
    expect(screen.queryByRole('group', { name: 'فیلتر وضعیت پردازش سفارش' })).toBeNull();

    const paymentGroup = screen.getByRole('group', { name: 'فیلتر وضعیت پرداخت' });
    expect(paymentGroup).toHaveClass('snap-x', 'overflow-x-auto', 'no-scrollbar');

    // W6-6 — the chip set is the whole payment enum plus the «همه» reset chip:
    // the server decides which orders match, so the strip can never shrink to
    // "only what this page happens to contain".
    const chips = within(paymentGroup).getAllByRole('radio');
    expect(chips).toHaveLength(5);
    expect(within(paymentGroup).getByRole('radio', { name: 'در انتظار فیش' })).toBeInTheDocument();
    expect(
      within(paymentGroup).getByRole('radio', { name: 'فیش در انتظار بررسی' }),
    ).toBeInTheDocument();
    expect(within(paymentGroup).getByRole('radio', { name: 'پرداخت تأییدشده' })).toBeInTheDocument();
    expect(within(paymentGroup).getByRole('radio', { name: 'فیش ردشده' })).toBeInTheDocument();

    // W6-5/W6-6 — the shortened label fits one chip at 375 px, the deleted
    // `orders.paymentFilterScopeHint` line is gone for good, and the choice is a
    // request parameter instead of a page-local filter.
    await user.click(within(paymentGroup).getByRole('radio', { name: 'فیش در انتظار بررسی' }));
    expect(
      within(paymentGroup).getByRole('radio', { name: 'فیش در انتظار بررسی' }),
    ).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByText(/همین صفحه را محدود/)).toBeNull();
    expect(screen.getByText('#۱۰۴۲')).toBeInTheDocument();

    await waitFor(() => {
      expect(getMock).toHaveBeenCalledWith('/api/v1/merchant/orders', {
        params: { query: { page: 1, pageSize: 20, paymentStatus: 'ReceiptSubmitted' } },
      });
    });
  });

  it('never filters the server page client-side', async () => {
    const user = userEvent.setup();
    // The server answers with a `Verified` order while the `ReceiptSubmitted`
    // chip is selected — a page-local filter would hide it, the server one keeps
    // whatever the backend decided.
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return {
          data: page([{ ...orderSummary, paymentStatus: 'Verified' }], 1),
          response: new Response(),
        } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();
    await screen.findByText('#۱۰۴۲');

    await user.click(screen.getByRole('radio', { name: 'فیش در انتظار بررسی' }));

    expect(await screen.findByText('#۱۰۴۲')).toBeInTheDocument();
    expect(screen.queryByText('سفارشی با این فیلتر پیدا نشد.')).toBeNull();
  });

  it('debounces the search and sends the term as `q` once, at page 1', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await screen.findByText('#۱۰۴۲');

    const search = screen.getByRole('searchbox', { name: 'جست‌وجو' });
    // W8-9 — the input follows the page direction (no `dir="auto"`), and `text-start`
    // puts the placeholder + typed text next to the icon on the right in Persian.
    expect(search).not.toHaveAttribute('dir');
    expect(search).toHaveClass('text-start');
    // W7-8 — the shortened placeholder fits one line at 375 px.
    expect(search).toHaveAttribute('placeholder', 'جست‌وجوی سفارش…');

    await user.type(search, '۱۰۴۲');

    // The input is instant, the request is not: nothing carries a `q` yet.
    expect(sentListQueries().filter((query) => query.q)).toHaveLength(0);

    await waitFor(
      () => {
        const withTerm = sentListQueries().filter((query) => query.q);
        expect(withTerm).toHaveLength(1);
        expect(withTerm[0]).toEqual({ page: 1, pageSize: 20, q: '۱۰۴۲' });
      },
      { timeout: 2000 },
    );
  });

  it('clears the term from the ✕ button (44 px, only when non-empty)', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await screen.findByText('#۱۰۴۲');

    const search = screen.getByRole('searchbox', { name: 'جست‌وجو' });
    // No clear control while the field is empty.
    expect(screen.queryByRole('button', { name: 'پاک کردن جست‌وجو' })).toBeNull();

    await user.type(search, 'سارا');
    const clear = await screen.findByRole('button', { name: 'پاک کردن جست‌وجو' });
    expect(clear).toHaveClass('size-11');

    await user.click(clear);

    expect(search).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'پاک کردن جست‌وجو' })).toBeNull();
    await waitFor(() => {
      const listQueries = sentListQueries();
      const lastQuery = listQueries[listQueries.length - 1];
      expect(lastQuery?.q).toBeUndefined();
    });
  });

  it('composes status, paymentStatus and q in one server query', async () => {
    const user = userEvent.setup();
    mockApiWithCounts();
    renderPage();

    const tablist = await screen.findByRole('tablist', { name: 'فیلتر وضعیت پردازش سفارش' });
    await screen.findByText('#۱۰۴۲');

    await user.click(within(tablist).getByRole('tab', { name: 'در انتظار تأیید ۳' }));
    await user.click(screen.getByRole('radio', { name: 'فیش در انتظار بررسی' }));
    await user.type(screen.getByRole('searchbox', { name: 'جست‌وجو' }), '۱۰۴۲');

    await waitFor(
      () => {
        expect(getMock).toHaveBeenCalledWith('/api/v1/merchant/orders', {
          params: {
            query: {
              page: 1,
              pageSize: 20,
              status: 'Pending',
              paymentStatus: 'ReceiptSubmitted',
              q: '۱۰۴۲',
            },
          },
        });
      },
      { timeout: 2000 },
    );
  });

  it('renders each order as a standalone card with an isolated code/money top row', async () => {
    mockApi();
    renderPage();
    const code = await screen.findByText('#۱۰۴۲');

    // W6-5 / W6-2 — standalone cards in a spaced list: no `divide-y`, no
    // trailing hairline, no outer `Card p-0` wrapper.
    const list = screen.getByRole('list');
    expect(list).toHaveClass('space-y-3');
    expect(list.className).not.toContain('divide-y');
    const card = code.closest('li');
    expect(card).toHaveClass('rounded-control', 'border', 'border-border', 'bg-card', 'p-3');
    expect(document.querySelector('.divide-y')).toBeNull();

    // Order code: LTR + isolated so the `#` never drifts to the wrong edge.
    expect(code).toHaveAttribute('dir', 'ltr');
    expect(code).toHaveClass('tabular-nums', 'text-base', 'font-bold', 'text-primary-text');
    expect(code.className).toContain('[unicode-bidi:isolate]');

    // W7-7 — row 1 pairs the code with the total: both are fixed runs, so the
    // nine-digit amount can never squeeze anything else on this line.
    const row1 = code.closest('div');
    expect(row1).toHaveClass('flex', 'justify-between');
    expect(code).toHaveClass('shrink-0');

    // The total is its own nowrap run on the opposite side of row 1 and is never
    // `truncate`d, so it is always fully readable.
    const total = Array.from(card?.querySelectorAll('bdi') ?? []).find(
      (node) =>
        node.textContent === formatMoney(orderSummary.totalAmount, orderSummary.currency, 'fa'),
    );
    expect(total).toHaveClass('tabular-nums', 'whitespace-nowrap', 'text-base', 'font-bold');
    expect(total?.className).not.toContain('truncate');
    expect(total?.parentElement).toBe(row1);

    // W7-7 row 2 — name, date and city own their own full-width line.
    const name = Array.from(card?.querySelectorAll('bdi') ?? []).find(
      (node) => node.textContent === 'سارا محمدی',
    );
    expect(name).toBeDefined();
    const dateLine = name?.closest('p');
    expect(dateLine).not.toBeNull();
    expect(dateLine).not.toBe(row1);
    expect(dateLine).toHaveClass('flex-wrap', 'text-caption');
    const date = Array.from(dateLine?.querySelectorAll('span') ?? []).find(
      (node) => node.textContent === formatDate(orderSummary.placedAt, 'fa'),
    );
    expect(date).toHaveClass('tabular-nums', 'whitespace-nowrap');
  });

  it('keeps the same BiDi isolation in the English (LTR) locale', async () => {
    setAppLanguage('en');
    mockApi();
    renderPage();

    const code = await screen.findByText('#1042');
    expect(code).toHaveAttribute('dir', 'ltr');
    expect(code.className).toContain('[unicode-bidi:isolate]');

    const card = code.closest('li');
    const name = Array.from(card?.querySelectorAll('bdi') ?? []).find(
      (node) => node.textContent === 'سارا محمدی',
    );
    expect(name).toBeDefined();
    const date = Array.from(card?.querySelectorAll('span') ?? []).find(
      (node) => node.textContent === formatDate(orderSummary.placedAt, 'en'),
    );
    expect(date).toHaveClass('whitespace-nowrap');
  });

  it('pairs the two status badges on one bottom row and repeats no headings', async () => {
    mockApi();
    renderPage();
    const card = (await screen.findByText('#۱۰۴۲')).closest('li');
    if (!card) {
      throw new Error('order card not found');
    }

    // The tab strip above the list carries the axis labels; the row does not
    // repeat «وضعیت پردازش» / «وضعیت پرداخت» per card.
    expect(within(card).queryByText('وضعیت پردازش')).toBeNull();
    expect(within(card).queryByText('وضعیت پرداخت')).toBeNull();

    const fulfilment = within(card).getByText('در انتظار تأیید');
    const payment = within(card).getByText('فیش در انتظار بررسی');
    // Both labels live on the same bottom row (their nearest block ancestor is
    // the shared badge row) and each keeps its icon, so status is never
    // colour-alone.
    const badgeRow = fulfilment.closest('div');
    expect(badgeRow).toBe(payment.closest('div'));
    expect(badgeRow?.querySelectorAll('svg')).toHaveLength(2);
    expect(badgeRow).toHaveClass('whitespace-nowrap');

    // W7-7 row 3 — the disclosure toggle moved to the end of the same bottom
    // edge, keeps its 44 px `size-11` target and cannot be flex-shrunk there.
    const toggle = within(card).getByRole('button', { name: 'جزئیات' });
    expect(toggle).toHaveClass('size-11', 'shrink-0');
    const bottomRow = badgeRow?.parentElement;
    expect(bottomRow).not.toBeNull();
    expect(bottomRow).toHaveClass('flex', 'justify-between');
    expect(toggle.parentElement).toBe(bottomRow);
  });

  it('hides the paginator on a single page and shows it only for a longer list', async () => {
    mockApi();
    const first = renderPage();
    await screen.findByText('#۱۰۴۲');
    expect(screen.queryByRole('button', { name: 'قبلی' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'بعدی' })).toBeNull();
    first.unmount();

    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return { data: page([orderSummary], 45), response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();
    await screen.findByText('#۱۰۴۲');
    expect(screen.getByRole('button', { name: 'قبلی' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'بعدی' })).toBeEnabled();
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
