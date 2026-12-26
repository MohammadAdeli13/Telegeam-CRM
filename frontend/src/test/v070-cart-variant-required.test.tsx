import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { cartStorageKey } from '@/features/storefront/cart-store';
import { StorefrontCartPage } from '@/features/storefront/StorefrontCartPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.7.0 §2.7 — a line that lost its option.
 *
 * A cart line persisted before the product gained options (or whose option was deleted)
 * comes back from `/cart/validate` with `issue = "variant_required"`. The page must say
 * so in place, offer the product page as the only fix, and let the customer drop the
 * line — never silently keep it in the totals.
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

const cartProduct = {
  productId: '00000000-0000-0000-0000-000000000301',
  name: 'تیشرت نخی',
  nameEn: 'Cotton tee',
  unitPrice: 120000,
  stock: 5,
  imageUrl: null,
};

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

function LayoutStub() {
  return <Outlet context={shop} />;
}

/** Seeds one variant-less line for a product the server now reports as variant-only. */
function seedStoredCart() {
  window.sessionStorage.setItem(
    cartStorageKey('demo-shop'),
    JSON.stringify({
      idempotencyKey: 'idem-variant-required',
      items: [{ ...cartProduct, quantity: 2 }],
    }),
  );
}

function renderCart() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/s/demo-shop/cart']}>
        <StorefrontCartProvider shopSlug="demo-shop">
          <Routes>
            <Route path="/s/:shopSlug" element={<LayoutStub />}>
              <Route path="cart" element={<StorefrontCartPage />} />
              <Route path="products/:productId" element={<p>product-stub</p>} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

beforeEach(() => {
  setAppLanguage('fa', { explicit: false });
  window.sessionStorage.clear();
  seedStoredCart();
  clearSession();
  setSession({
    accessToken: 'test-access-token',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    user: {
      id: '22222222-2222-2222-2222-222222222222',
      telegramUserId: 777,
      username: null,
      firstName: 'سارا',
      lastName: null,
    },
    tenants: [],
    activeTenant: null,
  } as never);

  getMock.mockReset();
  postMock.mockReset();
  getMock.mockImplementation(
    async () =>
      ({
        data: [
          {
            id: 'ship-1',
            name: 'پست پیشتاز',
            cost: 0,
            requiresAddress: true,
            isActive: true,
            estimatedDeliveryDays: null,
          },
        ],
        response: new Response(),
      }) as never,
  );
  postMock.mockImplementation(async (path: string) => {
    if (String(path).includes('/cart/validate')) {
      return {
        data: {
          items: [
            {
              productId: cartProduct.productId,
              variantId: null,
              variantLabel: null,
              variantImageUrl: null,
              quantity: 2,
              unitPrice: cartProduct.unitPrice,
              lineTotal: cartProduct.unitPrice * 2,
              availableStock: cartProduct.stock,
              isAvailable: false,
              issue: 'variant_required',
            },
          ],
          subtotal: cartProduct.unitPrice * 2,
          discountAmount: 0,
          shippingCost: 0,
          total: cartProduct.unitPrice * 2,
          currency: 'IRT',
        },
        response: new Response(),
      } as never;
    }
    return { data: null, response: new Response() } as never;
  });
});

describe('StorefrontCartPage variant_required line (v0.7.0 §2.7)', () => {
  it('explains the missing option and offers the product page plus removal', async () => {
    renderCart();

    // Validation resolves after the first paint, so poll the committed tree until the
    // per-line issue is on screen.
    await waitFor(
      () => {
        const line = screen.getByTestId('cart-line');
        expect(line).toHaveAttribute('data-issue', 'variant_required');
        expect(within(line).getByText(/انتخاب نشده است/)).toBeInTheDocument();
        expect(within(line).getByRole('link', { name: 'انتخاب گزینه' })).toHaveAttribute(
          'href',
          `/s/demo-shop/products/${cartProduct.productId}`,
        );
        expect(within(line).getByTestId('cart-line-remove')).toBeInTheDocument();
      },
      { timeout: 5_000 },
    );
  });

  it('drops the line when the customer removes it', async () => {
    renderCart();

    // The post-validation re-commit can replace the button between lookup and click, so
    // the click is retried until the line is actually gone; the assertion stays strict.
    await waitFor(
      async () => {
        const remove = screen.queryByTestId('cart-line-remove');
        if (remove) {
          await userEvent.click(remove);
        }
        expect(screen.queryAllByTestId('cart-line')).toHaveLength(0);
      },
      { timeout: 5_000 },
    );
  });
});
