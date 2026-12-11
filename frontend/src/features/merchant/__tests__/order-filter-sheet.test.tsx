import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.3.0-c §3.1 — the advanced order filter drawer.
 *
 * The drawer is one controlled surface: the page owns the draft, «اعمال فیلتر» is
 * the only writer, and every committed axis has to reach
 * `GET /api/v1/merchant/orders` as a real query parameter. The tests below drive it
 * through the page (never the component in isolation), because the contract that
 * matters is the request the merchant's tap produces.
 */

const harness = vi.hoisted(() => ({
  requests: [] as Array<{ path: string; query: Record<string, unknown> }>,
  facets: {
    provinces: [] as string[],
    cities: [] as Array<{ province: string; city: string }>,
  },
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
          return ok({ items: [orderSummary], total: 1, page: 1, pageSize: 20 });
        }
        if (path === '/api/v1/merchant/orders/filter-options') {
          return ok(harness.facets);
        }
        if (path === '/api/v1/merchant/categories') {
          return ok({ items: categories, total: categories.length, page: 1, pageSize: 100 });
        }
        if (path === '/api/v1/merchant/products') {
          return ok({ items: products, total: products.length, page: 1, pageSize: 20 });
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
  Pending: 1,
  Confirmed: 0,
  Preparing: 0,
  Shipped: 0,
  Delivered: 0,
  Cancelled: 0,
};

const ORDER_ID = '11111111-1111-1111-1111-111111111111';
const CATEGORY_ID = '22222222-2222-2222-2222-222222222222';
const CHILD_CATEGORY_ID = '33333333-3333-3333-3333-333333333333';
const PRODUCT_ID = '44444444-4444-4444-4444-444444444444';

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

const categories = [
  {
    id: CATEGORY_ID,
    name: 'پوشاک',
    nameEn: 'Clothing',
    slug: 'clothing',
    sortOrder: 1,
    isActive: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    parentCategoryId: null,
    specificationTemplate: [],
    effectiveSpecificationTemplate: [],
  },
  {
    id: CHILD_CATEGORY_ID,
    name: 'شال',
    nameEn: 'Shawl',
    slug: 'shawl',
    sortOrder: 2,
    isActive: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    parentCategoryId: CATEGORY_ID,
    specificationTemplate: [],
    effectiveSpecificationTemplate: [],
  },
];

const products = [
  {
    id: PRODUCT_ID,
    categoryId: CHILD_CATEGORY_ID,
    name: 'شال پشمی',
    nameEn: 'Wool shawl',
    price: 900_000,
    stock: 4,
    isActive: true,
    shortId: 'wool-shawl',
  },
];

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

function lastListQuery(): Record<string, unknown> {
  const queries = listQueries();
  return queries[queries.length - 1] ?? {};
}

/**
 * Facets arrive asynchronously; «Tehran» is both a province and a city, so the wait
 * is scoped to the province select instead of the whole sheet.
 */
async function waitForFacets(sheet: HTMLElement, option = 'Tehran') {
  const provinceSelect = within(sheet).getByLabelText('Province');
  await waitFor(() =>
    expect(within(provinceSelect).getByRole('option', { name: option })).toBeInTheDocument(),
  );
}

async function openSheet() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Filters/ }));
  const sheet = await screen.findByRole('dialog', { name: 'Filters' });
  return { user, sheet };
}

beforeEach(() => {
  setAppLanguage('en');
  harness.requests = [];
  harness.facets = {
    provinces: ['Tehran', 'Fars'],
    cities: [
      { province: 'Tehran', city: 'Tehran' },
      { province: 'Fars', city: 'Shiraz' },
    ],
  };
  clearSession();
  setSession(session);
});

