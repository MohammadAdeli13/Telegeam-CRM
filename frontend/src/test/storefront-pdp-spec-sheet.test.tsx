import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { AppProviders } from '@/app/providers';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { StorefrontProductDetailPage } from '@/features/storefront/StorefrontProductDetailPage';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.11.0 §5.4/§5.5 — the PDP spec sheet reads ONLY the server's structured
 * sources: `globalSpecificationGroups` (grouped, `displayValue` printed verbatim
 * — the server owns digits/unit formatting, so the client never appends the unit)
 * and the `customSpecifications` group. A product with neither renders no
 * section at all, every value is a text node inside `<bdi>`, and the legacy
 * `specifications` table is gone.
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

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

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

const product = {
  id: '00000000-0000-0000-0000-000000000101',
  categoryId: '00000000-0000-0000-0000-000000000000',
  globalCategoryId: '00000000-0000-4000-8000-0000000000a1',
  globalCategorySlug: 'espresso',
  globalCategoryPathFa: 'نوشیدنی گرم > قهوه > اسپرسو',
  globalSpecificationGroups: [] as unknown[],
  customSpecifications: [] as Array<{ title: string; value: string }>,
  name: 'قهوه اسپرسو',
  nameEn: 'Espresso',
  description: 'ترکیب عربیکا و روبوستا با رُست متوسط.',
  price: 120000,
  compareAtPrice: null,
  stock: 5,
  images: [],
  shortId: 'short1',
  miniAppProductUrl: null,
};

const getMock = vi.mocked(apiClient.GET);

