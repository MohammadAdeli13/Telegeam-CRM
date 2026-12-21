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
  permissions: [],
  accessExpiresAtUtc: null,
  isExpired: false,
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
  it('marks children with a full-width connector card and keeps an orphan at the root', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);

    // §2.3 — no ragged indent: the child card keeps the full width and carries the
    // hierarchy inside it (start-side connector + «زیردسته» badge), readable in both
    // directions because both classes are logical.
    const sneakersRow = (await screen.findByText('Sneakers')).closest('li') as HTMLElement;
    const nestedList = sneakersRow.closest('ul') as HTMLElement;
    expect(nestedList.className).not.toContain('ps-3');
    const sneakersCard = sneakersRow.firstElementChild as HTMLElement;
    // b7 §2.3 — the rail belongs to the indented group, not to each child card.
    expect(nestedList.className).toContain('border-s-2');
    expect(nestedList.className).toContain('ps-4');
    expect(sneakersCard.className).not.toContain('border-s-2');
    expect(within(sneakersCard).getByText('Subcategory')).toBeInTheDocument();

    const clothingLi = (await screen.findByText('Clothing')).closest('li') as HTMLElement;
    // The root list is the outer one; the child list nests inside Clothing's <li>.
    const rootList = clothingLi.closest('ul') as HTMLElement;
    expect(rootList).not.toBe(nestedList);
    const clothingCard = clothingLi.firstElementChild as HTMLElement;
    expect(clothingCard.className).not.toContain('border-s-2');

    // Every existing row keeps its badge and its two affordances.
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
    await user.type(within(dialog).getByLabelText(/^Sale price/), '1000');
    await user.type(within(dialog).getByLabelText('Stock'), '3');
    expect(within(dialog).queryByLabelText(/compare.?at|original price/i)).toBeNull();

    const addRow = within(dialog).getByRole('button', { name: 'Add row' });
    await user.click(addRow);
    await user.click(addRow);

    const keys = within(dialog).getAllByRole('textbox', { name: /^e\.g\. Dimensions/ });
    const values = within(dialog).getAllByRole('textbox', { name: /^e\.g\. 150 g/ });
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
    await user.type(within(dialog).getByLabelText(/^Sale price/), '1000');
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

    expect(within(dialog).getAllByRole('textbox', { name: /^e\.g\. Dimensions/ })).toHaveLength(1);
    expect((within(dialog).getByRole('textbox', { name: /^e\.g\. Dimensions/ }) as HTMLInputElement).value).toBe('Material');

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
    await user.type(within(dialog).getByLabelText(/^Sale price/), '1000');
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

/**
 * v0.3.0-b3 F6/F7 — the product spec sheet's inherited rows are pinned (category order,
 * read-only key, no reorder controls) while the seller's own rows stay editable, and a
 * choice row explains itself with a live selected count and a check glyph per chip.
 * The category editor keeps its own drag handle and its choice-options guidance.
 */
