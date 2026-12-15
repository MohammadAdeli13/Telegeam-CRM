import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Outlet, Route, Routes, useNavigate } from 'react-router';
import { AppProviders } from '@/app/providers';
import { setMiniAppBaseLink } from '@/app/tma-entry';
import { StorefrontProductDetailPage } from '@/features/storefront/StorefrontProductDetailPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { setAppLanguage } from '@/shared/lib/i18n';
import '@/shared/lib/i18n';

/**
 * v0.4.1 §D (deliverable 4, front-end half) — the back-in-stock *state* contract.
 *
 * Contract §D.4 F2: the PDP knows «is this customer on the waiting list?» only
 * through a second, separately authorized request (route 6,
 * `GET …/products/{id}/back-in-stock`), even though the product payload it already
 * fetched carries `isSubscribed`. If route 6 answers 401/404/network-error the
 * mirror stays `[]` and the bell renders unselected — indistinguishable from
 * «never registered». That is the reported «the bell reverts after a reload»
 * defect (§D.5 D-BIS-1 / D-BIS-4, E2E case E2 on `28892cc`).
 *
 * These tests pin the fix at the user's level: the pressed state and its copy,
 * never the cache internals.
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

const productId = '00000000-0000-0000-0000-000000000101';

/** Sold out — the only state where the notification control exists at all. */
function soldOutProduct(isSubscribed: boolean) {
  return {
    id: productId,
    categoryId: 'cat-coffee',
    name: 'قهوه اسپرسو',
    nameEn: 'Espresso',
    description: null,
    price: 120000,
    compareAtPrice: null,
    stock: 0,
    images: [],
    shortId: 'short1',
    miniAppProductUrl: null,
    categoryPath: [],
    specifications: [],
    isSubscribed,
  };
}

const PRODUCT_PATH = '/api/v1/storefront/{shopSlug}/products/{id}';
const BACK_IN_STOCK_SUFFIX = '/back-in-stock';

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const deleteMock = vi.mocked(apiClient.DELETE);

function ok(data: unknown) {
  return { data, response: new Response() } as never;
}

function refused(status: number, code?: string) {
  return {
    error: code ? { title: 'refused', detail: code } : { title: 'refused' },
    response: new Response(null, { status }),
  } as never;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** The product answers, consumed in order; the last one repeats. */
let productAnswers: Array<() => Promise<unknown>> = [];
/** Route 6's answer (default: refused — the reported production condition). */
let statusAnswer: () => Promise<unknown> = () => Promise.resolve(refused(401));
let productCalls = 0;
let statusCalls = 0;

function serveProduct(data: unknown) {
  productAnswers = [() => Promise.resolve(ok(data))];
}

let navigateRef: ((to: string) => void) | null = null;

function Harness({ payload }: { payload: Record<string, unknown> }) {
  const navigate = useNavigate();
  navigateRef = (to: string) => {
    void navigate(to);
  };
  return <Outlet context={payload} />;
}

function renderProductDetail(
  shopOverrides: Partial<typeof shop> & {
    webMode?: boolean;
    wishlistEnabled?: boolean;
    wishlistPending?: boolean;
    orderInTelegramHref?: string | null;
  } = {},
) {
  const payload = { ...shop, ...shopOverrides };

  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[`/s/demo-shop/products/${productId}`]}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<Harness payload={payload} />}>
              <Route path="products/:productId" element={<StorefrontProductDetailPage />} />
              <Route path="elsewhere" element={<p>جای دیگر</p>} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

/** The bell, found the way a shopper finds it: by its accessible name. */
async function findBell() {
  return screen.findByTestId('pdp-back-in-stock');
}

