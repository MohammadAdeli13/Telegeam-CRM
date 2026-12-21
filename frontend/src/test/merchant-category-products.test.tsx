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
 * v0.3.0-b5 §2.3 — the categories tab's product sheet:
 *  - the category card BODY (a real button, `aria-haspopup="dialog"`) opens a sheet
 *    listing that category's products through the same merchant-products request
 *    (`categoryId`), reusing the shared `ProductActions` block;
 *  - the body never fires the row's own edit/delete handlers;
 *  - the stock panel's «افزایش (+) / کاهش (−)» toggle sends exactly +qty / −qty and
 *    blocks zero/empty (P1-8) — no minus sign is ever typed on a mobile keyboard.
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

const mugs = {
  id: 'cat-mugs',
  name: 'Mugs',
  nameEn: null,
  slug: 'mugs',
  sortOrder: 0,
  isActive: true,
  parentCategoryId: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
};

const mug = {
  id: '00000000-0000-0000-0000-000000000101',
  categoryId: mugs.id,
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

beforeEach(() => {
  setAppLanguage('en');
  mockRoutes['/api/v1/merchant/categories'] = { items: [mugs], total: 1 };
  mockRoutes['/api/v1/merchant/products'] = {
    items: [mug],
    page: 1,
    pageSize: 20,
    total: 1,
  };
  mockRoutes['/api/v1/merchant/products/{productId}/images'] = [];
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
  postMock.mockClear();
});

afterEach(() => {
  delete window.Telegram;
  clearSession();
  vi.restoreAllMocks();
});

async function openCategorySheet(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Categories/ }));
  // The card BODY is a real button whose name carries the category.
  const body = await screen.findByRole('button', { name: 'Products in Mugs' });
  expect(body).toHaveAttribute('aria-haspopup', 'dialog');
  await user.click(body);
  return screen.findByRole('dialog', { name: 'Mugs' });
}

