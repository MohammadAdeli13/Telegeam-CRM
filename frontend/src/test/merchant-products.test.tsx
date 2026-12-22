import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantProductsPage } from '@/features/merchant/MerchantProductsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * b7 §2.3/§2.5/§2.6 — the merchant catalogue polish:
 *  - the stock sheet offers exactly 1/5/10/50/100 (no negative presets); the
 *    direction toggle owns the sign and the live «new stock» preview follows it;
 *  - the stock-history sheet filters through the API (`all|manual|orders`), renders
 *    the signed delta / before→after / source / order / reason runs, and has a clean
 *    empty state;
 *  - the specifications editor is a header-less two-column table (no Key/Value words);
 *  - the category tree nests children behind an indented rail, a child counter and a
 *    named expand/collapse control.
 */
const { mockRoutes, historyPages } = vi.hoisted(() => ({
  mockRoutes: {} as Record<string, unknown>,
  historyPages: {} as Record<string, unknown>,
}));

const HISTORY_PATH = '/api/v1/merchant/products/{id}/stock-history';

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(
        async (
          path: string,
          init?: { params?: { query?: Record<string, unknown> } },
        ) => {
          if (path === '/api/v1/merchant/products/{id}/stock-history') {
            const filter = String(init?.params?.query?.filter ?? 'all');
            return { data: historyPages[filter] ?? historyPages.all ?? null, response: new Response() };
          }
          return { data: mockRoutes[path] ?? null, response: new Response() };
        },
      ),
      POST: vi.fn(async () => ({ data: null, response: new Response() })),
      PATCH: vi.fn(async () => ({ data: null, response: new Response() })),
      PUT: vi.fn(async () => ({ data: null, response: new Response() })),
      DELETE: vi.fn(async () => ({ data: null, response: new Response() })),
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
  permissions: [],
  accessExpiresAtUtc: null,
  isExpired: false,
};

const stamp = '2026-11-01T00:00:00Z';

const clothing = {
  id: 'cat-clothing',
  name: 'Clothing',
  nameEn: null,
  slug: 'clothing',
  sortOrder: 0,
  isActive: true,
  parentCategoryId: null,
  createdAt: stamp,
  updatedAt: stamp,
};

const shoes = {
  id: 'cat-shoes',
  name: 'Shoes',
  nameEn: null,
  slug: 'shoes',
  sortOrder: 0,
  isActive: true,
  parentCategoryId: clothing.id,
  createdAt: stamp,
  updatedAt: stamp,
};

const sneakers = {
  id: 'cat-sneakers',
  name: 'Sneakers',
  nameEn: null,
  slug: 'sneakers',
  sortOrder: 0,
  isActive: true,
  parentCategoryId: shoes.id,
  createdAt: stamp,
  updatedAt: stamp,
};

const home = {
  id: 'cat-home',
  name: 'Home',
  nameEn: null,
  slug: 'home',
  sortOrder: 1,
  isActive: true,
  parentCategoryId: null,
  createdAt: stamp,
  updatedAt: stamp,
};

const mug = {
  id: '00000000-0000-0000-0000-000000000101',
  categoryId: clothing.id,
  name: 'Handmade mug',
  nameEn: null,
  description: null,
  price: 250000,
  compareAtPrice: null,
  stock: 120,
  isActive: true,
  primaryImageUrl: null,
  createdAt: stamp,
  updatedAt: stamp,
  shortId: 'AbCdEfGhIjKlMnOpQrStUv',
  miniAppProductUrl: null,
  sku: null,
  costPrice: null,
  specifications: [],
};

function seedMerchantSession() {
  setSession({
    accessToken: 'test-token',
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
  });
}

function renderPage() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>
        <MerchantProductsPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

const postMock = vi.mocked(apiClient.POST);
const patchMock = vi.mocked(apiClient.PATCH);
const getMock = vi.mocked(apiClient.GET);

