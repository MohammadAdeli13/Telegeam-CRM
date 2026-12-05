import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StorefrontCatalogPage } from '@/features/storefront/StorefrontCatalogPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Wave 2A — storefront catalogue (`TASKS.md` row 2.2).
 *
 * The page keeps the v0.2.1 filter semantics (one category, `sortBy`, `inStockOnly`,
 * page reset on every change) and is now built from the W1 primitives: category
 * `FilterChips`, a `sortBy` `SegmentedControl`, a stock-filter chip and the
 * `ProductCardV2` two-column grid wired to the real cart context.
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
  paymentExpiryMinutes: 60,
  showStockCount: false,
  miniAppUrl: null,
};

const categories = [
  { id: 'cat-coffee', name: 'قهوه', nameEn: 'Coffee', slug: 'cat-aaaaaa', sortOrder: 0 },
  { id: 'cat-tea', name: 'چای', nameEn: 'Tea', slug: 'cat-bbbbbb', sortOrder: 1 },
];

const products = [
  {
    id: '00000000-0000-0000-0000-000000000101',
    categoryId: 'cat-coffee',
    name: 'قهوه اسپرسو',
    nameEn: 'Espresso',
    price: 120000,
    stock: 5,
    primaryImageUrl: null,
    shortId: 'short1',
  },
  {
    id: '00000000-0000-0000-0000-000000000102',
    categoryId: 'cat-coffee',
    name: 'قهوه ترک',
    nameEn: 'Turkish Coffee',
    price: 90000,
    stock: 0,
    primaryImageUrl: null,
    shortId: 'short2',
  },
];

type CatalogueQuery = {
  categoryId?: string;
  q?: string;
  page?: number;
  sortBy?: string;
  inStockOnly?: boolean;
};

const getMock = vi.mocked(apiClient.GET);

const queryOf = (init: unknown): CatalogueQuery =>
  (init as { params?: { query?: CatalogueQuery } } | undefined)?.params?.query ?? {};

const productQueries = (): CatalogueQuery[] =>
  getMock.mock.calls
    .filter((call) => String(call[0]) === '/api/v1/storefront/{shopSlug}/products')
    .map((call) => queryOf(call[1]));

const categoryQueries = (): number =>
  getMock.mock.calls.filter(
    (call) => String(call[0]) === '/api/v1/storefront/{shopSlug}/categories',
  ).length;

function LayoutStub() {
  return <Outlet context={shop} />;
}

function renderCatalogue(entry = '/s/demo-shop') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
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

