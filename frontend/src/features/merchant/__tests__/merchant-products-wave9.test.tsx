import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantProductsPage } from '@/features/merchant/MerchantProductsPage';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Wave 9 §3.2/§3.3/§2 — the merchant catalogue surface.
 *
 * One toolbar under the search field (sort menu + «فیلترها» with an active count +
 * the result count), a bottom sheet carrying status / category / «فقط تخفیف‌دار» /
 * «کم‌موجودی», the compare-at discount on the row and in the create/edit form
 * (including the API's `invalid_compare_at_price` mapping), and the single
 * page-owned clear control on the search field.
 *
 * Every assertion is user-facing (role, label, text or the exact request the page
 * sent); jsdom has no layout engine, so no pixel geometry is asserted.
 */

const harness = vi.hoisted(() => ({
  routes: {} as Record<string, unknown>,
  requests: [] as Array<{ method: string; path: string; query?: unknown; body?: unknown }>,
  mutationResult: null as null | { data?: unknown; error?: unknown },
}));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  const ok = (data: unknown) => ({ data, response: new Response() });
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async (path: string, options?: { params?: { query?: unknown } }) => {
        harness.requests.push({ method: 'GET', path, query: options?.params?.query });
        return ok(harness.routes[path] ?? null);
      }),
      POST: vi.fn(async (path: string, options?: { body?: unknown }) => {
        harness.requests.push({ method: 'POST', path, body: options?.body });
        return harness.mutationResult ?? ok(null);
      }),
      PATCH: vi.fn(async (path: string, options?: { body?: unknown }) => {
        harness.requests.push({ method: 'PATCH', path, body: options?.body });
        return harness.mutationResult ?? ok(null);
      }),
      PUT: vi.fn(async () => ok(null)),
      DELETE: vi.fn(async () => ok(null)),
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
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
  permissions: [],
  accessExpiresAtUtc: null,
  isExpired: false,
};

const category = {
  id: '00000000-0000-0000-0000-000000000010',
  name: 'Mugs',
  nameEn: 'Mugs',
  slug: 'mugs',
  sortOrder: 0,
  isActive: true,
};

const LEAF_ID = '00000000-0000-4000-8000-000000000010';

const leafSearch = [
  { id: LEAF_ID, slug: 'mugs', titleFa: 'Mugs', pathFa: 'Mugs', attributeCount: 0 },
];
const leafDetail = {
  id: LEAF_ID,
  slug: 'mugs',
  titleFa: 'Mugs',
  pathFa: 'Mugs',
  allowCustomAttributes: false,
  groups: [],
};

const plainMug = {
  id: '00000000-0000-0000-0000-000000000101',
  categoryId: category.id,
  globalCategoryId: LEAF_ID,
  globalCategorySlug: 'mugs',
  globalCategoryPathFa: 'Mugs',
  globalCategoryAllowCustomAttributes: false,
  name: 'Handmade mug',
  nameEn: null,
  description: null,
  price: 250000,
  compareAtPrice: null,
  stock: 7,
  isActive: true,
  primaryImageUrl: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  shortId: 'AbCdEfGhIjKlMnOpQrStUv',
  miniAppProductUrl: null,
};

const saleMug = {
  ...plainMug,
  id: '00000000-0000-0000-0000-000000000102',
  name: 'Discounted mug',
  price: 250000,
  compareAtPrice: 500000,
  shortId: 'KlMnOpQrStUvWxYzAbCdEf',
};

function productPage(items: unknown[], total: number) {
  return { items, page: 1, pageSize: 20, total };
}

