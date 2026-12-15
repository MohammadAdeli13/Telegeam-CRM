import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import {
  couponEndOfDay,
  couponFormError,
  couponStartOfDay,
  couponToForm,
  emptyCouponForm,
  isoInstantToLocalDay,
  type CouponDto,
} from '@/features/merchant/coupons-api';
import { MerchantDiscountsPage } from '@/features/merchant/MerchantDiscountsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatDate } from '@/shared/lib/format';
import { jalaliToIsoDate, parseJalaliDateInput } from '@/shared/lib/jalali';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard } from '@/shared/lib/telegram';

/**
 * v0.3.0-b4 W3 — the «کدهای تخفیف» tab of the discounts page (request §5.4/§5.6).
 *
 * The tests pin the exact create/edit wire payloads (percent integer, optional
 * fields omitted when empty, date boundaries start-of-day / end-of-day), the
 * optimistic toggle, the confirmed delete that never touches order history,
 * one-tap copy with «Copied» feedback, the client validation copy, and the
 * problem-code → `t('errors.…')` mapping with the raw detail kept out of text.
 *
 * v0.3.0-b5 §2.1 adds: verbatim (case-sensitive) codes with the whitespace
 * guard, native-currency labels, the sheet description copy, the date
 * affordance + hint, and the explicit limit/used ordering of the usage counter.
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
    copyTextToClipboard: vi.fn(async () => true),
  };
});

const COUPON_ID = '88888888-8888-4888-8888-888888888801';

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'Noor Gallery',
  role: 'MerchantOwner',
  defaultLanguage: 'en',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: null,
};

const session = {
  accessToken: 'header.payload.signature-for-tests',
  expiresAt: '2099-01-01T00:00:00Z',
  user: {
    id: '00000000-0000-0000-0000-000000000001',
    telegramUserId: 1001,
    username: 'noor',
    firstName: 'Noor',
    lastName: null,
    languageCode: 'en',
  },
  tenants: [activeTenant],
  activeTenant,
} as unknown as StoredSession;

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const coupon = {
  id: COUPON_ID,
  code: 'NOWRUZ25',
  type: 'percent',
  value: 25,
  minOrderAmount: 500_000,
  maxDiscountAmount: 200_000,
  usageLimit: 50,
  usedCount: 3,
  startsAt: null,
  expiresAt: '2027-03-20T20:59:59.999Z',
  isActive: true,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
};

const categories: unknown[] = [];

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const patchMock = vi.mocked(apiClient.PATCH);
const deleteMock = vi.mocked(apiClient.DELETE);
const copyMock = vi.mocked(copyTextToClipboard);

function mockApi(coupons: unknown[] = [coupon]) {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/categories') {
      return {
        data: { items: categories, total: categories.length, page: 1, pageSize: 100 },
        response: new Response(),
      } as never;
    }
    if (path === '/api/v1/merchant/coupons') {
      return {
        data: { items: coupons, total: coupons.length, page: 1, pageSize: 20 },
        response: new Response(),
      } as never;
    }
    return { data: null, response: new Response() } as never;
  });
}

function renderPage() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/discounts']}>
        <MerchantDiscountsPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

async function openCouponsTab(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('tab', { name: 'Coupon codes' }));
  await screen.findByTestId('coupon-list');
}

async function openCreateSheet(user: ReturnType<typeof userEvent.setup>) {
  renderPage();
  await openCouponsTab(user);
  await user.click(screen.getByTestId('coupon-create'));
  const dialog = await screen.findByRole('dialog', { name: 'New coupon code' });
  return dialog;
}

function firstBody(mock: { mock: { calls: unknown[][] } }): Record<string, unknown> {
  const call = mock.mock.calls[0];
  const init = call?.[1] as { body?: Record<string, unknown> } | undefined;
  return init?.body ?? {};
}

beforeEach(() => {
  clearSession();
  setSession(session);
  setAppLanguage('en', { explicit: false });
  getMock.mockReset();
  postMock.mockReset();
  patchMock.mockReset();
  deleteMock.mockReset();
  copyMock.mockClear();
  copyMock.mockImplementation(async () => true);
  mockApi();
  postMock.mockResolvedValue({ data: coupon, response: new Response() } as never);
  patchMock.mockResolvedValue({ data: coupon, response: new Response() } as never);
  deleteMock.mockResolvedValue({ data: undefined, response: new Response() } as never);
});

describe('coupon form helpers', () => {
  it('mirrors the server validators (ADR-0011) in one pure helper', () => {
    const base = { ...emptyCouponForm(), code: 'NOWRUZ', value: '10' };
    expect(couponFormError(base)).toBeNull();
    expect(couponFormError({ ...base, code: ' ' })).toBe(
      'merchant.coupons.validation.codeRequired',
    );
    expect(couponFormError({ ...base, code: 'x'.repeat(33) })).toBe(
      'merchant.coupons.validation.codeLength',
    );
    expect(couponFormError({ ...base, value: '' })).toBe(
      'merchant.coupons.validation.valueRequired',
    );
    // Percent must be a whole 1–100 number, Persian digits included.
    expect(couponFormError({ ...base, value: '0' })).toBe(
      'merchant.coupons.validation.percentRange',
    );
    expect(couponFormError({ ...base, value: '101' })).toBe(
      'merchant.coupons.validation.percentRange',
    );
    expect(couponFormError({ ...base, value: '۲۵' })).toBeNull();
    expect(couponFormError({ ...base, value: '12.5' })).toBe(
      'merchant.coupons.validation.percentRange',
    );
    // Fixed amounts must be positive.
    expect(couponFormError({ ...base, type: 'fixed', value: '۰' })).toBe(
      'merchant.coupons.validation.fixedPositive',
    );
    expect(couponFormError({ ...base, type: 'fixed', value: '۵۰۰۰۰' })).toBeNull();
    // Optional money fields stay optional but must be valid when present.
    expect(couponFormError({ ...base, minOrderAmount: '-1' })).toBe(
      'merchant.coupons.validation.minOrderInvalid',
    );
    expect(couponFormError({ ...base, maxDiscountAmount: '0' })).toBe(
      'merchant.coupons.validation.maxDiscountInvalid',
    );
    // Usage limit is an optional 1–1,000,000 integer.
    expect(couponFormError({ ...base, usageLimit: '0' })).toBe(
      'merchant.coupons.validation.usageLimitInvalid',
    );
    expect(couponFormError({ ...base, usageLimit: '۲۰' })).toBeNull();
    // The window comparison is lexicographic over yyyy-mm-dd.
    expect(
      couponFormError({ ...base, startsAt: '2027-03-20', expiresAt: '2027-03-20' }),
    ).toBe('merchant.coupons.validation.windowInvalid');
    expect(
      couponFormError({ ...base, startsAt: '2027-03-20', expiresAt: '2027-03-21' }),
    ).toBeNull();
  });

  it('bounds a date at the day edges: start-of-day and end-of-day', () => {
    expect(couponStartOfDay('2027-03-20')).toBe(
      new Date('2027-03-20T00:00:00').toISOString(),
    );
    expect(couponEndOfDay('2027-03-20')).toBe(
      new Date('2027-03-20T23:59:59.999').toISOString(),
    );
    expect(couponStartOfDay('')).toBeUndefined();
    expect(couponEndOfDay('')).toBeUndefined();
  });
});

describe('MerchantCouponsTab (v0.3.0-b4 W3)', () => {
  it('renders the list row: isolated code, summary, usage, badge and expiry', async () => {
    const user = userEvent.setup();
    renderPage();

    await openCouponsTab(user);

    const row = screen.getByTestId('coupon-list');
    expect(row).toHaveTextContent('NOWRUZ25');
    expect(screen.getByText('25%')).toBeInTheDocument();
    // §2.1 — run order is locale-dependent inside one LTR isolate: en reads USED / LIMIT
    // ('3 / 50' = "3 of 50 used"); fa paints limit-first so an RTL reader reads «۳ از ۵۰».
    expect(screen.getByTestId(`coupon-usage-${COUPON_ID}`)).toHaveTextContent('3 / 50');
    expect(screen.getByTestId(`coupon-usage-${COUPON_ID}`).querySelectorAll('bdi')[0]).toHaveTextContent('3');
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(
      screen.getByText(`Expires: ${formatDate(coupon.expiresAt as string, 'en')}`),
    ).toBeInTheDocument();
    // The code never flips with the page direction: it is an LTR-isolated <bdi>.
    expect(screen.getByText('NOWRUZ25').closest('bdi')).toHaveAttribute('dir', 'ltr');
  });

  it('creates a coupon with the exact wire payload', async () => {
    const user = userEvent.setup();
    renderPage();

    await openCouponsTab(user);
    await user.click(screen.getByTestId('coupon-create'));
    await user.type(await screen.findByTestId('coupon-code-input'), 'nowruz1404');
    await user.type(screen.getByTestId('coupon-value-input'), '25');
    await user.type(screen.getByTestId('coupon-min-order-input'), '500000');
    await user.type(screen.getByTestId('coupon-usage-limit-input'), '50');
    await user.click(screen.getByTestId('coupon-save'));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    expect(postMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/coupons');
    // Optional fields the merchant left empty are absent; the code travels
    // VERBATIM (§2.1 — no trim, no case folding). v0.3.0-c §2.5: «All customers»
    // omits `applicableTagId` and the discounted-products switch defaults to ON,
    // sent explicitly so the server never has to guess.
    expect(firstBody(postMock)).toEqual({
      code: 'nowruz1404',
      type: 'percent',
      value: 25,
      minOrderAmount: 500_000,
      usageLimit: 50,
      isActive: true,
      applicableTagId: undefined,
      allowOnDiscountedProducts: true,
    });
  });

  it('edits a coupon: prefills the row and sends the changed PATCH payload', async () => {
    const user = userEvent.setup();
    renderPage();

    await openCouponsTab(user);
    await user.click(screen.getByRole('button', { name: 'Edit code NOWRUZ25' }));
    const codeInput = await screen.findByTestId('coupon-code-input');
    expect(codeInput).toHaveValue('NOWRUZ25');

    await user.clear(screen.getByTestId('coupon-value-input'));
    await user.type(screen.getByTestId('coupon-value-input'), '40');
    await user.click(screen.getByTestId('coupon-save'));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(patchMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/coupons/{id}');
    const init = patchMock.mock.calls[0]?.[1] as unknown as {
      params: { path: { id: string } };
      body: Record<string, unknown>;
    };
    expect(init.params.path.id).toBe(COUPON_ID);
    // Unchanged fields travel unchanged; cleared optional fields are omitted (the
    // contract leaves null fields untouched) and the date bounds round-trip.
    // An untagged coupon sends no tag (null/absent = unchanged, C-10) and states
    // the discounted-products switch explicitly.
    expect(init.body).toEqual({
      code: 'NOWRUZ25',
      type: 'percent',
      value: 40,
      minOrderAmount: 500_000,
      maxDiscountAmount: 200_000,
      usageLimit: 50,
      expiresAt: couponEndOfDay('2027-03-20'),
      isActive: true,
      applicableTagId: undefined,
      allowOnDiscountedProducts: true,
    });
  });

  it('toggles a coupon with an optimistic flip and an isActive-only PATCH', async () => {
    // The server really applies the change, so the refetch behind the optimistic
    // flip reads the deactivated coupon instead of reverting it.
    patchMock.mockImplementation(async () => {
      mockApi([{ ...coupon, isActive: false }]);
      return { data: { ...coupon, isActive: false }, response: new Response() } as never;
    });
    const user = userEvent.setup();
    renderPage();

    await openCouponsTab(user);
    await user.click(screen.getByRole('switch', { name: 'Toggle code NOWRUZ25' }));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    expect(patchMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/coupons/{id}');
    expect(firstBody(patchMock)).toEqual({ isActive: false });
    // The row re-renders as inactive before the refetch lands.
    expect(await screen.findByText('Inactive')).toBeInTheDocument();
  });

  it('deletes a coupon only after the confirmation dialog', async () => {
    const user = userEvent.setup();
    renderPage();

    await openCouponsTab(user);
    await user.click(screen.getByTestId(`coupon-delete-NOWRUZ25`));

    const dialog = await screen.findByRole('dialog', { name: 'Delete coupon code' });
    expect(dialog).toHaveTextContent('Delete code "NOWRUZ25"? Past orders stay unchanged.');
    expect(deleteMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledTimes(1));
    expect(deleteMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/coupons/{id}');
    const init = deleteMock.mock.calls[0]?.[1] as unknown as {
      params: { path: { id: string } };
    };
    expect(init.params.path.id).toBe(COUPON_ID);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('copies the code through the shared helper with «Copied» feedback', async () => {
    const user = userEvent.setup();
    renderPage();

    await openCouponsTab(user);
    await user.click(screen.getByTestId('coupon-copy-NOWRUZ25'));

    await waitFor(() => expect(copyMock).toHaveBeenCalledWith('NOWRUZ25'));
    expect(await screen.findByRole('status')).toHaveTextContent('Copied');
  });

  it('blocks an out-of-range percent inline and sends nothing', async () => {
    const user = userEvent.setup();
    renderPage();

    await openCouponsTab(user);
    await user.click(screen.getByTestId('coupon-create'));
    await user.type(await screen.findByTestId('coupon-code-input'), 'BIG150');
    await user.type(screen.getByTestId('coupon-value-input'), '150');
    await user.click(screen.getByTestId('coupon-save'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The percent must be a whole number between 1 and 100.',
    );
    expect(postMock).not.toHaveBeenCalled();
  });

  it('maps a server problem code to localized copy and keeps raw detail out of text', async () => {
    patchMock.mockResolvedValue({
      error: { code: 'coupon_code_taken', detail: 'Coupon code already exists.' },
      response: new Response(),
    } as never);

    const user = userEvent.setup();
    renderPage();

    await openCouponsTab(user);
    await user.click(screen.getByRole('switch', { name: 'Toggle code NOWRUZ25' }));

    const alert = await screen.findByTestId('coupon-action-error');
    expect(alert).toHaveTextContent('This discount code is already in use.');
    expect(alert).toHaveAttribute('data-error-detail', 'Coupon code already exists.');
  });

  it('renders the empty and error states from the shared state-views', async () => {
    const user = userEvent.setup();
    mockApi([]);
    renderPage();

    // An empty list renders the state view instead of the list container.
    await user.click(screen.getByRole('tab', { name: 'Coupon codes' }));
    expect(await screen.findByText('No coupon codes yet.')).toBeInTheDocument();
    // The header action and the empty-state action share the label.
    expect(
      screen.getAllByRole('button', { name: 'New coupon code' }).length,
    ).toBeGreaterThanOrEqual(1);
  });

  it('renders the error state with a retry when the list request fails', async () => {
    const user = userEvent.setup();
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/coupons') {
        throw new Error('boom');
      }
      if (path === '/api/v1/merchant/categories') {
        return { data: { items: [], total: 0, page: 1, pageSize: 100 }, response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();

    await user.click(screen.getByRole('tab', { name: 'Coupon codes' }));
    // React Query retries once with its default ~1 s backoff, so the error state lands just
    // after Testing Library's 1 s default; wait past the retry instead of racing it.
    expect(
      await screen.findByRole('button', { name: 'Try again' }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('keeps the products-discount surface intact across tab switches', async () => {
    const user = userEvent.setup();
    renderPage();

    expect(await screen.findByRole('radiogroup', { name: 'Discount target' })).toBeInTheDocument();
    await openCouponsTab(user);
    await user.click(screen.getByRole('tab', { name: 'Product discounts' }));
    // forceMount keeps the products surface (and its in-progress state) alive.
    expect(screen.getByRole('radiogroup', { name: 'Discount target' })).toBeInTheDocument();
  });

  it('hides the force-mounted products panel while the coupon tab is active', async () => {
    const user = userEvent.setup();
    renderPage();

    const target = await screen.findByRole('radiogroup', { name: 'Discount target' });
    const panel = target.closest('[role="tabpanel"]');
    expect(panel).not.toBeNull();
    expect(panel).toHaveAttribute('data-state', 'active');

    await openCouponsTab(user);
    // forceMount alone would leave the old panel rendered and visible under the coupon list;
    // the panel must carry an explicit `data-[state=inactive]:hidden` rule instead.
    expect(panel).toHaveAttribute('data-state', 'inactive');
    expect(panel?.className).toContain('data-[state=inactive]:hidden');
  });
});

describe('Coupon code field — §2.1 case sensitivity and whitespace guard', () => {
  it('keeps the code field verbatim: no auto-capitals, no spellcheck, LTR text', async () => {
    const user = userEvent.setup();
    await openCreateSheet(user);

    const codeInput = screen.getByTestId('coupon-code-input');
    expect(codeInput).toHaveAttribute('dir', 'ltr');
    expect(codeInput).toHaveAttribute('autocapitalize', 'none');
    expect(codeInput).toHaveAttribute('autocorrect', 'off');
    expect(codeInput).toHaveAttribute('spellcheck', 'false');
    // 6.4a — direction and alignment are separate: the field stays LTR so the Latin code is
    // literal, while `text-end` keeps the hint and the value on the RTL form's start edge.
    expect(codeInput.className).toContain('text-end');
    expect(codeInput.className).not.toContain('uppercase');
    expect(codeInput).toHaveValue('');
  });

  it('sends a mixed-case code verbatim on edit (no uppercase transform)', async () => {
    const user = userEvent.setup();
    renderPage();

    await openCouponsTab(user);
    await user.click(screen.getByRole('button', { name: 'Edit code NOWRUZ25' }));
    const codeInput = await screen.findByTestId('coupon-code-input');
    await user.clear(codeInput);
    await user.type(codeInput, 'save10');
    await user.click(screen.getByTestId('coupon-save'));

    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const init = patchMock.mock.calls[0]?.[1] as unknown as { body: { code: string } };
    expect(init.body.code).toBe('save10');
  });

  it('shows the whitespace error inline the moment it is typed and disables the submit', async () => {
    const user = userEvent.setup();
    await openCreateSheet(user);

    await user.type(screen.getByTestId('coupon-code-input'), 'SAVE 10');

    // Inline, immediately — before any submit attempt.
    expect(screen.getByTestId('coupon-code-whitespace')).toHaveTextContent(
      'A discount code cannot contain spaces.',
    );
    expect(screen.getByTestId('coupon-code-input')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByTestId('coupon-code-input')).toHaveAttribute(
      'aria-describedby',
      'coupon-code-whitespace-error',
    );
    expect(screen.getByTestId('coupon-save')).toBeDisabled();

    // And the server is never asked.
    await user.click(screen.getByTestId('coupon-save'));
    expect(postMock).not.toHaveBeenCalled();

    // Clearing the space re-enables the submit and drops the alert.
    const codeInput = screen.getByTestId('coupon-code-input');
    await user.clear(codeInput);
    await user.type(codeInput, 'SAVE10');
    expect(screen.queryByTestId('coupon-code-whitespace')).not.toBeInTheDocument();
    expect(screen.getByTestId('coupon-save')).toBeEnabled();
  });
});

describe('Coupon form sheet — §2.1 currency labels, description and date affordance', () => {
  it('labels every amount with the native currency name, never the wire code', async () => {
    const user = userEvent.setup();
    const dialog = await openCreateSheet(user);

    // Percent mode first: the optional cap label is a percent-only field.
    expect(within(dialog).getByText(/Discount cap \(Toman\)/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('radio', { name: 'Fixed amount' }));

    // IRT is pronounced «تومان» / "Toman" — the code itself never surfaces.
    expect(within(dialog).getByLabelText('Discount amount (Toman)')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Minimum order amount (Toman)')).toBeInTheDocument();
    expect(within(dialog).queryByText(/IRT/)).not.toBeInTheDocument();

    // Amount inputs match the percent/usage fields: LTR + start alignment.
    for (const testid of ['coupon-value-input', 'coupon-min-order-input']) {
      const input = within(dialog).getByTestId(testid);
      expect(input).toHaveAttribute('dir', 'ltr');
      expect(input.className).toContain('text-start');
    }
  });

  it('describes the sheet with the buyer/cart flow copy (§2.1)', async () => {
    const user = userEvent.setup();
    await openCreateSheet(user);

    expect(screen.getByRole('dialog', { name: 'New coupon code' })).toHaveAccessibleDescription(
      'The buyer enters this code in the cart and the discount is applied to the invoice automatically.',
    );
  });

  it('gives the date fields a calendar affordance and a shared hint (§2.1)', async () => {
    const user = userEvent.setup();
    await openCreateSheet(user);

    expect(screen.getByText('Pick the date from the calendar.')).toHaveAttribute(
      'id',
      'coupon-dates-hint',
    );
    for (const testid of ['coupon-starts-at-input', 'coupon-expires-at-input']) {
      const input = screen.getByTestId(testid);
      expect(input).toHaveAttribute('type', 'date');
      expect(input.className).toContain('tabular-nums');
      // The visual calendar affordance sits inside the field's wrapper.
      const wrapper = input.parentElement as HTMLElement;
      expect(wrapper.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }
  });
});

describe('Coupon form sheet — Persian Jalali date field (v0.5.0 item 7)', () => {
  async function openFaCreateSheet() {
    setAppLanguage('fa', { explicit: false });
    const user = userEvent.setup();
    renderPage();
    await user.click(screen.getByRole('tab', { name: 'کدهای تخفیف' }));
    await screen.findByTestId('coupon-list');
    await user.click(screen.getByTestId('coupon-create'));
    const dialog = await screen.findByRole('dialog', { name: 'کد تخفیف جدید' });
    return { user, dialog };
  }

  it('opens a Jalali month grid, writes YYYY/MM/DD into the field and clears it', async () => {
    const { user, dialog } = await openFaCreateSheet();

    const startsAt = within(dialog).getByTestId('coupon-starts-at-input') as HTMLInputElement;
    const trigger = document.getElementById('coupon-starts-at-calendar-trigger') as HTMLElement;
    expect(trigger).not.toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    // 6.1 — the icon and the padding sit on the same edge because the wrapper is `dir="ltr"`.
    expect(trigger.className).toContain('end-1');
    expect(startsAt.className).toMatch(/\bpe-\d+\b/);

    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const panel = document.getElementById(trigger.getAttribute('aria-controls') as string);
    expect(panel).not.toBeNull();
    const grid = within(panel as HTMLElement);
    // Persian weekday letters, Saturday-first, above a full month of days.
    expect(grid.getByText('ش')).toBeInTheDocument();
    expect(grid.getByText('ج')).toBeInTheDocument();
    expect(grid.getByRole('button', { name: /^۱ / })).toBeInTheDocument();
    expect(grid.getByTestId('jalali-calendar-title')).toHaveTextContent(/[۰-۹]{4}$/);

    await user.click(grid.getByRole('button', { name: /^۱ / }));
    expect(startsAt.value).toMatch(/^[۰-۹]{4}\/[۰-۹]{2}\/[۰-۹]{2}$/);
    // Picking a day closes the grid and hands focus back to the trigger.
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(trigger);

    await user.click(trigger);
    const reopened = document.getElementById(trigger.getAttribute('aria-controls') as string);
    await user.click(within(reopened as HTMLElement).getByRole('button', { name: 'پاک کردن تاریخ' }));
    expect(startsAt.value).toBe('');
  });

  it('replaces the native date inputs with Jalali fields that still POST an ISO day', async () => {
    const { user, dialog } = await openFaCreateSheet();

    const startsAt = within(dialog).getByTestId('coupon-starts-at-input');
    // A native `type=date` control is Gregorian, so the Persian sheet must not use one.
    expect(startsAt).not.toHaveAttribute('type', 'date');
    expect(startsAt).toHaveAttribute('inputmode', 'numeric');
    expect(startsAt.className).toContain('tabular-nums');
    expect(startsAt).toHaveAttribute('dir', 'ltr');
    // The calendar affordance and the shared hint survive the swap.
    expect((startsAt.parentElement as HTMLElement).querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(within(dialog).getByText(/تاریخ شمسی را از تقویم/)).toHaveAttribute(
      'id',
      'coupon-dates-hint',
    );

    // Persian digits for the start, ASCII for the expiry: both are accepted and
    // both convert, because the merchant's keyboard may be either.
    await user.type(startsAt, '۱۴۰۵/۰۹/۲۱');
    await user.type(within(dialog).getByTestId('coupon-expires-at-input'), '1406/01/10');
    await user.type(within(dialog).getByTestId('coupon-code-input'), 'NOWRUZ');
    await user.type(within(dialog).getByTestId('coupon-value-input'), '15');
    await user.click(within(dialog).getByTestId('coupon-save'));

    await waitFor(() => expect(postMock).toHaveBeenCalledTimes(1));
    const body = firstBody(postMock);
    // 1405/09/21 = 2026-12-12 and 1406/01/10 = 2027-03-30 (Gregorian, UTC calendar day).
    expect(body.startsAt).toBe(new Date('2026-12-12T00:00:00').toISOString());
    expect(body.expiresAt).toBe(new Date('2027-03-30T23:59:59.999').toISOString());
  });

  it('flags a Jalali date the calendar does not have and never sends it', async () => {
    const { user, dialog } = await openFaCreateSheet();

    // 1404 is not a leap year, so 12/30 does not exist — the field must say so
    // instead of silently rolling into 1405/01/01.
    const startsAt = within(dialog).getByTestId('coupon-starts-at-input');
    await user.type(startsAt, '1404/12/30');
    expect(startsAt).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByTestId('coupon-starts-at-input-error')).toHaveTextContent(
      'تاریخ شمسی نامعتبر است',
    );
    // The hint stays reachable for a screen reader even while the field is invalid.
    expect(startsAt.getAttribute('aria-describedby')).toContain('coupon-dates-hint');

    await user.type(within(dialog).getByTestId('coupon-code-input'), 'NOWRUZ');
    await user.type(within(dialog).getByTestId('coupon-value-input'), '15');
    // A typed-but-impossible date blocks the submit rather than being dropped from
    // the payload (the merchant would otherwise save a coupon with no start date).
    expect(within(dialog).getByTestId('coupon-save')).toBeDisabled();
    await user.click(within(dialog).getByTestId('coupon-save'));
    expect(postMock).not.toHaveBeenCalled();
  });

  it('separates the sheet title from the scroll area with a divider for this sheet only', async () => {
    const { dialog } = await openFaCreateSheet();
    const title = within(dialog).getByRole('heading', { name: 'کد تخفیف جدید' });
    // The divider sits on the header block that wraps the title and its description.
    expect(title.closest('[class~="border-b"]')).not.toBeNull();
  });
});

describe('Coupon usage counter — §2.1 explicit limit/used ordering', () => {
  it('keeps the limit visually LEFT of the used count in an RTL page (BiDi geometry)', async () => {
    setAppLanguage('fa', { explicit: false });
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('tab', { name: 'کدهای تخفیف' }));
    const usage = await screen.findByTestId(`coupon-usage-${COUPON_ID}`);

    // The isolate mechanism itself must be present: an LTR island on the RTL page.
    expect(usage).toHaveAttribute('dir', 'ltr');
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');

    const runs = usage.querySelectorAll('bdi');
    expect(runs).toHaveLength(2);
    const [limit, used] = runs;
    expect(limit).toHaveTextContent('۵۰');
    expect(used).toHaveTextContent('۳');
    expect(usage.textContent).not.toContain('۳ / ۵۰');

    // jsdom has no layout engine: a modelled `getBoundingClientRect` would only echo the
    // direction we just asserted, so it cannot catch a CSS/layout regression. The real
    // left/right relation is measured in Chromium by the full-stack E2E
    // (`v030b5` step E, fa and en), which reads both <bdi> boxes and asserts
    // limit.left < used.left in fa and used.left < limit.left in en. Here we pin the DOM
    // contract those measurements depend on.
    expect(usage.firstElementChild).toBe(limit);
    expect(usage.lastElementChild).toBe(used);
    expect(usage.className).toContain('[unicode-bidi:isolate]');
  });
});

/**
 * BE-3 follow-up (§1.5.2) — `couponToForm` sliced the UTC prefix of an instant that is the
 * merchant's LOCAL midnight, so in +03:30 the edit sheet reopened one day early
 * (۱۴۰۵/۰۹/۲۰) while the list, which formats in the runtime zone, showed ۱۴۰۵/۰۹/۲۱.
 *
 * The defect is invisible under `UTC` (the day never moves), so this block runs in Tehran
 * exactly as the shop does. Node applies a runtime `process.env.TZ` change to both `Date`
 * and `Intl`, and vitest's default `forks` pool gives each test file its own process, so the
 * zone is restored here instead of leaking into the rest of the suite.
 */