describe('StorefrontCatalogPage (v0.2.5 Wave 2A)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    getMock.mockReset();
    // The list endpoint deliberately ignores `inStockOnly` here: the grid must filter
    // stale/sold-out rows itself, so the assertion cannot be satisfied by the mock.
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/storefront/{shopSlug}/categories') {
        return { data: categories, response: new Response() } as never;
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

  it('renders the category chips and loads the first catalogue page', async () => {
    renderCatalogue();

    expect(await screen.findByText('قهوه اسپرسو')).toBeInTheDocument();
    expect(categoryQueries()).toBe(1);

    const group = screen.getByRole('group', { name: 'دسته‌بندی‌ها' });
    expect(group).toBeInTheDocument();

    const allChip = screen.getByRole('radio', { name: 'همه' });
    expect(allChip).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'قهوه' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'چای' })).toBeInTheDocument();

    const first = productQueries()[0];
    expect(first?.page).toBe(1);
    expect(first?.sortBy).toBe('newest');
    expect(first?.categoryId).toBeUndefined();
    expect(first?.inStockOnly).toBeUndefined();
  });

  it('re-queries with the selected category on page 1', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    await user.click(screen.getByRole('radio', { name: 'چای' }));

    await waitFor(() => {
      expect(productQueries().at(-1)?.categoryId).toBe('cat-tea');
    });
    expect(productQueries().at(-1)?.page).toBe(1);
    expect(screen.getByRole('radio', { name: 'چای' })).toHaveAttribute('aria-checked', 'true');
  });

  it('sends the new sort order and drops back to page 1', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    expect(productQueries().at(-1)?.sortBy).toBe('newest');

    await user.click(screen.getByRole('radio', { name: 'ارزان‌ترین' }));

    await waitFor(() => {
      expect(productQueries().at(-1)?.sortBy).toBe('price_asc');
    });
    expect(productQueries().at(-1)?.page).toBe(1);
    expect(screen.getByRole('radio', { name: 'ارزان‌ترین' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('toggles inStockOnly and never renders a sold-out card', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    // The sold-out product is rendered (with a disabled quick-add) before filtering.
    expect(await screen.findByText('قهوه ترک')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'افزودن به سبد قهوه ترک' })).toBeDisabled();

    const stockChip = screen.getByRole('button', { name: 'فقط کالاهای موجود' });
    expect(stockChip).toHaveAttribute('aria-pressed', 'false');

    await user.click(stockChip);

    await waitFor(() => {
      expect(productQueries().at(-1)?.inStockOnly).toBe(true);
    });
    expect(stockChip).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      expect(screen.queryByText('قهوه ترک')).toBeNull();
    });
    expect(screen.getByText('قهوه اسپرسو')).toBeInTheDocument();
  });

  it('reflects the cart quantity in the card stepper', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    await user.click(screen.getByRole('button', { name: 'افزودن به سبد قهوه اسپرسو' }));

    const quantity = await screen.findByText('۱', { selector: '[aria-live="polite"]' });
    expect(quantity).toHaveTextContent('۱');
    expect(
      screen.getByRole('button', { name: 'افزایش تعداد قهوه اسپرسو' }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'کاهش تعداد قهوه اسپرسو' }));
    expect(
      screen.getByRole('button', { name: 'افزودن به سبد قهوه اسپرسو' }),
    ).toBeInTheDocument();
  });

  it('keeps the about CTA compact, beside the shop name, with a 44 px target', async () => {
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');

    // Wave 8 item 3 — same route, short label, and the accessible name still says
    // what the page is about (the visible text is only «معرفی و ارتباط»).
    const about = screen.getByRole('link', { name: 'معرفی و ارتباط با فروشگاه' });
    expect(about).toHaveAttribute('href', '/s/demo-shop/about');
    expect(about.textContent).toBe('معرفی و ارتباط');
    expect(about).toHaveClass('min-h-11');
    expect(about).toHaveClass('inline-flex');
    expect(about).toHaveClass('shrink-0');
    expect(about).toHaveClass('rounded-control');
    expect(about).toHaveClass('bg-muted');
    expect(about).toHaveClass('border');
    expect(about).toHaveClass('text-caption');

    // Same row as the page title, never a full-width block under the lede.
    const heading = screen.getByRole('heading', { level: 1, name: 'فروشگاه نمایشی' });
    expect(heading.parentElement).toBe(about.parentElement);
    expect(about).not.toHaveClass('w-full');
  });

  it('renders the full search field below the lede and writes ?q= into the query', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');

    const search = screen.getByRole('searchbox', { name: 'جست‌وجوی محصول' });
    expect(search).toHaveAttribute('type', 'search');
    // The field sits under the lede sentence, not in the chrome.
    expect(search.closest('header')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'پاک کردن جست‌وجو' })).toBeNull();
    // W8-3/W8-9 — the field follows the page direction (no `dir="auto"`: an empty
    // auto-direction input resolves to LTR and strands the magnifier on the wrong
    // side in Persian), so the placeholder starts next to the magnifier.
    expect(search).not.toHaveAttribute('dir');
    expect(search).toHaveClass('text-start');

    await user.type(search, 'قهوه{Enter}');

    await waitFor(() => {
      expect(productQueries().at(-1)?.q).toBe('قهوه');
    });
    expect(productQueries().at(-1)?.page).toBe(1);

    const clear = await screen.findByRole('button', { name: 'پاک کردن جست‌وجو' });
    await user.click(clear);

    await waitFor(() => {
      expect(productQueries().at(-1)?.q).toBeUndefined();
    });
    expect(screen.queryByRole('button', { name: 'پاک کردن جست‌وجو' })).toBeNull();
    expect(screen.getByRole('searchbox', { name: 'جست‌وجوی محصول' })).toHaveValue('');
  });

  it('reads an incoming ?q= from the URL and prefills the field', async () => {
    renderCatalogue('/s/demo-shop?q=tea');

    await screen.findByText('قهوه اسپرسو');

    expect(screen.getByRole('searchbox', { name: 'جست‌وجوی محصول' })).toHaveValue('tea');
    expect(productQueries().at(-1)?.q).toBe('tea');
    expect(screen.getByText(/نتیجه برای/)).toBeInTheDocument();
  });
});