function taxonomySearchTerms(): unknown[] {
  const calls = (
    apiClient.GET as unknown as {
      mock: { calls: Array<[string, { params?: { query?: Record<string, unknown> } }?]> };
    }
  ).mock.calls;
  return calls
    .filter(([path]) => path === '/api/v1/taxonomy/leaves')
    .map(([, init]) => init?.params?.query?.search);
}

/** The generated client is mocked at runtime, so read its calls through one cast. */
function historyFilterCalls(): (string | undefined)[] {
  const calls = (
    apiClient.GET as unknown as {
      mock: { calls: Array<[string, { params?: { query?: { filter?: string } } }?]> };
    }
  ).mock.calls;
  return calls
    .filter(([path]) => path === HISTORY_PATH)
    .map(([, init]) => init?.params?.query?.filter);
}

beforeEach(() => {
  setAppLanguage('en');
  mockRoutes['/api/v1/merchant/categories'] = {
    items: [clothing, shoes, sneakers, home],
    page: 1,
    pageSize: 100,
    total: 4,
  };
  mockRoutes['/api/v1/merchant/products'] = {
    items: [mug],
    page: 1,
    pageSize: 20,
    total: 1,
  };
  mockRoutes['/api/v1/merchant/products/{productId}/images'] = [];
  historyPages.all = {
    items: [
      {
        id: 'mv-1',
        createdAtUtc: '2026-12-01T10:30:00Z',
        delta: 5,
        stockBefore: 10,
        stockAfter: 15,
        source: 'OrderPlaced',
        reason: null,
        orderId: 'order-1',
        orderNumber: 1001,
      },
      {
        id: 'mv-2',
        createdAtUtc: '2026-11-30T08:00:00Z',
        delta: -2,
        stockBefore: 12,
        stockAfter: 10,
        source: 'ManualAdjustment',
        reason: 'Cycle count',
        orderId: null,
        orderNumber: null,
      },
      {
        id: 'mv-3',
        createdAtUtc: '2026-11-29T09:00:00Z',
        delta: 7,
        stockBefore: 3,
        stockAfter: 10,
        source: 'ManualAdjustment',
        reason: 'Supplier delivery',
        orderId: null,
        orderNumber: null,
      },
    ],
    total: 3,
    page: 1,
    pageSize: 20,
  };
  historyPages.manual = {
    items: [(historyPages.all as { items: unknown[] }).items[1]],
    total: 1,
    page: 1,
    pageSize: 20,
  };
  historyPages.orders = {
    items: [(historyPages.all as { items: unknown[] }).items[0]],
    total: 1,
    page: 1,
    pageSize: 20,
  };
  seedMerchantSession();
  postMock.mockClear();
  getMock.mockClear();
});

afterEach(() => {
  clearSession();
  vi.restoreAllMocks();
});

