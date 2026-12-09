import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import {
  couponEndOfDay,
  couponFormError,
  couponStartOfDay,
  emptyCouponForm,
} from '@/features/merchant/coupons-api';
import { MerchantDiscountsPage } from '@/features/merchant/MerchantDiscountsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatDate } from '@/shared/lib/format';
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
    expect(screen.getByText('3 / 50')).toBeInTheDocument();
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
    // Optional fields the merchant left empty are absent; the code is normalised.
    expect(firstBody(postMock)).toEqual({
      code: 'NOWRUZ1404',
      type: 'percent',
      value: 25,
      minOrderAmount: 500_000,
      usageLimit: 50,
      isActive: true,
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
    expect(init.body).toEqual({
      code: 'NOWRUZ25',
      type: 'percent',
      value: 40,
      minOrderAmount: 500_000,
      maxDiscountAmount: 200_000,
      usageLimit: 50,
      expiresAt: couponEndOfDay('2027-03-20'),
      isActive: true,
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
