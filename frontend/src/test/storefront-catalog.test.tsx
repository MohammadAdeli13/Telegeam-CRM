import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorefrontCatalogPage } from '@/features/storefront/StorefrontCatalogPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { formatMoney } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { setMiniAppBaseLink } from '@/app/tma-entry';

/**
 * Wave 9 §3.1 — storefront catalogue chrome.
 *
 * The page body carries no shop title / lede / about CTA any more; directly under
 * the search field sits ONE `FilterToolbar` (sort menu + «فیلترها» with the
 * active-count badge + the result count as the trailing node). Categories, the
 * in-stock switch, the discounted switch and the price bounds live in the shared
 * `FilterSheet` and only reach the query on «اعمال فیلتر».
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
  lowStockThreshold: 5,
  miniAppUrl: null,
};

const categoryGroups = {
  groups: [
    {
      rootId: '00000000-0000-4000-8000-0000000000a1',
      rootTitleFa: 'نوشیدنی گرم',
      rootSortOrder: 0,
      categories: [
        {
          id: 'leaf-coffee',
          slug: 'coffee',
          nameFa: 'قهوه',
          nameEn: 'Coffee',
          rootId: '00000000-0000-4000-8000-0000000000a1',
          rootTitleFa: 'نوشیدنی گرم',
          pathFa: 'نوشیدنی گرم > قهوه',
          activeProductCount: 2,
          sortOrder: 0,
        },
        {
          id: 'leaf-tea',
          slug: 'tea',
          nameFa: 'چای',
          nameEn: 'Tea',
          rootId: '00000000-0000-4000-8000-0000000000a1',
          rootTitleFa: 'نوشیدنی گرم',
          pathFa: 'نوشیدنی گرم > چای',
          activeProductCount: 1,
          sortOrder: 1,
        },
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
  {
    id: '00000000-0000-0000-0000-000000000102',
    categoryId: 'cat-coffee',
    name: 'قهوه ترک',
    nameEn: 'Turkish Coffee',
    price: 90000,
    compareAtPrice: null,
    stock: 0,
    primaryImageUrl: null,
    shortId: 'short2',
  },
];

type CatalogueQuery = {
  globalCategoryId?: string;
  q?: string;
  page?: number;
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

const categoryQueries = (): number =>
  getMock.mock.calls.filter(
    (call) => String(call[0]) === '/api/v1/storefront/{shopSlug}/category-groups',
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

const openSheet = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: /فیلترها/ }));
  return screen.getByRole('dialog', { name: 'فیلترها' });
};

describe('StorefrontCatalogPage chrome (Wave 9 §3.1)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    getMock.mockReset();
    // The list endpoint deliberately ignores the filters here: the grid must also
    // guard stale rows itself, so the assertions cannot be satisfied by the mock.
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

  it('removes the visible title, lede and about CTA from the page body', async () => {
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');

    // The header brand owns the shop name; the body keeps only a screen-reader h1.
    const heading = screen.getByRole('heading', { level: 1, name: 'فروشگاه نمایشی' });
    expect(heading).toHaveClass('sr-only');
    expect(
      screen.queryByText('کالاهای این فروشگاه را ببینید و مستقیم به سبد اضافه کنید.'),
    ).toBeNull();
    // Wave 10 A-2: the removed name/bio card stays gone — what returns is ONE slim strip
    // (a control, not a card) that owns the About route, exactly as wide as the search field.
    const aboutLinks = screen.getAllByRole('link', { name: /معرفی و ارتباط با فروشگاه/ });
    expect(aboutLinks).toHaveLength(1);
    const aboutLink = aboutLinks[0] as HTMLElement;
    expect(aboutLink).toHaveAttribute('href', '/s/demo-shop/about');
    expect(aboutLink).toHaveAttribute('data-testid', 'catalog-about-link');
    // Above the search field, below the owner bar: it precedes the search form in reading order.
    const search = screen.getByRole('searchbox', { name: 'جست‌وجوی محصول' });
    expect(aboutLink.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders ONE toolbar row under the search field and loads page 1', async () => {
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    expect(categoryQueries()).toBe(1);

    const search = screen.getByRole('searchbox', { name: 'جست‌وجوی محصول' });
    const toolbar = screen.getByRole('button', { name: 'مرتب‌سازی' }).closest('header');
    expect(toolbar).not.toBeNull();
    expect(toolbar).toContainElement(search);
    expect(screen.getByRole('button', { name: /فیلترها/ })).toBeInTheDocument();
    // The result count is the toolbar's trailing node.
    expect(within(toolbar as HTMLElement).getByText('۲ کالا')).toBeInTheDocument();

    const first = productQueries()[0];
    expect(first?.page).toBe(1);
    expect(first?.sortBy).toBe('newest');
    expect(first?.globalCategoryId).toBeUndefined();
    expect(first?.inStockOnly).toBeUndefined();
    expect(first?.onSaleOnly).toBeUndefined();
    expect(first?.minPrice).toBeUndefined();
    expect(first?.maxPrice).toBeUndefined();

    // The old stacked chip rows are gone from the page body.
    expect(screen.queryByRole('group', { name: 'دسته‌بندی‌ها' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'ارزان‌ترین' })).toBeNull();
  });

  it('keeps filters in the sheet and re-queries only after «اعمال فیلتر»', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    const before = productQueries().length;

    const dialog = await openSheet(user);
    expect(within(dialog).getByRole('group', { name: 'دسته‌بندی‌ها' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: /چای/ }));

    // Nothing has been applied yet: the working copy does not touch the query.
    expect(productQueries()).toHaveLength(before);
    expect(within(dialog).getByRole('radio', { name: /چای/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    await user.click(within(dialog).getByRole('button', { name: 'اعمال فیلتر' }));

    await waitFor(() => {
      expect(productQueries().at(-1)?.globalCategoryId).toBe('leaf-tea');
    });
    expect(productQueries().at(-1)?.page).toBe(1);
    expect(screen.queryByRole('dialog', { name: 'فیلترها' })).toBeNull();
    // The active count badge now names one filter.
    expect(screen.getByText('۱ فیلتر فعال')).toBeInTheDocument();
  });

  it('discards the draft when the sheet is dismissed without applying', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    const before = productQueries().length;

    await openSheet(user);
    await user.click(screen.getByRole('switch', { name: 'فقط کالاهای موجود' }));
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog', { name: 'فیلترها' })).toBeNull();
    expect(productQueries()).toHaveLength(before);
    expect(productQueries().at(-1)?.inStockOnly).toBeUndefined();
  });

  it('applies the in-stock and discounted switches and never renders a stale sold-out card', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    // The sold-out product is rendered (with a disabled, same-height «ناموجود» action) before
    // filtering — Wave 10 B-1 renamed the sold-out control so a full row of cards stays aligned.
    expect(await screen.findByText('قهوه ترک')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ناموجود قهوه ترک' })).toBeDisabled();

    const dialog = await openSheet(user);
    await user.click(within(dialog).getByRole('switch', { name: 'فقط کالاهای موجود' }));
    await user.click(within(dialog).getByRole('switch', { name: 'فقط کالاهای تخفیف‌دار' }));
    await user.click(within(dialog).getByRole('button', { name: 'اعمال فیلتر' }));

    await waitFor(() => {
      expect(productQueries().at(-1)?.inStockOnly).toBe(true);
    });
    expect(productQueries().at(-1)?.onSaleOnly).toBe(true);
    expect(screen.getByText('۲ فیلتر فعال')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.queryByText('قهوه ترک')).toBeNull();
    });
    expect(screen.getByText('قهوه اسپرسو')).toBeInTheDocument();
  });

  it('counts one point per non-empty price bound and sends both as numbers', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    const dialog = await openSheet(user);

    await user.type(within(dialog).getByLabelText('کمترین قیمت'), '100000');
    await user.type(within(dialog).getByLabelText('بیشترین قیمت'), '200000');
    await user.click(within(dialog).getByRole('button', { name: 'اعمال فیلتر' }));

    await waitFor(() => {
      expect(productQueries().at(-1)?.minPrice).toBe(100000);
    });
    expect(productQueries().at(-1)?.maxPrice).toBe(200000);
    // min + max = two active filters (one point per bound).
    expect(screen.getByText('۲ فیلتر فعال')).toBeInTheDocument();
  });

  it('uses an LTR mobile price field and formats the value after editing', async () => {
    const user = userEvent.setup();
    renderCatalogue();
    await screen.findByText('قهوه اسپرسو');
    const dialog = await openSheet(user);
    const min = within(dialog).getByLabelText('کمترین قیمت');
    expect(min).toHaveAttribute('type', 'text');
    expect(min).toHaveAttribute('inputmode', 'numeric');
    expect(min).toHaveAttribute('dir', 'ltr');
    await user.type(min, '100000');
    await user.tab();
    expect(min).toHaveValue('۱۰۰,۰۰۰');
    await user.click(within(dialog).getByRole('button', { name: 'اعمال فیلتر' }));
    await waitFor(() => expect(productQueries().at(-1)?.minPrice).toBe(100000));
  });

  it('refuses an inverted price range with the shared copy and a disabled apply', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    const dialog = await openSheet(user);

    await user.type(within(dialog).getByLabelText('کمترین قیمت'), '200000');
    await user.type(within(dialog).getByLabelText('بیشترین قیمت'), '100000');

    expect(
      within(dialog).getByText('بازهٔ قیمت معتبر نیست؛ کمترین قیمت نباید از بیشترین بیشتر باشد.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'اعمال فیلتر' })).toBeDisabled();
  });

  it('resets the draft with «پاک‌سازی» without touching the applied filters', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    let dialog = await openSheet(user);
    await user.click(within(dialog).getByRole('radio', { name: /چای/ }));
    await user.click(within(dialog).getByRole('button', { name: 'اعمال فیلتر' }));
    await waitFor(() => {
      expect(productQueries().at(-1)?.globalCategoryId).toBe('leaf-tea');
    });

    dialog = await openSheet(user);
    expect(within(dialog).getByRole('radio', { name: /چای/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await user.click(within(dialog).getByRole('button', { name: 'پاک‌سازی' }));
    // The draft is empty again but the applied filter still drives the query.
    expect(within(dialog).getByRole('radio', { name: 'همه' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(productQueries().at(-1)?.globalCategoryId).toBe('leaf-tea');

    await user.click(within(dialog).getByRole('button', { name: 'اعمال فیلتر' }));
    await waitFor(() => {
      expect(productQueries().at(-1)?.globalCategoryId).toBeUndefined();
    });
    expect(screen.queryByText('۱ فیلتر فعال')).toBeNull();
  });

  it('clears the new sheet filters from the empty-state CTA', async () => {
    const user = userEvent.setup();
    getMock.mockImplementation(async (path, init) => {
      if (path === '/api/v1/storefront/{shopSlug}/category-groups') {
        return { data: categoryGroups, response: new Response() } as never;
      }
      if (path === '/api/v1/storefront/{shopSlug}/products') {
        const query = queryOf(init);
        const items = query.globalCategoryId === 'leaf-tea' ? [] : products;
        return {
          data: { items, total: items.length, page: 1, pageSize: 20 },
          response: new Response(),
        } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    renderCatalogue();
    await screen.findByText('قهوه اسپرسو');

    const dialog = await openSheet(user);
    await user.click(within(dialog).getByRole('radio', { name: /چای/ }));
    await user.click(within(dialog).getByRole('button', { name: 'اعمال فیلتر' }));

    const empty = await screen.findByTestId('catalog-empty');
    expect(
      within(empty).getByRole('heading', { name: 'کالایی با این فیلترها پیدا نشد' }),
    ).toBeInTheDocument();

    await user.click(within(empty).getByRole('button', { name: 'پاک کردن فیلترها' }));

    await waitFor(() => {
      expect(productQueries().at(-1)?.globalCategoryId).toBeUndefined();
    });
    expect(await screen.findByText('قهوه اسپرسو')).toBeInTheDocument();
    expect(screen.queryByText('۱ فیلتر فعال')).toBeNull();
  });

  it('sends the new sort order from the menu and drops back to page 1', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');
    expect(productQueries().at(-1)?.sortBy).toBe('newest');

    await user.click(screen.getByRole('button', { name: 'مرتب‌سازی' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'ارزان‌ترین' }));

    await waitFor(() => {
      expect(productQueries().at(-1)?.sortBy).toBe('price_asc');
    });
    expect(productQueries().at(-1)?.page).toBe(1);

    await user.click(screen.getByRole('button', { name: 'مرتب‌سازی' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'بیشترین تخفیف' }));

    await waitFor(() => {
      expect(productQueries().at(-1)?.sortBy).toBe('discount_desc');
    });
  });

  it('renders the discount treatment on a discounted card', async () => {
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');

    // 150000 -> 120000 = 20 %.
    expect(screen.getByText('۲۰٪ تخفیف')).toBeInTheDocument();
    const previous = screen.getByText(formatMoney(150000, shop.currency, 'fa'));
    expect(previous.tagName).toBe('BDI');
    expect(previous.parentElement).toHaveClass('line-through');
    // The full-price product carries no pill.
    expect(screen.getAllByText(/٪ تخفیف/)).toHaveLength(1);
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

    // Wave 10 B-1: at quantity 1 the decrement slot is the trash (remove) control, not `−`.
    await user.click(screen.getByRole('button', { name: 'حذف از سبد قهوه اسپرسو' }));
    expect(
      screen.getByRole('button', { name: 'افزودن به سبد قهوه اسپرسو' }),
    ).toBeInTheDocument();
  });
});

describe('StorefrontCatalogPage search field (W8-3/W8-9, Wave 9 §3.3)', () => {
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

  it('renders exactly ONE clear control and writes ?q= into the query', async () => {
    const user = userEvent.setup();
    renderCatalogue();

    await screen.findByText('قهوه اسپرسو');

    const search = screen.getByRole('searchbox', { name: 'جست‌وجوی محصول' });
    expect(search).toHaveAttribute('type', 'search');
    // The field sits in the page header, not in the chrome.
    expect(search.closest('header')).not.toBeNull();
    // The field follows the page direction (no `dir="auto"`).
    expect(search).not.toHaveAttribute('dir');
    expect(search).toHaveClass('text-start');
    // Nothing typed yet: the only clear control is the conditional one, and it is absent.
    expect(screen.queryByRole('button', { name: 'پاک کردن جست‌وجو' })).toBeNull();

    await user.type(search, 'قهوه{Enter}');

    await waitFor(() => {
      expect(productQueries().at(-1)?.q).toBe('قهوه');
    });
    expect(productQueries().at(-1)?.page).toBe(1);

    // Exactly one clear button while the term exists (the native WebView control is
    // hidden by the base layer, so two would mean a regression).
    const clear = await screen.findByRole('button', { name: 'پاک کردن جست‌وجو' });
    expect(screen.getAllByRole('button', { name: 'پاک کردن جست‌وجو' })).toHaveLength(1);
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

/**
 * ADR-0015 §4 — web mode. Outside Telegram with `allowPublicWebCatalog`, the grid
 * stays a catalogue: every card's action is the product deep link, and no cart
 * mutation can be triggered from the browser.
 */
