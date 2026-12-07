import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { CurrencyChangeWizard } from '@/features/merchant/CurrencyChangeWizard';
import { MerchantOrdersPage } from '@/features/merchant/MerchantOrdersPage';
import { ProductCardV2 } from '@/features/storefront/ProductCardV2';
import { StorefrontCartPage } from '@/features/storefront/StorefrontCartPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { StorefrontProductDetailPage } from '@/features/storefront/StorefrontProductDetailPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatMoney, getCurrencyUnit } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.3.0-a2 §3.1/§3.2 — canonical localized currency labels.
 *
 * The four wire codes (IRT/IRR/USD/EUR) stay in API bodies, snapshots and values;
 * every visible money token is the localized label. This matrix pins the helper
 * (4 codes × fa/en) and one representative node per named surface: product card,
 * PDP, cart, merchant order row and the currency-change wizard options.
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

type Code = 'IRT' | 'IRR' | 'USD' | 'EUR';
type Lang = 'fa' | 'en';

const CODES: Array<{ code: Code; en: string; fa: string; zeroDecimal: boolean }> = [
  { code: 'IRT', en: 'Toman', fa: 'تومان', zeroDecimal: true },
  { code: 'IRR', en: 'Rial', fa: 'ریال', zeroDecimal: true },
  { code: 'USD', en: 'Dollar', fa: 'دلار', zeroDecimal: false },
  { code: 'EUR', en: 'Euro', fa: 'یورو', zeroDecimal: false },
];

const LOCALES: Lang[] = ['en', 'fa'];

const RAW_CODE = /\bIRT\b|\bIRR\b|\bUSD\b|\bEUR\b/;

function label(code: Code, lang: Lang): string {
  const entry = CODES.find((candidate) => candidate.code === code) as (typeof CODES)[number];
  return lang === 'en' ? entry.en : entry.fa;
}

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

describe('currency label matrix — helper', () => {
  it.each(CODES.flatMap((entry) => LOCALES.map((lang) => [entry, lang] as const)))(
    'getCurrencyUnit(%o, %s) returns the canonical label',
    (entry, lang) => {
      expect(getCurrencyUnit(entry.code, lang)).toBe(lang === 'en' ? entry.en : entry.fa);
    },
  );

  it.each([
    ['IRT', 'en', '1,234,567 Toman'],
    ['IRR', 'en', '1,234,567 Rial'],
    ['USD', 'en', '49.50 Dollar'],
    ['EUR', 'en', '49.50 Euro'],
    ['IRT', 'fa', '۱٬۲۳۴٬۵۶۷ تومان'],
    ['IRR', 'fa', '۱٬۲۳۴٬۵۶۷ ریال'],
    ['USD', 'fa', '۴۹٫۵۰ دلار'],
    ['EUR', 'fa', '۴۹٫۵۰ یورو'],
  ] as Array<[Code, Lang, string]>)(
    'formatMoney keeps precision and appends the label for %s/%s',
    (code, lang, expected) => {
      const amount = code === 'USD' || code === 'EUR' ? 49.5 : 1_234_567;
      const formatted = formatMoney(amount, code, lang);
      expect(formatted).toBe(expected);
      expect(formatted).not.toMatch(RAW_CODE);
      expect(formatted).not.toMatch(/\$|€/);
    },
  );
});

