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
import { formatMoney } from '@/shared/lib/format';

/**
 * W4 — the row-level bulk-discount affordance on the merchant product list.
 *
 * Pinned here: ONLY a row carrying `discountBasePrice` shows the «تخفیف گروهی فعال است»
 * badge and the clear control (a product with no bulk discount must offer
 * neither), the clear control POSTs exactly one id in `clear` mode, and the
 * `['merchant', tenantKey, 'products']` invalidation actually re-reads the list
 * so the badge disappears once the server reports the discount as gone.
 */
const DISCOUNTED_ID = '00000000-0000-0000-0000-000000000101';
const PLAIN_ID = '00000000-0000-0000-0000-000000000102';

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PATCH: vi.fn(),
      PUT: vi.fn(),
      DELETE: vi.fn(),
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

const category = {
  id: '00000000-0000-0000-0000-000000000010',
  name: 'Mugs',
  nameEn: 'Mugs',
  slug: 'mugs',
  sortOrder: 0,
  isActive: true,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  parentCategoryId: null,
  specificationTemplate: [],
};

/** Server state: flips to `false` when the clear request is accepted. */
let discountActive = true;

function discountedProduct() {
  return {
    id: DISCOUNTED_ID,
    categoryId: category.id,
    name: 'Handmade mug',
    nameEn: null,
    description: null,
    price: discountActive ? 225000 : 250000,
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
    specifications: [],
    // The one field that decides whether the row offers the badge/clear control.
    discountBasePrice: discountActive ? 250000 : null,
  };
}

const plainProduct = {
  id: PLAIN_ID,
  categoryId: category.id,
  name: 'Wooden coaster',
  nameEn: null,
  description: null,
  price: 1250000,
  compareAtPrice: null,
  stock: 4,
  isActive: true,
  primaryImageUrl: null,
  createdAt: '2026-11-02T00:00:00Z',
  updatedAt: '2026-11-02T00:00:00Z',
  shortId: 'KlMnOpQrStUvWxYzAbCdEf',
  miniAppProductUrl: null,
  sku: null,
  costPrice: null,
  specifications: [],
};

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

function productFetchCount() {
  return getMock.mock.calls.filter((call) => call[0] === '/api/v1/merchant/products').length;
}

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

function renderProducts() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter>
        <MerchantProductsPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

beforeEach(() => {
  discountActive = true;
  getMock.mockReset();
  postMock.mockReset();

  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/categories') {
      return {
        data: { items: [category], total: 1, page: 1, pageSize: 100 },
        response: new Response(),
      } as never;
    }
    if (path === '/api/v1/merchant/products') {
      return {
        data: { items: [discountedProduct(), plainProduct], total: 2, page: 1, pageSize: 20 },
        response: new Response(),
      } as never;
    }
    return { data: null, response: new Response() } as never;
  });

  // The server accepts the clear and rolls `DiscountBasePrice` back.
  postMock.mockImplementation(async () => {
    discountActive = false;
    return {
      data: { currency: 'IRT', updatedCount: 1, skippedCount: 0, items: [] },
      response: new Response(),
    } as never;
  });

  window.Telegram = {
    WebApp: {
      initData: 'query_id=AAH&auth_date=1733000000&hash=deadbeef',
      isVersionAtLeast: () => true,
      shareMessage: vi.fn(),
      openTelegramLink: vi.fn(),
      HapticFeedback: { notificationOccurred: vi.fn() },
    },
  };
  seedMerchantSession();
});

afterEach(() => {
  delete window.Telegram;
  clearSession();
  vi.restoreAllMocks();
});

describe('MerchantProductsPage — row bulk-discount badge (W4)', () => {
  it('shows the badge and the clear control only on the discounted row', async () => {
    setAppLanguage('en');
    renderProducts();

    const discountedRow = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
    const plainRow = (await screen.findByText('Wooden coaster')).closest('li') as HTMLElement;

    // Exactly one badge in the whole list, on the discounted row.
    const badges = screen.getAllByText('Bulk discount active');
    expect(badges).toHaveLength(1);
    expect(within(discountedRow).getByText('Bulk discount active')).toBeInTheDocument();
    expect(within(discountedRow).getByText('-10%')).toBeInTheDocument();
    expect(within(discountedRow).getByText(formatMoney(250000, 'IRT', 'en'))).toHaveClass('line-through');

    expect(within(discountedRow).getByRole('button', { name: 'Remove discount' })).toBeInTheDocument();

    // The undiscounted row offers neither affordance.
    expect(within(plainRow).queryByText('Bulk discount active')).toBeNull();
    expect(within(plainRow).queryByRole('button', { name: 'Remove discount' })).toBeNull();
  });

  it('renders the Persian badge and clear label', async () => {
    setAppLanguage('fa');
    renderProducts();

    const discountedRow = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
    const plainRow = (await screen.findByText('Wooden coaster')).closest('li') as HTMLElement;

    expect(screen.getAllByText('تخفیف گروهی فعال است')).toHaveLength(1);
    expect(within(discountedRow).getByText('تخفیف گروهی فعال است')).toBeInTheDocument();
    expect(within(discountedRow).getByRole('button', { name: 'حذف تخفیف' })).toBeInTheDocument();

    expect(within(plainRow).queryByText('تخفیف گروهی فعال است')).toBeNull();
    expect(within(plainRow).queryByRole('button', { name: 'حذف تخفیف' })).toBeNull();
  });

  it('POSTs one clearing request and refetches the list so the badge disappears', async () => {
    setAppLanguage('en');
    const user = userEvent.setup();
    renderProducts();

    const row = (await screen.findByText('Handmade mug')).closest('li') as HTMLElement;
    const fetchesBefore = productFetchCount();

    await user.click(within(row).getByRole('button', { name: 'Remove discount' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/products/discount');
    const body = (postMock.mock.calls[0]?.[1] as { body?: unknown } | undefined)?.body;
    expect(body).toEqual({
      categoryId: null,
      productIds: [DISCOUNTED_ID],
      mode: 'clear',
      value: null,
    });

    // The invalidated `['merchant', tenantKey, 'products']` family re-reads the list,
    // and the row the server cleared no longer offers the badge or the control.
    await waitFor(() => expect(productFetchCount()).toBeGreaterThan(fetchesBefore));
    await waitFor(() => expect(screen.queryByText('Bulk discount active')).toBeNull());
    const restored = screen.getByText('Handmade mug').closest('li') as HTMLElement;
    expect(within(restored).getByText(formatMoney(250000, 'IRT', 'en'))).toBeInTheDocument();
    expect(within(restored).queryByText(formatMoney(225000, 'IRT', 'en'))).toBeNull();
    expect(
      within((screen.getByText('Handmade mug').closest('li') as HTMLElement)).queryByRole('button', {
        name: 'Remove discount',
      }),
    ).toBeNull();
    // The undiscounted row is untouched.
    expect(screen.getByText('Wooden coaster')).toBeInTheDocument();
  });
});