describe('storefront back-in-stock state (v0.4.1 §D)', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    setMiniAppBaseLink('https://t.me/example_bot/shop');
    productCalls = 0;
    statusCalls = 0;
    navigateRef = null;
    statusAnswer = () => Promise.resolve(refused(401));
    serveProduct(soldOutProduct(false));
    postMock.mockReset();
    deleteMock.mockReset();
    getMock.mockReset();
    getMock.mockImplementation((async (path: string) => {
      if (path === PRODUCT_PATH) {
        productCalls += 1;
        const next =
          productAnswers.length > 1 ? productAnswers.shift() : productAnswers[0];
        if (!next) {
          throw new Error('no queued product answer');
        }
        return next();
      }
      if (path.endsWith(BACK_IN_STOCK_SUFFIX)) {
        statusCalls += 1;
        return statusAnswer();
      }
      if (path.endsWith('/favorites/products')) {
        return ok({ items: [], total: 0, page: 1, pageSize: 50, productIds: [] });
      }
      throw new Error(`unexpected GET ${path}`);
    }) as never);
  });

  afterEach(() => {
    delete window.Telegram;
    setMiniAppBaseLink(null);
    vi.restoreAllMocks();
  });

  it('reads the waiting state from product.isSubscribed even when route 6 is refused', async () => {
    serveProduct(soldOutProduct(true));
    renderProductDetail({ wishlistEnabled: true });

    const bell = await findBell();
    await waitFor(() => expect(bell).toHaveAttribute('aria-pressed', 'true'));
    expect(bell).toHaveTextContent('در صف اطلاع‌رسانی');
    // The proof that the payload, not route 6, seeded it: route 6 *was* asked and
    // answered 401, and the button is still selected.
    await waitFor(() => expect(statusCalls).toBe(1));
    expect(bell).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the state after a reload: POST, remount with a fresh payload and no route-6 answer', async () => {
    const first = renderProductDetail({ wishlistEnabled: true });
    postMock.mockResolvedValue(ok({ subscribed: true }));

    const bell = await findBell();
    await waitFor(() => expect(bell).toHaveAttribute('aria-pressed', 'false'));
    await userEvent.click(bell);
    await waitFor(() => expect(bell).toHaveAttribute('aria-pressed', 'true'));
    expect(postMock).toHaveBeenCalledTimes(1);

    // A reload: fresh providers, fresh cache, and the server now reports the
    // subscription on the product payload while route 6 keeps failing (the
    // production condition).
    first.unmount();
    serveProduct(soldOutProduct(true));
    statusCalls = 0;
    renderProductDetail({ wishlistEnabled: true });

    const reloaded = await findBell();
    await waitFor(() => expect(reloaded).toHaveAttribute('aria-pressed', 'true'));
    expect(reloaded).toHaveTextContent('در صف اطلاع‌رسانی');
    expect(statusCalls).toBe(1);
  });

  it('keeps the state when the shopper leaves and comes back (stale route-6 cache, slow refetch)', async () => {
    // The server already answered route 6 once with `subscribed: false`. The write
    // then commits; a return to the page inside the 60 s stale window must not paint
    // that old answer back over the write (contract §D.5 D-BIS-4).
    statusAnswer = () => Promise.resolve(ok({ subscribed: false }));
    productAnswers = [() => Promise.resolve(ok(soldOutProduct(false)))];
    renderProductDetail({ wishlistEnabled: true });
    postMock.mockResolvedValue(ok({ subscribed: true }));

    const bell = await findBell();
    await waitFor(() => expect(bell).toHaveAttribute('aria-pressed', 'false'));
    await waitFor(() => expect(statusCalls).toBe(1));

    await userEvent.click(bell);
    await waitFor(() => expect(bell).toHaveAttribute('aria-pressed', 'true'));

    // Away and back, with the product refetch deliberately in flight: the button has
    // to paint the committed flag from the cache instead of waiting for the network.
    const slowRefetch = deferred<unknown>();
    productAnswers = [() => slowRefetch.promise];
    act(() => navigateRef?.('/s/demo-shop/elsewhere'));
    await screen.findByText('جای دیگر');
    act(() => navigateRef?.(`/s/demo-shop/products/${productId}`));

    const afterReturn = await findBell();
    await waitFor(() => expect(afterReturn).toHaveAttribute('aria-pressed', 'true'));
    // Route 6 was not asked again (its answer is still fresh) and the product refetch
    // really is in flight — so the pressed state above came from the caches the write
    // moved, not from a fresh server answer.
    expect(statusCalls).toBe(1);
    await waitFor(() => expect(productCalls).toBe(2));

    await act(async () => {
      slowRefetch.resolve(ok(soldOutProduct(true)));
    });
    await waitFor(() => expect(afterReturn).toHaveAttribute('aria-pressed', 'true'));
  });

  it('rolls back with today’s copy when the write is refused', async () => {
    renderProductDetail({ wishlistEnabled: true });
    postMock.mockResolvedValue(refused(401));

    const bell = await findBell();
    await waitFor(() => expect(bell).toHaveAttribute('aria-pressed', 'false'));
    await userEvent.click(bell);

    await screen.findByText('ثبت نشد؛ دوباره تلاش کنید.');
    expect(bell).toHaveAttribute('aria-pressed', 'false');
    expect(bell).toHaveTextContent('خبرم کن موجود شد');
    // A refusal is not an unhandled rejection and must not blank the page.
    expect(screen.queryByTestId('product-not-found')).toBeNull();
  });

  it('disables the bell with an explanation while the Telegram session is resolving', async () => {
    renderProductDetail({ wishlistEnabled: false, wishlistPending: true });

    const pending = await screen.findByTestId('pdp-back-in-stock-pending');
    expect(pending).toBeDisabled();
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    expect(pending).toHaveTextContent('خبرم کن موجود شد');

    const hintId = pending.getAttribute('aria-describedby');
    expect(hintId).toBeTruthy();
    const hint = document.getElementById(hintId as string);
    expect(hint).not.toBeNull();
    expect(hint).toHaveTextContent(
      'در حال شناسایی حساب تلگرام شما هستیم؛ چند لحظه بعد می‌توانید اعلان موجودی را ثبت کنید.',
    );

    // A control that cannot be used must not issue requests either.
    expect(postMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
    expect(statusCalls).toBe(0);
  });

  it('issues zero authenticated wishlist traffic in public web mode', async () => {
    serveProduct(soldOutProduct(true));
    renderProductDetail({
      webMode: true,
      wishlistEnabled: false,
      orderInTelegramHref: 'https://t.me/example_bot/shop?startapp=shop_demo-shop',
    });

    const soldOut = await screen.findByRole('button', { name: 'ناموجود' });
    expect(soldOut).toBeDisabled();
    expect(screen.queryByTestId('pdp-back-in-stock')).toBeNull();
    expect(screen.queryByTestId('pdp-back-in-stock-pending')).toBeNull();
    expect(statusCalls).toBe(0);
    expect(postMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
    const paths = getMock.mock.calls.map((call) => String((call as unknown[])[0] ?? ''));
    expect(paths.some((path) => path.includes('/favorites'))).toBe(false);
    expect(paths.some((path) => path.includes('/back-in-stock'))).toBe(false);
  });
});
