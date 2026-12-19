import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantCustomersPage } from '@/features/merchant/MerchantCustomersPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatDate, formatMoney, formatNumber } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * D-W3 (v0.3.0-b bundle 1) — per-customer purchase stats in the merchant panel.
 *
 * `GET /merchant/customers` and `/{id}` carry `stats { orderCount, totalSpent,
 * currency, lastOrderAt, unconvertedOrderCount }`. The page renders a stats
 * block in the expanded region (count, total, last purchase date and the
 * `unconvertedOrderCount` hint). D4 removed the duplicate compact stats line
 * from the collapsed row, so every fact now lives in exactly one place: the
 * row header owns identity, «آمار خرید» owns the purchase stats.
 *
 * The unit tests pin three contract details that are easy to regress:
 *  - the number and the money run are locale-native (Persian digits + «تومان»
 *    for `fa`, grouped Latin digits + «Toman» for `en`);
 *  - the money unit always comes from `stats.currency` (the shop currency the
 *    API normalised the total to), never from another source;
 *  - a zero-order customer reads `statsNone` instead of a `0` total, and the
 *    unconverted hint exists only when `unconvertedOrderCount > 0`.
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

const BUYER_ID = '11111111-1111-4111-8111-111111111111';
const NEWCOMER_ID = '22222222-2222-4222-8222-222222222222';
const MIXED_ID = '33333333-3333-4333-8333-333333333333';
const DOLLAR_ID = '44444444-4444-4444-8444-444444444444';
const ORDER_ID = '55555555-5555-4555-8555-555555555555';

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'نور گالری',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: 'https://t.me/example_bot/shop?startapp=shop_noor-gallery',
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

/** Every fixture keeps the pre-D-W3 fields and adds the frozen `stats` shape. */
function customer(
  id: string,
  displayName: string,
  stats: {
    orderCount: number;
    totalSpent: number;
    currency: string;
    lastOrderAt: string | null;
    unconvertedOrderCount: number;
  },
) {
  return {
    id,
    telegramUserId: 700700700,
    telegramUsername: null,
    displayName,
    phone: null,
    notes: null,
    tags: [],
    createdAt: '2026-11-01T08:00:00Z',
    updatedAt: '2026-11-29T08:00:00Z',
    stats,
  };
}

const buyer = customer(BUYER_ID, 'سارا محمدی', {
  orderCount: 3,
  totalSpent: 1_200_000,
  currency: 'IRT',
  lastOrderAt: '2026-11-27T09:30:00Z',
  unconvertedOrderCount: 0,
});

const newcomer = customer(NEWCOMER_ID, 'مینا رضایی', {
  orderCount: 0,
  totalSpent: 0,
  currency: 'IRT',
  lastOrderAt: null,
  unconvertedOrderCount: 0,
});

/** Two converted orders plus two the API could not convert into IRT. */
const mixed = customer(MIXED_ID, 'رضا کریمی', {
  orderCount: 4,
  totalSpent: 500_000,
  currency: 'IRT',
  lastOrderAt: '2026-11-20T12:00:00Z',
  unconvertedOrderCount: 2,
});

/** A shop that trades in USD: the total must carry the stats currency, not IRT. */
const dollarBuyer = customer(DOLLAR_ID, 'Sara Dollars', {
  orderCount: 1,
  totalSpent: 12.5,
  currency: 'USD',
  lastOrderAt: '2026-11-25T08:00:00Z',
  unconvertedOrderCount: 0,
});

const customerOrders = [
  {
    id: ORDER_ID,
    orderNumber: 1103,
    status: 'Delivered',
    totalAmount: 900_000,
    currency: 'IRT',
    note: null,
    placedAt: '2026-11-27T09:30:00Z',
  },
];

const getMock = vi.mocked(apiClient.GET);

function page<T>(items: T[], total: number) {
  return { items, total, page: 1, pageSize: 20 };
}

