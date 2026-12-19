import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Outlet, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { useStorefrontCart } from '@/features/storefront/cart-context';
import {
  addCartItem,
  computeCartCount,
  computeCartSubtotal,
  removeCartItem,
  setCartItemQuantity,
} from '@/features/storefront/cart-store';
import { StorefrontCartPage } from '@/features/storefront/StorefrontCartPage';
import { StorefrontCartProvider } from '@/features/storefront/StorefrontCartProvider';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession } from '@/shared/api/session';
import { formatMoney, isValidIranianMobile, normalizePhoneToE164 } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { requestContact } from '@/shared/lib/telegram';

/**
 * Wave 2B — staged checkout (`TASKS.md` row 2.4).
 *
 * The presentation changed (four ordered steps, sticky submit, collapsed note) but every
 * request, payload field, `Idempotency-Key` and the `sessionStorage`-only cart stay the
 * v0.2.1 contract, so the assertions are on the outgoing requests and on the rendered
 * totals rather than on the old card layout.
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
    canRequestContact: () => true,
    // v0.5.0 — the checkout only accepts an Iranian mobile, so the stub shares one.
    requestContact: vi.fn(async () => '۰۹۱۲۱۲۳۴۵۶۷'),
  };
});

// W4-2 — card-to-card now submits the order and the receipt together.
const uploadOrderReceiptMock = vi.hoisted(() => vi.fn(async () => ({ data: { id: 'order-1' } })));

vi.mock('@/shared/api/uploads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/uploads')>();
  return { ...actual, uploadOrderReceipt: uploadOrderReceiptMock };
});

const sampleProduct = {
  productId: '00000000-0000-0000-0000-000000000101',
  name: 'قهوه اسپرسو',
  nameEn: 'Espresso',
  unitPrice: 120,
  stock: 3,
  imageUrl: null,
};

function CartHarness() {
  const { items, totalCount, subtotal, idempotencyKey, addItem, clearCart } = useStorefrontCart();
  return (
    <div>
      <span data-testid="count">{totalCount}</span>
      <span data-testid="subtotal">{subtotal}</span>
      <span data-testid="idem">{idempotencyKey}</span>
      <span data-testid="lines">{items.length}</span>
      <button type="button" onClick={() => addItem(sampleProduct, 1)}>
        Add
      </button>
      <button type="button" onClick={clearCart}>
        Clear
      </button>
    </div>
  );
}

describe('P4b storefront cart logic and idempotency key lifecycle', () => {
  it('adds, clamps to available stock, updates, and removes items accurately', () => {
    let items = addCartItem([], sampleProduct, 2);
    expect(computeCartCount(items)).toBe(2);
    expect(computeCartSubtotal(items)).toBe(240);

    // Adding 5 more clamps at available stock (3)
    items = addCartItem(items, sampleProduct, 5);
    expect(computeCartCount(items)).toBe(3);

    // Setting quantity to 0 removes the item
    items = setCartItemQuantity(items, sampleProduct.productId, 0);
    expect(items).toHaveLength(0);

    // Remove non-existent item is a safe no-op
    expect(removeCartItem(items, 'missing')).toEqual([]);
  });

  it('accepts every Iranian-mobile spelling and rejects everything else (v0.5.0 gate)', () => {
    // Accepted: 09… (ASCII or Persian digits, with or without separators), +98…, 989…, 9…
    for (const accepted of [
      '09121234567',
      '۰۹۱۲۱۲۳۴۵۶۷',
      '0912 123 4567',
      '0912-123-4567',
      '+989121234567',
      '+98 912 123 4567',
      '989121234567',
      '9121234567',
      '00989121234567',
    ]) {
      expect(normalizePhoneToE164(accepted)).toBe('+989121234567');
      expect(isValidIranianMobile(accepted)).toBe(true);
    }

    // Rejected: empty, too short/long, wrong prefix, foreign formats.
    for (const rejected of [
      '',
      '   ',
      '0912123456',
      '091212345678',
      '08121234567',
      '+98912123456',
      '+9891212345678',
      '+15551234001',
      '912123456',
      'abc',
    ]) {
      expect(isValidIranianMobile(rejected)).toBe(false);
    }

    // The canonical form the API receives is always `+989xxxxxxxxx` — never the raw input.
    expect(normalizePhoneToE164('۰۹۱۲ ۱۲۳ ۴۵۶۷')).toBe('+989121234567');
  });

  it('persists cart in sessionStorage only (never localStorage) and rotates Idempotency-Key on mutation', async () => {
    const user = userEvent.setup();
    render(
      <StorefrontCartProvider shopSlug="noor-gallery">
        <CartHarness />
      </StorefrontCartProvider>,
    );

    const initialKey = screen.getByTestId('idem').textContent;
    expect(initialKey).toMatch(/^ord-/);
    expect(window.localStorage.length).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByTestId('count')).toHaveTextContent('1');
    expect(screen.getByTestId('subtotal')).toHaveTextContent('120');

    const keyAfterAdd = screen.getByTestId('idem').textContent;
    expect(keyAfterAdd).not.toBe(initialKey);
    expect(window.sessionStorage.getItem('telegram-crm:cart:noor-gallery')).toContain(
      sampleProduct.productId,
    );
    expect(window.localStorage.length).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByTestId('count')).toHaveTextContent('0');
    expect(window.sessionStorage.getItem('telegram-crm:cart:noor-gallery')).toBeNull();
  });
});

/* ------------------------------------------------------------------------- *
 * Staged checkout page (Wave 2B)
 * ------------------------------------------------------------------------- */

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

