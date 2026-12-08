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
 * v0.3.0-a2 F1 — the merchant catalogue UX (frontend phase).
 *
 * Covers the category specification-template editor (validation, limits, the
 * absent = unchanged / `[]` = clear PATCH matrix), the deactivation dependency
 * notice (cancel writes nothing, confirm writes once), the category-driven
 * specification suggestions (merge, category switch, custom-row retention,
 * untouched PATCH omission), the responsive row editor at 360 px, and the
 * sale/original price invariant with its exact payload mapping.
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

const postMock = vi.mocked(apiClient.POST);
const patchMock = vi.mocked(apiClient.PATCH);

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

const TIMESTAMP = '2026-11-01T00:00:00Z';

const mugs = {
  id: 'cat-mugs',
  name: 'Mugs',
  nameEn: 'Mugs',
  slug: 'mugs',
  sortOrder: 0,
  isActive: true,
  parentCategoryId: null,
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
  specificationTemplate: ['Material', 'Capacity'],
};

const pots = {
  ...mugs,
  id: 'cat-pots',
  name: 'Pots',
  nameEn: 'Pots',
  slug: 'pots',
  specificationTemplate: ['Material', 'Diameter'],
};

const product = {
  id: 'prod-mug',
  categoryId: mugs.id,
  name: 'Handmade mug',
  nameEn: null,
  description: null,
  price: 250000,
  compareAtPrice: null,
  stock: 7,
  isActive: true,
  primaryImageUrl: null,
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
  shortId: 'AbCdEfGhIjKlMnOpQrStUv',
  miniAppProductUrl: null,
  sku: null,
  costPrice: null,
  specifications: [{ key: 'Material', value: 'Ceramic' }, { key: 'Custom', value: 'Gift box' }],
};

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

function bodyOf(call: unknown): Record<string, unknown> {
  const [, options] = call as [string, { body?: Record<string, unknown> }];
  return options?.body ?? {};
}

async function openCategoriesTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Categories/ }));
}

beforeEach(() => {
  setAppLanguage('en');
  mockRoutes['/api/v1/merchant/categories'] = {
    items: [mugs, pots],
    page: 1,
    pageSize: 100,
    total: 2,
  };
  mockRoutes['/api/v1/merchant/products'] = {
    items: [product],
    page: 1,
    pageSize: 20,
    total: 1,
  };
  mockRoutes['/api/v1/merchant/products/{productId}/images'] = [];
  seedSession();
  postMock.mockClear();
  patchMock.mockClear();
});

afterEach(() => {
  clearSession();
  vi.restoreAllMocks();
});

describe('category specification template editor (§2.3)', () => {
  it('adds trimmed keys and rejects an empty or case-insensitive duplicate', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);
    await user.click(await screen.findByRole('button', { name: 'New category' }));

    const dialog = await screen.findByRole('dialog', { name: 'New category' });
    const draft = within(dialog).getByLabelText('New specification key');

    // An empty key is refused with the inline validation message.
    await user.click(within(dialog).getByRole('button', { name: 'Add key' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Key must be 1–64 characters and unique.',
    );

    // A trimmed key is stored trimmed.
    await user.type(draft, '  Material  ');
    await user.click(within(dialog).getByRole('button', { name: 'Add key' }));
    expect(within(dialog).getByLabelText('Template key 1')).toHaveValue('Material');

    // The same key in a different case is a duplicate.
    await user.type(draft, 'material');
    await user.click(within(dialog).getByRole('button', { name: 'Add key' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Key must be 1–64 characters and unique.',
    );
    expect(within(dialog).getAllByLabelText(/^Template key /)).toHaveLength(1);
  });

  // 60 user events on a cold runner exceed vitest's 5 s default: the loop is the point (30 keys), the
  // wall clock is not, so the timeout only absorbs CI scheduling noise.
  it('stops at 30 template keys', { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);
    await user.click(await screen.findByRole('button', { name: 'New category' }));

    const dialog = await screen.findByRole('dialog', { name: 'New category' });
    const draft = within(dialog).getByLabelText('New specification key');
    for (let index = 0; index < 30; index += 1) {
      await user.type(draft, `Key ${index}`);
      await user.click(within(dialog).getByRole('button', { name: 'Add key' }));
    }

    expect(within(dialog).getByRole('button', { name: 'Add key' })).toBeDisabled();
    expect(within(dialog).getByText('At most 30 keys are allowed.')).toBeInTheDocument();
    expect(within(dialog).getAllByLabelText(/^Template key /)).toHaveLength(30);
  });

  it('creates with the normalized template array', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);
    await user.click(await screen.findByRole('button', { name: 'New category' }));

    const dialog = await screen.findByRole('dialog', { name: 'New category' });
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Cups');
    await user.type(within(dialog).getByLabelText('New specification key'), 'Material');
    await user.click(within(dialog).getByRole('button', { name: 'Add key' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(postMock.mock.calls[0])).toMatchObject({
      name: 'Cups',
      specificationTemplate: ['Material'],
    });
  });

  it('reports a server-rejected template inline on the editor, never as a banner', async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValueOnce({
      error: { code: 'invalid_specification_template', detail: 'raw server text' },
      response: new Response(),
    } as never);
    renderPage();
    await openCategoriesTab(user);
    await user.click(await screen.findByRole('button', { name: 'New category' }));

    const dialog = await screen.findByRole('dialog', { name: 'New category' });
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Cups');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'Specification template keys must be unique, non-empty, and no longer than 64 characters (up to 30 keys).',
    );
    expect(within(dialog).queryByRole('status')).toBeNull();
    expect(document.body.textContent ?? '').not.toContain('raw server text');
  });

  it('omits the template on an untouched edit and sends [] once it is cleared', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);

    const mugsRow = (await screen.findByRole('heading', { name: 'Mugs' })).closest('li') as HTMLElement;
    await user.click(within(mugsRow).getByRole('button', { name: 'Edit' }));

    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
    expect(within(dialog).getByLabelText('Template key 1')).toHaveValue('Material');
    expect(within(dialog).getByLabelText('Template key 2')).toHaveValue('Capacity');

    // Untouched: the field is absent, so the stored template stays unchanged.
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).not.toHaveProperty('specificationTemplate');

    // Explicitly emptied: `[]` clears the stored template.
    patchMock.mockClear();
    const mugsRowAgain = (await screen.findByRole('heading', { name: 'Mugs' })).closest(
      'li',
    ) as HTMLElement;
    await user.click(within(mugsRowAgain).getByRole('button', { name: 'Edit' }));
    const reopened = await screen.findByRole('dialog', { name: 'Edit category' });
    // Remove key 1; the second row keeps its own stable accessible name.
    await user.click(within(reopened).getByRole('button', { name: 'Remove key 1' }));
    await user.click(within(reopened).getByRole('button', { name: 'Remove key 2' }));
    await user.click(within(reopened).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).toMatchObject({ specificationTemplate: [] });
  });
});

