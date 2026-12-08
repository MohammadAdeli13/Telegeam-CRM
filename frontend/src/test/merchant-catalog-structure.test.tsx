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
 * v0.3.0-a1 §1.5/§2.9 — the merchant panel's structured catalogue.
 *
 * Covers the parent select (options filtered to the legal parents, «no parent» sending an
 * explicit clear instead of a null id), the categories tab's tree with its orphan rule, the
 * distinct `category_has_children` message, and the repeatable spec-sheet editor (add /
 * remove / 30-row stop / display order). Every string comes from the `en` locale; the
 * Persian twins live in `fa.json` and are pinned by `i18n-parity.test.ts`.
 */
const { mockRoutes } = vi.hoisted(() => ({ mockRoutes: {} as Record<string, unknown> }));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async (path: string) => ({
        data: mockRoutes[path] ?? null,
        response: new Response(),
      })),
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
};

const CATEGORY_TIMESTAMP = '2026-11-01T00:00:00Z';

const clothing = {
  id: 'cat-clothing',
  name: 'Clothing',
  nameEn: null,
  slug: 'clothing',
  sortOrder: 0,
  isActive: true,
  parentCategoryId: null,
  createdAt: CATEGORY_TIMESTAMP,
  updatedAt: CATEGORY_TIMESTAMP,
};

const shoes = {
  id: 'cat-shoes',
  name: 'Shoes',
  nameEn: null,
  slug: 'shoes',
  sortOrder: 0,
  isActive: true,
  parentCategoryId: clothing.id,
  createdAt: CATEGORY_TIMESTAMP,
  updatedAt: CATEGORY_TIMESTAMP,
};

const sneakers = {
  id: 'cat-sneakers',
  name: 'Sneakers',
  nameEn: null,
  slug: 'sneakers',
  sortOrder: 0,
  isActive: true,
  parentCategoryId: shoes.id,
  createdAt: CATEGORY_TIMESTAMP,
  updatedAt: CATEGORY_TIMESTAMP,
};

const home = {
  id: 'cat-home',
  name: 'Home',
  nameEn: null,
  slug: 'home',
  sortOrder: 0,
  isActive: true,
  parentCategoryId: null,
  createdAt: CATEGORY_TIMESTAMP,
  updatedAt: CATEGORY_TIMESTAMP,
};

/** Orphan rule (§1.5): its parent is not in the loaded page, so it renders as a root. */
const archive = {
  id: 'cat-archive',
  name: 'Archive',
  nameEn: null,
  slug: 'archive',
  sortOrder: 3,
  isActive: false,
  parentCategoryId: 'cat-not-loaded',
  createdAt: CATEGORY_TIMESTAMP,
  updatedAt: CATEGORY_TIMESTAMP,
};

const categories = [clothing, shoes, sneakers, home, archive];

const mug = {
  id: '00000000-0000-0000-0000-000000000101',
  categoryId: shoes.id,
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
  sku: null,
  costPrice: null,
  specifications: [{ key: 'Material', value: 'Ceramic' }],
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

const patchMock = vi.mocked(apiClient.PATCH);
const postMock = vi.mocked(apiClient.POST);
const deleteMock = vi.mocked(apiClient.DELETE);

beforeEach(() => {
  setAppLanguage('en');
  mockRoutes['/api/v1/merchant/categories'] = { items: categories, total: categories.length };
  mockRoutes['/api/v1/merchant/products'] = {
    items: [mug],
    page: 1,
    pageSize: 20,
    total: 1,
  };
  mockRoutes['/api/v1/merchant/products/{productId}/images'] = [];
  seedMerchantSession();
  patchMock.mockClear();
  postMock.mockClear();
  deleteMock.mockClear();
});

afterEach(() => {
  clearSession();
  vi.restoreAllMocks();
});

/** W7-2 style helper: the category tab is a plain pressed button pair on this page. */
async function openCategoriesTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Categories/ }));
}

/**
 * The card of one tree row. A row's `<li>` also wraps its children's nested list, so a
 * `within(li)` query would see the descendants' controls too — scope to the row card.
 */