const sharedPhone = '+15550000001';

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

const addresses = [
  {
    id: 'addr-1',
    title: 'خانه',
    recipientName: 'سارا محمدی',
    phone: sharedPhone,
    province: 'تهران',
    city: 'تهران',
    addressLine: 'خیابان ولیعصر، پلاک ۱۲',
    plaque: '12',
    unit: null,
    postalCode: '1234567890',
    isDefault: true,
  },
];

const cartLine = {
  productId: '00000000-0000-0000-0000-000000000101',
  name: 'قهوه اسپرسو',
  nameEn: null,
  unitPrice: 120000,
  stock: 10,
  imageUrl: null,
  quantity: 1,
};

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const requestContactMock = vi.mocked(requestContact);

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
    JSON.stringify({ items, idempotencyKey: 'ord-test-key' }),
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

describe('StorefrontCartPage staged checkout (v0.2.5 Wave 2B)', () => {
  beforeEach(() => {
    setAppLanguage('fa', { explicit: false });
    clearSession();
    getMock.mockReset();
    postMock.mockReset();
    requestContactMock.mockClear();

    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/storefront/{shopSlug}/shipping-methods') {
        return { data: shippingMethods, response: new Response() } as never;
      }
      if (path === '/api/v1/storefront/{shopSlug}/addresses') {
        return { data: addresses, response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    postMock.mockImplementation(async (path, init) => {
      if (path === '/api/v1/storefront/{shopSlug}/cart/validate') {
        const body = (
          init as {
            body: { items: { productId: string; quantity: number }[]; shippingMethodId: string };
          }
        ).body;
        const subtotalAmount = body.items.reduce((sum, item) => sum + 120000 * item.quantity, 0);
        const shippingAmount = subtotalAmount >= 200000 ? 0 : 50000;
        return {
          data: {
            isValid: true,
            items: body.items.map((item) => ({
              productId: item.productId,
              unitPrice: 120000,
              availableStock: 10,
              isAvailable: true,
              issue: null,
            })),
            subtotalAmount,
            shippingAmount,
            totalAmount: subtotalAmount + shippingAmount,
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

  it('renders the four checkout steps in order, starting with the delivery address', async () => {
    signIn();
    seedCart();
    renderCart();

    const steps = await screen.findByRole('list', { name: 'مراحل تکمیل سفارش' });
    const headings = within(steps)
      .getAllByRole('heading', { level: 2 })
      .map((heading) => heading.textContent);

    expect(headings).toEqual(['آدرس تحویل', 'شماره تماس', 'روش ارسال', 'روش پرداخت']);

    const items = within(steps).getAllByRole('listitem');
    expect(items[0]).toHaveAttribute('data-step', '1');

    // The saved default address is auto-selected, so step 1 completes and step 2 is next.
    await waitFor(() => {
      expect(items[0]).toHaveAttribute('data-step-state', 'done');
    });
    expect(items[1]).toHaveAttribute('data-step-state', 'current');
  });

  // W5-2 — `CustomerAddressDto.phone` is nullable: a saved address without a phone must
  // not leave an empty phone run (or a dangling " · " separator) in its checkout card.
  it('omits the address card phone line when the saved address has no phone (W5-2)', async () => {
    signIn();
    seedCart();
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/storefront/{shopSlug}/shipping-methods') {
        return { data: shippingMethods, response: new Response() } as never;
      }
      if (path === '/api/v1/storefront/{shopSlug}/addresses') {
        return { data: [{ ...addresses[0], phone: null }], response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });

    renderCart();

    const steps = await screen.findByRole('list', { name: 'مراحل تکمیل سفارش' });
    const addressStep = within(steps).getAllByRole('listitem')[0] as HTMLElement;

    expect(await within(addressStep).findByText('خانه')).toBeInTheDocument();
    expect(within(addressStep).queryByText(sharedPhone)).toBeNull();
    // The recipient line is the name alone — no trailing separator for a missing phone.
    expect(addressStep.textContent).toContain('سارا محمدی');
    expect(addressStep.textContent).not.toContain(' · ');
  });

  it('renders the address card phone line when the saved address has a phone (W5-2)', async () => {
    signIn();
    seedCart();
    renderCart();

    const steps = await screen.findByRole('list', { name: 'مراحل تکمیل سفارش' });
    const addressStep = within(steps).getAllByRole('listitem')[0] as HTMLElement;

    expect(await within(addressStep).findByText('خانه')).toBeInTheDocument();
    expect(within(addressStep).getByText(sharedPhone)).toBeInTheDocument();
  });

  it('keeps requestContact as the bold primary action of the contact step', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    const steps = await screen.findByRole('list', { name: 'مراحل تکمیل سفارش' });
    const contactStep = within(steps)
      .getAllByRole('listitem')
      .find((item) => item.getAttribute('data-step') === '2') as HTMLElement;
    expect(contactStep).toBeDefined();

    const shareButton = within(contactStep).getByRole('button', { name: 'شماره من' });
    expect(shareButton.className).toContain('bg-primary');

    await user.click(shareButton);

    expect(requestContactMock).toHaveBeenCalledTimes(1);
    expect(within(contactStep).getByLabelText('شماره موبایل')).toHaveValue('+989121234567');
    await waitFor(() => {
      expect(contactStep).toHaveAttribute('data-step-state', 'done');
    });
  });

  it('keeps submit disabled when the shared contact is not an Iranian mobile (v0.5.0)', async () => {
    const user = userEvent.setup();
    requestContactMock.mockResolvedValueOnce('+15551234001');
    signIn();
    seedCart();
    renderCart();

    const steps = await screen.findByRole('list', { name: 'مراحل تکمیل سفارش' });
    const contactStep = within(steps)
      .getAllByRole('listitem')
      .find((item) => item.getAttribute('data-step') === '2') as HTMLElement;

    await user.click(within(contactStep).getByRole('button', { name: 'شماره من' }));

    // The number is normalised into the field but the gate refuses it: the step stays
    // open, the inline sentence is wired through aria-describedby, and the order CTA
    // never enables.
    await waitFor(() => {
      expect(within(contactStep).getByLabelText('شماره موبایل')).toHaveValue('+15551234001');
    });
    expect(contactStep).toHaveAttribute('data-step-state', 'current');
    expect(within(contactStep).getByLabelText('شماره موبایل')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(screen.getByRole('button', { name: 'ثبت نهایی سفارش' })).toBeDisabled();
  });

  it('shows the free-shipping threshold hint only while the subtotal is below it', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    expect(await screen.findByText(/ارسال رایگان برای خرید بالای/)).toBeInTheDocument();
    expect(screen.queryByText('شامل ارسال رایگان شد!')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'افزایش تعداد' }));

    await waitFor(() => {
      expect(screen.getByText('شامل ارسال رایگان شد!')).toBeInTheDocument();
    });
    expect(screen.queryByText(/ارسال رایگان برای خرید بالای/)).toBeNull();
    // 2 × 120 000 = 240 000 ⇒ free shipping ⇒ the total equals the subtotal.
    expect(
      screen.getAllByText(formatMoney(240000, shop.currency, 'fa')).length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('formats every total with formatMoney and never a raw number', async () => {
    signIn();
    seedCart();
    renderCart();

    await screen.findByRole('heading', { name: 'خلاصه پرداخت' });
    // The shipping method must be resolved, otherwise the fee preview is 0.
    await screen.findByText('پست پیشتاز');

    // 1 × 120 000 + 50 000 shipping = 170 000, rendered by the formatter only.
    expect(
      screen.getAllByText(formatMoney(170000, shop.currency, 'fa')).length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('170000')).toBeNull();
    expect(screen.queryByText('120000')).toBeNull();
  });

  it('hides the sticky action bar while a sheet is open (O-9)', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    const steps = await screen.findByRole('list', { name: 'مراحل تکمیل سفارش' });
    expect(screen.getByRole('button', { name: 'ثبت نهایی سفارش' })).toBeInTheDocument();

    const addressStep = within(steps)
      .getAllByRole('listitem')
      .find((item) => item.getAttribute('data-step') === '1') as HTMLElement;
    await user.click(within(addressStep).getByRole('button', { name: 'افزودن آدرس جدید' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'ثبت نهایی سفارش' })).toBeNull();

    const closeButtons = screen.getAllByRole('button', { name: 'بستن' });
    await user.click(closeButtons[0] as HTMLElement);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'ثبت نهایی سفارش' })).toBeInTheDocument();
    });
  });

  it('lifts the sticky bar above the tab bar without double-counting the safe area (D6)', async () => {
    signIn();
    seedCart();
    renderCart();

    await screen.findByRole('list', { name: 'مراحل تکمیل سفارش' });
    const bar = Array.from(document.querySelectorAll<HTMLElement>('div')).find((el) =>
      el.className.includes?.('bottom-[calc(3.5rem+var(--app-safe-bottom))]'),
    );
    expect(bar).toBeDefined();

    const classes = (bar as HTMLElement).className.split(/\s+/);
    // The bar's bottom edge sits exactly on the tab-bar top: nav height +
    // the kit safe area. The kit's own `pb-[max(0.5rem,var(--app-safe-bottom))]`
    // would add the safe area a second time, so an unprefixed `pb-2` overrides it.
    expect(classes).toContain('bottom-[calc(3.5rem+var(--app-safe-bottom))]');
    expect(classes.filter((c) => c.startsWith('pb-') && !c.includes(':'))).toEqual(['pb-2']);
    expect(classes).not.toContain('pb-[max(0.5rem,var(--app-safe-bottom))]');
    // Without a tab bar (lg), the kit default stays untouched.
    expect(classes).toContain('lg:bottom-0');
    expect(classes).toContain('lg:pb-[max(0.5rem,var(--app-safe-bottom))]');
  });

  it('places the order with the unchanged payload, the Idempotency-Key header and no localStorage', async () => {
    const user = userEvent.setup();
    signIn();
    seedCart();
    renderCart();

    const steps = await screen.findByRole('list', { name: 'مراحل تکمیل سفارش' });
    const contactStep = within(steps)
      .getAllByRole('listitem')
      .find((item) => item.getAttribute('data-step') === '2') as HTMLElement;

    await user.click(within(contactStep).getByRole('button', { name: 'شماره من' }));

    // The card-to-card receipt is mandatory and lives in the payment step (W4-2).
    await user.upload(
      await screen.findByLabelText('ارسال تصویر فیش واریزی'),
      new File([new Uint8Array([137, 80, 78, 71])], 'receipt.png', { type: 'image/png' }),
    );

    await user.click(screen.getByRole('button', { name: 'ثبت نهایی سفارش' }));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith(
        '/api/v1/storefront/{shopSlug}/orders',
        expect.objectContaining({
          params: {
            path: { shopSlug: 'demo-shop' },
            header: { 'Idempotency-Key': 'ord-test-key' },
          },
          body: {
            items: [{ productId: cartLine.productId, quantity: 1 }],
            note: null,
            // v0.5.0 — the shared Persian-digit number travels as canonical `+989…`.
            phone: '+989121234567',
            addressId: 'addr-1',
            shippingMethodId: 'ship-1',
            paymentMethod: 'CardToCard',
            // v0.3.0-b4 W3 — the coupon carrier travels on every placement.
            couponCode: null,
          },
        }),
      );
    });

    expect(await screen.findByText('order-detail-stub')).toBeInTheDocument();
    // L-4 grants exactly one localStorage exception: the theme pair written by `ThemeProvider`
    // (`telegram-crm:theme`, `telegram-crm:theme-manual`). The invariant this test protects is
    // "the checkout flow persists nothing itself" — so every OTHER key is still a failure, and
    // the cart key must not appear in either storage.
    const persistedKeys = Array.from({ length: window.localStorage.length }, (_, index) =>
      window.localStorage.key(index) ?? '',
    );
    const unexpectedKeys = persistedKeys.filter(
      (key) => key !== 'telegram-crm:theme' && key !== 'telegram-crm:theme-manual',
    );
    expect(unexpectedKeys).toEqual([]);
    expect(window.localStorage.getItem('telegram-crm:cart:demo-shop')).toBeNull();
    expect(window.sessionStorage.getItem('telegram-crm:cart:demo-shop')).toBeNull();
  });
});

