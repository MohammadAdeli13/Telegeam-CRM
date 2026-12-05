import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantDashboardPage } from '@/features/merchant/MerchantDashboardPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatMoney, formatNumber, formatOrderMoney } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * TASKS.md row 3.8 / chunk-4 wave C4-A — merchant dashboard.
 *
 * The page may only use what the four queries it already owns return: totals for the
 * KPI cards and the `Pending` order page for "نیازمند اقدام فوری". The shop link is
 * composed locally by `buildOpenInTelegramUrl`, copied through the existing clipboard
 * helper with a haptic + `role="status"` announcement, and the shop address never
 * shows up as visible chrome. The chunk-4 additions pin the grid grammar (2-up base,
 * 4-up only at `lg`), 44 px-plus tile targets and the numeral/tier-1 colour
 * discipline from C4-A2.
 */

const { clipboardMock, hapticMock, shareMock } = vi.hoisted(() => ({
  clipboardMock: vi.fn(),
  hapticMock: vi.fn(),
  shareMock: vi.fn(),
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
    shareProduct: shareMock,
  };
});

const SHOP_LINK = 'https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_noor-gallery';

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'نور گالری',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: SHOP_LINK,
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

interface OrderFixture {
  id: string;
  orderNumber: number;
  customerDisplayName: string | null;
  status: string;
  paymentStatus: string;
  totalAmount: number;
  currency: string;
  placedAt: string;
}