describe('OrderFilterSheet — advanced order filters', () => {
  it('sends province, city, category, product and both date bounds to the list request', async () => {
    renderPage();
    await screen.findByText('#1042');

    const { user, sheet } = await openSheet();
    await waitForFacets(sheet);

    await user.selectOptions(within(sheet).getByLabelText('Province'), 'Tehran');
    await user.selectOptions(within(sheet).getByLabelText('City'), 'Tehran');
    await user.selectOptions(within(sheet).getByLabelText('Category'), CHILD_CATEGORY_ID);
    await user.selectOptions(within(sheet).getByRole('combobox', { name: 'Product' }), PRODUCT_ID);
    fireEvent.change(within(sheet).getByLabelText('From date'), {
      target: { value: '2026-11-01' },
    });
    fireEvent.change(within(sheet).getByLabelText('To date'), { target: { value: '2026-11-30' } });

    expect(within(sheet).queryByText('The start date must be before the end date.')).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(lastListQuery()).toMatchObject({
        page: 1,
        pageSize: 20,
        province: 'Tehran',
        city: 'Tehran',
        categoryId: CHILD_CATEGORY_ID,
        productId: PRODUCT_ID,
        fromDate: '2026-11-01T00:00:00.000Z',
        toDate: '2026-11-30T23:59:59.999Z',
      });
    });
    expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull();
  });

  it('narrows the city list to the chosen province and offers an all option for each axis', async () => {
    renderPage();
    await screen.findByText('#1042');

    const { user, sheet } = await openSheet();
    await screen.findByRole('option', { name: 'Shiraz' });

    const city = within(sheet).getByLabelText('City');
    expect(within(city).getByRole('option', { name: 'All cities' })).toBeInTheDocument();
    expect(within(city).getByRole('option', { name: 'Tehran' })).toBeInTheDocument();
    expect(within(city).getByRole('option', { name: 'Shiraz' })).toBeInTheDocument();

    await user.selectOptions(within(sheet).getByLabelText('Province'), 'Fars');

    expect(within(city).queryByRole('option', { name: 'Tehran' })).toBeNull();
    expect(within(city).getByRole('option', { name: 'Shiraz' })).toBeInTheDocument();
    expect(within(within(sheet).getByLabelText('Province')).getByRole('option', { name: 'All provinces' })).toBeInTheDocument();
  });

  it('blocks an inverted date range client-side and never sends the request', async () => {
    renderPage();
    await screen.findByText('#1042');

    const { user, sheet } = await openSheet();
    const apply = within(sheet).getByRole('button', { name: 'Apply filters' });
    expect(apply).toBeEnabled();

    fireEvent.change(within(sheet).getByLabelText('From date'), {
      target: { value: '2026-12-10' },
    });
    fireEvent.change(within(sheet).getByLabelText('To date'), { target: { value: '2026-11-01' } });

    expect(
      await within(sheet).findByText('The start date must be before the end date.'),
    ).toBeInTheDocument();
    expect(apply).toBeDisabled();

    await user.click(apply);

    // Nothing was committed, so no list request carries either bound.
    for (const query of listQueries()) {
      expect(query.fromDate).toBeUndefined();
      expect(query.toDate).toBeUndefined();
    }
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument();
  });

  it('renders one removable chip per active filter and cascades province → city on removal', async () => {
    renderPage();
    await screen.findByText('#1042');

    const { user, sheet } = await openSheet();
    await waitForFacets(sheet);
    await user.selectOptions(within(sheet).getByLabelText('Province'), 'Tehran');
    await user.selectOptions(within(sheet).getByLabelText('City'), 'Tehran');
    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => expect(lastListQuery()).toMatchObject({ province: 'Tehran', city: 'Tehran' }));

    // Two chips («Tehran» twice), each with an accessible remove name.
    const removes = await screen.findAllByRole('button', { name: 'Remove Tehran filter' });
    expect(removes).toHaveLength(2);

    const [provinceRemove] = removes;
    if (!provinceRemove) {
      throw new Error('the province chip has no remove button');
    }
    await user.click(provinceRemove);

    // Removing the province cascades to its dependent city chip.
    await waitFor(() =>
      expect(screen.queryAllByRole('button', { name: 'Remove Tehran filter' })).toHaveLength(0),
    );

    // The unfiltered scope is still inside the 30 s stale window, so a fresh search
    // term is what proves the cleared state is on the wire rather than in a cache.
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), '1042');

    await waitFor(
      () => {
        const query = lastListQuery();
        expect(query.q).toBe('1042');
        expect(query.province).toBeUndefined();
        expect(query.city).toBeUndefined();
      },
      { timeout: 3000 },
    );
  });

  it('clears every axis from the footer without committing anything until «Apply filters»', async () => {
    renderPage();
    await screen.findByText('#1042');

    const { user, sheet } = await openSheet();
    await waitForFacets(sheet);
    await user.selectOptions(within(sheet).getByLabelText('Province'), 'Tehran');
    await user.selectOptions(within(sheet).getByLabelText('Category'), CHILD_CATEGORY_ID);
    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ province: 'Tehran', categoryId: CHILD_CATEGORY_ID }),
    );

    const reopened = await openSheet();
    await reopened.user.click(within(reopened.sheet).getByRole('button', { name: 'Clear' }));

    // Reset is a draft change: the request on the wire is still the filtered one.
    expect(lastListQuery()).toMatchObject({ province: 'Tehran' });

    await reopened.user.click(within(reopened.sheet).getByRole('button', { name: 'Apply filters' }));
    // A fresh search term forces an uncached request, proving the reset committed.
    await reopened.user.type(screen.getByRole('searchbox', { name: 'Search' }), '1042');

    await waitFor(
      () => {
        const query = lastListQuery();
        expect(query.q).toBe('1042');
        expect(query.province).toBeUndefined();
        expect(query.city).toBeUndefined();
        expect(query.categoryId).toBeUndefined();
        expect(query.productId).toBeUndefined();
        expect(query.fromDate).toBeUndefined();
        expect(query.toDate).toBeUndefined();
      },
      { timeout: 3000 },
    );
  });

  it('shows the frozen noFacets hint when the shop has no saved province or city', async () => {
    harness.facets = { provinces: [], cities: [] };
    renderPage();
    await screen.findByText('#1042');

    const { sheet } = await openSheet();

    expect(
      await within(sheet).findByText('No order has a saved province or city yet.'),
    ).toBeInTheDocument();
    expect(within(sheet).getByLabelText('City')).toBeDisabled();
  });
});