/**
 * Wave 10 B-2 (Stitch screen 2) — the card-to-card panel.
 *
 * The destination card, the payable-amount row, the warm deadline line and the
 * dashed receipt dropzone are new *surfaces*: every one of them is wired to the
 * same handlers the plain block used (`copyCardNumber` strips non-digits, the
 * dropzone feeds the same validated input), so the flow keeps its request shape
 * and its gates.
 */
describe('StorefrontCartPage card-to-card panel (Wave 10 B-2)', () => {
  /** user-event installs its own clipboard stub in `setup()`, so spy after it. */
  function spyClipboard() {
    return vi.spyOn(navigator.clipboard, 'writeText');
  }

  async function openPanel() {
    signIn();
    seedCart();
    renderCart();
    await screen.findByText('بانک ملی');
  }

  it('renders the destination as a primary card with the number in 4×4 LTR groups', async () => {
    await openPanel();

    const number = screen.getByText('6037-9911-2233-4455');
    // The number is LTR-isolated and tabular; the card surface is the primary fill
    // the theme engine keeps at AA against its own foreground.
    expect(number).toHaveAttribute('dir', 'ltr');
    expect(number).toHaveClass('tabular-nums');
    const card = number.parentElement as HTMLElement;
    expect(card).toHaveClass('bg-primary');
    expect(card).toHaveClass('text-primary-foreground');
    expect(card).toHaveClass('rounded-card');

    expect(screen.getByText('سارا محمدی')).toBeInTheDocument();
    expect(screen.getByText('شماره کارت')).toBeInTheDocument();
  });

  it('copies the digits only through the in-card control', async () => {
    const user = userEvent.setup();
    const clipboard = spyClipboard();
    await openPanel();

    await user.click(screen.getByRole('button', { name: 'کپی شماره کارت' }));

    await waitFor(() => expect(clipboard).toHaveBeenCalledWith('6037991122334455'));
    expect(await screen.findByRole('button', { name: 'کپی شد' })).toBeInTheDocument();
  });

  it('shows the payable amount and copies it as digits', async () => {
    const user = userEvent.setup();
    const clipboard = spyClipboard();
    await openPanel();

    expect(screen.getByText('مبلغ قابل واریز')).toBeInTheDocument();
    // 1 × 120 000 + 50 000 shipping = the verified total, formatted by formatMoney.
    const formatted = formatMoney(170000, shop.currency, 'fa');
    await waitFor(() => expect(screen.getAllByText(formatted).length).toBeGreaterThanOrEqual(1));
    const amount = screen.getAllByText(formatted)[0] as HTMLElement;
    expect(amount.tagName).toBe('BDI');
    expect(amount).toHaveClass('tabular-nums');

    await user.click(screen.getByRole('button', { name: 'کپی مبلغ' }));

    await waitFor(() => expect(clipboard).toHaveBeenCalledWith('170000'));
    expect(await screen.findByText('مبلغ کپی شد')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'مبلغ کپی شد' })).toBeInTheDocument();
  });

  it('no longer states a payment deadline anywhere in the card-to-card panel', async () => {
    await openPanel();

    // v0.5.0 — the receipt is mandatory before the order is placed, so the «۶۰ دقیقه» banner was
    // removed together with the merchant setting that produced it. The number must not come back
    // through a stale copy key either.
    expect(screen.queryByText('مهلت پرداخت')).not.toBeInTheDocument();
    expect(screen.queryByText(/دقیقه پس از ثبت سفارش/)).not.toBeInTheDocument();
  });

  it('offers a dashed dropzone that feeds the same validated receipt input', async () => {
    const user = userEvent.setup();
    await openPanel();

    expect(screen.getByText('تصویر رسید واریز')).toBeInTheDocument();
    expect(screen.getByText('برای انتخاب یا تعویض تصویر، همین‌جا بزنید')).toBeInTheDocument();

    const input = screen.getByLabelText('ارسال تصویر فیش واریزی');
    expect(input).toHaveClass('sr-only');
    // The dashed surface is the input's own label.
    expect(input.closest('label')).not.toBeNull();

    await user.upload(
      input,
      new File([new Uint8Array([137, 80, 78, 71])], 'receipt.png', { type: 'image/png' }),
    );

    // A chosen file swaps the title and shows its name; the picker stays the same input.
    expect(await screen.findByText('تعویض رسید')).toBeInTheDocument();
    expect(screen.getByText('receipt.png')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ثبت نهایی سفارش' })).toBeInTheDocument();
  });

  it('keeps the type gate: a non-image never becomes the receipt', async () => {
    await openPanel();

    const input = screen.getByLabelText('ارسال تصویر فیش واریزی') as HTMLInputElement;
    expect(input).toHaveAttribute('accept', 'image/jpeg,image/png,image/webp,image/gif');
    // The native picker filters by `accept`; a hostile/renamed file still reaches
    // the change handler (drop, paste, a client that ignores accept), so the local
    // gate is exercised directly — it must reject and keep the dropzone empty.
    fireEvent.change(input, {
      target: {
        files: [new File([new Uint8Array([1, 2, 3])], 'receipt.pdf', { type: 'application/pdf' })],
      },
    });

    expect(
      await screen.findByText('این فرمت مجاز نیست. فقط JPEG، PNG، WebP یا GIF انتخاب کنید.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('receipt.pdf')).toBeNull();
    expect(screen.getByText('تصویر رسید واریز')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
  });
});
