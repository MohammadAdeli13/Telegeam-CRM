import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StorefrontCatalogPage } from '@/features/storefront/StorefrontCatalogPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { formatMoney } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Wave 9 §3.1/§3.2 — page-level proof that lives with the storefront feature.
 *
 * The catalogue mounts against mocked API responses and drives the real shared
 * toolbar: one row under the search field, filters that only reach the query on
 * «اعمال فیلتر», the `discount_desc` sort, and the card's discount markup.
 * The broader regression matrix for this folder lives in `src/test`; this file
 * pins the Wave 9 chrome contract next to the code it guards.
 */
vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PATCH: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

const shop = {
  id: '11111111-1111-1111-1111-111111111111',
  slug: 'demo-shop',
  name: 'فروشگاه نمایشی',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  requireOrderApproval: false,
  enableCardToCard: true,
  enablePayOnDelivery: true,
  cardNumber: null,
  cardHolderName: null,
  bankName: null,
  showStockCount: false,
  miniAppUrl: null,
};

const categoryGroups = {
  groups: [
    {
      rootId: '00000000-0000-4000-8000-0000000000a1',
      rootTitleFa: 'نوشیدنی گرم',
      rootSortOrder: 0,
      categories: [
        { id: 'leaf-coffee', slug: 'coffee', nameFa: 'قهوه', nameEn: 'Coffee', rootId: '00000000-0000-4000-8000-0000000000a1', rootTitleFa: 'نوشیدنی گرم', pathFa: 'نوشیدنی گرم > قهوه', activeProductCount: 2, sortOrder: 0 },
        { id: 'leaf-tea', slug: 'tea', nameFa: 'چای', nameEn: 'Tea', rootId: '00000000-0000-4000-8000-0000000000a1', rootTitleFa: 'نوشیدنی گرم', pathFa: 'نوشیدنی گرم > چای', activeProductCount: 1, sortOrder: 1 },
      ],
    },
  ],
};

const products = [
  {
    id: '00000000-0000-0000-0000-000000000101',
    categoryId: 'cat-coffee',
    name: 'قهوه اسپرسو',
    nameEn: 'Espresso',
    price: 120000,
    compareAtPrice: 150000,
    stock: 5,
    primaryImageUrl: null,
    shortId: 'short1',
  },
];

type CatalogueQuery = {
  globalCategoryId?: string;
  sortBy?: string;
  inStockOnly?: boolean;
  onSaleOnly?: boolean;
  minPrice?: number;
  maxPrice?: number;
};

const getMock = vi.mocked(apiClient.GET);

const queryOf = (init: unknown): CatalogueQuery =>
  (init as { params?: { query?: CatalogueQuery } } | undefined)?.params?.query ?? {};

const productQueries = (): CatalogueQuery[] =>
  getMock.mock.calls
    .filter((call) => String(call[0]) === '/api/v1/storefront/{shopSlug}/products')
    .map((call) => queryOf(call[1]));

function LayoutStub() {
  return <Outlet context={shop} />;
}

function renderCatalogue() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/s/demo-shop']}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<LayoutStub />}>
              <Route index element={<StorefrontCatalogPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setAppLanguage('fa');
  getMock.mockReset();
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/storefront/{shopSlug}/category-groups') {
      return { data: categoryGroups, response: new Response() } as never;
    }
    if (path === '/api/v1/storefront/{shopSlug}/products') {
      return {
        data: { items: products, total: products.length, page: 1, pageSize: 20 },
        response: new Response(),
      } as never;
    }
    return { data: null, response: new Response() } as never;
  });
});

describe('storefront catalogue Wave 9 chrome', () => {
  it('renders one toolbar row with the count and no page-body title or about CTA', async () => {
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');

    const sortTrigger = screen.getByRole('button', { name: 'مرتب‌سازی' });
    const header = sortTrigger.closest('header') as HTMLElement;
    expect(header).not.toBeNull();
    expect(header).toContainElement(screen.getByRole('searchbox', { name: 'جست‌وجوی محصول' }));
    expect(within(header).getByRole('button', { name: /فیلترها/ })).toBeInTheDocument();
    expect(within(header).getByText('۱ کالا')).toBeInTheDocument();
    // Wave 10 A-2: the slim About strip is the only About affordance in the page body.
    const aboutLink = screen.getByRole('link', { name: /معرفی و ارتباط با فروشگاه/ });
    expect(aboutLink).toHaveAttribute('href', '/s/demo-shop/about');
    expect(screen.getAllByRole('link', { name: /معرفی و ارتباط/ })).toHaveLength(1);
    // Only the screen-reader h1 survives; no visible page-title heading is rendered.
    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('sr-only');
  });

  it('applies the sheet filters only on «اعمال فیلتر» and supports discount sorting', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    const before = productQueries().length;

    await user.click(screen.getByRole('button', { name: /فیلترها/ }));
    const dialog = screen.getByRole('dialog', { name: 'فیلترها' });
    await user.click(within(dialog).getByRole('radio', { name: /چای/ }));
    expect(productQueries()).toHaveLength(before);

    await user.click(within(dialog).getByRole('button', { name: 'اعمال فیلتر' }));
    await waitFor(() => {
      expect(productQueries().at(-1)?.globalCategoryId).toBe('leaf-tea');
    });

    await user.click(screen.getByRole('button', { name: 'مرتب‌سازی' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'بیشترین تخفیف' }));
    await waitFor(() => {
      expect(productQueries().at(-1)?.sortBy).toBe('discount_desc');
    });
  });

  it('renders the discount price treatment through the card', async () => {
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');

    expect(screen.getByText('۲۰٪ تخفیف')).toBeInTheDocument();
    const previous = screen.getByText(formatMoney(150000, shop.currency, 'fa'));
    expect(previous.tagName).toBe('BDI');
    expect(previous).not.toHaveAttribute('dir');
    expect(previous.parentElement).toHaveClass('line-through');
    const current = screen.getByText(formatMoney(120000, shop.currency, 'fa'));
    expect(current).toHaveClass('font-bold');
    expect(current).toHaveClass('tabular-nums');
  });
});
