import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantProductsPage } from '@/features/merchant/MerchantProductsPage';
import { clearSession, setSession } from '@/shared/api/session';
import { setAppLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      ...actual.apiClient,
      GET: mockGet,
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
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
  permissions: [],
  accessExpiresAtUtc: null,
  isExpired: false,
};

const CATEGORY_ID = '00000000-0000-4000-8000-000000000031';
const USED_CATEGORIES = [
  {
    globalCategoryId: CATEGORY_ID,
    slug: 'mugs',
    titleFa: 'ماگ',
    pathFa: 'خانه و آشپزخانه > ماگ',
    rootTitleFa: 'خانه و آشپزخانه',
    totalProductCount: 2,
    activeProductCount: 1,
    inactiveProductCount: 1,
  },
];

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

function mockApi(categories: unknown[] = USED_CATEGORIES) {
  mockGet.mockImplementation(async (path: string) => {
    if (path === '/api/v1/merchant/taxonomy/used-categories') {
      return { data: { categories }, response: new Response() };
    }
    if (path === '/api/v1/merchant/products') {
      return {
        data: { items: [], page: 1, pageSize: 20, total: 0 },
        response: new Response(),
      };
    }
    return { data: null, response: new Response() };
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

beforeEach(() => {
  setAppLanguage('en');
  seedMerchantSession();
  mockGet.mockReset();
});

afterEach(() => {
  clearSession();
  vi.restoreAllMocks();
});

describe('MerchantProductsPage — A3 read-only used-categories tab', () => {
  it('keeps the page heading and shows a read-only populated categories tab', async () => {
    mockApi();
    const user = userEvent.setup();
    renderPage();

    expect(
      screen.getByRole('heading', { level: 1, name: /Products & categor/i }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Categories' }));

    const region = await screen.findByRole('region', { name: 'Shop categories' });
    expect(within(region).getByText('ماگ')).toBeInTheDocument();
    expect(within(region).getByText('خانه و آشپزخانه > ماگ')).toBeInTheDocument();
    expect(within(region).getByText('2 products')).toBeInTheDocument();
    expect(within(region).getByText('1 active · 1 inactive')).toBeInTheDocument();

    // Read-only: the only control is the row link into the filtered Products tab.
    const buttons = within(region).getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName('Show products in this category: خانه و آشپزخانه > ماگ');
    expect(mockGet).toHaveBeenCalledWith('/api/v1/merchant/taxonomy/used-categories');
  });

  it('selecting a category switches to the Products tab filtered by its globalCategoryId', async () => {
    mockApi();
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('tab', { name: 'Categories' }));

    const row = await screen.findByRole('button', {
      name: 'Show products in this category: خانه و آشپزخانه > ماگ',
    });
    await user.click(row);

    expect(screen.getByRole('tab', { name: 'Products' })).toHaveAttribute('data-state', 'active');
    await waitFor(() => {
      const productCalls = mockGet.mock.calls.filter(
        ([path]) => path === '/api/v1/merchant/products',
      );
      expect(productCalls.length).toBeGreaterThan(0);
      const lastOptions = productCalls[productCalls.length - 1]?.[1] as
        | { params?: { query?: Record<string, unknown> } }
        | undefined;
      expect(lastOptions?.params?.query?.globalCategoryId).toBe(CATEGORY_ID);
      expect(lastOptions?.params?.query?.page).toBe(1);
    });
  });

  it('shows a clean empty state when no category has products', async () => {
    mockApi([]);
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('tab', { name: 'Categories' }));

    expect(
      await screen.findByText('No products are linked to any global category yet.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Shop categories' })).not.toBeInTheDocument();
    // Still zero category CRUD controls.
    expect(screen.queryByRole('button', { name: /new category|edit category|delete category/i })).not.toBeInTheDocument();
  });
});