async function rowCard(name: string): Promise<HTMLElement> {
  const li = (await screen.findByText(name)).closest('li') as HTMLElement;
  return li.firstElementChild as HTMLElement;
}

describe('category parent select (§1.5)', () => {
  it('offers «no parent» plus every legal parent, preselecting the stored one', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);

    const shoesRow = await rowCard('Shoes');
    await user.click(within(shoesRow).getByRole('button', { name: 'Edit' }));

    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
    const select = within(dialog).getByLabelText('Parent category') as HTMLSelectElement;
    const labels = [...select.options].map((option) => option.textContent);

    expect(labels[0]).toBe('No parent (top level)');
    expect(labels).toContain('Clothing');
    expect(labels).toContain('Home');
    // The edited category and its whole subtree are never offered.
    expect(labels.some((label) => label?.includes('Shoes'))).toBe(false);
    expect(labels.some((label) => label?.includes('Sneakers'))).toBe(false);
    expect(select.value).toBe(clothing.id);
  });

  it('sends clearParentCategory (never parentCategoryId: null) when none is chosen', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);

    const shoesRow = await rowCard('Shoes');
    await user.click(within(shoesRow).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });

    await user.selectOptions(within(dialog).getByLabelText('Parent category'), '');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const [path, init] = patchMock.mock.calls[0] ?? [];
    expect(path).toBe('/api/v1/merchant/categories/{id}');
    const body = (init as unknown as { body: Record<string, unknown> }).body;
    expect(body.clearParentCategory).toBe(true);
    expect('parentCategoryId' in body).toBe(false);
    expect(body.parentCategoryId).not.toBeNull();
  });

  it('sends parentCategoryId only, with no clear flag, when a parent is picked', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);

    const shoesRow = await rowCard('Shoes');
    await user.click(within(shoesRow).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });

    await user.selectOptions(within(dialog).getByLabelText('Parent category'), home.id);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const body = (patchMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> })
      .body;
    expect(body.parentCategoryId).toBe(home.id);
    expect('clearParentCategory' in body).toBe(false);
  });
});

describe('categories tab tree (§1.5)', () => {
  it('indents children one step and keeps an orphan at the root', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);

    const sneakersRow = (await screen.findByText('Sneakers')).closest('li') as HTMLElement;
    const nestedList = sneakersRow.closest('ul') as HTMLElement;
    expect(nestedList.className).toContain('ps-3');

    const clothingLi = (await screen.findByText('Clothing')).closest('li') as HTMLElement;
    const rootList = clothingLi.closest('ul') as HTMLElement;
    expect(rootList.className).not.toContain('ps-3');

    // Every existing row keeps its badge and its two affordances.
    const clothingCard = clothingLi.firstElementChild as HTMLElement;
    expect(within(clothingCard).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(within(clothingCard).getByRole('button', { name: 'Delete' })).toBeInTheDocument();

    // Orphan: rendered as a root instead of disappearing.
    const archiveRow = (await screen.findByText('Archive')).closest('li') as HTMLElement;
    expect(archiveRow.closest('ul')).toBe(rootList);
  });

  it('shows category_has_children as its own message, not the in-use one', async () => {
    const user = userEvent.setup();
    deleteMock.mockResolvedValueOnce({
      error: { code: 'category_has_children' },
      response: new Response(),
    } as never);
    renderPage();
    await openCategoriesTab(user);

    const clothingRow = await rowCard('Clothing');
    await user.click(within(clothingRow).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete category' });
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }));

    expect(
      await screen.findByText('This category has child categories; move or delete them first.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('This category still has products and cannot be deleted.'),
    ).toBeNull();
  });
});