function seedSession() {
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

/** Product-list requests only (the catalogue also fetches `/categories`). */
function listQueries() {
  return harness.requests
    .filter((request) => request.method === 'GET' && request.path === '/api/v1/merchant/products')
    .map((request) => request.query as Record<string, unknown> | undefined);
}

function lastListQuery() {
  const queries = listQueries();
  return queries[queries.length - 1];
}

/** §7.1 — the shared leaf picker: open it, search the Persian title, pick the leaf. */
async function pickLeaf(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Choose category' }));
  await user.type(await screen.findByLabelText('Search Persian leaf categories'), 'Mugs');
  await user.click(await screen.findByRole('button', { name: /Mugs/ }));
}

/** True when `b` starts after `a` in document order. */
function follows(a: Node, b: Node): boolean {
  return Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

beforeEach(() => {
  setAppLanguage('en');
  harness.routes = {
    '/api/v1/taxonomy/tree': [],
    '/api/v1/taxonomy/leaves': leafSearch,
    '/api/v1/taxonomy/leaves/{slug}': leafDetail,
    '/api/v1/merchant/products': productPage([plainMug], 1),
    '/api/v1/merchant/products/{productId}/images': [],
  };
  harness.requests = [];
  harness.mutationResult = null;
  seedSession();
});

afterEach(() => {
  clearSession();
  vi.restoreAllMocks();
});

describe('MerchantProductsPage — Wave 9 toolbar', () => {
  it('collapses the status row and the category chips into one toolbar under the search', async () => {
    renderPage();
    await screen.findByText('Handmade mug');

    const search = screen.getByRole('searchbox', { name: 'Search' });
    const sort = screen.getByRole('button', { name: 'Sort' });
    const filters = screen.getByRole('button', { name: 'Filters' });
    const list = screen.getByRole('list');

    // The two removed strips: no status segmented group, no page-level chip row.
    expect(screen.queryByRole('group', { name: 'All statuses' })).toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);

    // One row, directly under the search field, and the list directly under it.
    expect(sort.parentElement?.parentElement).toBe(filters.parentElement);
    expect(follows(search, sort)).toBe(true);
    expect(follows(filters, list)).toBe(true);

    // The result count rides the same row.
    expect(screen.getByText('1 items')).toBeInTheDocument();
  });

  it('sends the chosen sort as `sortBy` and keeps the server page at 1', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Handmade mug');

    await user.click(screen.getByRole('button', { name: 'Sort' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(4);
    // No raw i18n key may ever reach the menu: `sort.name` is not in the locale yet,
    // so the catalogue's own product-name label stands in until it lands.
    expect(within(menu).queryByText('sort.name')).toBeNull();

    await user.click(within(menu).getByRole('menuitemradio', { name: 'Lowest price' }));

    await waitFor(() => {
      expect(lastListQuery()).toMatchObject({ page: 1, sortBy: 'price_asc' });
    });
  });

  it('applies status, category, «فقط تخفیف‌دار» and «کم‌موجودی» from the sheet and resets the page', async () => {
    const user = userEvent.setup();
    harness.routes['/api/v1/merchant/products'] = productPage([plainMug], 45);
    renderPage();
    await screen.findByText('Handmade mug');

    // Walk to page 2 first, so the "every change resets the page" rule is proven.
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ page: 2 }));

    await user.click(screen.getByRole('button', { name: 'Filters' }));
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });

    await user.click(within(sheet).getByRole('radio', { name: 'Inactive' }));
    await pickLeaf(user);
    await user.click(within(sheet).getByRole('switch', { name: 'Discounted only' }));
    await user.click(within(sheet).getByRole('switch', { name: 'Low stock' }));

    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));

    await waitFor(() => {
      expect(lastListQuery()).toMatchObject({
        page: 1,
        isActive: false,
        globalCategoryId: LEAF_ID,
        onSaleOnly: true,
        lowStockBelow: 5,
        sortBy: 'newest',
      });
    });
    expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull();

    // The toolbar carries the active-filter count of all four axes.
    const filtersButton = screen.getByRole('button', { name: /Filters/ });
    expect(within(filtersButton).getByText('4')).toBeInTheDocument();
  });

  it('clears every filter from the sheet footer in one tap', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Handmade mug');

    await user.click(screen.getByRole('button', { name: 'Filters' }));
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });
    await user.click(within(sheet).getByRole('switch', { name: 'Discounted only' }));
    await user.click(within(sheet).getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(lastListQuery()).toMatchObject({ onSaleOnly: true }));

    await user.click(screen.getByRole('button', { name: /Filters/ }));
    const reopened = await screen.findByRole('dialog', { name: 'Filters' });
    await user.click(within(reopened).getByRole('button', { name: 'Clear' }));

    // QA L3 — the reset lands in the draft; it is committed by «Apply filters».
    await user.click(within(reopened).getByRole('button', { name: 'Apply filters' }));
    expect(within(reopened).getByRole('switch', { name: 'Discounted only' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(
      within(within(reopened).getByRole('group', { name: 'Status' })).getByRole('radio', {
        name: 'All',
      }),
    ).toHaveAttribute('aria-checked', 'true');

    // A cached unfiltered page is reused (30 s staleTime), so prove the committed state
    // through the next request: a different sort must carry no filter params at all.
    await user.click(screen.getByRole('button', { name: 'Sort' }));
    await user.click(
      within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: 'Highest price' }),
    );

    await waitFor(() => {
      const query = lastListQuery() ?? {};
      expect(query).toMatchObject({ page: 1, sortBy: 'price_desc' });
      expect(query.onSaleOnly).toBeUndefined();
      expect(query.isActive).toBeUndefined();
      expect(query.globalCategoryId).toBeUndefined();
      expect(query.lowStockBelow).toBeUndefined();
    });
  });

  it('renders the struck-through previous price and the -N% pill only for a real discount', async () => {
    harness.routes['/api/v1/merchant/products'] = productPage([saleMug, plainMug], 2);
    renderPage();

    const saleCard = (await screen.findByText('Discounted mug')).closest('li') as HTMLElement;
    const struck = within(saleCard).getByText('500,000 Toman');
    expect(struck.tagName).toBe('BDI');
    expect(struck.className).toContain('line-through');
    expect(struck.className).toContain('text-caption');
    expect(struck.className).toContain('text-muted-foreground');

    // Current price stays the primary, bold run.
    const current = within(saleCard).getByText('250,000 Toman');
    expect(current.className).toContain('font-bold');
    expect(current.className).not.toContain('line-through');

    // A subtle pill, never a filled primary.
    const discount = within(saleCard).getByText('-50%');
    expect(discount.closest('span')?.className).toContain('rounded-badge');
    expect(discount.closest('span')?.className).toContain('border');

    // The undiscounted row keeps exactly one money run and no percent pill.
    const plainCard = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
    expect(within(plainCard).getAllByText(/Toman$/)).toHaveLength(1);
    expect(within(plainCard).queryByText(/%/)).toBeNull();
  });
});

