import { render, screen, within } from '@testing-library/react';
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
 * Merchant catalogue — the inline-error contract that survived the v0.11.0 PR-2
 * global-taxonomy cutover.
 *
 * v0.11.0 §7.1/§7.5 deleted the tenant-category parent select, the categories tab
 * tree and the legacy spec-sheet editor, so their tests are
 * gone with them. What remains here is the seller-facing error mapping: a
 * `sku_taken` 422 lands inline on the SKU field instead of as a page-level banner.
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

const LEAF_ID = '00000000-0000-4000-8000-0000000000c1';

const mug = {
  id: '00000000-0000-0000-0000-000000000101',
  categoryId: null,
  globalCategoryId: LEAF_ID,
  globalCategorySlug: 'mugs',
  globalCategoryPathFa: 'خانه و آشپزخانه > ماگ',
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
  sku: null,
  costPrice: null,
  structuredAttributeValues: [],
  customSpecifications: [],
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

beforeEach(() => {
  setAppLanguage('en');
  leafRoutes.mugs = {
    id: LEAF_ID,
    slug: 'mugs',
    titleFa: 'Mugs',
    pathFa: 'خانه و آشپزخانه > ماگ',
    allowCustomAttributes: false,
    groups: [],
  };
  mockRoutes['/api/v1/taxonomy/tree'] = [];
  mockRoutes['/api/v1/taxonomy/leaves'] = [
    { id: LEAF_ID, slug: 'mugs', titleFa: 'Mugs', pathFa: 'خانه و آشپزخانه > ماگ', attributeCount: 0 },
  ];
  mockRoutes['/api/v1/merchant/products'] = { items: [mug], page: 1, pageSize: 20, total: 1 };
  mockRoutes['/api/v1/merchant/products/{productId}/images'] = [];
  mockRoutes['/api/v1/merchant/products/{id}/variants'] = { items: [], total: 0 };
  mockRoutes['/api/v1/merchant/products/{id}/variants/preset-axes'] = { axes: [] };
  seedMerchantSession();
  postMock.mockClear();
});

afterEach(() => {
  clearSession();
  vi.restoreAllMocks();
});

describe('product form inline errors', () => {
  it('renders sku_taken inline on the SKU field, never as a banner', async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValueOnce({
      error: { code: 'sku_taken' },
      response: new Response(),
    } as never);
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New product' }));
    const dialog = await screen.findByRole('dialog', { name: 'New product' });

    // §7.1 — the shared global leaf picker replaces the deleted tenant-category
    // select; without a leaf the form never reaches the API.
    await user.click(await screen.findByRole('button', { name: 'Choose category' }));
    await user.type(await screen.findByLabelText('Search Persian leaf categories'), 'Mugs');
    await user.click(await screen.findByRole('button', { name: /Mugs/ }));

    await user.type(within(dialog).getByLabelText('Name (Persian)'), 'Mug');
    await user.type(within(dialog).getByLabelText(/^Sale price/), '1000');
    await user.type(within(dialog).getByLabelText('Stock'), '3');
    await user.type(within(dialog).getByLabelText('SKU'), 'MUG-1042');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(
      await within(dialog).findByText('This SKU is already registered for another product.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText('SKU')).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).queryByRole('status')).toBeNull();
  });
});
