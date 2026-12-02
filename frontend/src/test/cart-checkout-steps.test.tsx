import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontCartPage } from '@/features/storefront/StorefrontCartPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * ADR §9.4 — selector contract for the staged checkout (`StorefrontCartPage` §3.1).
 *
 * These assertions are the ones `qasec` audits against, so they are written on roles,
 * labels and `data-*` markers only: the step list is a named `ol`, `data-step` is the
 * numeric index (the audit selector), `data-step-state` is the state carrier and
 * `aria-current="step"` is its accessible equivalent.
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

vi.mock('@/shared/lib/telegram', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/lib/telegram')>();
  return {
    ...actual,
    // Keep the contact step to its manual field so the tab order is deterministic.
    canRequestContact: () => false,
    requestContact: vi.fn(async () => null),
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
  cardNumber: '6037991122334455',
  cardHolderName: 'سارا محمدی',
  bankName: 'بانک ملی',
  paymentExpiryMinutes: 60,
  miniAppUrl: null,
};

const shippingMethods = [
  {
    id: 'ship-1',
    name: 'پست پیشتاز',
    description: null,
    price: 50000,
    freeAboveAmount: 200000,
    isPayAtDestination: false,
    estimatedDaysText: '۲ تا ۴ روز کاری',
    sortOrder: 0,
    isActive: true,
  },
];

const address = {
  id: 'addr-1',
  title: 'خانه',
  recipientName: 'سارا محمدی',
  phone: '+155****0001',
  province: 'تهران',
  city: 'تهران',
  addressLine: 'خیابان ولیعصر، پلاک ۱۲',
  plaque: '12',
  unit: null,
  postalCode: '1234567890',
  isDefault: true,
};

const cartLine = {
  productId: '00000000-0000-0000-0000-000000000101',
  name: 'قهوه اسپرسو',
  nameEn: null,
  unitPrice: 120000,
  stock: 10,
  imageUrl: null,
  quantity: 2,
};

const IDEMPOTENCY_KEY = 'ord-steps-key';

/** Per-test knobs for the two stubbed queries. */
let addressesResponse: typeof address[] = [];
let validationIsValid = true;

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

function LayoutStub() {
  return <Outlet context={shop} />;
}

function signIn() {
  setSession({
    accessToken: 'test-access-token',
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    user: {
      id: '22222222-2222-2222-2222-222222222222',
      telegramUserId: 777,
      username: null,
      firstName: 'سارا',
      lastName: null,
      languageCode: 'fa',
    },
    tenants: [],
    activeTenant: null,
  });
}

function seedCart(items = [cartLine]) {
  window.sessionStorage.setItem(
    'telegram-crm:cart:demo-shop',
    JSON.stringify({ items, idempotencyKey: IDEMPOTENCY_KEY }),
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
              <Route path="orders/:orderId" element={<p>order-detail-stub</p>} />
            </Route>
          </Routes>
        </StorefrontCartProvider>
      </MemoryRouter>
    </AppProviders>,
  );
}

async function findSteps() {
  return screen.findByRole('list', { name: 'مراحل تکمیل سفارش' });
}

function stepItem(steps: HTMLElement, index: number): HTMLElement {
  const item = within(steps)
    .getAllByRole('listitem')
    .find((node) => node.getAttribute('data-step') === String(index));
  expect(item, `step ${index} must render`).toBeDefined();
  return item as HTMLElement;
}

describe('cart checkout steps (ADR §3.1 / §9.4)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    window.sessionStorage.clear();
    addressesResponse = [address];
    validationIsValid = true;
    getMock.mockReset();
    postMock.mockReset();

    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/storefront/{shopSlug}/shipping-methods') {
        return { data: shippingMethods, response: new Response() } as never;
      }
      if (path === '/api/v1/storefront/{shopSlug}/addresses') {
        return { data: addressesResponse, response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    postMock.mockImplementation(async (path, init) => {
      if (path === '/api/v1/storefront/{shopSlug}/cart/validate') {
        const body = (
          init as { body: { items: { productId: string; quantity: number }[] } }
        ).body;
        const subtotalAmount = body.items.reduce((sum, item) => sum + 120000 * item.quantity, 0);
        return {
          data: {
            isValid: validationIsValid,
            items: body.items.map((item) => ({
              productId: item.productId,
              quantity: item.quantity,
              unitPrice: 120000,
              availableStock: 10,
              isAvailable: validationIsValid,
              issue: validationIsValid ? null : 'insufficient_stock',
            })),
            subtotalAmount,
            shippingAmount: 0,
            totalAmount: subtotalAmount,
            isShippingPayAtDestination: false,
          },
          response: new Response(),
        } as never;
      }
      if (path === '/api/v1/storefront/{shopSlug}/orders') {
        return {
          data: { id: 'order-1', orderNumber: 1001, status: 'Pending' },
          response: new Response(),
        } as never;
      }
      return { data: null, response: new Response() } as never;
    });
  });

  it('renders a named ordered list with numeric data-step and a single aria-current', async () => {
    signIn();
    seedCart();
    renderCart();

    const steps = await findSteps();
    const items = within(steps).getAllByRole('listitem');

    expect(items.map((item) => item.getAttribute('data-step'))).toEqual(['1', '2', '3', '4']);
    for (const item of items) {
      const state = item.getAttribute('data-step-state');
      expect(['done', 'current', 'upcoming']).toContain(state);
      expect(item.getAttribute('aria-current')).toBe(state === 'current' ? 'step' : null);
    }

    // Exactly one step carries the state, and the page heading precedes the list.
    expect(items.filter((item) => item.getAttribute('aria-current') === 'step')).toHaveLength(1);
    const heading = screen.getByRole('heading', { level: 1, name: 'سبد خرید' });
    expect(
      heading.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('omits the step list for an anonymous shopper even with a seeded cart', async () => {
    seedCart();
    renderCart();

    expect(await screen.findByText('برای ثبت سفارش وارد شوید')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'مراحل تکمیل سفارش' })).toBeNull();
    expect(document.querySelector('li[data-step]')).toBeNull();
    // The cart itself still renders: the empty state must not replace it.
    expect(document.querySelectorAll('[data-testid="cart-line"]')).toHaveLength(1);
  });

  it('marks step 1 current without a saved address and advances to step 2 once one exists', async () => {
    addressesResponse = [];
    signIn();
    seedCart();
    const first = renderCart();

    const steps = await findSteps();
    expect(stepItem(steps, 1)).toHaveAttribute('data-step-state', 'current');
    expect(stepItem(steps, 2)).toHaveAttribute('data-step-state', 'upcoming');
    first.unmount();

    addressesResponse = [address];
    window.sessionStorage.clear();
    seedCart();
    renderCart();

    const nextSteps = await findSteps();
    await waitFor(() => {
      expect(stepItem(nextSteps, 1)).toHaveAttribute('data-step-state', 'done');
    });
    expect(stepItem(nextSteps, 2)).toHaveAttribute('data-step-state', 'current');
  });

  it('keeps DOM order equal to visual order and gives the stepper 44 px targets', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    const steps = await findSteps();
    // Wait for both queries to settle so the tab walk runs on a stable tree.
    await within(stepItem(steps, 1)).findByText('خانه');
    const addressButton = within(stepItem(steps, 1)).getAllByRole('button')[0] as HTMLElement;
    const phoneInput = screen.getByLabelText('شماره تماس (اختیاری)');

    const visited: Element[] = [];
    for (let index = 0; index < 10; index += 1) {
      await user.tab();
      if (document.activeElement) {
        visited.push(document.activeElement);
      }
    }

    expect(visited).toContain(addressButton);
    expect(visited.indexOf(addressButton)).toBeLessThan(visited.indexOf(phoneInput));

    const increase = screen.getByRole('button', { name: 'افزایش تعداد' });
    expect(increase.className).toContain('size-11');
    expect(increase.parentElement?.className).toContain('h-11');
  });

  it('wires the invalid phone to its error through id + aria-describedby', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    const phoneInput = screen.getByLabelText('شماره تماس (اختیاری)');
    expect(phoneInput).not.toHaveAttribute('aria-describedby');
    expect(phoneInput).toHaveAttribute('aria-invalid', 'false');

    await user.type(phoneInput, '0912');

    await waitFor(() => {
      expect(phoneInput).toHaveAttribute('aria-invalid', 'true');
    });
    const describedBy = phoneInput.getAttribute('aria-describedby');
    expect(describedBy).toBe('checkout-phone-error');
    const error = document.getElementById(describedBy ?? '');
    expect(error).not.toBeNull();
    expect(error).toHaveTextContent('شماره تماس معتبر نیست');

    await user.clear(phoneInput);
    await waitFor(() => {
      expect(phoneInput).not.toHaveAttribute('aria-describedby');
    });
  });

  it('disables the submit CTA while the server-side validation is invalid', async () => {
    validationIsValid = false;
    signIn();
    seedCart();
    renderCart();

    const submit = await screen.findByRole('button', { name: 'ثبت نهایی سفارش' });
    await waitFor(() => {
      expect(submit).toBeDisabled();
    });
    expect(await screen.findByText('چند قلم از سبد نیاز به اصلاح دارد.')).toBeInTheDocument();
  });

  it('sends the cart-store idempotency key as the Idempotency-Key header', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    const submit = await screen.findByRole('button', { name: 'ثبت نهایی سفارش' });
    await waitFor(() => {
      expect(submit).toBeEnabled();
    });
    await user.click(submit);

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/api/v1/storefront/{shopSlug}/orders',
        expect.objectContaining({
          params: {
            path: { shopSlug: 'demo-shop' },
            header: { 'Idempotency-Key': IDEMPOTENCY_KEY },
          },
        }),
      );
    });
    expect(await screen.findByText('order-detail-stub')).toBeInTheDocument();
  });
});