describe('spec sheet editor (§2.9)', () => {
  it('adds and removes rows and posts the surviving rows in display order', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New product' }));
    const dialog = await screen.findByRole('dialog', { name: 'New product' });
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Mug');
    await user.type(within(dialog).getByLabelText('Sale price'), '1000');
    await user.type(within(dialog).getByLabelText('Stock'), '3');
    expect(within(dialog).queryByLabelText(/compare.?at|original price/i)).toBeNull();

    const addRow = within(dialog).getByRole('button', { name: 'Add row' });
    await user.click(addRow);
    await user.click(addRow);

    const keys = within(dialog).getAllByLabelText('Key');
    const values = within(dialog).getAllByLabelText('Value');
    expect(keys).toHaveLength(2);
    await user.type(keys[0] as HTMLElement, 'Weight');
    await user.type(values[0] as HTMLElement, '300g');
    await user.type(keys[1] as HTMLElement, 'Material');
    await user.type(values[1] as HTMLElement, 'Ceramic');

    // Drop the first row: the second keeps its place, so order is display order.
    const removeButtons = within(dialog).getAllByRole('button', { name: 'Remove row' });
    expect(removeButtons).toHaveLength(2);
    await user.click(removeButtons[0] as HTMLElement);
    expect(within(dialog).getAllByRole('button', { name: 'Remove row' })).toHaveLength(1);

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = (postMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> }).body;
    expect(body.specifications).toEqual([{ key: 'Material', value: 'Ceramic' }]);
    expect('compareAtPrice' in body).toBe(false);
  });

  it('seeds ancestor choice options and round-trips selected values in display order', async () => {
    const user = userEvent.setup();
    const inherited = [{ key: 'Color', type: 'choice', options: ['Red', 'Blue'] }];
    mockRoutes['/api/v1/merchant/categories'] = { items: [{ ...shoes, specificationTemplate: [], effectiveSpecificationTemplate: inherited }], page: 1, pageSize: 100, total: 1 };
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'New product' }));
    const dialog = await screen.findByRole('dialog', { name: 'New product' });
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Mug');
    await user.type(within(dialog).getByLabelText('Sale price'), '1000');
    await user.type(within(dialog).getByLabelText('Stock'), '3');
    const options = within(dialog).getByRole('group', { name: 'Options for row 1' });
    await user.click(within(options).getByRole('button', { name: 'Red' }));
    await user.click(within(options).getByRole('button', { name: 'Blue' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = (postMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> }).body;
    expect(body.specifications).toEqual([{ key: 'Color', value: 'Red، Blue', values: ['Red', 'Blue'] }]);
  });

  it('stops at 30 rows and shows the limit message', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New product' }));
    const dialog = await screen.findByRole('dialog', { name: 'New product' });
    const addRow = within(dialog).getByRole('button', { name: 'Add row' });

    for (let index = 0; index < 30; index += 1) {
      await user.click(addRow);
    }

    expect(within(dialog).getByRole('button', { name: 'Add row' })).toBeDisabled();
    expect(within(dialog).getByText('At most 30 rows are allowed.')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button', { name: 'Remove row' })).toHaveLength(30);
  });

  it('hydrates from the product and sends [] once every row is removed', async () => {
    const user = userEvent.setup();
    renderPage();

    const card = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
    await user.click(within(card).getByRole('button', { name: 'Edit product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product' });

    expect(within(dialog).getAllByLabelText('Key')).toHaveLength(1);
    expect((within(dialog).getByLabelText('Key') as HTMLInputElement).value).toBe('Material');

    await user.click(within(dialog).getByRole('button', { name: 'Remove row' }));

    // An emptied editor is a real clear, not «untouched»: the array is sent as [].
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const body = (patchMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> })
      .body;
    expect(body.specifications).toEqual([]);
    // Nothing else is cleared just because the sheet was edited.
    expect('sku' in body).toBe(false);
    expect('clearSku' in body).toBe(false);
    expect('costPrice' in body).toBe(false);
    expect('clearCostPrice' in body).toBe(false);
  });

  it('renders sku_taken inline on the SKU field, never as a banner', async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValueOnce({
      error: { code: 'sku_taken' },
      response: new Response(),
    } as never);
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New product' }));
    const dialog = await screen.findByRole('dialog', { name: 'New product' });
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Mug');
    await user.type(within(dialog).getByLabelText('Sale price'), '1000');
    await user.type(within(dialog).getByLabelText('Stock'), '3');
    await user.type(within(dialog).getByLabelText('SKU'), 'NOOR-1042');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(
      await within(dialog).findByText('This SKU is already registered for another product.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('SKU')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).queryByRole('status')).toBeNull();
  });
});