describe('category deactivation notice (§1.2)', () => {
  it('cancels without mutating and confirms with a single PATCH', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);

    const mugsRow = (await screen.findByRole('heading', { name: 'Mugs' })).closest('li') as HTMLElement;
    await user.click(within(mugsRow).getByRole('button', { name: 'Edit' }));

    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
    await user.click(within(dialog).getByRole('switch', { name: /Visible/i }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    const notice = await within(dialog).findByRole('alert');
    expect(within(notice).getByText(/hidden from the storefront/i)).toBeInTheDocument();
    expect(within(notice).getByText(/stored activity flags will not change/i)).toBeInTheDocument();

    // Cancel: no request at all.
    await user.click(within(notice).getByRole('button', { name: 'Cancel' }));
    expect(patchMock).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole('alert')).toBeNull();

    // Confirm: exactly one PATCH, with `isActive: false`.
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    const again = await within(dialog).findByRole('alert');
    await user.click(within(again).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).toMatchObject({ isActive: false });
  });

  it('keeps an inactive category’s dependency state visible while it stays off', async () => {
    const archived = {
      ...mugs,
      id: 'cat-archived',
      name: 'Archived',
      nameEn: 'Archived',
      slug: 'archived',
      isActive: false,
      specificationTemplate: [],
    };
    mockRoutes['/api/v1/merchant/categories'] = {
      items: [archived],
      page: 1,
      pageSize: 100,
      total: 1,
    };

    const user = userEvent.setup();
    renderPage();
    await openCategoriesTab(user);

    const row = (await screen.findByRole('heading', { name: 'Archived' })).closest(
      'li',
    ) as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Edit' }));

    const dialog = await screen.findByRole('dialog', { name: 'Edit category' });
    const note = within(dialog).getByRole('note');
    expect(note).toHaveTextContent(/This category is inactive/i);
    expect(note).toHaveTextContent(/stored activity flags are unchanged/i);

    // Reactivation removes the warning without any save; switching it off again restores it.
    await user.click(within(dialog).getByRole('switch', { name: /Visible/i }));
    expect(within(dialog).queryByRole('note')).toBeNull();
    await user.click(within(dialog).getByRole('switch', { name: /Visible/i }));
    expect(within(dialog).getByRole('note')).toBeInTheDocument();
    expect(patchMock).not.toHaveBeenCalled();
  });
});

