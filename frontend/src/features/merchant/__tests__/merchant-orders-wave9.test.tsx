import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Wave 9 §3.2/§3.3 — the merchant orders surface.
 *
 * The scrolling status tabs and the payment chip row are one toolbar (sort menu +
 * «فیلترها» with an active count + the live total) over one sheet carrying both
 * axes, the per-status totals stay as the sheet's option numbers, the list starts
 * directly under the toolbar, and the search field keeps exactly one page-owned
 * clear control that inherits the page direction.
 */

const harness = vi.hoisted(() => ({
  requests: [] as Array<{ path: string; query: Record<string, unknown> }>,
}));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async (path: string, options?: { params?: { query?: Record<string, unknown> } }) => {
        const query = options?.params?.query ?? {};
        harness.requests.push({ path, query });
        const ok = (data: unknown) => ({ data, response: new Response() });
        if (path === '/api/v1/merchant/orders') {
          if (query.pageSize === 1 && typeof query.status === 'string') {
            return ok({ items: [], total: COUNTS[query.status] ?? 0, page: 1, pageSize: 1 });
          }
          return ok({ items: [orderSummary], total: 3, page: 1, pageSize: 20 });
        }
        return ok(null);
      }),
      POST: vi.fn(async () => ({ data: null, response: new Response() })),
      PATCH: vi.fn(async () => ({ data: null, response: new Response() })),
      PUT: vi.fn(async () => ({ data: null, response: new Response() })),
      DELETE: vi.fn(async () => ({ data: null, response: new Response() })),
    },
  };
});

const COUNTS: Record<string, number> = {
  Pending: 3,
  Confirmed: 5,
  Preparing: 2,
  Shipped: 4,
  Delivered: 8,
  Cancelled: 1,
};

const ORDER_ID = '11111111-1111-1111-1111-111111111111';

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: 'https://t.me/test_bot/app?startapp=shop_noor-gallery',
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
    languageCode: 'en',
  },
  tenants: [activeTenant],
  activeTenant,
} as unknown as StoredSession;

const orderSummary = {
  id: ORDER_ID,
  orderNumber: 1042,
  customerId: '00000000-0000-0000-0000-0000000000aa',
  customerDisplayName: 'Sara Ahmadi',
  status: 'Pending',
  subtotalAmount: 850_000,
  shippingAmount: 50_000,
  totalAmount: 900_000,
  currency: 'IRT',
  paymentMethod: 'CardToCard',
  paymentStatus: 'ReceiptSubmitted',
  shippingCity: 'Tehran',
  carrierName: null,
  trackingCode: null,
  note: null,
  placedAt: '2026-11-29T09:30:00Z',
  rowVersion: '1',
};

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

function renderPage() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/orders']}>
        <MerchantOrdersPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

/** Order-list requests only (the per-status totals use `pageSize=1`). */
function listQueries() {
  return harness.requests
    .filter((request) => request.path === '/api/v1/merchant/orders' && request.query.pageSize !== 1)
    .map((request) => request.query);
}

function lastListQuery() {
  const queries = listQueries();
  return queries[queries.length - 1] ?? {};
}

function follows(a: Node, b: Node): boolean {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

beforeEach(() => {
  setAppLanguage('en');
  harness.requests = [];
  clearSession();
  setSession(session);
});

describe('MerchantOrdersPage — Wave 9 toolbar', () => {
  it('replaces the tab strip and the payment chips with one toolbar under the search', async () => {
    renderPage();
    await screen.findByText('#1042');

    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('tabpanel')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Payment status' })).toBeNull();

    const search = screen.getByRole('searchbox', { name: 'Search' });
    const filters = screen.getByRole('button', { name: 'Filters' });
    const list = screen.getByRole('list');

    // QA L2 — the orders endpoint has no `sortBy`, so a one-option menu would be a
    // dead control and is not rendered at all.
    expect(screen.queryByRole('button', { name: 'Sort' })).toBeNull();
    expect(follows(search, filters)).toBe(true);
    expect(follows(filters, list)).toBe(true);
    expect(screen.getByText('3 items')).toBeInTheDocument();
  });

  it('carries both axes in the sheet, with per-status totals as the option numbers', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('#1042');

    await user.click(screen.getByRole('button', { name: 'Filters' }));
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });

    const statusGroup = within(sheet).getByRole('group', { name: 'Order status' });
    expect(within(statusGroup).getByRole('radio', { name: 'Pending 3' })).toBeInTheDocument();
    expect(within(statusGroup).getByRole('radio', { name: 'Delivered 8' })).toBeInTheDocument();
    expect(within(statusGroup).getByRole('radio', { name: 'All' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    const paymentGroup = within(sheet).getByRole('group', { name: 'Payment status' });
    expect(within(paymentGroup).getByRole('radio', { name: 'Awaiting receipt' })).toBeInTheDocument();
    expect(within(paymentGroup).getByRole('radio', { name: 'Payment verified' })).toBeInTheDocument();

    await user.click(within(statusGroup).getByRole('radio', { name: 'Pending 3' }));
    await user.click(within(paymentGroup).getByRole('radio', { name: 'Receipt under review' }));
    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(lastListQuery()).toMatchObject({
        page: 1,
        pageSize: 20,
        status: 'Pending',
        paymentStatus: 'ReceiptSubmitted',
      });
    });
    expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull();
    expect(within(screen.getByRole('button', { name: /Filters/ })).getByText('2')).toBeInTheDocument();
  });

  it('clears both axes from the footer and keeps the list on an unfiltered query', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('#1042');

    await user.click(screen.getByRole('button', { name: 'Filters' }));
    let sheet = await screen.findByRole('dialog', { name: 'Filters' });
    await user.click(
      within(within(sheet).getByRole('group', { name: 'Order status' })).getByRole('radio', {
        name: 'Confirmed 5',
      }),
    );
    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ status: 'Confirmed' }));

    await user.click(screen.getByRole('button', { name: /Filters/ }));
    sheet = await screen.findByRole('dialog', { name: 'Filters' });
    // QA L3 — «Clear» resets the draft; «Apply filters» is the only writer.
    await user.click(within(sheet).getByRole('button', { name: 'Clear' }));
    expect(
      within(within(sheet).getByRole('group', { name: 'Order status' })).getByRole('radio', {
        name: 'All',
      }),
    ).toHaveAttribute('aria-checked', 'true');
    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));

    // The unfiltered scope is cached (30 s staleTime); a fresh term proves the reset.
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), '1042');
    await waitFor(
      () => {
        const query = lastListQuery();
        expect(query.q).toBe('1042');
        expect(query.status).toBeUndefined();
        expect(query.paymentStatus).toBeUndefined();
      },
      { timeout: 2000 },
    );
  });
});

describe('MerchantOrdersPage — Wave 9 single search clear control', () => {
  it('renders one page-owned clear button that inherits the page direction', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('#1042');

    const search = screen.getByRole('searchbox', { name: 'Search' });
    expect(search).toHaveClass('text-start');
    expect(search).not.toHaveAttribute('dir');
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();

    await user.type(search, '1042');
    const clear = await screen.findByRole('button', { name: 'Clear search' });
    expect(clear).toHaveClass('size-11', 'min-h-11');

    await user.click(clear);
    expect(search).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();
  });
});
