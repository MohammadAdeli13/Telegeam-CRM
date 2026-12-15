import { DirectionProvider } from '@radix-ui/react-direction';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantChannelDraftsPage } from '@/features/merchant/MerchantChannelDraftsPage';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { OrderBulkStatusDialog } from '@/features/merchant/OrderBulkStatusDialog';
import { QuickOrderTable } from '@/features/merchant/QuickOrderTable';
import { MERCHANT_FEATURE } from '@/features/merchant/useMerchantFeatures';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { setAppLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n';
import type { operations } from '@/types/api';

/**
 * v0.4.0 §2.9/§2.10 — the F1 gaps that the per-widget suites leave open.
 *
 * These are page-level facts: a flag that is off removes a control *from the page*,
 * a rejected all-or-nothing write says so on screen, the quick table can be driven
 * without a mouse, and the RTL layout carries no physical (left/right) utility that
 * would flip the wrong way on a 360 px screen. jsdom has no layout engine, so the
 * 360 px contract is asserted through the classes that create the layout, exactly as
 * `merchant-orders.test.tsx` does.
 */

type RouteResult = { data?: unknown; error?: unknown; status?: number };

const routes = vi.hoisted(() => ({
  get: {} as Record<string, RouteResult>,
  post: {} as Record<string, RouteResult>,
  patch: {} as Record<string, RouteResult>,
  del: {} as Record<string, RouteResult>,
}));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  const answer = (verb: keyof typeof routes) => async (path: string) => {
    const entry = routes[verb][path] ?? {};
    const failed = entry.error !== undefined;
    return {
      data: entry.data ?? null,
      error: entry.error ?? null,
      response: { status: entry.status ?? (failed ? 400 : 200), headers: { get: () => null } },
    };
  };
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(answer('get')),
      POST: vi.fn(answer('post')),
      PATCH: vi.fn(answer('patch')),
      PUT: vi.fn(answer('patch')),
      DELETE: vi.fn(answer('del')),
    },
  };
});

const get = vi.mocked(apiClient.GET);
const post = vi.mocked(apiClient.POST);
const patch = vi.mocked(apiClient.PATCH);

const FEATURES = '/api/v1/merchant/features';
const ORDERS = '/api/v1/merchant/orders';
const DRAFTS = '/api/v1/merchant/channel/drafts';

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const tenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'en',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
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
  tenants: [tenant],
  activeTenant: tenant,
};

const ORDER = {
  id: 'o1',
  orderNumber: 101,
  customerDisplayName: 'Sara',
  placedAt: '2026-11-04T09:30:00Z',
  status: 'Preparing',
  paymentMethod: 'CardToCard',
  paymentStatus: 'Verified',
  totalAmount: 250000,
  currency: 'IRT',
  carrierName: null as string | null,
  trackingCode: null as string | null,
  // §5.1 — a delivery order (destination snapshot present) so the quick table renders
  // its «رهگیری» column; an instant-delivery row hides it.
  shippingAddressSnapshot: 'Valiasr St, No. 12',
  shippingCity: 'Tehran',
  rowVersion: 3,
};

const QUICK_QUERY = { page: 1, pageSize: 100 } as NonNullable<
  operations['Merchant_Orders_List']['parameters']['query']
>;

function renderWithQuery(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <DirectionProvider dir="ltr">
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </DirectionProvider>,
  );
}

function renderPage(ui: ReactElement) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/orders']}>{ui}</MemoryRouter>
    </AppProviders>,
  );
}

beforeEach(() => {
  for (const verb of Object.values(routes)) {
    for (const key of Object.keys(verb)) {
      delete verb[key];
    }
  }
  get.mockClear();
  post.mockClear();
  patch.mockClear();
  setAppLanguage('en');
  clearSession();
  setSession(session as never);
  routes.get[ORDERS] = { data: { items: [ORDER], total: 1 } };
  routes.get[DRAFTS] = { data: { items: [], nextCursor: null } };
});

afterEach(() => {
  cleanup();
  clearSession();
});

describe('page-level flag gating', () => {
  it('removes the table, import and bulk controls from the orders page when the flags are off', async () => {
    routes.get[FEATURES] = { data: { flags: {} } };
    renderPage(<MerchantOrdersPage />);

    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(await screen.findByText('Sara')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup', { name: 'Table view' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Bulk tracking entry/ })).not.toBeInTheDocument();
  });

  it('puts the same controls back on the page when the flags are on', async () => {
    routes.get[FEATURES] = {
      data: {
        flags: {
          [MERCHANT_FEATURE.quickTable]: true,
          [MERCHANT_FEATURE.trackingImport]: true,
          [MERCHANT_FEATURE.bulkAtomic]: true,
        },
      },
    };
    renderPage(<MerchantOrdersPage />);

    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Bulk tracking entry/ })).toBeInTheDocument();
    expect(await screen.findByRole('radiogroup', { name: 'Table view' })).toBeInTheDocument();
  });
});