async function productCard(): Promise<HTMLElement> {
  return (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
}

describe('stock adjustment presets (§2.5)', () => {
  it('offers exactly 1/5/10/50/100 — no negative presets — and the toggle owns the sign', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(within(await productCard()).getByRole('button', { name: 'Stock' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adjust inventory stock' });

    for (const amount of ['1', '5', '10', '50', '100']) {
      expect(within(dialog).getByRole('button', { name: amount })).toBeInTheDocument();
    }
    expect(within(dialog).queryByRole('button', { name: '-5' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '-1' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: '+5' })).toBeNull();

    // Adding 5 to 120 previews 125 without touching the direction toggle.
    await user.click(within(dialog).getByRole('button', { name: '5' }));
    expect(within(dialog).getByText('New stock: 125')).toBeInTheDocument();

    // With «کاهش» selected, the very same preset means −50.
    await user.click(within(dialog).getByRole('button', { name: 'Decrease (−)' }));
    expect(within(dialog).getByText('New stock: 115')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '50' }));
    expect(within(dialog).getByText('New stock: 70')).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText('Reason (optional)'), 'Shrinkage');
    await user.click(within(dialog).getByRole('button', { name: 'Apply adjustment' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = (postMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> }).body;
    expect(body.delta).toBe(-50);
    expect(body.reason).toBe('Shrinkage');
  });

  it('renders the presets with Persian digits in fa', async () => {
    setAppLanguage('fa');
    const user = userEvent.setup();
    renderPage();

    await user.click(within(await productCard()).getByRole('button', { name: 'موجودی' }));
    const dialog = await screen.findByRole('dialog');

    for (const amount of ['۱', '۵', '۱۰', '۵۰', '۱۰۰']) {
      expect(within(dialog).getByRole('button', { name: amount })).toBeInTheDocument();
    }
  });
});

describe('stock history sheet (§2.5)', () => {
  it('opens from the card ⋯ menu and renders date, signed delta, before→after, source, order and reason', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(within(await productCard()).getByRole('button', { name: 'More: Handmade mug' }));
    await user.click(await screen.findByRole('button', { name: 'Stock history' }));

    const sheet = await screen.findByRole('dialog', { name: 'Stock movement history' });
    await within(sheet).findByText('+5');

    // v0.5.0 item 7 — the sheet joins the date and the time with the panel-wide
    // ` · ` separator instead of the locale comma, so both halves are formatted
    // apart and the row reads as one line in either direction.
    const placedAt = new Date('2026-12-01T10:30:00Z');
    const expectedTime = `${new Intl.DateTimeFormat('en-US', { dateStyle: 'short' }).format(placedAt)} · ${new Intl.DateTimeFormat('en-US', { timeStyle: 'short' }).format(placedAt)}`;

    const rows = within(sheet).getAllByRole('listitem');
    expect(rows).toHaveLength(3);

    const placed = rows[0] as HTMLElement;
    expect(within(placed).getByText(expectedTime)).toBeInTheDocument();
    expect(placed).toHaveTextContent(' · ');
    expect(placed).not.toHaveTextContent(',');
    expect(placed).toHaveTextContent('+5');
    expect(placed).toHaveTextContent('Order placed');
    expect(within(placed).getByText('#1001')).toBeInTheDocument();
    expect(within(placed).getByText('#1001')).toHaveAttribute('dir', 'ltr');

    const manual = rows[1] as HTMLElement;
    expect(manual).toHaveTextContent('−2');
    // Shop wording follows the sign: a negative manual delta is a reduction,
    // never the raw «دستی»/Manual source name.
    expect(manual).toHaveTextContent('Stock reduction');
    expect(manual).not.toHaveTextContent('Manual');
    expect(within(manual).getByText('Reason: Cycle count')).toBeInTheDocument();

    const restock = rows[2] as HTMLElement;
    expect(restock).toHaveTextContent('+7');
    expect(restock).toHaveTextContent('Restock');
    expect(within(restock).getByText('Reason: Supplier delivery')).toBeInTheDocument();
  });

  it('filters through the API with filter=manual|orders and shows the clean empty state', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(within(await productCard()).getByRole('button', { name: 'More: Handmade mug' }));
    await user.click(await screen.findByRole('button', { name: 'Stock history' }));
    const sheet = await screen.findByRole('dialog', { name: 'Stock movement history' });
    await within(sheet).findByText('+5');

    await user.click(within(sheet).getByRole('radio', { name: 'Stock adjustments' }));
    await waitFor(() => expect(historyFilterCalls()).toContain('manual'));
    await waitFor(() => expect(within(sheet).getAllByRole('listitem')).toHaveLength(1));
    expect(within(sheet).getByText('Reason: Cycle count')).toBeInTheDocument();

    historyPages.orders = { items: [], total: 0, page: 1, pageSize: 20 };
    await user.click(within(sheet).getByRole('radio', { name: 'Orders' }));
    expect(await within(sheet).findByText('No stock movements yet.')).toBeInTheDocument();
    expect(historyFilterCalls()).toContain('orders');
  });

  it('uses natural shop wording in fa: filters and sign-aware manual labels', async () => {
    setAppLanguage('fa');
    const user = userEvent.setup();
    renderPage();

    await user.click(within(await productCard()).getByRole('button', { name: 'بیشتر: Handmade mug' }));
    await user.click(await screen.findByRole('button', { name: 'تاریخچه موجودی' }));
    const sheet = await screen.findByRole('dialog', { name: 'تاریخچه تغییرات موجودی' });
    await within(sheet).findByText('+۵');

    // Filter chips carry the shop wording, not the raw source names.
    expect(within(sheet).getByRole('radio', { name: 'همه' })).toBeInTheDocument();
    expect(within(sheet).getByRole('radio', { name: 'اصلاح موجودی' })).toBeInTheDocument();
    expect(within(sheet).getByRole('radio', { name: 'سفارش‌ها' })).toBeInTheDocument();
    expect(within(sheet).queryByRole('radio', { name: 'ورود و خروج دستی' })).toBeNull();
    expect(within(sheet).queryByRole('radio', { name: 'فروش و برگشت' })).toBeNull();

    const rows = within(sheet).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('ثبت سفارش');
    expect(rows[1]).toHaveTextContent('کاهش موجودی');
    expect(rows[2]).toHaveTextContent('افزایش موجودی');
    for (const row of rows) {
      expect(row).not.toHaveTextContent('دستی');
    }
  });

  it('joins the fa date and time with ` · ` and never a comma (v0.8.1 §D7c)', async () => {
    setAppLanguage('fa');
    const user = userEvent.setup();
    renderPage();

    await user.click(within(await productCard()).getByRole('button', { name: 'بیشتر: Handmade mug' }));
    await user.click(await screen.findByRole('button', { name: 'تاریخچه موجودی' }));
    const sheet = await screen.findByRole('dialog', { name: 'تاریخچه تغییرات موجودی' });
    await within(sheet).findByText('+۵');

    // The sheet formats the date and the time apart and joins them with the
    // panel-wide ` · ` (U+00B7) — a single `dateStyle`+`timeStyle` formatter would
    // put a locale comma between them.
    const placedAt = new Date('2026-12-01T10:30:00Z');
    const locale = 'fa-IR-u-ca-persian';
    const day = new Intl.DateTimeFormat(locale, { dateStyle: 'short' }).format(placedAt);
    const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(placedAt);

    const placed = within(sheet).getAllByRole('listitem')[0] as HTMLElement;
    const stamp = placed.querySelector('time')?.textContent ?? '';
    expect(day).toMatch(/[\u06F0-\u06F9]/);
    expect(stamp).toBe(`${day} · ${time}`);
    expect(stamp.split(' · ')).toHaveLength(2);
    expect(stamp).not.toContain(',');
    expect(stamp).not.toContain('\u060C');
    expect(within(placed).getByText(`${day} · ${time}`)).toBeInTheDocument();
  });

  it('offers a quick-access button inside the stock sheet', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(within(await productCard()).getByRole('button', { name: 'Stock' }));
    const dialog = await screen.findByRole('dialog', { name: 'Adjust inventory stock' });
    await user.click(within(dialog).getByRole('button', { name: 'Stock history' }));

    expect(
      await screen.findByRole('dialog', { name: 'Stock movement history' }),
    ).toBeInTheDocument();
    // Sheet-swap, not stacking: the z-50 stock Dialog would otherwise bury
    // the z-40 history BottomSheet; opening history must unmount it.
    expect(screen.queryByRole('dialog', { name: 'Adjust inventory stock' })).not.toBeInTheDocument();
  });
});