describe('StorefrontCatalogPage web mode (v0.3.5-a F2-4)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    setMiniAppBaseLink('https://t.me/example_bot/shop');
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

  afterEach(() => {
    setMiniAppBaseLink(null);
  });

  function renderWebCatalogue() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    function WebLayoutStub() {
      return <Outlet context={{ ...shop, webMode: true, orderInTelegramHref: null }} />;
    }
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/s/demo-shop']}>
          <StorefrontCartProvider shopSlug="demo-shop">
            <Routes>
              <Route path="/s/:shopSlug" element={<WebLayoutStub />}>
                <Route index element={<StorefrontCatalogPage />} />
              </Route>
            </Routes>
          </StorefrontCartProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it('points every card at the product deep link and never adds to the cart', async () => {
    renderWebCatalogue();

    await screen.findByText('قهوه اسپرسو');

    const [firstProduct] = products;
    if (!firstProduct) {
      throw new Error('the product fixture is empty');
    }

    const orderLinks = await screen.findAllByRole('link', { name: /ثبت سفارش در تلگرام/ });
    expect(orderLinks).toHaveLength(products.length);
    expect(orderLinks[0]).toHaveAttribute(
      'href',
      `https://t.me/example_bot/shop?startapp=shop_demo-shop__p_${firstProduct.shortId}`,
    );
    expect(orderLinks[0]).toHaveAttribute('rel', 'noopener noreferrer');

    expect(screen.queryByRole('button', { name: /افزودن به سبد/ })).toBeNull();
    expect(apiClient.POST).not.toHaveBeenCalled();
  });
});