describe('Coupon dates — the local day, not the UTC prefix (BE-3 follow-up)', () => {
  const previousTz = process.env.TZ;
  /** ۱۴۰۵/۰۹/۲۱ 00:00 Tehran — what the API stores for the day the merchant picked. */
  const STARTS_AT_UTC = '2026-12-11T20:30:00Z';
  /** ۱۴۰۵/۰۹/۲۸ 23:59:59.999 Tehran — «expires that day», the instant the sheet sends. */
  const EXPIRES_AT_UTC = '2026-12-19T20:29:59.999Z';

  const localCoupon = { ...coupon, startsAt: STARTS_AT_UTC, expiresAt: EXPIRES_AT_UTC };

  beforeAll(() => {
    process.env.TZ = 'Asia/Tehran';
  });

  afterAll(() => {
    if (previousTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = previousTz;
    }
  });

  it('derives the merchant’s local day from the instant (unit)', () => {
    // The defect: `slice(0, 10)` on the UTC string returns '2026-12-11' → ۱۴۰۵/۰۹/۲۰.
    expect(isoInstantToLocalDay(STARTS_AT_UTC)).toBe('2026-12-12');
    expect(isoInstantToLocalDay(EXPIRES_AT_UTC)).toBe('2026-12-19');
    // The offset must not double-shift an instant that already sits inside the local day.
    expect(isoInstantToLocalDay('2026-12-12T00:00:00Z')).toBe('2026-12-12');
    // Junk never reaches a date field as 'NaN-NaN-NaN'.
    expect(isoInstantToLocalDay('not-a-date')).toBe('');

    const form = couponToForm(localCoupon as unknown as CouponDto);
    expect(form.startsAt).toBe('2026-12-12');
    expect(form.expiresAt).toBe('2026-12-19');
  });

  it('reopens the sheet on the day it was created with and round-trips the same instants', async () => {
    const user = userEvent.setup();
    setAppLanguage('fa', { explicit: false });
    mockApi([localCoupon]);
    renderPage();

    await user.click(screen.getByRole('tab', { name: 'کدهای تخفیف' }));
    const row = await screen.findByTestId('coupon-list');
    // The list formats the instant on the shop's clock → ۲۸ آذر ۱۴۰۵.
    const rowDay = formatDate(localCoupon.expiresAt, 'fa');
    expect(row).toHaveTextContent(rowDay);

    await user.click(screen.getByTestId('coupon-edit-NOWRUZ25'));
    const startsAt = (await screen.findByTestId('coupon-starts-at-input')) as HTMLInputElement;
    const expiresAt = screen.getByTestId('coupon-expires-at-input') as HTMLInputElement;

    // The sheet re-opens on the day the merchant originally entered (was ۱۴۰۵/۰۹/۲۰ / ۲۷).
    expect(startsAt.value).toBe('۱۴۰۵/۰۹/۲۱');
    expect(expiresAt.value).toBe('۱۴۰۵/۰۹/۲۸');

    // …and that is the very day the row shows: the field's Jalali day, taken back to
    // Gregorian and formatted locally, is the row's text — the two surfaces agree.
    const sheetJalali = parseJalaliDateInput(expiresAt.value);
    expect(sheetJalali).not.toBeNull();
    const sheetDay = sheetJalali ? jalaliToIsoDate(sheetJalali) : null;
    expect(sheetDay).toBe('2026-12-19');
    expect(formatDate(`${sheetDay}T12:00:00`, 'fa')).toBe(rowDay);

    // Saving without touching either date sends the SAME instants back: no day is lost.
    await user.click(screen.getByTestId('coupon-save'));
    await waitFor(() => expect(patchMock).toHaveBeenCalledTimes(1));
    const body = firstBody(patchMock);
    expect(patchMock.mock.calls[0]?.[0]).toBe('/api/v1/merchant/coupons/{id}');
    expect(new Date(body.startsAt as string).getTime()).toBe(new Date(STARTS_AT_UTC).getTime());
    expect(new Date(body.expiresAt as string).getTime()).toBe(new Date(EXPIRES_AT_UTC).getTime());
  });
});
