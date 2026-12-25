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
 * Merchant catalogue product form — FR-5 (sale-price only) plus the §7.1 global
 * leaf requirement. v0.11.0 PR-2 deleted the legacy tenant-category template
 * editor, the Categories tab and the category-driven specification suggestions,
 * so this file now pins the form that replaced them: a required global leaf
 * picked through the shared taxonomy picker, and no compare-at field.
 */
const { mockRoutes, leafRoutes } = vi.hoisted(() => ({
  mockRoutes: {} as Record<string, unknown>,
  leafRoutes: {} as Record<string, unknown>,
}));
vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(async (path: string, init?: { params?: { path?: Record<string, unknown> } }) => ({
        data:
          path === '/api/v1/taxonomy/leaves/{slug}'
            ? (leafRoutes[String(init?.params?.path?.slug ?? '')] ?? null)
            : (mockRoutes[path] ?? null),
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
const browserTelegramEnv = { inTelegram: false, initDataRaw: null, startParam: null, colorScheme: 'dark' as const, userLanguageCode: null };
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
const TIMESTAMP = '2026-11-01T00:00:00Z';
const LEAF_ID = '00000000-0000-4000-8000-0000000000c1';
const POTS_ID = '00000000-0000-4000-8000-0000000000c2';

const product = {
  id: 'prod-mug',
  categoryId: '00000000-0000-0000-0000-000000000010',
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
  createdAt: TIMESTAMP,
  updatedAt: TIMESTAMP,
  shortId: 'AbCdEfGhIjKlMnOpQrStUv',
  miniAppProductUrl: null,
  sku: null,
  costPrice: null,
  structuredAttributeValues: [],
  customSpecifications: [],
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

/** §7.1 — step 1 is the required global leaf, picked from the shared leaf picker. */
async function pickLeaf(user: ReturnType<typeof userEvent.setup>, search: string) {
  await user.click(await screen.findByRole('button', { name: 'Choose category' }));
  await user.type(await screen.findByLabelText('Search Persian leaf categories'), search);
  await user.click(await screen.findByRole('button', { name: new RegExp(search) }));
}

beforeEach(() => {
  setAppLanguage('en');
  leafRoutes.mugs = { id: LEAF_ID, slug: 'mugs', titleFa: 'Mugs', pathFa: 'Mugs', allowCustomAttributes: false, groups: [] };
  leafRoutes.pots = { id: POTS_ID, slug: 'pots', titleFa: 'Pots', pathFa: 'Pots', allowCustomAttributes: false, groups: [] };
  mockRoutes['/api/v1/taxonomy/tree'] = [];
  mockRoutes['/api/v1/taxonomy/leaves'] = [
    { id: LEAF_ID, slug: 'mugs', titleFa: 'Mugs', pathFa: 'Mugs', attributeCount: 0 },
    { id: POTS_ID, slug: 'pots', titleFa: 'Pots', pathFa: 'Pots', attributeCount: 0 },
  ];
  mockRoutes['/api/v1/merchant/products'] = { items: [product], page: 1, pageSize: 20, total: 1 };
  mockRoutes['/api/v1/merchant/products/{productId}/images'] = [];
  mockRoutes['/api/v1/merchant/products/{id}/variants'] = { items: [], total: 0 };
  mockRoutes['/api/v1/merchant/products/{id}/variants/preset-axes'] = { axes: [] };
  seedSession();
  postMock.mockClear();
  patchMock.mockClear();
});
afterEach(() => {
  clearSession();
  vi.restoreAllMocks();
});

describe('sale-price-only product form (§5.1; FR-5)', () => {
  async function openCreateProduct() {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Handmade mug');
    await user.click(screen.getByRole('button', { name: 'New product' }));
    return { user, dialog: await screen.findByRole('dialog', { name: 'New product' }) };
  }

  it('does not render an original-price field and omits compareAtPrice on create', async () => {
    const { user, dialog } = await openCreateProduct();
    expect(within(dialog).queryByLabelText('Original price (optional)')).toBeNull();
    await pickLeaf(user, 'Mugs');
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Sale mug');
    await user.type(within(dialog).getByLabelText(/^Sale price/), '100000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = bodyOf(postMock.mock.calls[0]);
    expect(body).toMatchObject({ price: 100000, globalCategoryId: LEAF_ID });
    expect(body).not.toHaveProperty('compareAtPrice');
    expect(body).not.toHaveProperty('categoryId');
  });

  it('does not render the retired field or submit compareAtPrice on a normal create', async () => {
    const { user, dialog } = await openCreateProduct();
    expect(within(dialog).queryByLabelText('Original price (optional)')).toBeNull();
    await pickLeaf(user, 'Mugs');
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Everyday mug');
    await user.type(within(dialog).getByLabelText(/^Sale price/), '125000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(postMock.mock.calls[0])).not.toHaveProperty('compareAtPrice');
  });

  it('does not render the retired field or send compareAtPrice on a legacy discounted product edit', async () => {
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
    expect(within(dialog).queryByLabelText('Original price (optional)')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(bodyOf(patchMock.mock.calls[0])).not.toHaveProperty('compareAtPrice');
    expect(bodyOf(patchMock.mock.calls[0])).not.toHaveProperty('clearCompareAtPrice');
  });

  it('blocks a save with no global leaf and shows the inline required copy', async () => {
    const { user, dialog } = await openCreateProduct();
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Blank leaf mug');
    await user.type(within(dialog).getByLabelText(/^Sale price/), '120000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('sends the freshly picked leaf id and no legacy categoryId on create', async () => {
    const { user, dialog } = await openCreateProduct();
    await pickLeaf(user, 'Pots');
    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Picked pot');
    await user.type(within(dialog).getByLabelText(/^Sale price/), '120000');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = bodyOf(postMock.mock.calls[0]);
    expect(body).toMatchObject({ price: 120000, globalCategoryId: POTS_ID });
    expect(body).not.toHaveProperty('categoryId');
  });
});
