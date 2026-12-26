import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { StorefrontCartPage } from '@/features/storefront/StorefrontCartPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { useStorefrontCart } from '@/features/storefront/cart-context';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * ADR §9.4 — selector contract for the staged checkout (`StorefrontCartPage` §3.1).
 *
 * These assertions are the ones `qasec` audits against, so they are written on roles,
 * labels and `data-*` markers only: the step list is a named `ol`, `data-step` is the
 * rendered ordinal (the audit selector, 1…N over the *visible* steps so a hidden
 * address step does not leave a gap), `data-step-state` is the state carrier and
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

// W4-2 — the unified submit calls `uploadOrderReceipt` after `POST /orders`; the mock
// records the order so the tests can assert the call sequence and the failure path.
const uploadOrderReceiptMock = vi.hoisted(() => vi.fn());

vi.mock('@/shared/api/uploads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/uploads')>();
  return { ...actual, uploadOrderReceipt: uploadOrderReceiptMock };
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
    requiresAddress: true,
    estimatedDaysText: '۲ تا ۴ روز کاری',
    sortOrder: 0,
    isActive: true,
  },
];

const address = {
  id: 'addr-1',
  title: 'خانه',
  recipientName: 'سارا محمدی',
  phone: '+15550000001',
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
let shippingResponse = shippingMethods;
let validationIsValid = true;
/** Every order-side call in the order it happened: `orders` → `receipt`. */
let callLog: string[] = [];
let receiptUploadResult: { data?: unknown; error?: { code: string } } = { data: { id: 'order-1' } };
let queryFailure: 'shipping' | 'addresses' | 'validate' | null = null;
let shippingDeferred: Promise<never> | null = null;
let orderDeferred: Promise<never> | null = null;
let orderFailures = 0;

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);

function CartProbe() {
  const cart = useStorefrontCart();
  const navigate = useNavigate();
  return (
    <>
      <p data-testid="cart-count">{cart.totalCount}</p>
      <button type="button" data-testid="add-other" onClick={() => cart.addItem({
        productId: 'other-product', name: 'Other', nameEn: null, unitPrice: 1000,
        stock: 5, imageUrl: null,
      })}>add other</button>
      <button type="button" data-testid="go-other-shop" onClick={() => void navigate('/s/other-shop/cart')}>other shop</button>
    </>
  );
}
function LayoutStub() {
  const { shopSlug = 'demo-shop' } = useParams();
  return (
    <StorefrontCartProvider shopSlug={shopSlug}>
      <Outlet context={shop} />
      <CartProbe />
    </StorefrontCartProvider>
  );
}

