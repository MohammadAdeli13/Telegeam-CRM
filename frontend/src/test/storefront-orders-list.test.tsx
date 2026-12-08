import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { StorefrontOrdersPage } from '@/features/storefront/StorefrontOrdersPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { formatOrderCode } from '@/shared/lib/format';
import i18n, { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Chunk 3 — `/s/:shopSlug/orders` (ADR §7.4 + §9.4).
 *
 * The list groups one server page by status, and every row is an independent card whose
 * whole surface is a link (`article.isolate` + `a.absolute.inset-0.z-10`). The tests pin
 * the grouping contract, the row grammar, the pagination round-trip and the two state
 * views — not the Tailwind soup.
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
  paymentExpiryMinutes: 60,
  miniAppUrl: null,
};

function makeOrder(overrides: {
  id: string;
  orderNumber: number;
  status: string;
  paymentStatus: string;
}) {
  return {
    placedAt: '2026-11-20T09:12:00.000Z',
    shippingCity: 'تهران',
    trackingCode: null as string | null,
    totalAmount: 4680000,
    currency: 'IRT',
    ...overrides,
  };
}

// Server order is Pending, Pending, Confirmed, Cancelled — the test asserts it survives
// grouping (two rows in the first group, in that same order).
const orders = [
  makeOrder({ id: '44444444-4444-4444-8444-444444444441', orderNumber: 1024, status: 'Pending', paymentStatus: 'AwaitingReceipt' }),
  makeOrder({ id: '44444444-4444-4444-8444-444444444440', orderNumber: 1020, status: 'Pending', paymentStatus: 'AwaitingReceipt' }),
  makeOrder({ id: '44444444-4444-4444-8444-444444444442', orderNumber: 1023, status: 'Confirmed', paymentStatus: 'Verified' }),
  makeOrder({ id: '44444444-4444-4444-8444-444444444443', orderNumber: 1022, status: 'Cancelled', paymentStatus: 'NotRequired' }),
];

const getMock = vi.mocked(apiClient.GET);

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

function renderOrders() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/s/demo-shop/orders']}>
        {/* D-W2 — the page now owns a reorder action, so it needs the cart provider that
            `StorefrontLayout` supplies in the real app. */}
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<LayoutStub />}>
              <Route path="orders" element={<StorefrontOrdersPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

function respondWith(items: typeof orders, total = items.length) {
  getMock.mockImplementation(
    async (_path, init) =>
      ({
        data: {
          items,
          page: (init as { params: { query: { page: number } } }).params.query.page,
          pageSize: 20,
          total,
        },
        response: new Response(),
      }) as never,
  );
}

describe('StorefrontOrdersPage (Chunk 3)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    getMock.mockReset();
    respondWith(orders);
  });

  it('groups rows by status in the fixed order and omits empty groups', async () => {
    signIn();
    renderOrders();

    const groups = await screen.findAllByTestId('orders-group');
    expect(groups.map((group) => group.getAttribute('data-status'))).toEqual([
      'Pending',
      'Confirmed',
      'Cancelled',
    ]);
    // Shipped / Delivered / Preparing have no rows on this page ⇒ no section at all.
    expect(groups.some((group) => group.getAttribute('data-status') === 'Shipped')).toBe(false);
  });

  it('renders one row per item, in server order, with a per-group count', async () => {
    signIn();
    renderOrders();

    const pending = (await screen.findAllByTestId('orders-group')).find(
      (group) => group.getAttribute('data-status') === 'Pending',
    ) as HTMLElement;

    const rows = within(pending).getAllByTestId('order-row');
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.getAttribute('data-order-id'))).toEqual([
      '44444444-4444-4444-8444-444444444441',
      '44444444-4444-4444-8444-444444444440',
    ]);
    expect(within(pending).getByTestId('orders-group-count')).toHaveTextContent('2');
    expect(within(pending).getByTestId('orders-group-count').className).toContain('tabular-nums');
  });

  it('gives every row a whole-row link whose accessible name is the order code', async () => {
    signIn();
    renderOrders();

    const code = formatOrderCode(orders[0]!.id, orders[0]!.orderNumber, 'fa');
    const link = await screen.findByRole('link', { name: code });

    expect(link).toHaveAttribute('href', `/s/demo-shop/orders/${orders[0]!.id}`);
    // The link is the stretched overlay, not a nested button.
    expect(link.className).toContain('absolute');
    expect(link.className).toContain('z-10');
  });

  it('pairs every status pill with its localized status word (never colour alone)', async () => {
    signIn();
    renderOrders();

    const row = (await screen.findAllByTestId('order-row'))[0] as HTMLElement;
    expect(within(row).getByText(i18n.t('orders.statuses.Pending'))).toBeInTheDocument();
    const cancelledRow = screen
      .getAllByTestId('order-row')
      .find((entry) => entry.getAttribute('data-status') === 'Cancelled') as HTMLElement;
    expect(within(cancelledRow).getByText(i18n.t('orders.statuses.Cancelled'))).toBeInTheDocument();
  });

  it('pages through the server-paginated list', async () => {
    const user = userEvent.setup();
    signIn();
    respondWith(orders, 45);
    renderOrders();

    const pagination = await screen.findByTestId('orders-pagination');
    await user.click(within(pagination).getByRole('button', { name: i18n.t('common.next') }));

    await waitFor(() => {
      const lastCall = getMock.mock.calls.at(-1);
      expect(lastCall?.[1]).toEqual(
        expect.objectContaining({
          params: { path: { shopSlug: 'demo-shop' }, query: { page: 2, pageSize: 20 } },
        }),
      );
    });
  });

  it('refetches the current page from the refresh button', async () => {
    const user = userEvent.setup();
    signIn();
    renderOrders();

    await screen.findAllByTestId('order-row');
    const before = getMock.mock.calls.length;
    await user.click(screen.getByRole('button', { name: i18n.t('common.refresh') }));

    await waitFor(() => {
      expect(getMock.mock.calls.length).toBeGreaterThan(before);
    });
  });

  it('keeps the empty and error states', async () => {
    signIn();
    respondWith([], 0);
    renderOrders();
    expect(await screen.findByText(i18n.t('storefront.myOrdersEmpty'))).toBeInTheDocument();
  });

  it('renders the error state with a retry action', async () => {
    signIn();
    getMock.mockImplementation(async () => ({ data: null, error: {} }) as never);
    renderOrders();

    // The shared QueryClient retries once after ~1s before surfacing the error state.
    expect(await screen.findByRole('alert', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: i18n.t('app.retry') })).toBeInTheDocument();
  });
});