describe('MerchantProductsPage — Wave 9 compare-at price form', () => {
  async function openCreateForm() {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Handmade mug');
    // The category badge proves the category list is loaded, so the create sheet
    // opens instead of redirecting to the categories tab.
    await screen.findByText('Mugs');
    await user.click(screen.getByRole('button', { name: 'New product' }));
    const dialog = await screen.findByRole('dialog', { name: 'New product' });
    return { user, dialog };
  }

  it('posts the parsed sale price without retired discount fields or preview', async () => {
    const { user, dialog } = await openCreateForm();

    await pickLeaf(user);
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Sale mug');
    await user.type(within(dialog).getByLabelText(/^Sale price/), '100000');
    expect(within(dialog).queryByLabelText('Original price (optional)')).toBeNull();
    expect(within(dialog).queryByText(/33% off/)).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      const post = harness.requests.find((request) => request.method === 'POST');
      expect(post?.path).toBe('/api/v1/merchant/products');
      expect(post?.body).toMatchObject({ price: 100000 });
      expect(post?.body).not.toHaveProperty('compareAtPrice');
      expect(post?.body).not.toHaveProperty('clearCompareAtPrice');
    });
  });

  it('never carries a negative sign and blocks an empty sale price without a request', async () => {
    const { user, dialog } = await openCreateForm();

    await pickLeaf(user);
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Sale mug');
    const sale = within(dialog).getByLabelText(/^Sale price/);
    // F8 — the money field is unsigned: the sign is dropped and never reaches the form.
    await user.type(sale, '-1');
    expect(sale).toHaveValue('1');
    expect(within(dialog).queryByLabelText('Original price (optional)')).toBeNull();

    await user.clear(sale);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(sale).toHaveAttribute('aria-invalid', 'true'));
    expect(harness.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('renders a legacy compare-at API rejection as safe localized feedback, not a retired field error', async () => {
    harness.mutationResult = {
      error: { code: 'invalid_compare_at_price', detail: 'CompareAtPrice must exceed Price.' },
    };
    const { user, dialog } = await openCreateForm();

    await pickLeaf(user);
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Sale mug');
    await user.type(within(dialog).getByLabelText(/^Sale price/), '100000');
    expect(within(dialog).queryByLabelText('Original price (optional)')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    const sale = within(dialog).getByLabelText(/^Sale price/);
    await within(dialog).findByText('Sale price must be lower than the original price.');
    expect(sale).toHaveAttribute('aria-invalid', 'false');
    const post = harness.requests.find((request) => request.method === 'POST');
    expect(post?.body).not.toHaveProperty('compareAtPrice');
    expect(
      within(dialog).getByText('Sale price must be lower than the original price.'),
    ).toBeInTheDocument();
    // The raw English detail is diagnostics only, never visible copy.
    expect(screen.queryByText('CompareAtPrice must exceed Price.')).toBeNull();
  });

  it('edits the sale price without clearing the stored legacy discount', async () => {
    harness.routes['/api/v1/merchant/products'] = productPage([saleMug], 1);
    const user = userEvent.setup();
    renderPage();

    const card = (await screen.findByText('Discounted mug')).closest('li') as HTMLElement;
    await user.click(within(card).getByRole('button', { name: 'Edit product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product' });

    expect(within(dialog).queryByLabelText('Original price (optional)')).toBeNull();
    // F8 — the money field shows the grouped value and still emits the raw number.
    expect(within(dialog).getByLabelText(/^Sale price/)).toHaveValue('250,000');
    await user.clear(within(dialog).getByLabelText(/^Sale price/));
    await user.type(within(dialog).getByLabelText(/^Sale price/), '300000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      const patch = harness.requests.find((request) => request.method === 'PATCH');
      expect(patch?.path).toBe('/api/v1/merchant/products/{id}');
      expect(patch?.body).toMatchObject({ price: 300000 });
      expect(patch?.body).not.toHaveProperty('compareAtPrice');
      expect(patch?.body).not.toHaveProperty('clearCompareAtPrice');
    });
  });
});

describe('MerchantProductsPage — Wave 9 single search clear control', () => {
  it('renders one page-owned clear button, inherits the page direction and labels it', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Handmade mug');

    const search = screen.getByRole('searchbox', { name: 'Search' });
    expect(search).toHaveClass('text-start');
    expect(search).not.toHaveAttribute('dir');
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();

    await user.type(search, 'mug');
    const clear = await screen.findByRole('button', { name: 'Clear search' });
    expect(clear).toHaveClass('size-11', 'min-h-11');

    await user.click(clear);
    expect(search).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull();

    // The unfiltered page is a cached scope, so prove the reset with the next term.
    await user.type(search, 'cup');
    await waitFor(() => expect(lastListQuery()?.q).toBe('cup'));
  });
});
