import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { ProductCardV2, type ProductCardV2Props } from '@/features/storefront/ProductCardV2';
import { StorefrontProductDetailPage } from '@/features/storefront/StorefrontProductDetailPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * W2-1d (ADR D-W2-1/D-W2-2) — the stock-count grain.
 *
 * Wave 10 B-1 narrowed the card: the corner chip is exception-only (out of stock
 * or `<= 5`), so `showStockCount: false` keeps it at «موجودی محدود / ناموجود» with
 * **no digits anywhere**, and opting in adds the exact quantity («فقط N عدد»). A
 * sold-out product never shows a count, whatever the shop setting. The PDP keeps
 * its «موجود / ناموجود» availability badge, and it also carries the wave-2
 * removals: no `#shortId`, and no specifications disclosure (never an empty
 * bordered box) once «کد کالا» / «وضعیت» are gone.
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

const DIGITS = /[0-9۰-۹]/;

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

function shopFixture(showStockCount: boolean) {
  return {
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
    miniAppUrl: null,
    showStockCount,
  };
}

const productFixture = {
  id: '00000000-0000-0000-0000-000000000101',
  categoryId: 'cat-coffee',
  name: 'قهوه اسپرسو',
  nameEn: 'Espresso',
  description: 'ترکیب عربیکا و روبوستا با رُست متوسط.',
  price: 120000,
  stock: 5,
  images: [
    { id: 'img-1', url: '/img/espresso-1.jpg', altText: 'نمای جلوی بسته', sortOrder: 0, isPrimary: true },
  ],
  shortId: 'AbCdEfGhIjKlMnOpQrStUv',
  miniAppProductUrl: null,
};

const cardProduct: ProductCardV2Props['product'] = {
  id: productFixture.id,
  name: productFixture.name,
  price: productFixture.price,
  currency: 'IRT',
  imageUrl: null,
  stock: productFixture.stock,
};

function renderCard(showStockCount: boolean, stock = 5) {
  render(
    <MemoryRouter>
      <ProductCardV2
        product={{ ...cardProduct, stock }}
        productHref={`/s/demo-shop/products/${productFixture.id}`}
        language="fa"
        quantityInCart={0}
        showStockCount={showStockCount}
        onAdd={vi.fn()}
        onIncrement={vi.fn()}
        onDecrement={vi.fn()}
      />
    </MemoryRouter>,
  );
}

function LayoutStub({ showStockCount }: { showStockCount: boolean }) {
  return <Outlet context={shopFixture(showStockCount)} />;
}

function renderDetail(showStockCount: boolean) {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[`/s/demo-shop/products/${productFixture.id}`]}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<LayoutStub showStockCount={showStockCount} />}>
              <Route path="products/:productId" element={<StorefrontProductDetailPage />} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

const getMock = vi.mocked(apiClient.GET);

beforeEach(() => {
  setAppLanguage('fa', { explicit: false });
  getMock.mockReset();
  getMock.mockImplementation(
    async () => ({ data: productFixture, response: new Response() }) as never,
  );
});

describe('ProductCardV2 stock badge grain', () => {
  it('paints no availability chip at all for a normally-stocked product (B-1)', () => {
    renderCard(false, 12);

    // Wave 10 B-1 — the green «موجود» pill is gone; only an exception paints a chip.
    expect(screen.queryByTestId('product-stock-badge')).toBeNull();
    expect(screen.queryByText('موجود')).toBeNull();
    expect(screen.queryByText('موجودی محدود')).toBeNull();
  });

  it('hides the quantity when the shop has not opted in', () => {
    renderCard(false);

    const badge = screen.getByTestId('product-stock-badge');
    expect(badge).toHaveTextContent('موجودی محدود');
    expect(badge.textContent).not.toMatch(DIGITS);
    expect(screen.queryByText('موجود (۵)')).toBeNull();
  });

  it('renders the exact remaining quantity when the shop opted in', () => {
    renderCard(true);

    const badge = screen.getByTestId('product-stock-badge');
    expect(badge).toHaveTextContent('فقط ۵ عدد');
    expect(badge.textContent).toMatch(/[۰-۹]/);
    expect(screen.queryByText('موجود (۵)')).toBeNull();
  });

  it('never renders a count for a sold-out product, even when opted in', () => {
    renderCard(true, 0);

    const badge = screen.getByTestId('product-stock-badge');
    expect(badge).toHaveTextContent('ناموجود');
    expect(badge.textContent).not.toMatch(DIGITS);
  });
});

describe('StorefrontProductDetailPage stock badge grain', () => {
  it('renders «موجود» with no digits on the PDP when the shop has not opted in', async () => {
    renderDetail(false);

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    const badge = screen.getByText('موجود');
    expect(badge.textContent).not.toMatch(DIGITS);
    expect(screen.queryByText('موجود (۵)')).toBeNull();
  });

  it('renders the exact quantity on the PDP when the shop opted in', async () => {
    renderDetail(true);

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(screen.getByText('موجود (۵)')).toBeInTheDocument();
  });

  it('never renders a count for a sold-out PDP, even when opted in', async () => {
    getMock.mockImplementation(
      async () =>
        ({ data: { ...productFixture, stock: 0 }, response: new Response() }) as never,
    );

    renderDetail(true);

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    // Sold-out copy also appears in the notice block and the sticky CTA; the
    // badge is the first occurrence and is the only one that could carry a count.
    const badge = screen.getAllByText('ناموجود')[0] as HTMLElement;
    expect(badge.tagName).toBe('SPAN');
    expect(badge.textContent).not.toMatch(DIGITS);
    expect(screen.queryByText(/موجود \(/)).toBeNull();
  });
});

describe('StorefrontProductDetailPage wave-2 removals', () => {
  it('never renders the raw #shortId anywhere on the page', async () => {
    renderDetail(false);

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(document.body.textContent).not.toContain(productFixture.shortId);
    expect(screen.queryByText(`#${productFixture.shortId}`)).toBeNull();
    // The share href may still carry the token; the visible chrome must not.
    expect(document.body.textContent).not.toMatch(/#[A-Za-z0-9_-]{10,}/);
  });

  it('drops the «کد کالا» / «وضعیت» rows and the whole specifications disclosure', async () => {
    renderDetail(false);

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    expect(screen.queryByText('مشخصات')).toBeNull();
    expect(screen.queryByText('کد کالا')).toBeNull();
    expect(document.querySelectorAll('dt')).toHaveLength(0);

    // Only the description disclosure remains, and it is a real one.
    const disclosures = document.querySelectorAll('details');
    expect(disclosures).toHaveLength(1);
    const description = disclosures[0] as HTMLDetailsElement;
    expect(within(description).getByText('توضیحات محصول')).toBeInTheDocument();
    expect(within(description).getByText(productFixture.description)).toBeInTheDocument();
  });

  it('renders no disclosure wrapper at all when there is neither description nor specs', async () => {
    getMock.mockImplementation(
      async () =>
        ({ data: { ...productFixture, description: null }, response: new Response() }) as never,
    );

    renderDetail(false);

    await screen.findByRole('heading', { level: 1, name: 'قهوه اسپرسو' });

    // No empty bordered box: neither the <details> nor its card wrapper exists.
    expect(document.querySelectorAll('details')).toHaveLength(0);
    expect(document.querySelectorAll('summary')).toHaveLength(0);
    expect(screen.queryByText('توضیحات محصول')).toBeNull();
    expect(screen.queryByText('مشخصات')).toBeNull();
  });
});
