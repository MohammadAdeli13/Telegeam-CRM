import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantDashboardPage } from '@/features/merchant/MerchantDashboardPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import {
  formatDate,
  formatMoney,
  formatNumber,
  formatOrderCode,
  formatOrderMoney,
} from '@/shared/lib/format';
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

const SHOP_LINK = 'https://t.me/example_bot/shop?startapp=shop_noor-gallery';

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
const postMock = vi.mocked(apiClient.POST);

/** `GET /merchant/orders/{id}` — the payload the «بررسی فیش» modal renders. */
const receiptOrderDetail = {
  ...receiptOrder,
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
  items: [],
  statusHistory: [],
};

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

function mockApi(
  payload: Payload = DEFAULT_PAYLOAD,
  detailFails = false,
  shopCard: string | null = '6037991112345678',
) {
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
    if (path === '/api/v1/merchant/shop') {
      return {
        data: {
          id: '22222222-2222-4222-8222-222222222222',
          slug: 'noor-gallery',
          name: 'گالری نور',
          defaultLanguage: 'fa',
          currency: 'IRT',
          isActive: true,
          logoUrl: null,
          defaultProductImageUrl: null,
          requireOrderApproval: false,
          showStockCount: true,
          enableCardToCard: true,
          enablePayOnDelivery: true,
          cardNumber: shopCard,
          cardHolderName: 'نور محمدی',
          bankName: 'بانک ملی ایران',
          createdAt: '2026-11-01T00:00:00Z',
          updatedAt: '2026-11-01T00:00:00Z',
          miniAppUrl: null,
        },
        response: new Response(),
      } as never;
    }
    if (path === '/api/v1/merchant/orders/{id}') {
      if (detailFails) {
        return { data: undefined, error: { detail: 'boom' }, response: new Response() } as never;
      }
      return { data: receiptOrderDetail, response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });
  postMock.mockResolvedValue({ data: receiptOrderDetail, response: new Response() } as never);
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
    postMock.mockReset();
    clipboardMock.mockReset();
    clipboardMock.mockResolvedValue(true);
    hapticMock.mockReset();
    shareMock.mockReset();
  });

  it('renders the KPI numbers from the payload in the kpi step', async () => {
    mockApi();
    renderDashboard();

    const ordersCard = await screen.findByRole('link', { name: /کل سفارش‌ها/ });
    await screen.findByText(formatNumber(12, 'fa'));
    expect(ordersCard).toHaveTextContent(formatNumber(12, 'fa'));

    // DESIGN_SPEC §3: dashboard metrics are the `text-kpi` role (24 px), not the
    // 22 px page-title step the tile carried before the type-scale sweep.
    const ordersValue = ordersCard.querySelector('.text-kpi');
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

  it('keeps every KPI icon above one justify-between label/value row (FR-1)', async () => {
    mockApi();
    renderDashboard();
    await screen.findByRole('link', { name: /کل سفارش‌ها/ });
    for (const name of [/کل سفارش‌ها/, /سفارش‌های در انتظار/, /محصولات/, /مشتریان/]) {
      const card = screen.getByRole('link', { name }).firstElementChild;
      expect(card).toHaveClass('flex', 'flex-col');
      expect(card?.children).toHaveLength(2);
      const iconRow = card?.children[0];
      const dataRow = card?.children[1];
      expect(iconRow?.querySelector('svg')).not.toBeNull();
      expect(iconRow?.querySelector('p')).toBeNull();
      expect(dataRow).toHaveClass('flex', 'justify-between');
      expect(dataRow?.querySelectorAll('p')).toHaveLength(2);
      expect(dataRow?.querySelector('svg')).toBeNull();
    }
  });

  it('lists pending receipts and new orders under "نیازمند اقدام فوری" with a one-tap route each', async () => {
    mockApi();
    renderDashboard();

    expect(
      await screen.findByRole('heading', { level: 2, name: 'نیازمند اقدام فوری' }),
    ).toBeInTheDocument();

    expect(screen.getByText('فیش‌های واریزی در انتظار تأیید')).toBeInTheDocument();
    expect(screen.getByText('سفارش‌های تازه در انتظار بررسی')).toBeInTheDocument();

    // D5 — the urgent subtitle names the review queue (receipts + new pending,
    // here 1 + 3 = 4) in Persian digits, so it can never be read as the KPI
    // «سفارش‌های در انتظار» total (pendingTotal = 5, unchanged).
    expect(screen.getByText(`${formatNumber(4, 'fa')} مورد در صف بررسی`)).toBeInTheDocument();
    expect(screen.queryByText(/مورد در انتظار اقدام/)).toBeNull();
    expect(screen.getByRole('link', { name: /سفارش‌های در انتظار/ })).toHaveTextContent(
      formatNumber(5, 'fa'),
    );

    // The receipt row carries the payment status badge and its one-tap action verb.
    // W6-5 shortened the label to «فیش در انتظار بررسی» (orders.paymentStatuses.ReceiptSubmitted).
    expect(screen.getAllByText('فیش در انتظار بررسی').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('بررسی فیش')).toBeInTheDocument();
    expect(screen.getAllByText('بررسی سفارش')).toHaveLength(3);

    // §5.4.1 — a receipt waiting for review is the merchant's queue: the pill must carry
    // the amber/warning token, never the success green that means "verified".
    const receiptPill = screen
      .getAllByText('فیش در انتظار بررسی')[0]
      ?.closest('[class*="bg-"]') as HTMLElement;
    expect(receiptPill).not.toBeNull();
    expect(receiptPill.className).toContain('warning-soft');
    expect(receiptPill.className).not.toContain('success');

    // …and the card carries a «مشاهده همه» route to the full orders list.
    const viewAll = screen.getAllByRole('link', { name: 'مشاهده همه' });
    expect(viewAll.length).toBeGreaterThanOrEqual(1);
    expect(viewAll[0]).toHaveAttribute('href', '/merchant/orders');
    expect(viewAll[0]).toHaveClass('min-h-11');

    // Every key this card references resolves (a missing bundle would print the raw key).
    expect(document.body.textContent).not.toContain('merchant.dashboard.');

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

  it('flips the KPI chevron with the direction-aware rtl:rotate-180 utility', async () => {
    mockApi();
    const { unmount } = renderDashboard();

    // Wave 10 B-3 — ONE glyph for both directions: `ChevronLeft` mirrors itself
    // through `rtl:rotate-180` (Tailwind v4 writes a `rotate` property, never a
    // `transform`), so no locale can drift onto a hardcoded-direction icon.
    const faTile = await screen.findByRole('link', { name: /کل سفارش‌ها/ });
    const faChevron = faTile.querySelector('svg[class~="rtl:rotate-180"]');
    expect(faChevron).not.toBeNull();
    expect(faChevron).toHaveClass('rtl:rotate-180');
    expect(faChevron?.getAttribute('stroke-width')).toBe('1.75');
    expect(faTile.querySelectorAll('svg[class~="rtl:rotate-180"]')).toHaveLength(1);

    unmount();
    setAppLanguage('en', { explicit: false });
    renderDashboard();

    const enTile = await screen.findByRole('link', { name: /Total orders/ });
    expect(enTile.querySelector('svg[class~="rtl:rotate-180"]')).not.toBeNull();
    expect(enTile.querySelectorAll('svg[class~="rtl:rotate-180"]')).toHaveLength(1);
    expect(enTile.querySelector('svg[class~="rtl:rotate-180"]')).toHaveClass('rtl:rotate-180');
  });

  it('keeps tabular-nums on every figure/money/date line and spends text-primary-text on tier-1 only', async () => {
    mockApi();
    renderDashboard();
    await screen.findByRole('link', { name: /کل سفارش‌ها/ });

    // KPI figures (tier-1 #3): tabular-nums + text-primary-text on all four tiles.
    for (const name of [/کل سفارش‌ها/, /سفارش‌های در انتظار/, /محصولات/, /مشتریان/]) {
      const figure = screen.getByRole('link', { name }).querySelector('.text-kpi');
      expect(figure).not.toBeNull();
      expect(figure?.className).toContain('tabular-nums');
      expect(figure?.className).toContain('text-primary-text');
    }

    // Row money is shell-neutral: tabular-nums, never text-primary-text. Await the
    // recent-orders block first — the KPI link exists before the lists resolve.
    // Every row on the page carries its own isolated money element: 4 urgent
    // rows (receipt + new) and 3 recent orders.
    const money = formatMoney(900_000, 'IRT', 'fa');
    const amounts = await screen.findAllByText(money);
    expect(amounts).toHaveLength(7);
    for (const amount of amounts) {
      expect(amount.className).toContain('tabular-nums');
      expect(amount.className).not.toContain('text-primary-text');
    }

    // The caption lines that carry money or a date are tabular too.
    const rowLinks = screen
      .getAllByRole('link')
      .filter((link) => link.className.includes('min-h-14'));
    // 4 urgent rows + 3 recent rows = 7; the floor only guards against a dropped block.
    expect(rowLinks.length).toBeGreaterThanOrEqual(5);
    for (const row of rowLinks) {
      // The status Badge is also a `text-caption` span now that the sweep landed, so
      // pick the money/date line structurally (`block truncate` on the recent rows,
      // `flex` on the W7-11 two-line urgent rows) rather than by the class under
      // test — selecting on `tabular-nums` would assert nothing.
      const caption =
        row.querySelector('span.text-caption.block') ?? row.querySelector('span.text-caption.flex');
      expect(caption).not.toBeNull();
      expect(caption?.className).toContain('tabular-nums');
    }

    // Clickable record IDs stay tier-1 blue (DESIGN_SPEC §6.5 row anatomy).
    const urgentList = screen.getByText('فیش‌های واریزی در انتظار تأیید').parentElement;
    const code = within(urgentList as HTMLElement).getByText(
      `#${formatNumber(1042, 'fa', { useGrouping: false })}`,
    );
    expect(code.className).toContain('tabular-nums');
    expect(code.className).toContain('text-primary-text');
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
    expect(converted).toBe('۹۰,۰۰۰ تومان');
    expect(await screen.findByText(converted)).toBeInTheDocument();
    // The unconverted rial label never renders for the same row.
    expect(screen.queryByText(formatMoney(900_000, 'IRR', 'fa'))).toBeNull();
  });

  it('opens the receipt review in a dashboard modal instead of navigating (W7-11)', async () => {
    const user = userEvent.setup();
    mockApi();
    renderDashboard();

    const review = await screen.findByRole('button', { name: /بررسی فیش/ });
    // The receipt row is a button now: no route change, the review opens in place.
    expect(review).not.toHaveAttribute('href');
    await user.click(review);

    const dialog = await screen.findByRole('dialog', { name: 'بررسی فیش' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    // The shared panel renders the bank banner, both label/value columns and the
    // approve / reject-with-reason decision inside the dialog.
    const banner = await within(dialog).findByRole('status');
    expect(banner).toHaveTextContent('مبلغ واریز');
    expect(banner).toHaveTextContent(
      `#${formatOrderCode(receiptOrder.id, receiptOrder.orderNumber, 'fa')}`,
    );
    expect(within(dialog).getByRole('button', { name: 'تأیید پرداخت' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'رد فیش' })).toBeInTheDocument();

    // Wave 10 B-3 (review fix) — the summary card names the destination card the money had
    // to reach: 4×4 Latin groups, LTR-isolated, so it can be matched against the bank app.
    const destination = await within(dialog).findByText('کارت مقصد واریز');
    const cardRun = destination.parentElement?.querySelector('p[dir="ltr"]');
    expect(cardRun).not.toBeNull();
    expect(cardRun).toHaveTextContent('6037-9911-1234-5678');
    expect(cardRun).toHaveClass('tabular-nums');

    // Same cache key as the orders page, so the detail object is shared.
    expect(getMock).toHaveBeenCalledWith('/api/v1/merchant/orders/{id}', {
      params: { path: { id: receiptOrder.id } },
    });

    // The explicit × close control dismisses the modal.
    await user.click(within(dialog).getByRole('button', { name: 'بستن' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('hides receipt approve/reject without orders.manage (S5-02)', async () => {
    const staffTenant = { ...activeTenant, role: 'MerchantStaff', permissions: ['orders.read'] };
    setSession({ ...session, tenants: [staffTenant], activeTenant: staffTenant } as unknown as StoredSession);
    const user = userEvent.setup();
    mockApi();
    renderDashboard();
    await user.click(await screen.findByRole('button', { name: /بررسی فیش/ }));
    const dialog = await screen.findByRole('dialog', { name: 'بررسی فیش' });
    expect(await within(dialog).findByText('خلاصه فیش')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'تأیید پرداخت' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'رد فیش' })).toBeNull();
  });

  it('renders no destination row when the shop has no card number (Wave 10 review fix)', async () => {
    const user = userEvent.setup();
    mockApi(DEFAULT_PAYLOAD, false, null);
    renderDashboard();

    await user.click(await screen.findByRole('button', { name: /بررسی فیش/ }));
    const dialog = await screen.findByRole('dialog', { name: 'بررسی فیش' });

    // The summary card is there; the destination block is simply absent — never an empty frame.
    expect(await within(dialog).findByText('خلاصه فیش')).toBeInTheDocument();
    expect(within(dialog).queryByText('کارت مقصد واریز')).toBeNull();
    // The rest of the reconciliation affordances are unaffected.
    expect(within(dialog).getByRole('button', { name: 'کپی مبلغ' })).toBeInTheDocument();
  });

  it('dismisses the receipt modal on a downward swipe only from the top of the sheet (W8-10b)', async () => {
    const user = userEvent.setup();
    mockApi();
    renderDashboard();

    await user.click(await screen.findByRole('button', { name: /بررسی فیش/ }));
    const dialog = await screen.findByRole('dialog', { name: 'بررسی فیش' });
    const sheet = dialog.firstElementChild as HTMLElement;

    // Scrolled: the touch belongs to the inner scroll and never dismisses the popup.
    sheet.scrollTop = 40;
    fireEvent.touchStart(sheet, { touches: [{ identifier: 0, clientX: 120, clientY: 80 }] });
    fireEvent.touchMove(sheet, { touches: [{ identifier: 0, clientX: 120, clientY: 260 }] });
    fireEvent.touchEnd(sheet, {
      touches: [],
      changedTouches: [{ identifier: 0, clientX: 120, clientY: 260 }],
    });
    expect(screen.getByRole('dialog', { name: 'بررسی فیش' })).toBeInTheDocument();
    expect(sheet.style.transform).toBe('');

    // At the top: the same downward drag follows the finger and closes on release.
    sheet.scrollTop = 0;
    fireEvent.touchStart(sheet, { touches: [{ identifier: 0, clientX: 120, clientY: 80 }] });
    fireEvent.touchMove(sheet, { touches: [{ identifier: 0, clientX: 120, clientY: 200 }] });
    expect(sheet.style.transform).toBe('translateY(120px)');
    fireEvent.touchEnd(sheet, {
      touches: [],
      changedTouches: [{ identifier: 0, clientX: 120, clientY: 200 }],
    });

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('records the decision in the modal, closes it and refetches the dashboard lists', async () => {
    const user = userEvent.setup();
    mockApi();
    renderDashboard();

    await user.click(await screen.findByRole('button', { name: /بررسی فیش/ }));
    const dialog = await screen.findByRole('dialog', { name: 'بررسی فیش' });
    const callsBefore = getMock.mock.calls.length;

    await user.click(within(dialog).getByRole('button', { name: 'تأیید پرداخت' }));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/orders/{id}/payment-decision', {
        params: { path: { id: receiptOrder.id } },
        body: { approve: true, reason: null },
      });
    });
    expect(hapticMock).toHaveBeenCalledWith('success');
    // The decision closes the dialog and leaves the dashboard slices invalidated,
    // so the pending/recent lists refetch on their own.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(getMock.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it('rejects the receipt with a reason from the modal', async () => {
    const user = userEvent.setup();
    mockApi();
    renderDashboard();

    await user.click(await screen.findByRole('button', { name: /بررسی فیش/ }));
    const dialog = await screen.findByRole('dialog', { name: 'بررسی فیش' });

    await user.type(within(dialog).getByLabelText('دلیل رد فیش (اختیاری)'), 'مبلغ ناقص است');
    await user.click(within(dialog).getByRole('button', { name: 'رد فیش' }));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/orders/{id}/payment-decision', {
        params: { path: { id: receiptOrder.id } },
        body: { approve: false, reason: 'مبلغ ناقص است' },
      });
    });
  });

  it('renders a retryable error state inside the modal when the detail query fails', async () => {
    const user = userEvent.setup();
    mockApi(DEFAULT_PAYLOAD, true);
    renderDashboard();

    await user.click(await screen.findByRole('button', { name: /بررسی فیش/ }));

    const dialog = await screen.findByRole('dialog', { name: 'بررسی فیش' });
    expect(
      await within(dialog).findByRole('alert', {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'تلاش مجدد' })).toBeInTheDocument();
    // No decision control may render against an order we could not load.
    expect(within(dialog).queryByRole('button', { name: 'تأیید پرداخت' })).toBeNull();
  });

  it('never shows the payment pill on a cancelled order row (P1-4)', async () => {
    // The rows derive from the same cached Pending page: a row can flip to
    // Cancelled optimistically and still be rendered by the dashboard until
    // the list refetches, so the guard must live at render time.
    const cancelledAwaitingReceipt = makeOrder({
      id: '99999999-9999-9999-9999-999999999999',
      orderNumber: 1070,
      status: 'Cancelled',
      paymentStatus: 'AwaitingReceipt',
    });
    const control = makeOrder({
      id: 'aaaaaaa0-0000-0000-0000-00000000000a',
      orderNumber: 1071,
      paymentStatus: 'AwaitingReceipt',
    });
    mockApi({
      pendingTotal: 2,
      pendingItems: [cancelledAwaitingReceipt, control],
      ordersTotal: 2,
      orderItems: [cancelledAwaitingReceipt, control],
    });
    renderDashboard();

    // Both rows render (code + name + amount) in the urgent + recent lists ...
    await screen.findAllByText(`#${formatNumber(1070, 'fa', { useGrouping: false })}`);
    expect(screen.getAllByText(`#${formatNumber(1071, 'fa', { useGrouping: false })}`).length).toBe(2);
    // ... but only the two control-row pills exist («در انتظار فیش», one per
    // list): the cancelled order must not advertise a payment stage it can no
    // longer reach — with the guard removed this count would be 4.
    expect(await screen.findAllByText('در انتظار فیش')).toHaveLength(2);
  });

  it('keeps a nine-digit urgent amount fully readable instead of clipping it (W7-11)', async () => {
    const bigTotal = makeOrder({
      id: '88888888-8888-8888-8888-888888888888',
      orderNumber: 1060,
      totalAmount: 200_700_000,
      paymentStatus: 'ReceiptSubmitted',
    });
    mockApi({
      pendingTotal: 1,
      pendingItems: [bigTotal],
      ordersTotal: 0,
      orderItems: [],
    });
    renderDashboard();

    const shown = formatOrderMoney(200_700_000, 'IRT', 'IRT', 'fa');
    const amount = await screen.findByText(shown);
    // The amount is a full, nowrap run — never `truncate`d — so the nine-digit
    // total reads end to end.
    expect(amount.tagName).toBe('BDI');
    expect(amount).toHaveClass('whitespace-nowrap', 'tabular-nums', 'shrink-0', 'font-bold');
    expect(amount.className).not.toContain('truncate');

    // Row 1 holds code + amount; the name/date line sits on its own row below it.
    const row1 = amount.closest('span.flex');
    expect(row1).not.toBeNull();
    const column = row1?.parentElement;
    expect(column?.textContent).toContain('سارا محمدی');
    expect(column?.textContent).toContain(formatDate(bigTotal.placedAt, 'fa'));
  });

  /**
   * Wave 10 A-1 — «نیازمند اقدام فوری» and «آخرین سفارش‌ها» are two renderings of
   * ONE row grid. Everything below is measured from the DOM, not from two separate
   * class strings, so a future edit that re-flows only one of the lists fails here.
   */
  it('lays both order lists out on one identical two-column row grid (A-1)', async () => {
    mockApi();
    renderDashboard();
    await screen.findByRole('button', { name: /بررسی فیش/ });

    const GRID = 'grid-cols-[minmax(0,1fr)_auto]';
    const rows = [...document.querySelectorAll<HTMLElement>('button, a')].filter((node) =>
      node.className.includes(GRID),
    );
    // 4 urgent rows (1 receipt + 3 new) + 3 recent rows.
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      expect(row.className).toContain('min-h-14');
      // No `flex-wrap` reflow difference may sneak back into either list.
      expect(row.className).not.toContain('flex-wrap');
    }

    // The start column is line 1 code+badge / line 2 name·date in BOTH lists.
    for (const row of rows) {
      expect(row.textContent).toContain('سارا محمدی');
      expect(row.textContent).toContain(formatDate(ORDER_BASE.placedAt, 'fa'));
    }

    // The end column carries the amount in both lists and the action only in urgent.
    const urgentRows = rows.filter(
      (row) =>
        row.textContent?.includes('بررسی فیش') || row.textContent?.includes('بررسی سفارش'),
    );
    expect(urgentRows).toHaveLength(4);
    expect(rows.length - urgentRows.length).toBe(3);
    for (const row of rows) {
      expect(row.textContent).toContain(formatMoney(900_000, 'IRT', 'fa'));
    }
  });

  it('paints every status pill as a dot plus its label, never colour alone (B-3)', async () => {
    mockApi();
    renderDashboard();

    const receiptRow = await screen.findByRole('button', { name: /بررسی فیش/ });
    const label = within(receiptRow).getByText('فیش در انتظار بررسی');
    const pill = label.parentElement as HTMLElement;
    expect(pill.textContent).toContain('فیش در انتظار بررسی');
    const dot = pill.querySelector('span.rounded-full');
    expect(dot).not.toBeNull();
    expect(dot).toHaveClass('bg-current');
    expect(dot).toHaveAttribute('aria-hidden', 'true');
  });

  it('frames the KPI icons in a soft squircle instead of a bare glyph (B-3)', async () => {
    mockApi();
    renderDashboard();

    const ordersTile = await screen.findByRole('link', { name: /کل سفارش‌ها/ });
    const frame = ordersTile.querySelector('span.rounded-control');
    expect(frame).not.toBeNull();
    expect(frame).toHaveClass('bg-primary/10');
    expect(frame?.querySelector('svg')).not.toBeNull();
    expect(frame).toHaveAttribute('aria-hidden', 'true');

    const pendingTile = screen.getByRole('link', { name: /سفارش‌های در انتظار/ });
    expect(pendingTile.querySelector('span.rounded-control')).toHaveClass('bg-warning-soft');
  });

  it('puts copy + Telegram share side by side above the full-width storefront button (B-3)', async () => {
    mockApi();
    renderDashboard();
    await screen.findByRole('button', { name: 'کپی لینک فروشگاه' });

    const copy = screen.getByRole('button', { name: 'کپی لینک فروشگاه' });
    const share = screen.getByRole('button', { name: 'اشتراک در تلگرام' });
    const pair = copy.parentElement as HTMLElement;
    expect(pair).toBe(share.parentElement);
    expect(pair.className).toContain('grid-cols-2');

    const preview = screen.getByRole('link', { name: /مشاهده ویترین/ });
    expect(preview.className).toContain('w-full');
    // The full-width row is BELOW the pair in document order.
    expect(pair.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
