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
 * v0.3.0-c §3.1 / v0.3.5-a F1-5 — the advanced order filter drawer.
 *
 * The drawer is one controlled surface: the page owns the draft, «اعمال فیلتر» is
 * the only writer, and every committed axis has to reach
 * `GET /api/v1/merchant/orders` as a real query parameter. The tests below drive it
 * through the page (never the component in isolation), because the contract that
 * matters is the request the merchant's tap produces.
 *
 * v0.3.5-a replaced the four native `select`s with the shared searchable picker.
 * Province/city values now come from the Iranian location table (Persian names),
 * while categories/products keep the shop's own localized names — which is why the
 * two families of assertions use different scripts.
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
        if (path === '/api/v1/storefront/{shopSlug}/category-groups') {
          return ok(categoryGroups);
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
const CHILD_CATEGORY_ID = '33333333-3333-3333-3333-333333333333';
const PRODUCT_ID = '44444444-4444-4444-4444-444444444444';
const HOME_CATEGORY_ID = '55555555-5555-5555-5555-555555555555';
const HOME_PRODUCT_ID = '66666666-6666-6666-6666-666666666666';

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

// §4.2 payload: roots are the group headers and each chip is a childless global leaf.
const categoryGroups = {
  groups: [
    {
      rootId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      rootTitleFa: 'پوشاک',
      rootSortOrder: 0,
      categories: [
        {
          id: CHILD_CATEGORY_ID,
          slug: 'shawl',
          nameFa: 'شال',
          nameEn: 'Shawl',
          rootId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          rootTitleFa: 'پوشاک',
          pathFa: 'پوشاک > شال',
          activeProductCount: 1,
          sortOrder: 0,
        },
      ],
    },
    {
      rootId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      rootTitleFa: 'لوازم خانه',
      rootSortOrder: 1,
      categories: [
        {
          id: HOME_CATEGORY_ID,
          slug: 'homeware',
          nameFa: 'لوازم خانه',
          nameEn: 'Homeware',
          rootId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
          rootTitleFa: 'لوازم خانه',
          pathFa: 'لوازم خانه',
          activeProductCount: 1,
          sortOrder: 0,
        },
      ],
    },
  ],
};

const products = [
  {
    id: PRODUCT_ID,
    globalCategoryId: CHILD_CATEGORY_ID,
    name: 'شال پشمی',
    nameEn: 'Wool shawl',
    price: 900_000,
    stock: 4,
    isActive: true,
    shortId: 'wool-shawl',
  },
  {
    id: HOME_PRODUCT_ID,
    globalCategoryId: HOME_CATEGORY_ID,
    name: 'پارچ بلور',
    nameEn: 'Crystal pitcher',
    price: 450_000,
    stock: 7,
    isActive: true,
    shortId: 'crystal-pitcher',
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

async function openSheet() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Filters/ }));
  const sheet = await screen.findByRole('dialog', { name: 'Filters' });
  return { user, sheet };
}

/**
 * The v0.3.5-a picker is a combobox: the list only exists while it is open. Typing
 * into it filters, so a choice is `click → type → click the row`, which is also the
 * path a merchant takes. Rows are matched on their text (the label plus an optional
 * hint line) instead of an exact accessible name, because a row may carry both.
 */
async function chooseOption(
  user: ReturnType<typeof userEvent.setup>,
  sheet: HTMLElement,
  label: string,
  text: string,
): Promise<void> {
  const input = within(sheet).getByLabelText(label);
  await user.click(input);
  await user.type(input, text);
  const options = await within(sheet).findAllByRole('option');
  const match = options.find((option) => option.textContent?.includes(text));
  if (!match) {
    throw new Error(`no "${label}" option matching "${text}"`);
  }
  await user.click(match);
  // The list closes on commit; without that the next query would read two listboxes.
  await waitFor(() => expect(within(sheet).queryByRole('listbox')).toBeNull());
}