describe('currency label matrix — representative surfaces', () => {
  beforeEach(() => {
    clearSession();
    getMock.mockReset();
    postMock.mockReset();
  });

  const cardProduct = (code: Code) => ({
    id: `p-${code}`,
    name: 'قهوه ترک',
    price: 1_250_000,
    currency: code,
    imageUrl: null,
    stock: 5,
  });

  it.each(CODES.flatMap((entry) => LOCALES.map((lang) => [entry, lang] as const)))(
    'product card shows %o label',
    (entry, lang) => {
      setAppLanguage(lang);
      const product = cardProduct(entry.code);
      render(
        <MemoryRouter>
          <ProductCardV2
            product={product}
            productHref={`/s/demo-shop/products/${product.id}`}
            language={lang}
            quantityInCart={0}
            showStockCount={false}
            lowStockThreshold={5}
            onAdd={vi.fn()}
            onIncrement={vi.fn()}
            onDecrement={vi.fn()}
          />
        </MemoryRouter>,
      );

      expect(screen.getByText(formatMoney(product.price, entry.code, lang))).toBeInTheDocument();
      expect(document.body.textContent ?? '').toContain(label(entry.code, lang));
      expect(document.body.textContent ?? '').not.toMatch(RAW_CODE);
    },
  );

  it.each([
    ['USD', 'en'],
    ['EUR', 'fa'],
  ] as Array<[Code, Lang]>)('PDP buy box shows the %s/%s label', async (code, lang) => {
    setAppLanguage(lang);
    const shop = {
      id: '11111111-1111-1111-1111-111111111111',
      slug: 'demo-shop',
      name: 'Demo shop',
      defaultLanguage: 'fa',
      currency: code,
      logoUrl: null,
      defaultProductImageUrl: null,
      requireOrderApproval: false,
      enableCardToCard: false,
      enablePayOnDelivery: false,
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
      description: null,
      price: 120_000,
      compareAtPrice: null,
      stock: 5,
      images: [],
      shortId: 'short1',
      miniAppProductUrl: null,
      categoryPath: [],
      specifications: [],
    };
    getMock.mockImplementation(
      async () => ({ data: product, response: new Response() }) as never,
    );

    function Layout() {
      return <Outlet context={shop} />;
    }

    render(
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

    await screen.findByRole('heading', {
      level: 1,
      name: lang === 'en' ? 'Espresso' : 'قهوه اسپرسو',
    });
    expect(screen.getAllByText(formatMoney(product.price, code, lang)).length).toBeGreaterThan(0);
    expect(document.body.textContent ?? '').toContain(label(code, lang));
    expect(document.body.textContent ?? '').not.toMatch(RAW_CODE);
  });

  it('cart line and total show the USD label in fa', async () => {
    setAppLanguage('fa');
    const shop = {
      id: '11111111-1111-1111-1111-111111111111',
      slug: 'demo-shop',
      name: 'فروشگاه نمایشی',
      defaultLanguage: 'fa',
      currency: 'USD' as const,
      logoUrl: null,
      defaultProductImageUrl: null,
      requireOrderApproval: false,
      enableCardToCard: false,
      enablePayOnDelivery: true,
      cardNumber: null,
      cardHolderName: null,
      bankName: null,
      paymentExpiryMinutes: 60,
      miniAppUrl: null,
    };
    window.sessionStorage.setItem(
      'telegram-crm:cart:demo-shop',
      JSON.stringify({
        items: [
          {
            productId: '00000000-0000-0000-0000-000000000101',
            name: 'قهوه اسپرسو',
            nameEn: null,
            unitPrice: 120,
            stock: 10,
            imageUrl: null,
            quantity: 2,
          },
        ],
        idempotencyKey: 'ord-test-key',
      }),
    );
    getMock.mockImplementation(
      async () => ({ data: null, response: new Response() }) as never,
    );
    postMock.mockImplementation(
      async () => ({ data: null, response: new Response() }) as never,
    );

    function Layout() {
      return <Outlet context={shop} />;
    }

    render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter initialEntries={['/s/demo-shop/cart']}>
          <StorefrontCartProvider shopSlug="demo-shop">
            <Routes>
              <Route path="/s/:shopSlug" element={<Layout />}>
                <Route path="cart" element={<StorefrontCartPage />} />
              </Route>
            </Routes>
          </StorefrontCartProvider>
        </MemoryRouter>
      </AppProviders>,
    );

    const line = await screen.findByTestId('cart-line');
    // The line renders `unitPrice × quantity` in one run; the amount node starts
    // with the localized label-bearing price.
    expect(line.textContent ?? '').toContain(formatMoney(120, 'USD', 'fa'));
    expect(document.body.textContent ?? '').toContain('دلار');
    expect(document.body.textContent ?? '').not.toMatch(RAW_CODE);
    window.sessionStorage.clear();
  });

  it('merchant order row shows the snapshot currency label (Rial), never IRR', async () => {
    setAppLanguage('en');
    const activeTenant = {
      id: '00000000-0000-0000-0000-000000000002',
      slug: 'noor-gallery',
      name: 'Noor Gallery',
      role: 'MerchantOwner',
      defaultLanguage: 'fa',
      currency: 'IRT',
      logoUrl: null,
      defaultProductImageUrl: null,
      miniAppUrl: null,
    };
    setSession({
      accessToken: 'header.payload.signature-for-tests',
      expiresAt: '2099-01-01T00:00:00Z',
      user: {
        id: '00000000-0000-0000-0000-000000000001',
        telegramUserId: 1001,
        username: 'noor',
        firstName: 'Noor',
        lastName: null,
        languageCode: 'fa',
      },
      tenants: [activeTenant],
      activeTenant,
    } as unknown as StoredSession);
    const order = {
      id: '11111111-1111-1111-1111-111111111111',
      orderNumber: 1042,
      customerId: '00000000-0000-0000-0000-0000000000aa',
      customerDisplayName: 'Sara',
      status: 'Pending',
      subtotalAmount: 850_000,
      shippingAmount: 50_000,
      totalAmount: 900_000,
      currency: 'IRR' as const,
      paymentMethod: 'CardToCard',
      paymentStatus: 'ReceiptSubmitted',
      shippingCity: 'Tehran',
      carrierName: null,
      trackingCode: null,
      note: null,
      placedAt: '2026-11-29T09:30:00Z',
      rowVersion: '1',
    };
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/orders') {
        return {
          data: { items: [order], total: 1, page: 1, pageSize: 20 },
          response: new Response(),
        } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    render(
      <AppProviders telegram={browserTelegramEnv}>
        <MemoryRouter initialEntries={['/merchant/orders']}>
          <MerchantOrdersPage />
        </MemoryRouter>
      </AppProviders>,
    );

    expect(await screen.findByText('Sara')).toBeInTheDocument();
    expect(screen.getByText(formatMoney(900_000, 'IRR', 'en'))).toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toMatch(RAW_CODE);
  });

  it.each(LOCALES)('wizard target options use labels in %s and never wire codes', (lang) => {
    setAppLanguage(lang);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    render(
      <QueryClientProvider client={client}>
        <CurrencyChangeWizard
          currentCurrency="IRT"
          role="MerchantOwner"
          onApplied={vi.fn()}
          onReloadShop={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const select = screen.getByLabelText(
      lang === 'en' ? 'New currency' : 'واحد پول جدید',
    ) as HTMLSelectElement;
    const options = within(select)
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(options).toEqual([
      lang === 'en' ? 'Select a currency' : 'واحد پول را انتخاب کنید',
      label('IRR', lang),
      label('USD', lang),
      label('EUR', lang),
    ]);
    expect(select.textContent ?? '').not.toMatch(RAW_CODE);
  });
});