describe('specifications table (§2.6)', () => {
  it('is a header-less two-column table with no Key/Value wording', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New product' }));
    const dialog = await screen.findByRole('dialog', { name: 'New product' });
    await user.click(within(dialog).getByRole('button', { name: 'Add row' }));

    const table = within(dialog).getByTestId('specification-table');
    expect(table.querySelector('thead')).toBeNull();
    expect(table.querySelector('th')).toBeNull();
    expect(within(dialog).getByText('Specifications table')).toBeInTheDocument();

    expect(within(dialog).queryByText('Key')).toBeNull();
    expect(within(dialog).queryByText('Value')).toBeNull();

    expect(
      within(table).getByPlaceholderText('e.g. Dimensions, weight, material'),
    ).toBeInTheDocument();
    expect(within(table).getByPlaceholderText('e.g. 150 g, cotton')).toBeInTheDocument();

    // The first (start-side) column is the narrow one.
    const firstCol = table.querySelector('col');
    expect(firstCol?.className).toContain('w-[38%]');
  });
});

describe('taxonomy product payload bridge (§5)', () => {
  it('hydrates a linked product and retains its other structured values when editing one', async () => {
    const { globalCategoryIdFromSlug } = await import('@/features/merchant/taxonomy-api');
    const globalCategoryId = await globalCategoryIdFromSlug('smartphones');
    const linkedProduct = {
      ...mug,
      globalCategoryId,
      globalCategoryPathFa: 'Electronics / Phones / Smartphones',
      hasStructuredValues: true,
      structuredAttributeValues: [
        { attributeCode: 'color', dataType: 'text', textValue: 'Blue' },
        { attributeCode: 'weight', dataType: 'number', numberValue: 250 },
      ],
    };
    mockRoutes['/api/v1/merchant/products'] = { items: [linkedProduct], page: 1, pageSize: 20, total: 1 };
    mockRoutes['/api/v1/taxonomy/tree'] = [{ slug: 'electronics', titleFa: 'Electronics', depth: 1, children: [{ slug: 'phones', titleFa: 'Phones', depth: 2 }] }];
    mockRoutes['/api/v1/taxonomy/categories/{key}/children'] = [{ slug: 'smartphones', titleFa: 'Smartphones', depth: 3 }];
    mockRoutes['/api/v1/taxonomy/leaves'] = [{ slug: 'smartphones', titleFa: 'Smartphones', pathFa: linkedProduct.globalCategoryPathFa, attributeCount: 2 }];
    mockRoutes['/api/v1/taxonomy/leaves/{slug}'] = {
      slug: 'smartphones',
      titleFa: 'Smartphones',
      pathFa: linkedProduct.globalCategoryPathFa,
      groups: [{
        groupFa: 'Specifications',
        attributes: [
          { code: 'color', titleFa: 'Color', dataType: 'text', isRequired: false, isVariant: false, unitCode: null, unit: null, options: [] },
          { code: 'weight', titleFa: 'Weight', dataType: 'number', isRequired: false, isVariant: false, unitCode: null, unit: null, options: [] },
        ],
      }],
    };

    const user = userEvent.setup();
    renderPage();
    await user.click(within(await productCard()).getByRole('button', { name: 'Edit product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product' });
    const color = await within(dialog).findByLabelText('Color');
    expect(color).toHaveValue('Blue');
    expect(within(dialog).getByLabelText('Weight')).toHaveValue(250);
    await waitFor(() => expect(taxonomySearchTerms()).toContain('Smartphones'));

    await user.click(within(dialog).getByRole('button', { name: 'Change' }));
    await user.click(await screen.findByRole('button', { name: 'Electronics' }));
    await user.click(await screen.findByRole('button', { name: /Phones/ }));
    await user.click(await screen.findByRole('button', { name: 'Smartphones' }));
    await user.clear(color);
    await user.type(color, 'Green');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    const patchCall = (patchMock.mock.calls as unknown as Array<[string, { body?: Record<string, unknown> }]>).find(([path]) => path === '/api/v1/merchant/products/{id}');
    const body = patchCall?.[1].body ?? {};
    expect(body.globalCategoryId).toBe(linkedProduct.globalCategoryId);
    expect(body.structuredAttributeValues).toEqual(expect.arrayContaining([
      { attributeCode: 'color', textValue: 'Green' },
      { attributeCode: 'weight', numberValue: 250 },
    ]));
    expect(body.structuredAttributeValues).toHaveLength(2);
  });

  it('sends explicit null category and [] structured values after unlinking a hydrated UUID', async () => {
    const { globalCategoryIdFromSlug } = await import('@/features/merchant/taxonomy-api');
    const globalCategoryId = await globalCategoryIdFromSlug('smartphones');
    const linkedProduct = {
      ...mug,
      globalCategoryId,
      globalCategoryPathFa: 'Electronics / Phones / Smartphones',
      hasStructuredValues: true,
      structuredAttributeValues: [
        { attributeCode: 'color', dataType: 'text', textValue: 'Blue' },
      ],
    };
    mockRoutes['/api/v1/merchant/products'] = { items: [linkedProduct], page: 1, pageSize: 20, total: 1 };
    mockRoutes['/api/v1/taxonomy/tree'] = [{ slug: 'electronics', titleFa: 'Electronics', depth: 1, children: [{ slug: 'phones', titleFa: 'Phones', depth: 2 }] }];
    mockRoutes['/api/v1/taxonomy/categories/{key}/children'] = [{ slug: 'smartphones', titleFa: 'Smartphones', depth: 3 }];
    mockRoutes['/api/v1/taxonomy/leaves'] = [{ slug: 'smartphones', titleFa: 'Smartphones', pathFa: linkedProduct.globalCategoryPathFa, attributeCount: 1 }];
    mockRoutes['/api/v1/taxonomy/leaves/{slug}'] = {
      slug: 'smartphones',
      titleFa: 'Smartphones',
      pathFa: linkedProduct.globalCategoryPathFa,
      groups: [{
        groupFa: 'Specifications',
        attributes: [{ code: 'color', titleFa: 'Color', dataType: 'text', isRequired: false, isVariant: false, unitCode: null, unit: null, options: [] }],
      }],
    };

    const user = userEvent.setup();
    renderPage();
    await user.click(within(await productCard()).getByRole('button', { name: 'Edit product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product' });
    const color = await within(dialog).findByLabelText('Color');
    await waitFor(() => expect(taxonomySearchTerms()).toContain('Smartphones'));

    await user.click(within(dialog).getByRole('button', { name: 'Change' }));
    await user.click(await screen.findByRole('button', { name: 'Electronics' }));
    await user.click(await screen.findByRole('button', { name: /Phones/ }));
    await user.click(await screen.findByRole('button', { name: 'Smartphones' }));
    expect(color).toHaveValue('Blue');
    await user.click(await screen.findByRole('button', { name: 'Unlink' }));
    expect(within(dialog).getByRole('region', { name: 'Global category' })).not.toHaveTextContent('Electronics / Phones / Smartphones');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    const updateCall = (patchMock.mock.calls as unknown as Array<[string, { body?: Record<string, unknown> }]>).find(([path]) => path === '/api/v1/merchant/products/{id}');
    const body = updateCall?.[1].body ?? {};
    expect(body.globalCategoryId).toBeNull();
    expect(body.structuredAttributeValues).toEqual([]);
  });
});

describe('category tree (§2.3)', () => {
  async function openCategories() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /^Categories/ }));
    return user;
  }

  it('shows the child counter and collapses/expands the indented group with a named control', async () => {
    renderPage();
    const user = await openCategories();

    const toggle = await screen.findByRole('button', { name: 'Collapse Clothing' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByText('1 subcategories')).toHaveLength(2);

    const shoesRow = (await screen.findByText('Shoes')).closest('li') as HTMLElement;
    const group = shoesRow.closest('ul') as HTMLElement;
    expect(group.className).toContain('border-s-2');
    expect(group.className).toContain('ps-4');
    expect(screen.getByText('Sneakers')).toBeInTheDocument();

    await user.click(toggle);
    const collapsed = await screen.findByRole('button', { name: 'Expand Clothing' });
    expect(collapsed).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Shoes')).toBeNull();
    expect(screen.queryByText('Sneakers')).toBeNull();

    await user.click(collapsed);
    expect(await screen.findByText('Sneakers')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Collapse Clothing' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('keeps the row body and the edit affordance independent', async () => {
    renderPage();
    const user = await openCategories();

    const card = (await screen.findByText('Clothing')).closest('li')?.firstElementChild as HTMLElement;
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('dialog', { name: 'Edit category' })).toBeInTheDocument();
  });
});