const ORDER_BASE = {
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

function makeOrder(overrides: Partial<OrderFixture> & Pick<OrderFixture, 'id' | 'orderNumber'>) {
  return { ...ORDER_BASE, ...overrides };
}

const receiptOrder = makeOrder({
  id: '11111111-1111-1111-1111-111111111111',
  orderNumber: 1042,
  paymentStatus: 'ReceiptSubmitted',
});
const freshOrder = makeOrder({
  id: '22222222-2222-2222-2222-222222222222',
  orderNumber: 1043,
  paymentStatus: 'AwaitingReceipt',
});
const olderOrder = makeOrder({
  id: '33333333-3333-3333-3333-333333333333',
  orderNumber: 1041,
  status: 'Confirmed',
  paymentStatus: 'Verified',
});

/** Three newer pending orders ahead of the receipt: the receipt must still surface. */
const queueOrderA = makeOrder({
  id: '44444444-4444-4444-4444-444444444444',
  orderNumber: 1046,
  paymentStatus: 'AwaitingReceipt',
});
const queueOrderB = makeOrder({
  id: '55555555-5555-5555-5555-555555555555',
  orderNumber: 1045,
  paymentStatus: 'AwaitingReceipt',
});
const queueOrderC = makeOrder({
  id: '66666666-6666-6666-6666-666666666666',
  orderNumber: 1044,
  paymentStatus: 'AwaitingReceipt',
});

const getMock = vi.mocked(apiClient.GET);

type Payload = {
  productsTotal?: number;
  customersTotal?: number;
  pendingTotal?: number;
  pendingItems?: unknown[];
  ordersTotal?: number;
  orderItems?: unknown[];
};

const DEFAULT_PAYLOAD: Required<Payload> = {
  productsTotal: 7,
  customersTotal: 3,
  pendingTotal: 5,
  pendingItems: [queueOrderA, queueOrderB, queueOrderC, receiptOrder, freshOrder],
  ordersTotal: 12,
  orderItems: [freshOrder, receiptOrder, olderOrder],
};

function page<T>(items: T[], total: number, pageSize: number) {
  return { items, total, page: 1, pageSize };
}

function mockApi(payload: Payload = DEFAULT_PAYLOAD) {
  const merged = { ...DEFAULT_PAYLOAD, ...payload };

  getMock.mockImplementation(async (path, options) => {
    const query =
      (options as { params?: { query?: { status?: string } } } | undefined)?.params?.query ?? {};

    if (path === '/api/v1/merchant/products') {
      return { data: page([], merged.productsTotal, 1), response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/customers') {
      return { data: page([], merged.customersTotal, 1), response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/orders' && query.status === 'Pending') {
      return {
        data: page(merged.pendingItems, merged.pendingTotal, 10),
        response: new Response(),
      } as never;
    }
    if (path === '/api/v1/merchant/orders') {
      return {
        data: page(merged.orderItems, merged.ordersTotal, 5),
        response: new Response(),
      } as never;
    }
    return { data: null, response: new Response() } as never;
  });
}

function renderDashboard() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant']}>
        <Routes>
          <Route path="/merchant" element={<MerchantDashboardPage />} />
        </Routes>
      </MemoryRouter>
    </AppProviders>,
  );
}

describe('MerchantDashboardPage (v0.2.5 Wave 3B)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    setSession(session);
    getMock.mockReset();
    clipboardMock.mockReset();
    clipboardMock.mockResolvedValue(true);
    hapticMock.mockReset();
    shareMock.mockReset();
  });

  it('renders the KPI numbers from the payload in the page-title step', async () => {
    mockApi();
    renderDashboard();

    const ordersCard = await screen.findByRole('link', { name: /کل سفارش‌ها/ });
    await screen.findByText(formatNumber(12, 'fa'));
    expect(ordersCard).toHaveTextContent(formatNumber(12, 'fa'));

    const ordersValue = ordersCard.querySelector('.text-page-title');
    expect(ordersValue).not.toBeNull();
    expect(ordersValue?.className).toContain('tabular-nums');
    expect(ordersCard.querySelector('.text-caption')).toHaveTextContent('کل سفارش‌ها');

    const pendingCard = screen.getByRole('link', { name: /سفارش‌های در انتظار/ });
    expect(pendingCard).toHaveTextContent(formatNumber(5, 'fa'));

    const productsCard = screen.getByRole('link', { name: /محصولات/ });
    expect(productsCard).toHaveTextContent(formatNumber(7, 'fa'));
    expect(screen.getByRole('link', { name: /مشتریان/ })).toHaveTextContent(
      formatNumber(3, 'fa'),
    );
  });

  it('lists pending receipts and new orders under "نیازمند اقدام فوری" with a one-tap route each', async () => {
    mockApi();
    renderDashboard();

    expect(
      await screen.findByRole('heading', { level: 2, name: 'نیازمند اقدام فوری' }),
    ).toBeInTheDocument();

    expect(screen.getByText('فیش‌های واریزی در انتظار تأیید')).toBeInTheDocument();
    expect(screen.getByText('سفارش‌های تازه در انتظار بررسی')).toBeInTheDocument();

    // The receipt row carries the payment status badge and its one-tap action verb.
    // W6-5 shortened the label to «فیش در انتظار بررسی» (orders.paymentStatuses.ReceiptSubmitted).
    expect(screen.getAllByText('فیش در انتظار بررسی').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('بررسی فیش')).toBeInTheDocument();
    expect(screen.getAllByText('بررسی سفارش')).toHaveLength(3);

    // The receipt sits behind three newer pending orders in the scanned page and
    // must still be listed (the group slices per kind, not the page head).
    const urgentList = screen.getByText('فیش‌های واریزی در انتظار تأیید').parentElement;
    expect(urgentList).not.toBeNull();
    expect(
      within(urgentList as HTMLElement).getByText(
        `#${formatNumber(1042, 'fa', { useGrouping: false })}`,
      ),
    ).toBeInTheDocument();

    const rowHrefs = screen
      .getAllByRole('link')
      .filter((link) => link.className.includes('min-h-14') && link.getAttribute('href'));
    expect(rowHrefs.length).toBeGreaterThanOrEqual(2);
    for (const row of rowHrefs) {
      expect(row).toHaveAttribute('href', '/merchant/orders');
    }

    // `${receiptOrder.id}` is only used for React keys — never printed.
    expect(document.body.textContent).not.toContain(receiptOrder.id);
  });

  it('copies the official mini-app link, fires the haptic and announces it in role=status', async () => {
    const user = userEvent.setup();
    mockApi();
    renderDashboard();

    await screen.findByRole('link', { name: /کل سفارش‌ها/ });

    await user.click(screen.getByRole('button', { name: 'کپی لینک فروشگاه' }));

    expect(clipboardMock).toHaveBeenCalledTimes(1);
    expect(clipboardMock).toHaveBeenCalledWith(SHOP_LINK);
    expect(hapticMock).toHaveBeenCalledWith('success');

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('لینک فروشگاه کپی شد و آمادهٔ ارسال است.');

    // The shop address is never rendered as visible chrome.
    expect(document.body.textContent).not.toContain('noor-gallery');
    expect(document.body.textContent).not.toContain('/s/');
  });

  it('renders EmptyState when the shop has no orders yet', async () => {
    mockApi({
      pendingTotal: 0,
      pendingItems: [],
      ordersTotal: 0,
      orderItems: [],
      productsTotal: 0,
      customersTotal: 0,
    });
    renderDashboard();

    expect(await screen.findByText('هنوز سفارشی ثبت نشده است.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'نیازمند اقدام فوری' })).toBeNull();
  });

  it('renders an announced skeleton group while the lists load', () => {
    getMock.mockImplementation(() => new Promise(() => {}) as never);
    renderDashboard();

    const status = screen.getByRole('status', { name: 'در حال بارگذاری...' });
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveAttribute('aria-label', 'در حال بارگذاری...');
    expect(status.querySelectorAll('[aria-hidden="true"]').length).toBeGreaterThan(0);
  });

  it('renders ErrorState with a retry action when the order lists fail', async () => {
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return { data: undefined, error: { detail: 'boom' }, response: new Response() } as never;
      }
      if (path === '/api/v1/merchant/products') {
        return { data: page([], 5, 1), response: new Response() } as never;
      }
      if (path === '/api/v1/merchant/customers') {
        return { data: page([], 2, 1), response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    renderDashboard();

    expect(
      await screen.findByRole('alert', {}, { timeout: 5000 }),
    ).toHaveTextContent('اطلاعات داشبورد دریافت نشد. یک بار دیگر تلاش کنید.');
    expect(screen.getByRole('button', { name: 'تلاش مجدد' })).toBeInTheDocument();
  });

  it('lays the KPI grid 2-up at the base breakpoint and 4-up only at lg, with 44px-plus tiles', async () => {
    mockApi();
    renderDashboard();

    const ordersCard = await screen.findByRole('link', { name: /کل سفارش‌ها/ });
    const kpiGrid = ordersCard.closest('ul');
    expect(kpiGrid).not.toBeNull();

    const gridClass = (kpiGrid as HTMLElement).className;
    expect(gridClass).toContain('grid-cols-2');
    expect(gridClass).toContain('lg:grid-cols-4');
    // 4-up must not arrive before `lg` — no sm:/md:/xl: escalation of the grid.
    expect(gridClass).not.toMatch(/(?:sm|md|xl):grid-cols/);

    // 44 px card targets: every KPI tile keeps a min-h-11 (44 px) floor and no longer
    // reserves the base's 96 px band (W3-4 compacts the vertical rhythm instead).
    for (const tile of (kpiGrid as HTMLElement).querySelectorAll('a')) {
      expect(tile.querySelector('.min-h-11')).not.toBeNull();
      expect(tile.querySelector('.min-h-24')).toBeNull();
    }
  });

  it('flips the KPI chevron with the text direction', async () => {
    mockApi();
    const { unmount } = renderDashboard();

    const faTile = await screen.findByRole('link', { name: /کل سفارش‌ها/ });
    expect(faTile.querySelector('svg.lucide-chevron-left')).not.toBeNull();
    expect(faTile.querySelector('svg.lucide-chevron-right')).toBeNull();

    unmount();
    setAppLanguage('en', { explicit: false });
    renderDashboard();

    const enTile = await screen.findByRole('link', { name: /Total orders/ });
    expect(enTile.querySelector('svg.lucide-chevron-right')).not.toBeNull();
    expect(enTile.querySelector('svg.lucide-chevron-left')).toBeNull();
  });

  it('keeps tabular-nums on every figure/money/date line and spends text-primary on tier-1 only', async () => {
    mockApi();
    renderDashboard();
    await screen.findByRole('link', { name: /کل سفارش‌ها/ });

    // KPI figures (tier-1 #3): tabular-nums + text-primary on all four tiles.
    for (const name of [/کل سفارش‌ها/, /سفارش‌های در انتظار/, /محصولات/, /مشتریان/]) {
      const figure = screen.getByRole('link', { name }).querySelector('.text-page-title');
      expect(figure).not.toBeNull();
      expect(figure?.className).toContain('tabular-nums');
      expect(figure?.className).toContain('text-primary');
    }

    // Row money is shell-neutral: tabular-nums, never text-primary. Await the
    // recent-orders block first — the KPI link exists before the lists resolve.
    // Every row on the page carries its own isolated money element: 4 urgent
    // rows (receipt + new) and 3 recent orders.
    const money = formatMoney(900_000, 'IRT', 'fa');
    const amounts = await screen.findAllByText(money);
    expect(amounts).toHaveLength(7);
    for (const amount of amounts) {
      expect(amount.className).toContain('tabular-nums');
      expect(amount.className).not.toContain('text-primary');
    }

    // The caption lines that carry money or a date are tabular too.
    const rowLinks = screen
      .getAllByRole('link')
      .filter((link) => link.className.includes('min-h-14'));
    // 4 urgent rows + 3 recent rows = 7; the floor only guards against a dropped block.
    expect(rowLinks.length).toBeGreaterThanOrEqual(5);
    for (const row of rowLinks) {
      // The status Badge is also a `text-caption` span now that the sweep landed, so
      // pick the money/date line structurally (`block truncate`) rather than by the
      // class under test — selecting on `tabular-nums` would assert nothing.
      const caption = row.querySelector('span.text-caption.block');
      expect(caption).not.toBeNull();
      expect(caption?.className).toContain('tabular-nums');
    }

    // Clickable record IDs stay tier-1 blue (DESIGN_SPEC §6.5 row anatomy).
    const urgentList = screen.getByText('فیش‌های واریزی در انتظار تأیید').parentElement;
    const code = within(urgentList as HTMLElement).getByText(
      `#${formatNumber(1042, 'fa', { useGrouping: false })}`,
    );
    expect(code.className).toContain('tabular-nums');
    expect(code.className).toContain('text-primary');
  });

  it('converts a legacy IRR order snapshot into the shop unit in recent orders (W3-7)', async () => {
    const legacyIrr = makeOrder({
      id: '77777777-7777-7777-7777-777777777777',
      orderNumber: 1050,
      currency: 'IRR',
    });
    mockApi({ pendingTotal: 0, pendingItems: [], ordersTotal: 1, orderItems: [legacyIrr] });
    renderDashboard();

    const converted = formatOrderMoney(900_000, 'IRR', 'IRT', 'fa');
    expect(converted).toBe('۹۰٬۰۰۰ تومان');
    expect(await screen.findByText(converted)).toBeInTheDocument();
    // The unconverted rial label never renders for the same row.
    expect(screen.queryByText(formatMoney(900_000, 'IRR', 'fa'))).toBeNull();
  });
});