async function openPicker(
  user: ReturnType<typeof userEvent.setup>,
  sheet: HTMLElement,
  label: string,
): Promise<HTMLElement> {
  await user.click(within(sheet).getByLabelText(label));
  return within(sheet).findByRole('listbox');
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

    await chooseOption(user, sheet, 'Province', 'تهران');
    await chooseOption(user, sheet, 'City', 'تهران');
    await chooseOption(user, sheet, 'Category', 'Shawl');
    await chooseOption(user, sheet, 'Product', 'Wool shawl');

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
        province: 'تهران',
        city: 'تهران',
        globalCategoryId: CHILD_CATEGORY_ID,
        productId: PRODUCT_ID,
        fromDate: '2026-11-01T00:00:00.000Z',
        toDate: '2026-11-30T23:59:59.999Z',
      });
    });
    expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull();
  });

  it('narrows the city list to the chosen province and keeps the in-field "show all" affordance', async () => {
    renderPage();
    await screen.findByText('#1042');

    const { user, sheet } = await openSheet();

    // No province ⇒ all 484 counties are offered. The picker windows anything past 200
    // rows, so the DOM holds the first 40 (alphabetical: آبادان … البرز) and «شیراز»
    // (index 299) is not mounted yet — the window is the component's documented
    // behaviour, so the assertion is about the window, and the search proves the rest
    // of the table is reachable.
    const allCities = await openPicker(user, sheet, 'City');
    const firstWindow = within(allCities).getAllByRole('option');
    expect(firstWindow).toHaveLength(40);
    expect(firstWindow[0]).toHaveTextContent('آبادان');
    // Padding stands in for the rows that are scrolled out of the DOM.
    expect(Number.parseFloat(allCities.style.paddingBottom)).toBeGreaterThan(0);
    expect(within(allCities).queryByText('شیراز')).toBeNull();

    // Typing searches the whole table, not the mounted window.
    await user.type(within(sheet).getByRole('combobox', { name: 'City' }), 'شیراز');
    const searched = await within(sheet).findAllByRole('option');
    expect(searched).toHaveLength(1);
    expect(searched[0]).toHaveTextContent('شیراز');

    // Escape dismisses the popup and leaves the sheet itself open (regression: the
    // overlay's window-level Escape must not fire for a keystroke the picker consumed).
    await user.keyboard('{Escape}');
    await waitFor(() => expect(within(sheet).queryByRole('listbox')).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument();

    await chooseOption(user, sheet, 'Province', 'فارس');

    // A known province narrows to its 37 counties — under the window threshold, so all
    // of them are mounted and the counties of other provinces are gone.
    const cityList = await openPicker(user, sheet, 'City');
    expect(within(cityList).getAllByRole('option')).toHaveLength(37);
    expect(within(cityList).getByText('شیراز')).toBeInTheDocument();
    expect(within(cityList).queryByText('تهران')).toBeNull();
    expect(within(sheet).getByLabelText('Province')).toHaveValue('فارس');
  });

  it('dismisses an open picker on Escape without closing the sheet', async () => {
    renderPage();
    await screen.findByText('#1042');

    const { user, sheet } = await openSheet();
    await chooseOption(user, sheet, 'Province', 'تهران');

    const productList = await openPicker(user, sheet, 'Product');
    expect(within(productList).getAllByRole('option').length).toBeGreaterThan(0);

    await user.keyboard('{Escape}');

    // The listbox goes, the sheet (and everything already chosen in it) stays.
    await waitFor(() => expect(within(sheet).queryByRole('listbox')).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument();
    expect(within(sheet).getByLabelText('Province')).toHaveValue('تهران');

    // The committed draft is still applied as normal.
    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ province: 'تهران' }));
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
    await chooseOption(user, sheet, 'Province', 'تهران');
    await chooseOption(user, sheet, 'City', 'تهران');
    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));

    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ province: 'تهران', city: 'تهران' }),
    );

    // Two chips («تهران» twice), each with an accessible remove name.
    const removes = await screen.findAllByRole('button', { name: 'Remove تهران filter' });
    expect(removes).toHaveLength(2);

    const [provinceRemove] = removes;
    if (!provinceRemove) {
      throw new Error('the province chip has no remove button');
    }
    await user.click(provinceRemove);

    // Removing the province cascades to its dependent city chip.
    await waitFor(() =>
      expect(screen.queryAllByRole('button', { name: 'Remove تهران filter' })).toHaveLength(0),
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
    await chooseOption(user, sheet, 'Province', 'تهران');
    await chooseOption(user, sheet, 'Category', 'Shawl');
    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));
    await waitFor(() =>
      expect(lastListQuery()).toMatchObject({ province: 'تهران', globalCategoryId: CHILD_CATEGORY_ID }),
    );

    const reopened = await openSheet();
    await reopened.user.click(within(reopened.sheet).getByRole('button', { name: 'Clear' }));

    // Reset is a draft change: the request on the wire is still the filtered one.
    expect(lastListQuery()).toMatchObject({ province: 'تهران' });

    await reopened.user.click(within(reopened.sheet).getByRole('button', { name: 'Apply filters' }));
    // A fresh search term forces an uncached request, proving the reset committed.
    await reopened.user.type(screen.getByRole('searchbox', { name: 'Search' }), '1042');

    await waitFor(
      () => {
        const query = lastListQuery();
        expect(query.q).toBe('1042');
        expect(query.province).toBeUndefined();
        expect(query.city).toBeUndefined();
        expect(query.globalCategoryId).toBeUndefined();
        expect(query.productId).toBeUndefined();
        expect(query.fromDate).toBeUndefined();
        expect(query.toDate).toBeUndefined();
      },
      { timeout: 3000 },
    );
  });

  it('graphs the leaf chips from the §4.2 groups and keeps no client membership rule', async () => {
    renderPage();
    await screen.findByText('#1042');

    const { user, sheet } = await openSheet();

    // Options come from the grouped global-leaf payload: «Shawl» and «Homeware» are both
    // childless leaves, so both are offered.
    const leafOptions = await openPicker(user, sheet, 'Category');
    expect(within(leafOptions).getByText('Shawl')).toBeInTheDocument();
    expect(within(leafOptions).getByText('Homeware')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(within(sheet).queryByRole('listbox')).toBeNull());

    // §4.4 — the server owns the subtree filter; every product of the page stays selectable
    // and changing the leaf never drops a picked product on the client.
    await chooseOption(user, sheet, 'Category', 'Shawl');
    const productList = await openPicker(user, sheet, 'Product');
    expect(within(productList).getByText('Wool shawl')).toBeInTheDocument();
    expect(within(productList).getByText('Crystal pitcher')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(within(sheet).queryByRole('listbox')).toBeNull());

    await chooseOption(user, sheet, 'Product', 'Wool shawl');
    await chooseOption(user, sheet, 'Category', 'Homeware');
    expect(within(sheet).getByLabelText('Product')).toHaveValue('Wool shawl');

    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => {
      const query = lastListQuery();
      expect(query.globalCategoryId).toBe(HOME_CATEGORY_ID);
      expect(query.productId).toBe(PRODUCT_ID);
    });
  });

  it('keeps the frozen noFacets hint but still offers the whole location table', async () => {
    harness.facets = { provinces: [], cities: [] };
    renderPage();
    await screen.findByText('#1042');

    const { user, sheet } = await openSheet();

    expect(
      await within(sheet).findByText('No order has a saved province or city yet.'),
    ).toBeInTheDocument();

    // F1-5 — the pickers no longer depend on the shop's order history, so a merchant
    // can filter by a province nothing has been shipped to yet.
    const provinces = await openPicker(user, sheet, 'Province');
    expect(within(provinces).getAllByRole('option')).toHaveLength(31);
    expect(within(sheet).getByLabelText('City')).toBeEnabled();
  });
});