describe('category-driven specification suggestions (§2.3)', () => {
  async function openEditProduct() {
    const user = userEvent.setup();
    renderPage();
    const card = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
    await user.click(within(card).getByRole('button', { name: 'Edit product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product' });
    return { user, dialog };
  }

  it('seeds the template keys, keeps saved values and retains custom rows', async () => {
    const { dialog } = await openEditProduct();

    const keys = within(dialog)
      .getAllByLabelText('Key')
      .map((input) => (input as HTMLInputElement).value);
    // Saved rows keep their order and values; the missing template key is appended blank.
    expect(keys).toEqual(['Material', 'Custom', 'Capacity']);
    expect((within(dialog).getAllByLabelText('Value')[0] as HTMLInputElement).value).toBe('Ceramic');
    expect((within(dialog).getAllByLabelText('Value')[1] as HTMLInputElement).value).toBe('Gift box');
    expect((within(dialog).getAllByLabelText('Value')[2] as HTMLInputElement).value).toBe('');
  });

  it('omits specifications from an untouched PATCH', async () => {
    const { user, dialog } = await openEditProduct();

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).not.toHaveProperty('specifications');
  });

  it('adds only the missing keys when the category changes and never drops saved rows', async () => {
    const { user, dialog } = await openEditProduct();

    await user.selectOptions(within(dialog).getByLabelText('Category'), pots.id);

    const keys = within(dialog)
      .getAllByLabelText('Key')
      .map((input) => (input as HTMLInputElement).value);
    expect(keys).toEqual(['Material', 'Custom', 'Capacity', 'Diameter']);
    expect(new Set(keys.map((key) => key.toLocaleLowerCase())).size).toBe(keys.length);
    // The saved values survive the category switch untouched.
    expect((within(dialog).getAllByLabelText('Value')[0] as HTMLInputElement).value).toBe('Ceramic');
    expect((within(dialog).getAllByLabelText('Value')[1] as HTMLInputElement).value).toBe('Gift box');
  });

  it('sends the merged rows once the editor is touched', async () => {
    const { user, dialog } = await openEditProduct();

    const capacity = within(dialog).getAllByLabelText('Value')[2] as HTMLInputElement;
    await user.type(capacity, '350ml');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).toMatchObject({
      specifications: [
        { key: 'Material', value: 'Ceramic' },
        { key: 'Custom', value: 'Gift box' },
        { key: 'Capacity', value: '350ml' },
      ],
    });
  });

  it('keeps the rows free of horizontal overflow at 360px', async () => {
    const { dialog } = await openEditProduct();

    const rows = within(dialog).getByTestId('specification-rows');
    expect(rows.scrollWidth).toBeLessThanOrEqual(rows.clientWidth);
    // The row grid stacks on narrow widths and never truncates its inputs.
    const row = rows.firstElementChild as HTMLElement;
    expect(row.className).toContain('grid-cols-1');
    expect(row.className).toContain('sm:grid-cols-');
    expect(row.className).not.toContain('truncate');
  });

  it('shows «Product specifications» as the section title without «Key and value» copy', async () => {
    const { dialog } = await openEditProduct();

    expect(within(dialog).getByText('Product specifications')).toBeInTheDocument();
    expect(within(dialog).queryByText(/Key and value/)).toBeNull();
  });
});

describe('sale and original price form (§5.1)', () => {
  async function openCreateProduct() {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Handmade mug');
    await screen.findByText('Mugs');
    await user.click(screen.getByRole('button', { name: 'New product' }));
    const dialog = await screen.findByRole('dialog', { name: 'New product' });
    return { user, dialog };
  }

  it('blocks a sale price that is not strictly below the original price', async () => {
    const { user, dialog } = await openCreateProduct();

    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Sale mug');
    await user.type(within(dialog).getByLabelText('Sale price'), '100000');
    await user.type(within(dialog).getByLabelText('Original price (optional)'), '100000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(
      await within(dialog).findByText('Sale price must be lower than the original price.'),
    ).toBeInTheDocument();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('maps the sale and original prices onto price and compareAtPrice', async () => {
    const { user, dialog } = await openCreateProduct();

    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Sale mug');
    await user.type(within(dialog).getByLabelText('Sale price'), '100000');
    await user.type(within(dialog).getByLabelText('Original price (optional)'), '150000');
    expect(within(dialog).getByText(/33% off/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(postMock.mock.calls[0])).toMatchObject({
      price: 100000,
      compareAtPrice: 150000,
    });
  });

  it('clears the original price with clearCompareAtPrice on edit', async () => {
    mockRoutes['/api/v1/merchant/products'] = {
      items: [{ ...product, compareAtPrice: 500000 }],
      page: 1,
      pageSize: 20,
      total: 1,
    };
    const user = userEvent.setup();
    renderPage();

    const card = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
    await user.click(within(card).getByRole('button', { name: 'Edit product' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit product' });

    expect(within(dialog).getByLabelText('Sale price')).toHaveValue('250000');
    expect(within(dialog).getByLabelText('Original price (optional)')).toHaveValue(500000);

    await user.clear(within(dialog).getByLabelText('Original price (optional)'));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).toMatchObject({
      price: 250000,
      compareAtPrice: null,
      clearCompareAtPrice: true,
    });
  });

  it('does not let an unfilled template suggestion block a category switch', async () => {
    const { user, dialog } = await openCreateProduct();

    // Switching category seeds the new template's keys as blank suggestions; the
    // editor is now "touched" but no key/value pair was entered.
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'cat-pots');
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Blank template mug');
    await user.type(within(dialog).getByLabelText('Sale price'), '120000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(within(dialog).queryByText('Every row must be complete.')).toBeNull();
    const body = bodyOf(postMock.mock.calls[0]);
    expect(body).toMatchObject({ price: 120000, categoryId: 'cat-pots' });
    expect(body.specifications ?? []).toEqual([]);
  });
});