describe('atomic bulk rejection', () => {
  const VALID_PREVIEW = {
    mode: 'atomic',
    totalCount: 2,
    invalidCount: 0,
    items: [
      {
        orderId: 'o1',
        orderNumber: 101,
        currentStatus: 'Preparing',
        targetStatus: 'Shipped',
        valid: true,
        errorCode: null,
        stockEffect: [{ productId: 'p1', productName: 'Kettle', delta: -1 }],
      },
      {
        orderId: 'o2',
        orderNumber: 102,
        currentStatus: 'Preparing',
        targetStatus: 'Shipped',
        valid: true,
        errorCode: null,
        stockEffect: [],
      },
    ],
  };

  it('reports that nothing was written when the server rejects the atomic write with 409', async () => {
    post.mockResolvedValueOnce({ data: VALID_PREVIEW, error: undefined, response: { status: 200 } } as never);
    post.mockResolvedValueOnce({
      data: undefined,
      error: { code: 'bulk_atomic_rejected' },
      response: { status: 409 },
    } as never);

    renderWithQuery(
      <OrderBulkStatusDialog
        open
        tenantKey="tenant-1"
        orderIds={['o1', 'o2']}
        atomicEnabled
        rowVersions={{ o1: 3, o2: 4 }}
        onClose={() => undefined}
      />,
    );

    const target = document.querySelector('#bulk-target-status') as HTMLSelectElement;
    await userEvent.selectOptions(target, 'Shipped');
    await userEvent.click(screen.getByRole('button', { name: 'Preview changes' }));
    await screen.findByText('Per-order outcome');

    await userEvent.click(screen.getByRole('button', { name: 'Apply changes' }));

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Nothing was written: at least one order cannot change.');
    // The dialog must not claim any success count after a total rejection.
    expect(screen.queryByText(/Applied/)).not.toBeInTheDocument();
  });
});

describe('quick table keyboard flow', () => {
  it('opens the tracking editor with Enter and saves it with Enter, no pointer involved', async () => {
    get.mockResolvedValueOnce({
      data: { items: [ORDER], total: 1 },
      error: undefined,
      response: { status: 200 },
    } as never);
    patch.mockResolvedValueOnce({
      data: { ...ORDER, trackingCode: 'TRK-9', carrierName: 'Post' },
      error: undefined,
      response: { status: 200 },
    } as never);

    renderWithQuery(<QuickOrderTable tenantKey="tenant-1" query={QUICK_QUERY} />);

    const edit = await screen.findByRole('button', { name: /Edit tracking for order/ });
    edit.focus();
    expect(edit).toHaveFocus();

    await userEvent.keyboard('{Enter}');
    const code = await screen.findByLabelText('Tracking code');
    const carrier = screen.getByLabelText('Carrier');

    await userEvent.type(carrier, 'Post');
    await userEvent.type(code, 'TRK-9');
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(patch).toHaveBeenCalled());
    const call = patch.mock.calls[0] as unknown as [string, Record<string, unknown>];
    expect(call[0]).toBe('/api/v1/merchant/orders/{id}/tracking');
    expect(call[1].body).toMatchObject({
      carrierName: 'Post',
      trackingCode: 'TRK-9',
      rowVersion: 3,
    });
    expect(await screen.findByText(/Saved\./)).toBeInTheDocument();
  });
});

describe('RTL at 360 px', () => {
  it('renders the drafts inbox in Persian with logical spacing only', async () => {
    setAppLanguage('fa');
    routes.get[FEATURES] = { data: { flags: { 'channel.ingestion': true } } };
    routes.get[DRAFTS] = {
      data: {
        items: [
          {
            id: 'draft-fa-1',
            status: 'ready',
            title: 'ست ماگ سرامیکی',
            price: 250000,
            captionPreview: 'سفال دست‌ساز',
            mediaCount: 4,
            duplicateOfProductId: null,
            firstMessageId: 41,
            createdAt: '2026-12-01T10:00:00Z',
            expiresAt: '2099-01-01T00:00:00Z',
          },
        ],
        nextCursor: null,
      },
    };
    render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter initialEntries={['/merchant/channel/drafts']}>
          <MerchantChannelDraftsPage />
        </MemoryRouter>
      </AppProviders>,
    );

    // The page title paints from static copy; the draft rows arrive from their own
    // query a tick later, so both assertions must await (the sync `getByText` here
    // was the flake in item 1).
    expect(await screen.findByRole('heading', { name: 'پیش‌نویس‌های کانال' })).toBeInTheDocument();
    expect(await screen.findByText('ست ماگ سرامیکی')).toBeInTheDocument();

    // One direction axis: no physical left/right spacing anywhere in the subtree.
    const physical = /(?:^|\s)-?(?:ml|mr|pl|pr)-/;
    const offenders = Array.from(document.querySelectorAll<HTMLElement>('[class]'))
      .filter((element) => physical.test(element.className))
      .map((element) => element.className);
    expect(offenders).toEqual([]);
  });
});
