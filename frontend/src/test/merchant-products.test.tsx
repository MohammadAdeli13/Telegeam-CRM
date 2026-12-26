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
const { mockRoutes, historyPages, leafRoutes } = vi.hoisted(() => ({
  mockRoutes: {} as Record<string, unknown>,
  historyPages: {} as Record<string, unknown>,
  leafRoutes: {} as Record<string, unknown>,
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
          init?: { params?: { query?: Record<string, unknown>; path?: Record<string, unknown> } },
        ) => {
          if (path === '/api/v1/taxonomy/leaves/{slug}') {
            const slug = String(init?.params?.path?.slug ?? '');
            return { data: leafRoutes[slug] ?? null, response: new Response() };
          }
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

describe('global taxonomy cutover (§5.3, §7.1)', () => {
  const LEAF_ID = '11111111-1111-4111-8111-111111111111';
  const TABLETS_ID = '22222222-2222-4222-8222-222222222222';
  const OTHER_ID = '33333333-3333-4333-8333-333333333333';
  const PATH = 'Electronics / Phones / Smartphones';

  function linkProduct(extra: Record<string, unknown> = {}) {
    return {
      ...mug,
      globalCategoryId: LEAF_ID,
      globalCategorySlug: 'smartphones',
      globalCategoryPathFa: PATH,
      globalCategoryAllowCustomAttributes: false,
      hasStructuredValues: true,
      structuredAttributeValues: [
        { attributeCode: 'color', dataType: 'text', textValue: 'Blue' },
        { attributeCode: 'weight', dataType: 'number', numberValue: 250 },
      ],
      ...extra,
    };
  }

  function leafDetail(overrides: Record<string, unknown> = {}) {
    return {
      id: LEAF_ID,
      slug: 'smartphones',
      titleFa: 'Smartphones',
      pathFa: PATH,
      allowCustomAttributes: false,
      groups: [
        {
          groupFa: 'Specifications',
          attributes: [
            { code: 'color', titleFa: 'Color', dataType: 'text', isRequired: false, isVariant: false, unitCode: null, unit: null, options: [], allowCustom: false },
            { code: 'weight', titleFa: 'Weight', dataType: 'number', isRequired: false, isVariant: false, unitCode: null, unit: null, options: [], allowCustom: false },
          ],
        },
      ],
      ...overrides,
    };
  }

  function seedLinkedProduct(extra: Record<string, unknown> = {}) {
    mockRoutes['/api/v1/merchant/products'] = { items: [linkProduct(extra)], page: 1, pageSize: 20, total: 1 };
    mockRoutes['/api/v1/merchant/products/{id}/variants'] = [];
    mockRoutes['/api/v1/merchant/products/{id}/variants/preset-axes'] = { axes: [] };
    leafRoutes.smartphones = leafDetail();
  }

  it('hydrates from the server leaf id and re-sends it on an untouched PATCH without structured values', async () => {
    seedLinkedProduct();
    const user = userEvent.setup();
    renderPage();
    await user.click(within(await productCard()).getByRole('button', { name: 'Edit product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product' });

    expect(await within(dialog).findByLabelText('Color')).toHaveValue('Blue');
    expect(within(dialog).getByLabelText('Weight')).toHaveValue(250);
    expect(within(dialog).getByRole('region', { name: 'Global category' })).toHaveTextContent(PATH);

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    const call = (patchMock.mock.calls as unknown as Array<[string, { body?: Record<string, unknown> }]>).find(
      ([path]) => path === '/api/v1/merchant/products/{id}',
    );
    const body = call?.[1].body ?? {};
    // v0.11.0 — `globalCategoryId` is required on update, so an untouched edit
    // re-sends the hydrated leaf; structured values stay omitted, and the legacy
    // `categoryId` key is never present.
    expect(body.globalCategoryId).toBe(LEAF_ID);
    expect(body.structuredAttributeValues).toBeUndefined();
    expect(body).not.toHaveProperty('categoryId');
  });

  it('sends the picked server id plus the full structured value set', async () => {
    seedLinkedProduct();
    leafRoutes.tablets = leafDetail({ id: TABLETS_ID, slug: 'tablets', titleFa: 'Tablets', pathFa: 'Electronics / Tablets' });
    mockRoutes['/api/v1/taxonomy/leaves'] = [
      { id: TABLETS_ID, slug: 'tablets', titleFa: 'Tablets', pathFa: 'Electronics / Tablets', attributeCount: 2 },
    ];

    const user = userEvent.setup();
    renderPage();
    await user.click(within(await productCard()).getByRole('button', { name: 'Edit product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product' });
    expect(await within(dialog).findByLabelText('Color')).toHaveValue('Blue');

    await user.click(within(dialog).getByRole('button', { name: 'Change' }));
    await user.type(await screen.findByLabelText('Search Persian leaf categories'), 'Tab');
    await user.click(await screen.findByRole('button', { name: /Tablets/ }));

    // A leaf change clears the structured answers: they belong to the previous leaf.
    const color = await within(dialog).findByLabelText('Color');
    expect(color).toHaveValue('');
    await user.type(color, 'Green');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    const call = (patchMock.mock.calls as unknown as Array<[string, { body?: Record<string, unknown> }]>).find(
      ([path]) => path === '/api/v1/merchant/products/{id}',
    );
    const body = call?.[1].body ?? {};
    expect(body.globalCategoryId).toBe(TABLETS_ID);
    expect(body.structuredAttributeValues).toEqual([{ attributeCode: 'color', textValue: 'Green' }]);
  });

  it('replaces Unlink with the locked «Other products» leaf switch', async () => {
    seedLinkedProduct();
    leafRoutes['other-products'] = leafDetail({
      id: OTHER_ID,
      slug: 'other-products',
      titleFa: 'Other products',
      pathFa: 'Other products',
      allowCustomAttributes: true,
      groups: [],
    });

    const user = userEvent.setup();
    renderPage();
    await user.click(within(await productCard()).getByRole('button', { name: 'Edit product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product' });
    expect(await within(dialog).findByLabelText('Color')).toHaveValue('Blue');
    expect(within(dialog).queryByRole('button', { name: 'Unlink' })).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Switch to Other products' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('region', { name: 'Global category' })).toHaveTextContent('Other products'),
    );
    await user.click(await within(dialog).findByRole('button', { name: 'Add row' }));
    await user.type(await within(dialog).findByLabelText('Title'), 'Warranty');
    await user.type(within(dialog).getByLabelText('Value'), '18 months');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    const call = (patchMock.mock.calls as unknown as Array<[string, { body?: Record<string, unknown> }]>).find(
      ([path]) => path === '/api/v1/merchant/products/{id}',
    );
    const body = call?.[1].body ?? {};
    expect(body.globalCategoryId).toBe(OTHER_ID);
    expect(body.structuredAttributeValues).toEqual([]);
    expect(body.customSpecifications).toEqual([{ title: 'Warranty', value: '18 months' }]);
  });
});
