import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { AppProviders } from '@/app/providers';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { StorefrontProductDetailPage } from '@/features/storefront/StorefrontProductDetailPage';
import { apiClient } from '@/shared/api/client';
import i18n, { setAppLanguage } from '@/shared/lib/i18n';
import { formatMoney } from '@/shared/lib/format';

/**
 * v0.7.0 §2.6 — the flat option rail on the product page.
 *
 * Every option is a `radio` in one `radiogroup`, a sold-out option stays visible but
 * disabled, the shown price/stock only switch after a tap (so the price on screen is
 * always buyable), and the added cart line carries the chosen `variantId`.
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

const redOption = [
  { id: 'o-1', name: 'رنگ', value: 'قرمز', attributeCode: 'color', optionValueCode: 'red' },
  { id: 'o-2', name: 'سایز', value: 'S', attributeCode: 'size', optionValueCode: 's' },
];

const product = {
  id: '00000000-0000-0000-0000-000000000201',
  categoryId: 'cat-shirts',
  name: 'تیشرت نخی',
  nameEn: 'Cotton tee',
  description: 'تیشرت نخی.',
  price: 120000,
  compareAtPrice: null,
  stock: 3,
  images: [] as {
    id: string;
    url: string;
    altText: string | null;
    sortOrder: number;
    isPrimary: boolean;
  }[],
  shortId: 'short2',
  miniAppProductUrl: null,
  categoryPath: [],
  specifications: [],
  hasVariants: true,
  activeVariantCount: 2,
  variants: [
    {
      id: 'v-red-s',
      label: 'قرمز / S',
      price: 100000,
      compareAtPrice: null,
      stock: 3,
      imageUrl: null as string | null,
      options: redOption,
    },
    {
      id: 'v-blue-m',
      label: 'آبی / M',
      price: 150000,
      compareAtPrice: null,
      stock: 0,
      imageUrl: null as string | null,
      options: [
        { id: 'o-3', name: 'رنگ', value: 'آبی', attributeCode: 'color', optionValueCode: 'blue' },
        { id: 'o-4', name: 'سایز', value: 'M', attributeCode: 'size', optionValueCode: 'm' },
      ],
    },
  ],
};

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

function renderDetail(overrides: { product?: typeof product; shop?: Record<string, unknown> } = {}) {
  const activeShop = overrides.shop ?? shop;
  const activeProduct = overrides.product ?? product;
  function Layout() {
    return <Outlet context={activeShop} />;
  }

  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[`/s/demo-shop/products/${activeProduct.id}`]}>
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

function optionRail() {
  return screen.getByRole('radiogroup', { name: i18n.t('variants.optionChoice') });
}

beforeEach(() => {
  setAppLanguage('fa', { explicit: false });
  getMock.mockReset();
  postMock.mockReset();
  window.localStorage.clear();
  getMock.mockImplementation(
    async () => ({ data: product, response: new Response() }) as never,
  );
  postMock.mockImplementation(
    async () => ({ data: { subscribed: true }, response: new Response() }) as never,
  );
});

describe('StorefrontProductDetailPage option rail (v0.7.0 §2.6)', () => {
  it('blocks the primary action until an option is chosen', async () => {
    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'تیشرت نخی' });

    const rail = optionRail();
    expect(within(rail).getAllByRole('radio')).toHaveLength(2);

    const blocked = screen.getByRole('button', { name: i18n.t('storefront.variantRequiredHint') });
    expect(blocked).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'افزودن به سبد' })).not.toBeInTheDocument();
  });

  it('disables the sold-out option but keeps it visible', async () => {
    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'تیشرت نخی' });

    const soldOut = within(optionRail()).getByRole('radio', { name: /آبی/ });
    expect(soldOut).toBeDisabled();
    expect(within(optionRail()).getByRole('radio', { name: /قرمز/ })).toBeEnabled();
  });

  it('switches the price to the chosen option and marks it checked', async () => {
    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'تیشرت نخی' });

    await userEvent.click(within(optionRail()).getByRole('radio', { name: /قرمز/ }));

    expect(within(optionRail()).getByRole('radio', { name: /قرمز/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(
      screen.getAllByText(formatMoney(product.variants[0]!.price, shop.currency, 'fa')).length,
    ).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'افزودن به سبد' })).toBeEnabled();
  });

  it('adds the chosen option to the cart', async () => {
    renderDetail();
    await screen.findByRole('heading', { level: 1, name: 'تیشرت نخی' });

    await userEvent.click(within(optionRail()).getByRole('radio', { name: /قرمز/ }));
    await userEvent.click(screen.getByRole('button', { name: 'افزودن به سبد' }));

    // The stepper replaces the button once the line exists, and it counts the chosen
    // option only — two options of one product are two lines.
    expect(await screen.findByRole('button', { name: 'افزایش تعداد' })).toBeInTheDocument();
  });

  it('subscribes the first (default) variant when every option is sold out', async () => {
    const soldOutProduct = {
      ...product,
      stock: 0,
      variants: product.variants.map((variant) => ({ ...variant, stock: 0 })),
    };
    getMock.mockImplementation(async (path: string) => {
      if (String(path).includes('back-in-stock')) {
        return { data: { subscribed: false }, response: new Response() } as never;
      }
      return { data: soldOutProduct, response: new Response() } as never;
    });

    renderDetail({
      product: soldOutProduct,
      shop: { ...shop, wishlistEnabled: true },
    });
    await screen.findByRole('heading', { level: 1, name: 'تیشرت نخی' });

    await userEvent.click(screen.getByTestId('pdp-back-in-stock'));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe(
      `/api/v1/storefront/demo-shop/products/${product.id}/back-in-stock?variantId=v-red-s`,
    );
  });

  it('leads the gallery with the chosen option image and falls back to the product primary', async () => {
    const primaryImage = {
      id: 'img-p1',
      url: 'https://cdn.example/primary.jpg',
      altText: null,
      sortOrder: 0,
      isPrimary: true,
    };
    const withImages = {
      ...product,
      images: [primaryImage],
      variants: [
        { ...product.variants[0]!, imageUrl: 'https://cdn.example/red.jpg' },
        { ...product.variants[1]!, stock: 3, imageUrl: null },
      ],
    };
    getMock.mockImplementation(
      async () => ({ data: withImages, response: new Response() }) as never,
    );

    renderDetail({ product: withImages });
    await screen.findByRole('heading', { level: 1, name: 'تیشرت نخی' });

    const slideImg = () =>
      within(screen.getByTestId('product-gallery-slide')).getByRole('img');
    expect(slideImg()).toHaveAttribute('src', 'https://cdn.example/primary.jpg');

    await userEvent.click(within(optionRail()).getByRole('radio', { name: /قرمز/ }));
    expect(slideImg()).toHaveAttribute('src', 'https://cdn.example/red.jpg');

    // An option without its own picture keeps the product primary slide.
    await userEvent.click(within(optionRail()).getByRole('radio', { name: /آبی/ }));
    expect(slideImg()).toHaveAttribute('src', 'https://cdn.example/primary.jpg');
  });
});