/** The placed-order page only needs to prove the route + the failure flag it receives. */
function OrderDetailStub() {
  const location = useLocation();
  const failed =
    (location.state as { receiptUploadFailed?: boolean } | null)?.receiptUploadFailed === true;
  return (
    <p data-testid="order-detail-stub">
      order-detail-stub{failed ? ' receipt-failed' : ''}
    </p>
  );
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
          <Routes>
            <Route path="/s/:shopSlug" element={<LayoutStub />}>
              <Route path="cart" element={<StorefrontCartPage />} />
              <Route path="orders/:orderId" element={<OrderDetailStub />} />
            </Route>
          </Routes>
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
    shippingResponse = shippingMethods;
    validationIsValid = true;
    callLog = [];
    receiptUploadResult = { data: { id: 'order-1' } };
    queryFailure = null;
    shippingDeferred = null;
    orderDeferred = null;
    orderFailures = 0;
    getMock.mockReset();
    postMock.mockReset();
    uploadOrderReceiptMock.mockReset();
    uploadOrderReceiptMock.mockImplementation(async () => {
      callLog.push('receipt');
      return receiptUploadResult as never;
    });

    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/storefront/{shopSlug}/shipping-methods') {
        if (shippingDeferred) return shippingDeferred;
        if (queryFailure === 'shipping') return { error: { code: 'boom' }, response: new Response(null, { status: 500 }) } as never;
        return { data: shippingResponse, response: new Response() } as never;
      }
      if (path === '/api/v1/storefront/{shopSlug}/addresses') {
        if (queryFailure === 'addresses') return { error: { code: 'boom' }, response: new Response(null, { status: 500 }) } as never;
        return { data: addressesResponse, response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    postMock.mockImplementation(async (path, init) => {
      if (path === '/api/v1/storefront/{shopSlug}/cart/validate') {
        if (queryFailure === 'validate') return { error: { code: 'boom' }, response: new Response(null, { status: 500 }) } as never;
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
        callLog.push('orders');
        if (orderDeferred) return orderDeferred;
        if (orderFailures > 0) {
          orderFailures -= 1;
          return { error: { code: 'boom' }, response: new Response(null, { status: 500 }) } as never;
        }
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
    const phoneInput = screen.getByLabelText('شماره موبایل');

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
    const stepper = increase.parentElement as HTMLElement;
    const decrease = screen.getByRole('button', { name: 'کاهش تعداد' });
    expect(within(stepper).getAllByRole('button')).toEqual([increase, decrease]);
    expect(stepper).toHaveClass('flex-row');
    expect(increase).toHaveClass('shrink-0');
    expect(decrease).toHaveClass('shrink-0');
  });

  it('wires the invalid phone to its error through id + aria-describedby', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    const phoneInput = screen.getByLabelText('شماره موبایل');
    expect(phoneInput).not.toHaveAttribute('aria-describedby');
    expect(phoneInput).toHaveAttribute('aria-invalid', 'false');

    await user.type(phoneInput, '0912');
    // v0.5.0 — the error is only revealed once the field has been left (typing alone must not shout).
    await user.tab();

    await waitFor(() => {
      expect(phoneInput).toHaveAttribute('aria-invalid', 'true');
    });
    const describedBy = phoneInput.getAttribute('aria-describedby');
    expect(describedBy).toBe('checkout-phone-error');
    const error = document.getElementById(describedBy ?? '');
    expect(error).not.toBeNull();
    expect(error).toHaveTextContent('شماره موبایل معتبر نیست');

    await user.clear(phoneInput);
    // v0.5.0 — the number is mandatory, so an empty (touched) field reports the required message
    // instead of silently going quiet.
    await waitFor(() => {
      expect(phoneInput).toHaveAttribute('aria-describedby', 'checkout-phone-error');
    });
    expect(document.getElementById('checkout-phone-error')).toHaveTextContent('شماره موبایل الزامی است');
  });

  it('disables the submit CTA while the server-side validation is invalid', async () => {
    validationIsValid = false;
    signIn();
    seedCart();
    renderCart();

    const submit = await screen.findByRole('button', { name: 'ثبت نهایی سفارش' });
    // The CTA is disabled by three independent conditions (pending mutation, invalid server-side
    // validation, missing address), so `toBeDisabled` alone does not prove the validation branch
    // ran. Wait for the validation-driven banner first — it only renders once `/cart/validate`
    // resolves — then assert the CTA state. Re-query on every poll: the validate query is keyed on
    // the cart signature, so a late cart hydration issues a second validate and re-creates the
    // paragraph; a node captured once can already be detached when it is asserted.
    await waitFor(
      () => {
        expect(screen.queryByText('چند قلم از سبد نیاز به اصلاح دارد.')).toBeInTheDocument();
        expect(submit).toBeDisabled();
      },
      { timeout: 5_000 },
    );
  });

  it('sends the cart-store idempotency key as the Idempotency-Key header', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    // Card-to-card now owns a mandatory receipt (W4-2); this case is about the header,
    // so pay on delivery keeps the submit path free of the receipt gate.
    await user.click(await screen.findByRole('button', { name: /پرداخت در محل/ }));
    const submit = await screen.findByRole('button', { name: 'ثبت نهایی سفارش' });
    // v0.5.0 — a valid buyer phone is required before the CTA enables.
    await user.type(screen.getByLabelText('شماره موبایل'), '09121234567');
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

  // ── W4-2: address gate, receipt gate and the unified submit ──────────────────

  it('hides the address step for a digital method and submits addressId: null', async () => {
    const user = userEvent.setup();
    shippingResponse = [{ ...shippingMethods[0]!, requiresAddress: false }];
    addressesResponse = [];
    signIn();
    seedCart();
    renderCart();

    const steps = await findSteps();
    // The shipping query resolves after the first paint: the hidden step disappears once
    // the digital method (requiresAddress: false) is in state and the payment step drops
    // from ordinal 4 to 3.
    await waitFor(() => expect(document.querySelector('li[data-step="4"]')).toBeNull());
    expect(
      within(steps)
        .getAllByRole('listitem')
        .map((item) => item.getAttribute('data-step')),
    ).toEqual(['1', '2', '3']);
    // The hidden step cannot own the current marker either.
    expect(within(steps).getAllByRole('listitem').filter((item) => item.getAttribute('aria-current') === 'step')).toHaveLength(1);

    await user.click(await screen.findByRole('button', { name: /پرداخت در محل/ }));
    const submit = await screen.findByRole('button', { name: 'ثبت نهایی سفارش' });
    // v0.5.0 — the buyer phone is mandatory on every payment method, so the CTA only enables
    // once a valid mobile is on the contact step.
    await user.type(screen.getByLabelText('شماره موبایل'), '09121234567');
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/api/v1/storefront/{shopSlug}/orders',
        expect.objectContaining({
          body: expect.objectContaining({ addressId: null }),
        }),
      );
    });
  });

  it('numbers the visible steps 1…N with data-step equal to the badge (W5-5)', async () => {
    shippingResponse = [{ ...shippingMethods[0]!, requiresAddress: false }];
    addressesResponse = [];
    signIn();
    seedCart();
    renderCart();

    const steps = await findSteps();
    await waitFor(() =>
      expect(
        within(steps)
          .getAllByRole('listitem')
          .map((item) => item.getAttribute('data-step')),
      ).toEqual(['1', '2', '3']),
    );

    const items = within(steps).getAllByRole('listitem');
    const badges = ['۱', '۲', '۳'];
    for (const [index, item] of items.entries()) {
      // The audit selector and the painted badge carry the same ordinal.
      expect(item.getAttribute('data-step')).toBe(String(index + 1));
      const badge = item.querySelector('section > div > span[aria-hidden="true"]');
      if (item.getAttribute('data-step-state') === 'done') {
        // A completed step paints a check instead of its number.
        expect(badge?.querySelector('svg')).not.toBeNull();
      } else {
        expect(badge?.textContent).toBe(badges[index]);
      }
    }

    // Contact is the first visible step without an address step, so it owns the sole marker.
    expect(stepItem(steps, 1)).toHaveAttribute('data-step-state', 'current');
    expect(items.filter((item) => item.getAttribute('aria-current') === 'step')).toHaveLength(1);
  });

  it('disables submit and shows the hint for a physical method with no address', async () => {
    addressesResponse = [];
    signIn();
    seedCart();
    renderCart();

    const steps = await findSteps();
    expect(stepItem(steps, 1)).toHaveAttribute('data-step-state', 'current');
    expect(
      within(stepItem(steps, 1)).getByText(
        'این روش ارسال به نشانی تحویل نیاز دارد؛ یک نشانی انتخاب کنید تا ثبت سفارش فعال شود.',
      ),
    ).toBeVisible();

    const submit = await screen.findByRole('button', { name: 'ثبت نهایی سفارش' });
    await waitFor(() => expect(submit).toBeDisabled());
  });

  it('blocks a card-to-card submit without a receipt and sends no order request', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    await findSteps();
    expect(screen.getByText('سه مرحله پرداخت کارت‌به‌کارت')).toBeVisible();
    expect(screen.getByText('شماره کارت را کپی کنید و مبلغ دقیق را واریز کنید')).toBeVisible();
    expect(screen.getByText('تصویر فیش واریزی را پیوست کنید')).toBeVisible();
    expect(screen.getByText('سفارش را ثبت نهایی کنید')).toBeVisible();
    const submit = await screen.findByRole('button', { name: 'ثبت نهایی سفارش' });
    // v0.5.0 — the buyer phone is mandatory on every payment method, so the CTA only enables
    // once a valid mobile is on the contact step.
    await user.type(screen.getByLabelText('شماره موبایل'), '09121234567');
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);

    expect(
      await screen.findByText('برای پرداخت کارت‌به‌کارت، تصویر فیش واریزی الزامی است.'),
    ).toBeVisible();
    // The message must be announced, not only painted: the field's error node is a live region.
    expect(screen.getByRole('alert')).toHaveTextContent(
      'برای پرداخت کارت‌به‌کارت، تصویر فیش واریزی الزامی است.',
    );
    const orderCalls = postMock.mock.calls.filter(
      (call) => (call as unknown[])[0] === '/api/v1/storefront/{shopSlug}/orders',
    );
    expect(orderCalls).toHaveLength(0);
    expect(uploadOrderReceiptMock).not.toHaveBeenCalled();
  });

  it('submits the order and then the receipt, in that order', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    await findSteps();
    const receiptInput = await screen.findByLabelText('ارسال تصویر فیش واریزی');
    const receipt = new File([new Uint8Array([137, 80, 78, 71])], 'receipt.png', {
      type: 'image/png',
    });
    await user.upload(receiptInput, receipt);

    const submit = screen.getByRole('button', { name: 'ثبت نهایی سفارش' });
    // v0.5.0 — the buyer phone is mandatory on every payment method, so the CTA only enables
    // once a valid mobile is on the contact step.
    await user.type(screen.getByLabelText('شماره موبایل'), '09121234567');
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);

    await waitFor(() => expect(callLog).toEqual(['orders', 'receipt']));
    expect(uploadOrderReceiptMock).toHaveBeenCalledWith('demo-shop', 'order-1', receipt);
    expect(await screen.findByTestId('order-detail-stub')).toHaveTextContent('order-detail-stub');
    expect(screen.getByTestId('order-detail-stub')).not.toHaveTextContent('receipt-failed');
  });

  it('still lands on the placed order with the failure flag when the receipt upload fails', async () => {
    const user = userEvent.setup();
    receiptUploadResult = { error: { code: 'upload_failed' } };
    signIn();
    seedCart();
    renderCart();

    await findSteps();
    await user.upload(
      await screen.findByLabelText('ارسال تصویر فیش واریزی'),
      new File([new Uint8Array([137, 80, 78, 71])], 'receipt.png', { type: 'image/png' }),
    );
    const submit = screen.getByRole('button', { name: 'ثبت نهایی سفارش' });
    // v0.5.0 — the buyer phone is mandatory on every payment method, so the CTA only enables
    // once a valid mobile is on the contact step.
    await user.type(screen.getByLabelText('شماره موبایل'), '09121234567');
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);

    const stub = await screen.findByTestId('order-detail-stub');
    expect(stub).toHaveTextContent('receipt-failed');
    expect(callLog).toEqual(['orders', 'receipt']);
  });

  it('maps the backend 400 delivery_address_required to localized copy', async () => {
    const user = userEvent.setup();
    postMock.mockImplementation(async (path, init) => {
      if (path === '/api/v1/storefront/{shopSlug}/cart/validate') {
        if (queryFailure === 'validate') return { error: { code: 'boom' }, response: new Response(null, { status: 500 }) } as never;
        const body = (
          init as { body: { items: { productId: string; quantity: number }[] } }
        ).body;
        const subtotalAmount = body.items.reduce((sum, item) => sum + 120000 * item.quantity, 0);
        return {
          data: {
            isValid: true,
            items: body.items.map((item) => ({
              productId: item.productId,
              quantity: item.quantity,
              unitPrice: 120000,
              availableStock: 10,
              isAvailable: true,
              issue: null,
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
          error: { code: 'delivery_address_required' },
          response: new Response(),
        } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    signIn();
    seedCart();
    renderCart();

    await user.click(await screen.findByRole('button', { name: /پرداخت در محل/ }));
    const submit = await screen.findByRole('button', { name: 'ثبت نهایی سفارش' });
    // v0.5.0 — the buyer phone is mandatory on every payment method, so the CTA only enables
    // once a valid mobile is on the contact step.
    await user.type(screen.getByLabelText('شماره موبایل'), '09121234567');
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);

    // The raw server detail never reaches the UI: the allow-listed code resolves through
    // `PROBLEM_CODE_KEYS` to the localized sentence.
    expect(
      await screen.findByText('این روش ارسال به نشانی تحویل نیاز دارد؛ یک نشانی انتخاب کنید.'),
    ).toBeVisible();
  });
  it.each(['shipping', 'addresses', 'validate'] as const)(
    'blocks checkout and Enter submit when the %s query fails',
    async (failure) => {
      const user = userEvent.setup();
      queryFailure = failure;
      signIn(); seedCart(); renderCart();
      const phone = await screen.findByLabelText('شماره موبایل');
      await user.type(phone, '09121234567{enter}');
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'ثبت نهایی سفارش' })).toBeDisabled();
      expect(callLog).not.toContain('orders');
    },
  );

  it('blocks checkout while shipping data is loading', async () => {
    const user = userEvent.setup();
    shippingDeferred = new Promise<never>(() => undefined);
    signIn(); seedCart(); renderCart();
    const phone = await screen.findByLabelText('شماره موبایل');
    await user.type(phone, '09121234567{enter}');
    expect(screen.getByRole('button', { name: 'ثبت نهایی سفارش' })).toBeDisabled();
    expect(callLog).not.toContain('orders');
  });

  it('Enter cannot double-submit and success preserves items added while pending', async () => {
    const user = userEvent.setup();
    let resolveOrder!: (value: never) => void;
    orderDeferred = new Promise<never>((resolve) => { resolveOrder = resolve; });
    signIn(); seedCart(); renderCart();
    await user.click(await screen.findByRole('button', { name: /پرداخت در محل/ }));
    const phone = screen.getByLabelText('شماره موبایل');
    await user.type(phone, '09121234567');
    const submit = screen.getByRole('button', { name: 'ثبت نهایی سفارش' });
    await waitFor(() => expect(submit).toBeEnabled());
    await user.type(phone, '{enter}{enter}');
    await waitFor(() => expect(callLog.filter((x) => x === 'orders')).toHaveLength(1));
    await user.click(screen.getByTestId('add-other'));
    expect(screen.getByTestId('cart-count')).toHaveTextContent('3');
    resolveOrder({ data: { id: 'order-1', orderNumber: 1001, status: 'Pending' }, response: new Response() } as never);
    expect(await screen.findByTestId('order-detail-stub')).toBeInTheDocument();
    expect(screen.getByTestId('cart-count')).toHaveTextContent('1');
    expect(window.sessionStorage.getItem('telegram-crm:cart:demo-shop')).toContain('other-product');
  });

  it('rotates the idempotency key when checkout fields change after a failed attempt', async () => {
    const user = userEvent.setup();
    orderFailures = 2;
    signIn(); seedCart(); renderCart();
    await user.click(await screen.findByRole('button', { name: /پرداخت در محل/ }));
    const phone = screen.getByLabelText('شماره موبایل');
    await user.type(phone, '09121234567');
    const submit = screen.getByRole('button', { name: 'ثبت نهایی سفارش' });
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    await waitFor(() => expect(callLog.filter((x) => x === 'orders')).toHaveLength(1));
    // Identical retry keeps the key.
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    await waitFor(() => expect(callLog.filter((x) => x === 'orders')).toHaveLength(2));
    const keys = () => postMock.mock.calls
      .filter((call) => call[0] === '/api/v1/storefront/{shopSlug}/orders')
      .map((call) => (call[1] as { params: { header: Record<string, string> } }).params.header['Idempotency-Key']);
    expect(keys()[1]).toBe(keys()[0]);
    // Changed phone mints a fresh key.
    await user.clear(phone);
    await user.type(phone, '09129876543');
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    await waitFor(() => expect(callLog.filter((x) => x === 'orders')).toHaveLength(3));
    expect(keys()[2]).not.toBe(keys()[0]);
  });

  it('resets checkout-local state when the shop slug changes', async () => {
    const user = userEvent.setup();
    signIn(); seedCart();
    window.sessionStorage.setItem('telegram-crm:cart:other-shop', JSON.stringify({
      items: [cartLine], idempotencyKey: 'other-key',
    }));
    renderCart();
    const phone = await screen.findByLabelText('شماره موبایل');
    await user.type(phone, '09121234567');
    await user.click(screen.getByTestId('go-other-shop'));
    await waitFor(() => expect(screen.getByLabelText('شماره موبایل')).toHaveValue(''));
  });

});
