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
 * v0.3.0-b7 §2.2 — the PDP spec sheet.
 *
 * Digikala-style two-column table: no header row, no «کلید/مقدار» wording, the
 * merchant's display order preserved, boolean values rendered as icons with an
 * `sr-only` label, and every value a text node inside `<bdi>` so markup a
 * merchant typed can never become HTML.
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
  categoryId: 'cat-coffee',
  name: 'قهوه اسپرسو',
  nameEn: 'Espresso',
  description: 'ترکیب عربیکا و روبوستا با رُست متوسط.',
  price: 120000,
  compareAtPrice: null,
  stock: 5,
  images: [],
  shortId: 'short1',
  miniAppProductUrl: null,
  categoryPath: [],
  specifications: [] as Array<{ key: string; value: string }>,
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

function mockSpecifications(specifications: Array<{ key: string; value: string }>) {
  getMock.mockImplementation(
    async () =>
      ({
        data: { ...product, specifications },
        response: new Response(),
      }) as never,
  );
}

function specRows() {
  const sheet = screen.getByTestId('pdp-spec-sheet');
  const table = within(sheet).getByRole('table');
  return { sheet, table };
}

beforeEach(() => {
  setAppLanguage('fa', { explicit: false });
  getMock.mockReset();
});

describe('StorefrontProductDetailPage spec sheet (v0.3.0-b7 §2.2)', () => {
  it('renders no table and no spec section when the list is empty', async () => {
    mockSpecifications([]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(screen.queryByTestId('pdp-spec-sheet')).toBeNull();
    expect(document.querySelectorAll('table')).toHaveLength(0);
    expect(screen.queryByText('جدول مشخصات')).toBeNull();
  });

  it('renders a header-less two-column table titled جدول مشخصات', async () => {
    mockSpecifications([
      { key: 'جنس', value: 'چرم طبیعی' },
      { key: 'سایز', value: '۴۲' },
    ]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const { sheet, table } = specRows();
    expect(within(sheet).getByRole('heading', { level: 2, name: 'جدول مشخصات' })).toBeInTheDocument();
    expect(table.querySelector('thead')).toBeNull();
    expect(within(table).getAllByRole('rowheader')).toHaveLength(2);
    expect(within(table).getAllByRole('cell')).toHaveLength(2);
    // The table must never reintroduce the old «کلید/مقدار» vocabulary.
    expect(sheet.textContent).not.toMatch(/کلید|مقدار|Key|Value/);
  });

  it('renders grouped taxonomy specs and retains custom specs without exposing merchant-only fields', async () => {
    getMock.mockImplementation(
      async () =>
        ({
          data: {
            ...product,
            specifications: [{ key: 'یادداشت فروشنده', value: 'ساخت ایران' }],
            globalSpecificationGroups: [
              {
                groupFa: 'مشخصات اصلی',
                items: [
                  {
                    attributeCode: 'material',
                    titleFa: 'جنس',
                    dataType: 'select',
                    optionLabelFa: 'چرم طبیعی',
                  },
                  {
                    attributeCode: 'weight',
                    titleFa: 'وزن',
                    dataType: 'number',
                    displayValue: '۱٫۲',
                    unitCode: 'kg',
                    unitSymbol: 'کیلوگرم',
                  },
                ],
              },
            ],
            variants: [
              {
                id: 'variant-1',
                label: 'گزینه فروش',
                price: 120000,
                compareAtPrice: null,
                stock: 2,
                imageUrl: null,
                options: [],
                isSubscribed: false,
                effectivePrice: 120000,
                inheritsBasePrice: true,
                sku: 'MERCHANT-SKU-SECRET',
                variantSku: 'MERCHANT-VARIANT-SECRET',
                costPrice: 90000,
              },
            ],
          },
          response: new Response(),
        }) as never,
    );
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const groups = screen.getByTestId('pdp-global-specifications');
    expect(within(groups).getByRole('heading', { level: 3, name: 'مشخصات اصلی' })).toBeInTheDocument();
    expect(within(groups).getByText('چرم طبیعی')).toBeInTheDocument();
    expect(within(groups).getByText('۱٫۲ کیلوگرم')).toBeInTheDocument();
    expect(within(groups).getByText('جنس')).toBeInTheDocument();
    expect(within(groups).getByText('وزن')).toBeInTheDocument();
    expect(within(screen.getByTestId('pdp-spec-sheet')).getByText('ساخت ایران')).toBeInTheDocument();

    const renderedPage = screen.getByTestId('pdp-scroll-content').textContent ?? '';
    expect(renderedPage).not.toContain('MERCHANT-SKU-SECRET');
    expect(renderedPage).not.toContain('MERCHANT-VARIANT-SECRET');
    expect(renderedPage).not.toContain('90000');
    expect(renderedPage).not.toContain('sku');
    expect(renderedPage).not.toContain('variantSku');
    expect(renderedPage).not.toContain('costPrice');
  });

  it('uses the localized specification title in English', async () => {
    await setAppLanguage('en', { explicit: false });
    mockSpecifications([{ key: 'Material', value: 'Leather' }]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'Espresso' });
    expect(screen.getByRole('heading', { level: 2, name: 'Specifications table' })).toBeInTheDocument();
  });

  it('preserves the merchant display order of keys and values', async () => {
    mockSpecifications([
      { key: 'جنس', value: 'چرم طبیعی' },
      { key: 'رنگ', value: 'مشکی' },
      { key: 'سایز', value: '۴۲' },
    ]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const { table } = specRows();
    const keys = within(table).getAllByRole('rowheader').map((cell) => cell.textContent);
    const values = within(table).getAllByRole('cell').map((cell) => cell.textContent);
    expect(keys).toEqual(['جنس', 'رنگ', 'سایز']);
    expect(values).toEqual(['چرم طبیعی', 'مشکی', '۴۲']);

    // Key/value typography stays on the token scale, and the key column is the narrower one.
    const firstKey = within(table).getAllByRole('rowheader')[0] as HTMLElement;
    expect(firstKey.tagName).toBe('TH');
    expect(firstKey).toHaveAttribute('scope', 'row');
    expect(firstKey).toHaveClass('w-[38%]');
    expect(firstKey).toHaveClass('bg-muted/50');
    expect(firstKey).toHaveClass('text-sm');
    expect(within(table).getAllByRole('cell')[0]).toHaveClass('text-sm');
    // Every value is isolated for mixed-direction content.
    expect(screen.getByText('چرم طبیعی').tagName).toBe('BDI');
  });

  it('renders in-cell markup as text, never as HTML', async () => {
    const hostile = '<b>ضدآب</b><script>alert(1)</script>';
    mockSpecifications([{ key: 'ویژگی', value: hostile }]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const value = screen.getByText(hostile);
    expect(value.tagName).toBe('BDI');
    expect(value.querySelector('b')).toBeNull();
    expect(value.querySelector('script')).toBeNull();
    expect(document.querySelector('td b')).toBeNull();
    expect(document.querySelector('td script')).toBeNull();
    expect(value.textContent).toBe(hostile);
  });

  it('renders boolean specs as icons with a screen-reader label, never as raw ✅/❌', async () => {
    mockSpecifications([
      { key: 'ضدآب', value: 'بله' },
      { key: 'گارانتی', value: 'خیر' },
    ]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const { sheet } = specRows();
    expect(sheet.textContent).not.toMatch(/✅|❌/);
    expect(within(sheet).getByText('دارد', { selector: '.sr-only' })).toBeInTheDocument();
    expect(within(sheet).getByText('ندارد', { selector: '.sr-only' })).toBeInTheDocument();
    expect(sheet.querySelectorAll('svg')).not.toHaveLength(0);
  });

  it('renders the sheet below the description disclosure', async () => {
    mockSpecifications([{ key: 'جنس', value: 'چرم طبیعی' }]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const description = screen.getByText('توضیحات محصول').closest('details') as HTMLElement;
    const sheet = screen.getByTestId('pdp-spec-sheet');
    expect(description.compareDocumentPosition(sheet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