describe('inherited specification rows (§F6) + choice guidance (§F7)', () => {
  const template = [
    { key: 'Color', type: 'choice', options: ['Red', 'Blue'] },
    { key: 'Material', type: 'text', options: [] },
  ];

  function seedTemplatedCategory() {
    mockRoutes['/api/v1/merchant/categories'] = {
      items: [{ ...shoes, specificationTemplate: template, effectiveSpecificationTemplate: template }],
      page: 1,
      pageSize: 100,
      total: 1,
    };
  }

  async function openEditMug(user: ReturnType<typeof userEvent.setup>) {
    const card = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
    await user.click(within(card).getByRole('button', { name: 'Edit product' }));
    return screen.findByRole('dialog', { name: 'Edit product' });
  }

  it('pins inherited rows in template order with a read-only key and no reorder controls', async () => {
    seedTemplatedCategory();
    const user = userEvent.setup();
    renderPage();
    const dialog = await openEditMug(user);

    const rows = [...dialog.querySelectorAll('[data-spec-row]')] as HTMLElement[];
    expect(rows).toHaveLength(2);
    rows.forEach((row) => expect(row).toHaveAttribute('data-inherited', 'true'));

    const keys = within(dialog).getAllByRole('textbox', { name: /^e\.g\. Dimensions/ }) as HTMLTextAreaElement[];
    expect(keys.map((input) => input.value)).toEqual(['Color', 'Material']);
    keys.forEach((input) => expect(input).toBeDisabled());

    // No drag handle and no up/down affordance anywhere in the product editor.
    expect(within(dialog).queryByRole('button', { name: /Reorder row|Move row/ })).toBeNull();
    expect(dialog.querySelector('[data-reorder-row]')).toBeNull();

    // …but the inherited row's value is still the merchant's to fill in.
    const value = within(dialog).getAllByRole('textbox', { name: /^e\.g\. 150 g/ })[0]!;
    expect(value).not.toBeDisabled();
    await user.clear(value);
    await user.type(value, 'Porcelain');
    expect(value).toHaveValue('Porcelain');
  });

  it('keeps seller rows free and submits them after the inherited rows', async () => {
    seedTemplatedCategory();
    const user = userEvent.setup();
    renderPage();
    const dialog = await openEditMug(user);

    await user.click(within(within(dialog).getByRole('group', { name: 'Options for row 1' })).getByRole('button', { name: 'Red' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add row' }));

    const rows = [...dialog.querySelectorAll('[data-spec-row]')] as HTMLElement[];
    expect(rows).toHaveLength(3);
    const seller = rows[2] as HTMLElement;
    expect(seller).not.toHaveAttribute('data-inherited');

    const sellerKey = within(seller).getByRole('textbox', { name: /^e\.g\. Dimensions/ });
    expect(sellerKey).not.toBeDisabled();
    await user.type(sellerKey, 'Weight');
    await user.type(within(seller).getByRole('textbox', { name: /^e\.g\. 150 g/ }), '300g');

    // Only the seller's own row can be removed — inherited rows have no remove button.
    expect(within(dialog).getAllByRole('button', { name: 'Remove row' })).toHaveLength(1);

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const body = (patchMock.mock.calls[0]?.[1] as unknown as { body: Record<string, unknown> }).body;
    // Rendered order === submitted order: template first, seller rows after.
    expect(body.specifications).toEqual([
      { key: 'Color', value: 'Red', values: ['Red'] },
      { key: 'Material', value: 'Ceramic' },
      { key: 'Weight', value: '300g' },
    ]);
  });

  it('explains a choice row: helper copy, live selected count and a check glyph on selected chips', async () => {
    seedTemplatedCategory();
    const user = userEvent.setup();
    renderPage();
    const dialog = await openEditMug(user);

    const group = within(dialog).getByRole('group', { name: 'Options for row 1' });
    expect(within(dialog).getByText(/These options come from the category/)).toBeInTheDocument();
    expect(within(dialog).getByText('0 selected')).toBeInTheDocument();

    const red = within(group).getByRole('button', { name: 'Red' });
    const blue = within(group).getByRole('button', { name: 'Blue' });
    expect(red).toHaveAttribute('aria-pressed', 'false');
    // No decorative check slot: the chip glyph area is empty in both states.
    expect(red.querySelector('svg')).toBeNull();

    await user.click(red);
    await user.click(blue);
    expect(red).toHaveAttribute('aria-pressed', 'true');
    expect(red.querySelector('svg')).toBeNull();
    expect(blue.querySelector('svg')).toBeNull();
    expect(within(dialog).getByText('2 selected')).toBeInTheDocument();

    await user.click(red);
    expect(red.querySelector('svg')).toBeNull();
    expect(within(dialog).getByText('1 selected')).toBeInTheDocument();
  });

  it('keeps the category editor’s drag handle, up/down buttons and options guidance', async () => {
    seedTemplatedCategory();
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);

    const shoesRow = await rowCard('Shoes');
    await user.click(within(shoesRow).getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });

    const firstTemplateRow = within(dialog).getAllByTestId('template-row')[0]!;
    const reorderWrapper = firstTemplateRow.closest('[data-reorder-row]');
    expect(reorderWrapper).toBe(firstTemplateRow);
    const keyLine = firstTemplateRow.querySelector('.flex.min-w-0.items-center.gap-2');
    const controlsLine = firstTemplateRow.querySelector('.flex.min-w-0.flex-wrap.items-center.gap-2');
    expect(keyLine).toContainElement(within(firstTemplateRow).getByRole('textbox', { name: /^Template specification/ }));
    expect(keyLine).toContainElement(within(firstTemplateRow).getByRole('button', { name: 'Reorder row 1' }));
    expect(keyLine).not.toContainElement(within(firstTemplateRow).getByLabelText('Type'));
    expect(controlsLine).toContainElement(within(firstTemplateRow).getByLabelText('Type'));
    const draftRow = within(dialog).getByTestId('template-draft-row');
    const draftInput = within(draftRow).getByRole('textbox', { name: 'New specification name' });
    const draftType = within(draftRow).getByLabelText('Type');
    const draftTypeLine = draftType.closest('.flex.min-w-0.flex-wrap.items-center.gap-2');
    expect(draftInput).toHaveClass('w-full');
    expect(draftInput.parentElement).not.toContainElement(draftType);
    expect(draftTypeLine).toContainElement(draftType);
    expect(draftTypeLine).toContainElement(within(draftRow).getByRole('button', { name: 'Add specification' }));
    expect(within(dialog).getByRole('button', { name: 'Remove option Red' })).toHaveClass('size-11');
    expect(within(dialog).getByRole('button', { name: 'Remove option Red' }).closest('li')).toHaveClass('min-h-11');
    expect(within(dialog).getByRole('button', { name: 'Move template row 2 up' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Move template row 1 down' })).toBeInTheDocument();

    // RED regression: choice options are discrete removable chips, not a comma string.
    expect(within(dialog).getByRole('button', { name: 'Remove option Red' })).toBeInTheDocument();
    await user.selectOptions(within(dialog).getAllByLabelText('Type')[1] as HTMLElement, 'choice');
    expect(within(dialog).getAllByTestId('template-options-manager')).toHaveLength(2);

    // Zero-Feature-Loss (review M5): the category order controls still reorder for real.
    const templateKeys = () =>
      (within(dialog).getAllByLabelText(/^Template specification/) as HTMLInputElement[]).map((input) => input.value);
    const before = templateKeys();
    expect(before.length).toBeGreaterThan(1);
    await user.click(within(dialog).getByRole('button', { name: 'Move template row 2 up' }));
    const afterUp = templateKeys();
    expect(afterUp[0]).toBe(before[1]);
    expect(afterUp[1]).toBe(before[0]);
    await user.click(within(dialog).getByRole('button', { name: 'Move template row 1 down' }));
    expect(templateKeys()).toEqual(before);
  });
});
