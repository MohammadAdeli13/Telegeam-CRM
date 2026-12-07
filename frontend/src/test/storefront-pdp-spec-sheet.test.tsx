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
 * v0.3.0-a1 item 2 — the PDP spec sheet.
 *
 * The server never returns `costPrice` or `sku` on the storefront, and this page
 * adds nothing that would leak them. What it does render is a real `<dl>` built
 * from `specifications`, only when there is at least one row, in the merchant's
 * display order, with every value as a text node inside `<bdi>` — markup a
 * merchant typed must never become HTML.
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
  paymentExpiryMinutes: 60,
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

beforeEach(() => {
  setAppLanguage('fa', { explicit: false });
  getMock.mockReset();
});

describe('StorefrontProductDetailPage spec sheet (v0.3.0-a1 item 2)', () => {
  it('renders no <dl> and no spec section when the list is empty', async () => {
    mockSpecifications([]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(screen.queryByTestId('pdp-spec-sheet')).toBeNull();
    expect(document.querySelectorAll('dl')).toHaveLength(0);
    expect(screen.queryByText('مشخصات محصول')).toBeNull();
  });

  it('renders a real <dl> with the title only when rows exist', async () => {
    mockSpecifications([
      { key: 'جنس', value: 'چرم طبیعی' },
      { key: 'سایز', value: '۴۲' },
    ]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const sheet = screen.getByTestId('pdp-spec-sheet');
    expect(within(sheet).getByRole('heading', { level: 2, name: 'مشخصات محصول' })).toBeInTheDocument();
    const list = sheet.querySelector('dl');
    expect(list).not.toBeNull();
    expect(within(list as HTMLElement).getAllByRole('term')).toHaveLength(2);
    expect(within(list as HTMLElement).getAllByRole('definition')).toHaveLength(2);
  });

  it('uses the localized specification title in English', async () => {
    await setAppLanguage('en', { explicit: false });
    mockSpecifications([{ key: 'Material', value: 'Leather' }]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'Espresso' });
    expect(screen.getByRole('heading', { level: 2, name: 'Product specifications' })).toBeInTheDocument();
  });

  it('preserves the merchant display order of keys and values', async () => {
    mockSpecifications([
      { key: 'جنس', value: 'چرم طبیعی' },
      { key: 'رنگ', value: 'مشکی' },
      { key: 'سایز', value: '۴۲' },
    ]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const keys = screen.getAllByRole('term').map((term) => term.textContent);
    const values = screen.getAllByRole('definition').map((value) => value.textContent);
    expect(keys).toEqual(['جنس', 'رنگ', 'سایز']);
    expect(values).toEqual(['چرم طبیعی', 'مشکی', '۴۲']);

    // Key/value typography stays on the token scale.
    expect(screen.getByText('جنس')).toHaveClass('text-label');
    expect(screen.getByText('چرم طبیعی').closest('dd')).toHaveClass('text-body');
    // Every value is isolated for mixed-direction content.
    expect(screen.getByText('چرم طبیعی').tagName).toBe('BDI');
  });

  it('renders markup inside a value as text, never as HTML', async () => {
    const hostile = '<b>ضدآب</b><script>alert(1)</script>';
    mockSpecifications([{ key: 'ویژگی', value: hostile }]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const value = screen.getByText(hostile);
    expect(value.tagName).toBe('BDI');
    // No element was created from the merchant string.
    expect(value.querySelector('b')).toBeNull();
    expect(value.querySelector('script')).toBeNull();
    expect(document.querySelector('dd b')).toBeNull();
    expect(document.querySelector('dd script')).toBeNull();
    expect(value.textContent).toBe(hostile);
  });

  it('renders the sheet below the description disclosure', async () => {
    mockSpecifications([{ key: 'جنس', value: 'چرم طبیعی' }]);
    renderDetail();

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const description = screen.getByText('توضیحات محصول').closest('details') as HTMLElement;
    const sheet = screen.getByTestId('pdp-spec-sheet');
    expect(
      description.compareDocumentPosition(sheet) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