describe('category body → product sheet (§2.3)', () => {
  it('opens a sheet that lists the category products with the shared action row', async () => {
    const user = userEvent.setup();
    renderPage();

    const sheet = await openCategorySheet(user);
    const productCard = within(sheet).getByText('Handmade mug').closest('li') as HTMLElement;

    // The SAME action surface as the catalogue row — edit / stock / images / ⋯.
    expect(
      within(productCard).getByRole('button', { name: 'Edit product' }),
    ).toBeInTheDocument();
    expect(within(productCard).getByRole('button', { name: 'Stock' })).toBeInTheDocument();
    expect(within(productCard).getByRole('button', { name: 'Images' })).toBeInTheDocument();
    expect(
      within(productCard).getByRole('button', { name: 'More: Handmade mug' }),
    ).toBeInTheDocument();

    // Edit opens the existing product form sheet (not a category editor).
    await user.click(within(productCard).getByRole('button', { name: 'Edit product' }));
    expect(await screen.findByRole('dialog', { name: 'Edit product' })).toBeInTheDocument();
  });

  it('never triggers the category edit/delete handlers from the body', async () => {
    const user = userEvent.setup();
    renderPage();

    const sheet = await openCategorySheet(user);
    expect(sheet).toHaveAttribute('role', 'dialog');
    // No category editor and no delete confirmation anywhere.
    expect(screen.queryByRole('dialog', { name: 'Edit category' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'New category' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Delete category' })).toBeNull();
  });

  it('pages past the 100-item API cap instead of truncating the category (M1)', async () => {
    const user = userEvent.setup();
    const getMock = vi.mocked(apiClient.GET);
    const makeProduct = (index: number) => ({
      ...mug,
      id: `00000000-0000-0000-0000-${String(index).padStart(12, '0')}`,
      name: `Mug ${index}`,
      shortId: `short${String(index).padStart(16, '0')}`,
    });
    getMock.mockImplementation(async (path: string, options?: unknown) => {
      if (path !== '/api/v1/merchant/products') {
        return { data: mockRoutes[path] ?? null, response: new Response() } as never;
      }
      const query = (options as { params?: { query?: { page?: number } } } | undefined)?.params?.query;
      const page = Number(query?.page ?? 1);
      return {
        data: {
          items: page === 1 ? Array.from({ length: 100 }, (_, index) => makeProduct(index + 1)) : [makeProduct(101)],
          page,
          pageSize: 100,
          total: 101,
        },
        response: new Response(),
      } as never;
    });

    renderPage();
    const sheet = await openCategorySheet(user);
    expect(within(sheet).getByText('Mug 100')).toBeInTheDocument();
    expect(within(sheet).queryByText('Mug 101')).toBeNull();

    await user.click(within(sheet).getByTestId('category-products-load-more'));

    // The 101st product arrives through the SAME action surface, not a truncated list.
    await waitFor(() => expect(within(sheet).getByText('Mug 101')).toBeInTheDocument());
    const lastCard = within(sheet).getByText('Mug 101').closest('li') as HTMLElement;
    expect(within(lastCard).getByRole('button', { name: 'Edit product' })).toBeInTheDocument();
    expect(sheet.querySelector('[data-testid="category-products-load-more"]')).toBeNull();
  });

  it('shows an explicit empty state when the category has no products', async () => {
    const user = userEvent.setup();
    mockRoutes['/api/v1/merchant/products'] = { items: [], page: 1, pageSize: 20, total: 0 };
    renderPage();

    const sheet = await openCategorySheet(user);
    expect(
      await within(sheet).findByText('No products yet. Add your first product to get started.'),
    ).toBeInTheDocument();
  });
});

describe('stock panel increase/decrease toggle (P1-8)', () => {
  it('sends +N with «افزایش» and −N with «کاهش», blocking zero/empty', async () => {
    const user = userEvent.setup();
    renderPage();

    const sheet = await openCategorySheet(user);
    const productCard = within(sheet).getByText('Handmade mug').closest('li') as HTMLElement;
    await user.click(within(productCard).getByRole('button', { name: 'Stock' }));

    const panel = await screen.findByRole('dialog', { name: 'Adjust inventory stock' });
    const increase = within(panel).getByRole('button', { name: 'Increase (+)' });
    const decrease = within(panel).getByRole('button', { name: 'Decrease (−)' });
    expect(increase).toHaveAttribute('aria-pressed', 'true');
    expect(decrease).toHaveAttribute('aria-pressed', 'false');

    const quantity = within(panel).getByLabelText('Quantity (direction set above)');
    await user.clear(quantity);
    await user.type(quantity, '3');
    await user.click(within(panel).getByRole('button', { name: 'Apply adjustment' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/products/{id}/stock-adjust');
    expect(
      (postMock.mock.calls[0]?.[1] as unknown as { body: { delta: number } }).body.delta,
    ).toBe(3);

    // «کاهش» flips only the sign: the same +3 now leaves as −3. The panel remounts
    // per open (defaults restored), so the quantity is typed again.
    await user.click(within(productCard).getByRole('button', { name: 'Stock' }));
    const second = await screen.findByRole('dialog', { name: 'Adjust inventory stock' });
    const decreaseSecond = within(second).getByRole('button', { name: 'Decrease (−)' });
    await user.click(decreaseSecond);
    expect(decreaseSecond).toHaveAttribute('aria-pressed', 'true');
    const secondQuantity = within(second).getByLabelText('Quantity (direction set above)');
    await user.clear(secondQuantity);
    await user.type(secondQuantity, '3');
    await user.click(within(second).getByRole('button', { name: 'Apply adjustment' }));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(2));
    expect(
      (postMock.mock.calls[1]?.[1] as unknown as { body: { delta: number } }).body.delta,
    ).toBe(-3);
  });

  it('blocks an empty or zero quantity without calling the API', async () => {
    const user = userEvent.setup();
    renderPage();

    const sheet = await openCategorySheet(user);
    const productCard = within(sheet).getByText('Handmade mug').closest('li') as HTMLElement;
    await user.click(within(productCard).getByRole('button', { name: 'Stock' }));

    const panel = await screen.findByRole('dialog', { name: 'Adjust inventory stock' });
    const quantity = within(panel).getByLabelText('Quantity (direction set above)') as HTMLInputElement;

    // Empty → blocked by the required-positive validation.
    await user.clear(quantity);
    await user.click(within(panel).getByRole('button', { name: 'Apply adjustment' }));
    expect(
      await within(panel).findByText('Enter a positive whole number.'),
    ).toBeInTheDocument();
    expect(postMock).not.toHaveBeenCalled();

    // Zero is not a positive whole number either.
    await user.type(quantity, '0');
    await user.click(within(panel).getByRole('button', { name: 'Apply adjustment' }));
    expect(await within(panel).findByText('Enter a positive whole number.')).toBeInTheDocument();
    expect(postMock).not.toHaveBeenCalled();
  });

  it('keeps exactly one images entry: the row button, never the ⋯ sheet', async () => {
    const user = userEvent.setup();
    renderPage();

    const sheet = await openCategorySheet(user);
    const productCard = within(sheet).getByText('Handmade mug').closest('li') as HTMLElement;
    await user.click(within(productCard).getByRole('button', { name: 'More: Handmade mug' }));

    const menu = await screen.findByRole('dialog', { name: 'Handmade mug' });
    expect(within(menu).queryByRole('button', { name: 'Images' })).toBeNull();
    expect(within(menu).queryByRole('button', { name: 'Manage images' })).toBeNull();
    // The shared action row behind the menu keeps its single «تصاویر» button.
    expect(within(productCard).getAllByRole('button', { name: 'Images' })).toHaveLength(1);
  });
});