function mockApi(list: Record<string, unknown>[]) {
  const detailById = new Map(list.map((item) => [String(item.id), item]));
  getMock.mockImplementation(async (path, init) => {
    if (path === '/api/v1/merchant/tags') {
      return { data: [], response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/customers') {
      return { data: page(list, list.length), response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/customers/{id}') {
      const id = String((init as { params?: { path?: { id?: string } } })?.params?.path?.id ?? '');
      return { data: detailById.get(id) ?? null, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/customers/{id}/orders') {
      return { data: page(customerOrders, customerOrders.length), response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });
  vi.mocked(apiClient.POST).mockImplementation(async () => ({ data: null }) as never);
  vi.mocked(apiClient.DELETE).mockImplementation(async () => ({ data: null }) as never);
}

function renderPage() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/customers']}>
        <MerchantCustomersPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** The list row that renders `displayName` (the `li`, header + stats + tags). */
async function findRow(displayName: string): Promise<HTMLElement> {
  const name = await screen.findByText(displayName);
  const row = name.closest('li');
  if (!row) {
    throw new Error(`no row for ${displayName}`);
  }
  return row;
}

/** D4 — purchase stats render only once the row's «پروفایل» disclosure is open. */
async function expandRow(displayName: string): Promise<HTMLElement> {
  const user = userEvent.setup();
  const row = await findRow(displayName);
  await user.click(within(row).getByRole('button', { name: /پروفایل|Profile/ }));
  return screen.findByRole('region', { name: displayName });
}

describe('merchant customer purchase stats (D-W3)', () => {
  beforeEach(() => {
    clearSession();
    setSession(session);
    setAppLanguage('fa', { explicit: false });
    getMock.mockReset();
    vi.mocked(apiClient.POST).mockReset();
    vi.mocked(apiClient.DELETE).mockReset();
  });

  it('renders the order count and the total with Persian digits and unit in «آمار خرید»', async () => {
    mockApi([buyer]);
    renderPage();

    const row = await findRow('سارا محمدی');
    // D4 — the collapsed row no longer duplicates the purchase stats.
    expect(within(row).queryByText('تعداد سفارش')).toBeNull();
    expect(within(row).queryByText('مجموع خرید')).toBeNull();

    const expandedRow = await expandRow('سارا محمدی');
    const expectedTotal = formatMoney(1_200_000, 'IRT', 'fa');

    expect(expectedTotal).toBe('۱,۲۰۰,۰۰۰ تومان');
    expect(within(expandedRow).getByRole('heading', { name: 'آمار خرید' })).toBeInTheDocument();
    // Each stat renders exactly once in the expanded card.
    expect(within(row).getAllByText('تعداد سفارش')).toHaveLength(1);
    expect(row.textContent).toContain(formatNumber(3, 'fa'));
    expect(within(row).getAllByText('مجموع خرید')).toHaveLength(1);
    expect(row.textContent).toContain(expectedTotal);
    // The total money run is a bdi isolate, never a forced LTR run.
    expect(within(row).getByText(expectedTotal).closest('bdi')).not.toBeNull();
    // Zero-order copy must not appear for a paying customer.
    expect(within(row).queryByText('هنوز خریدی ثبت نشده')).toBeNull();
  });

  it('renders the same stats with English digits and unit when the language is en', async () => {
    setAppLanguage('en', { explicit: false });
    mockApi([buyer, dollarBuyer]);
    renderPage();

    const row = await findRow('Sara Dollars');
    const expandedRow = await expandRow('Sara Dollars');
    const dollarTotal = formatMoney(12.5, 'USD', 'en');

    expect(dollarTotal).toBe('12.50 Dollar');
    expect(expandedRow.textContent).toContain('Orders');
    expect(expandedRow.textContent).toContain('Total spent');
    // The unit comes from `stats.currency`: a USD total never reads in Toman
    // inside «Purchase stats» (order history keeps the order's own currency label).
    const statsList = expandedRow.querySelector('dl') as HTMLElement;
    expect(statsList.textContent).toContain(dollarTotal);
    expect(statsList.textContent).not.toContain('Toman');
    expect(within(row).getAllByText('Total spent')).toHaveLength(1);
  });

  it('renders statsNone instead of a zero total for a customer without orders', async () => {
    mockApi([newcomer]);
    renderPage();

    const row = await findRow('مینا رضایی');

    expect(within(row).queryByText('هنوز خریدی ثبت نشده')).toBeNull();

    const expandedRow = await expandRow('مینا رضایی');

    // Both the total and the last-purchase cell read statsNone for a customer with no orders.
    expect(within(expandedRow).getAllByText('هنوز خریدی ثبت نشده').length).toBeGreaterThan(0);
    // The count may still render, the total must not read `0`.
    expect(expandedRow.textContent).toContain(formatNumber(0, 'fa'));
    const statsList = expandedRow.querySelector('dl') as HTMLElement;
    expect(statsList.textContent).not.toContain(formatMoney(0, 'IRT', 'fa'));
  });

  it('shows the last purchase date and the unconverted hint in the detail region', async () => {
    const user = userEvent.setup();
    mockApi([buyer, mixed]);
    renderPage();

    const expandButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(expandButtons[1] as HTMLElement);

    const region = await screen.findByRole('region', { name: 'رضا کریمی' });
    const statsTitle = within(region).getByRole('heading', { name: 'آمار خرید' });
    expect(statsTitle).toBeInTheDocument();

    const expectedDate = formatDate('2026-11-20T12:00:00Z', 'fa');
    expect(expectedDate).toMatch(/[۰-۹]/);
    expect(region.textContent).toContain('آخرین خرید');
    expect(region.textContent).toContain(expectedDate);
    expect(region.textContent).toContain(formatMoney(500_000, 'IRT', 'fa'));

    // `unconvertedOrderCount = 2` renders the honest hint, with native digits.
    expect(region.textContent).toContain(
      '۲ سفارش با واحد پول دیگر در مجموع محاسبه نشده است.',
    );
  });

  it('omits the unconverted hint and renders statsNone for an orderless detail', async () => {
    const user = userEvent.setup();
    mockApi([buyer, newcomer]);
    renderPage();

    const expandButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(expandButtons[0] as HTMLElement);

    const buyerRegion = await screen.findByRole('region', { name: 'سارا محمدی' });
    expect(buyerRegion.textContent).toContain(formatDate('2026-11-27T09:30:00Z', 'fa'));
    expect(buyerRegion.textContent).not.toContain('محاسبه نشده');

    await user.click(expandButtons[0] as HTMLElement);
    await user.click((await screen.findAllByRole('button', { name: 'پروفایل' }))[1] as HTMLElement);

    const newcomerRegion = await screen.findByRole('region', { name: 'مینا رضایی' });
    expect(within(newcomerRegion).getAllByText('هنوز خریدی ثبت نشده').length).toBeGreaterThan(0);
    expect(newcomerRegion.textContent).not.toContain('محاسبه نشده');
  });
});