function renderDetail() {
  function Layout() {
    return <Outlet context={shop} />;
  }

  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[`/s/demo-shop/products/${product.id}`]}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<Layout />}>
              <Route path="products/:productId" element={<StorefrontProductDetailPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

function mockDetail(overrides: Record<string, unknown> = {}) {
  getMock.mockImplementation(
    async () => ({ data: { ...product, ...overrides }, response: new Response() }) as never,
  );
}

function group(groupFa: string, items: Array<Record<string, unknown>>) {
  return { groupFa, items };
}

beforeEach(() => {
  setAppLanguage('fa', { explicit: false });
  getMock.mockReset();
});

describe('StorefrontProductDetailPage spec sheet (§5.4, §5.5)', () => {
  it('renders no spec section when the product carries no structured values', async () => {
    mockDetail();
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(screen.queryByTestId('pdp-spec-sheet')).toBeNull();
    expect(document.querySelectorAll('table')).toHaveLength(0);
  });

  it('prints the server displayValue verbatim and never re-appends the unit', async () => {
    mockDetail({
      globalSpecificationGroups: [
        group('مشخصات اصلی', [
          {
            attributeCode: 'weight',
            titleFa: 'وزن',
            dataType: 'number',
            displayValue: '۱٫۲ کیلوگرم',
            unitCode: 'kg',
            unitSymbol: 'کیلوگرم',
          },
        ]),
      ],
    });
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const groups = screen.getByTestId('pdp-global-specifications');
    expect(within(groups).getByText('۱٫۲ کیلوگرم').tagName).toBe('BDI');
    expect(groups.textContent).not.toContain('۱٫۲ کیلوگرم کیلوگرم');
    expect(within(groups).getByRole('heading', { level: 3, name: 'مشخصات اصلی' })).toBeInTheDocument();
    expect(within(groups).getByText('وزن')).toBeInTheDocument();
  });

  it('appends the customSpecifications group after the predefined groups', async () => {
    mockDetail({
      globalSpecificationGroups: [
        group('مشخصات اصلی', [
          { attributeCode: 'material', titleFa: 'جنس', dataType: 'select', displayValue: 'چرم طبیعی' },
        ]),
      ],
      customSpecifications: [
        { title: 'گارانتی', value: '۱۸ ماه' },
        { title: 'ضدآب', value: 'بله' },
      ],
    });
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const groups = screen.getByTestId('pdp-global-specifications');
    const custom = screen.getByTestId('pdp-custom-specifications');
    expect(within(custom).getByRole('heading', { level: 3, name: 'مشخصات تکمیلی' })).toBeInTheDocument();
    const rows = within(custom).getAllByRole('term').map((term) => term.textContent);
    expect(rows).toEqual(['گارانتی', 'ضدآب']);
    // Predefined groups come first, custom rows after them.
    expect(groups.compareDocumentPosition(custom) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders no custom group when other-products has zero rows', async () => {
    mockDetail({ customSpecifications: [] });
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(screen.queryByTestId('pdp-custom-specifications')).toBeNull();
    expect(screen.queryByTestId('pdp-spec-sheet')).toBeNull();
  });

  it('renders merchant text as text, never as HTML', async () => {
    const hostile = '<b>ضدآب</b><script>alert(1)</script>';
    mockDetail({ customSpecifications: [{ title: 'ویژگی', value: hostile }] });
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const value = screen.getByText(hostile);
    expect(value.tagName).toBe('BDI');
    expect(value.querySelector('b')).toBeNull();
    expect(value.querySelector('script')).toBeNull();
    expect(document.querySelector('dd script')).toBeNull();
    expect(value.textContent).toBe(hostile);
  });

  it('uses the localized specification title in English', async () => {
    await setAppLanguage('en', { explicit: false });
    mockDetail({
      globalSpecificationGroups: [
        group('Main specifications', [
          { attributeCode: 'material', titleFa: 'Material', dataType: 'select', displayValue: 'Leather' },
        ]),
      ],
    });
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'Espresso' });
    expect(screen.getByRole('heading', { level: 2, name: 'Specifications table' })).toBeInTheDocument();
  });

  it('renders the sheet below the description disclosure', async () => {
    mockDetail({
      globalSpecificationGroups: [
        group('مشخصات اصلی', [
          { attributeCode: 'material', titleFa: 'جنس', dataType: 'select', displayValue: 'چرم طبیعی' },
        ]),
      ],
    });
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const description = screen.getByText('توضیحات محصول').closest('details') as HTMLElement;
    const sheet = screen.getByTestId('pdp-spec-sheet');
    expect(description.compareDocumentPosition(sheet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows a visible axis heading above the variant chip rail', async () => {
    mockDetail({
      variants: [
        {
          id: 'variant-1',
          label: '۲۵۰ گرمی',
          price: 120000,
          compareAtPrice: null,
          stock: 3,
          imageUrl: null,
          options: [
            { id: 'opt-1', name: 'وزن', value: '250 g', attributeCode: 'weight', optionValueCode: '250g', unitCode: 'g', sortOrder: 0 },
          ],
          isSubscribed: false,
          effectivePrice: 120000,
          inheritsBasePrice: true,
        },
      ],
    });
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(screen.getByRole('heading', { level: 3, name: /وزن/ })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup')).toBeInTheDocument();
  });

  it('renders the breadcrumb from the global leaf path with no tenant id', async () => {
    mockDetail({
      categoryId: '00000000-0000-0000-0000-000000000000',
      globalCategoryPathFa: 'نوشیدنی گرم > قهوه > اسپرسو',
    });
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const nav = screen.getByRole('navigation', { name: 'مسیر دسته‌بندی' });
    expect(within(nav).getByText('نوشیدنی گرم')).toBeInTheDocument();
    expect(within(nav).getByText('قهوه')).toBeInTheDocument();
    expect(within(nav).getByText('اسپرسو')).toBeInTheDocument();
  });

  it('announces the variant hint exactly once (disabled buy bar only)', async () => {
    mockDetail({
      variants: [
        {
          id: 'variant-1',
          label: '۲۵۰ گرمی',
          price: 120000,
          compareAtPrice: null,
          stock: 3,
          imageUrl: null,
          options: [
            { id: 'opt-1', name: 'وزن', value: '250 g', attributeCode: 'weight', optionValueCode: '250g', unitCode: 'g', sortOrder: 0 },
          ],
          isSubscribed: false,
          effectivePrice: 120000,
          inheritsBasePrice: true,
        },
      ],
    });
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    // §5.4 bug 6 — the hint is rendered exactly once, in the disabled buy bar.
    expect(screen.getAllByText(/برای این محصول یک گزینه انتخاب کنید/)).toHaveLength(1);
  });
});
