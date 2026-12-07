import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { StorefrontCatalogPage } from '@/features/storefront/StorefrontCatalogPage';
import { StorefrontLayout } from '@/features/storefront/StorefrontLayout';
import { apiClient } from '@/shared/api/client';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * EXECUTION_PLAN §Chunk 2(e) — the two non-happy branches of the shop window.
 *
 * C2-A7 says a missing shop renders a real not-found screen, not an error card,
 * and the plan's branch proof says an empty catalogue "renders deliberately, not
 * by accident". Both branches are `role="alert"`-free by contract: `ErrorState`
 * is the only alert on these pages and it means a *failure*, so a 404 (a normal
 * answer) or an empty shop must never borrow it.
 *
 * The fixture audits (`storefront-catalog-empty.json` / `-404.json`) prove the
 * same thing in a real browser at four modes; these tests freeze the contract in
 * jsdom so a regression trips in CI without a 30-second Playwright run.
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

const getMock = vi.mocked(apiClient.GET);

const shop = {
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'noor-gallery',
  name: 'گالری نور',
  defaultLanguage: 'fa',
  currency: 'IRR',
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

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

function LayoutStub() {
  return <Outlet context={shop} />;
}

function renderEmptyCatalogue() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/s/noor-gallery']}>
        <StorefrontCartProvider shopSlug="noor-gallery">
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

function renderMissingShop() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/s/noor-gallery']}>
        <Routes>
          <Route path="/s/:shopSlug" element={<StorefrontLayout />}>
            <Route index element={<p>catalog-stub</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AppProviders>,
  );
}

describe('storefront empty catalogue branch (C2-A7 / branch proof)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    getMock.mockReset();
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/storefront/{shopSlug}/categories') {
        return {
          data: [
            { id: 'cat-coffee', name: 'قهوه', nameEn: 'Coffee', slug: 'coffee', sortOrder: 0 },
          ],
          response: new Response(),
        } as never;
      }
      if (path === '/api/v1/storefront/{shopSlug}/products') {
        return {
          data: { items: [], total: 0, page: 1, pageSize: 20 },
          response: new Response(),
        } as never;
      }
      return { data: null, response: new Response() } as never;
    });
  });

  it('renders the designed empty card, not an error alert', async () => {
    renderEmptyCatalogue();

    const empty = await screen.findByTestId('catalog-empty');
    expect(empty).toBeInTheDocument();
    expect(empty).not.toHaveAttribute('role');
    expect(empty).toHaveTextContent('هنوز محصول فعالی در این فروشگاه نیست.');

    // The exact contract: no failure surface on a successful empty response.
    expect(screen.queryByRole('alert')).toBeNull();
    // One request per endpoint, no retry storm (queries retry:false in the harness).
    expect(
      getMock.mock.calls.filter((call) => call[0] === '/api/v1/storefront/{shopSlug}/products'),
    ).toHaveLength(1);
  });

  it('keeps the empty card out of the article grid and renders no pagination footer', async () => {
    renderEmptyCatalogue();

    const empty = await screen.findByTestId('catalog-empty');
    expect(empty.querySelectorAll('article')).toHaveLength(0);
    expect(empty.tagName).toBe('SECTION');
    expect(screen.queryByRole('button', { name: 'قبلی' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'بعدی' })).toBeNull();
  });
});

describe('storefront shop 404 branch (C2-A7)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    getMock.mockReset();
    getMock.mockImplementation(async () => ({
      // openapi-fetch shape for a 404: `error` is the problem document, `data` undefined.
      data: undefined,
      error: { type: 'about:blank', title: 'Not Found', status: 404, detail: 'Shop not found.' },
      response: new Response('{}', { status: 404 }),
    }) as never);
  });

  it('renders the not-found screen with no alert and no error card', async () => {
    renderMissingShop();

    const notFound = await screen.findByTestId('shop-not-found');
    expect(notFound.tagName).toBe('SECTION');
    expect(notFound).toHaveTextContent('فروشگاه یافت نشد');

    expect(screen.queryByRole('alert')).toBeNull();
    // `ErrorState` is the only `role="alert"` surface on this page; prove it is absent
    // rather than trusting the query above to cover a differently-marked card.
    expect(document.querySelector('[data-error-detail]')).toBeNull();
    expect(screen.queryByText('catalog-stub')).toBeNull();
    // The 404 short-circuits the outlet: the category/product endpoints are never asked.
    const paths = getMock.mock.calls.map((call) => String(call[0]));
    expect(paths).toContain('/api/v1/storefront/{shopSlug}');
    expect(paths.some((path) => path.includes('/products'))).toBe(false);
    expect(paths.some((path) => path.includes('/categories'))).toBe(false);
  });

  it('offers a real way back instead of a retry button', async () => {
    renderMissingShop();

    await screen.findByTestId('shop-not-found');

    const backHome = screen.getByRole('link', { name: 'بازگشت به صفحه اصلی' });
    expect(backHome).toHaveAttribute('href', '/auth');
    // `app.retry` ("تلاش مجدد") is the ErrorState affordance — a 404 must not show it.
    const main = screen.getByRole('main');
    expect(within(main).queryByRole('button', { name: 'تلاش مجدد' })).toBeNull();
    expect(within(main).queryAllByRole('button')).toHaveLength(0);
  });
});

describe('storefront not-found routing is a 404, not a generic failure', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    getMock.mockReset();
  });

  it('still renders the not-found screen when the body is empty', async () => {
    getMock.mockImplementation(async () => ({
      data: undefined,
      error: undefined,
      response: new Response(null, { status: 404 }),
    }) as never);

    renderMissingShop();

    await waitFor(() => {
      expect(screen.getByTestId('shop-not-found')).toBeInTheDocument();
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
