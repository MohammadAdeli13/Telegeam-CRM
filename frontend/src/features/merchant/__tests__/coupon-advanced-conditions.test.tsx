import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { CLEAR_COUPON_TAG_ID } from '@/features/merchant/coupons-api';
import { MerchantDiscountsPage } from '@/features/merchant/MerchantDiscountsPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.3.0-c §2.5 / §3.4 — the advanced coupon conditions on the merchant side.
 *
 * Pins the wire payload of the two new fields (chosen tag + discounted-products
 * switch, never dropped when true), the edit prefill, and the C-10 clear path:
 * «همهٔ مشتریان» on a previously tagged coupon must send `Guid.Empty`, because an
 * absent `applicableTagId` means "unchanged" on PATCH. Also pins that the card
 * badges appear only when the corresponding condition is actually set.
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

const TAG_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const COUPON_ID = '88888888-8888-4888-8888-888888888811';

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

const tags = [{ id: TAG_ID, name: 'VIP', createdAt: '2026-12-01T10:00:00Z' }];

const taggedCoupon = {
  id: COUPON_ID,
  code: 'VIP25',
  type: 'percent',
  value: 25,
  minOrderAmount: null,
  maxDiscountAmount: null,
  usageLimit: null,
  usedCount: 0,
  startsAt: null,
  expiresAt: null,
  isActive: true,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:00:00Z',
  applicableTagId: TAG_ID,
  applicableTagName: 'VIP',
  allowOnDiscountedProducts: false,
};

const plainCoupon = {
  ...taggedCoupon,
  id: '88888888-8888-4888-8888-888888888812',
  code: 'EVERYONE10',
  value: 10,
  applicableTagId: null,
  applicableTagName: null,
  allowOnDiscountedProducts: true,
};

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const patchMock = vi.mocked(apiClient.PATCH);

function mockApi(coupons: unknown[] = [plainCoupon]) {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/categories') {
      return { data: { items: [], total: 0, page: 1, pageSize: 100 }, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/tags') {
      return { data: tags, response: new Response() } as never;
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

function lastBody(mock: { mock: { calls: unknown[][] } }): Record<string, unknown> {
  const call = mock.mock.calls.at(-1);
  const init = call?.[1] as { body?: Record<string, unknown> } | undefined;
  return init?.body ?? {};
}

async function fillRequiredFields(user: ReturnType<typeof userEvent.setup>, code: string, value: string) {
  await user.type(screen.getByTestId('coupon-code-input'), code);
  await user.type(screen.getByTestId('coupon-value-input'), value);
}

beforeEach(() => {
  clearSession();
  setSession(session);
  setAppLanguage('en', { explicit: false });
  getMock.mockReset();
  postMock.mockReset();
  patchMock.mockReset();
  mockApi();
  postMock.mockResolvedValue({ data: plainCoupon, response: new Response() } as never);
  patchMock.mockResolvedValue({ data: taggedCoupon, response: new Response() } as never);
});

describe('coupon form — advanced conditions (v0.3.0-c §2.5)', () => {
  it('sends the chosen tag and the discounted switch on create', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCouponsTab(user);
    await user.click(screen.getByTestId('coupon-create'));
    await screen.findByRole('dialog', { name: 'New coupon code' });

    // The tag list lands from GET /merchant/tags, so the VIP option exists.
    const select = screen.getByTestId('coupon-tag-select');
    await waitFor(() => expect(select).toContainElement(screen.getByRole('option', { name: 'VIP' })));
    // Defaults: «All customers» and the switch ON.
    expect(select).toHaveValue('');
    expect(
      screen.getByRole('switch', { name: 'Usable on discounted products' }),
    ).toHaveAttribute('aria-checked', 'true');

    await user.selectOptions(select, TAG_ID);
    await fillRequiredFields(user, 'VIP25', '25');
    await user.click(screen.getByTestId('coupon-save'));

    await waitFor(() => expect(postMock).toHaveBeenCalled());
    const body = lastBody(postMock);
    expect(body.applicableTagId).toBe(TAG_ID);
    // Explicit even when true: the switch is never silently dropped.
    expect(body.allowOnDiscountedProducts).toBe(true);
  });

  it('sends allowOnDiscountedProducts false when the merchant turns the switch off', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCouponsTab(user);
    await user.click(screen.getByTestId('coupon-create'));
    await screen.findByRole('dialog', { name: 'New coupon code' });

    await user.click(screen.getByRole('switch', { name: 'Usable on discounted products' }));
    await fillRequiredFields(user, 'FULLONLY', '15');
    await user.click(screen.getByTestId('coupon-save'));

    await waitFor(() => expect(postMock).toHaveBeenCalled());
    const body = lastBody(postMock);
    expect(body.allowOnDiscountedProducts).toBe(false);
    // No tag chosen = «All customers»; the field is omitted, not nulled.
    expect(body.applicableTagId).toBeUndefined();
  });

  it('preselects the tag and the switch when editing a tagged coupon', async () => {
    const user = userEvent.setup();
    mockApi([taggedCoupon]);
    renderPage();
    await openCouponsTab(user);
    await user.click(screen.getByRole('button', { name: 'Edit code VIP25' }));
    await screen.findByRole('dialog', { name: 'Edit coupon code' });

    const select = await screen.findByTestId('coupon-tag-select');
    await waitFor(() => expect(select).toHaveValue(TAG_ID));
    expect(screen.getByRole('option', { name: 'VIP', selected: true })).toBeInTheDocument();
    expect(
      screen.getByRole('switch', { name: 'Usable on discounted products' }),
    ).toHaveAttribute('aria-checked', 'false');
  });

  it('clears a tag restriction with Guid.Empty (C-10)', async () => {
    const user = userEvent.setup();
    mockApi([taggedCoupon]);
    renderPage();
    await openCouponsTab(user);
    await user.click(screen.getByRole('button', { name: 'Edit code VIP25' }));
    await screen.findByRole('dialog', { name: 'Edit coupon code' });

    const select = await screen.findByTestId('coupon-tag-select');
    await waitFor(() => expect(select).toHaveValue(TAG_ID));
    await user.selectOptions(select, '');
    expect(select).toHaveValue('');
    await user.click(screen.getByTestId('coupon-save'));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    const body = lastBody(patchMock);
    expect(body.applicableTagId).toBe(CLEAR_COUPON_TAG_ID);
    expect(CLEAR_COUPON_TAG_ID).toBe('00000000-0000-0000-0000-000000000000');
    expect(body.allowOnDiscountedProducts).toBe(false);
  });

  it('never sends a tag on an untagged coupon edit', async () => {
    const user = userEvent.setup();
    renderPage();
    await openCouponsTab(user);
    await user.click(screen.getByRole('button', { name: 'Edit code EVERYONE10' }));
    await screen.findByRole('dialog', { name: 'Edit coupon code' });

    const select = await screen.findByTestId('coupon-tag-select');
    expect(select).toHaveValue('');
    await user.click(screen.getByTestId('coupon-save'));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    const body = lastBody(patchMock);
    expect(body.applicableTagId).toBeUndefined();
    expect(body.allowOnDiscountedProducts).toBe(true);
  });
});

describe('coupon card — advanced-condition badges (v0.3.0-c §3.4)', () => {
  it('shows both summary badges only when the conditions are set', async () => {
    const user = userEvent.setup();
    mockApi([taggedCoupon, plainCoupon]);
    renderPage();
    await openCouponsTab(user);

    const tagBadge = await screen.findByTestId(`coupon-tag-badge-${taggedCoupon.id}`);
    expect(tagBadge).toHaveTextContent('VIP only');
    expect(screen.getByTestId(`coupon-no-discount-badge-${taggedCoupon.id}`)).toHaveTextContent(
      'No discounted items',
    );

    expect(screen.queryByTestId(`coupon-tag-badge-${plainCoupon.id}`)).not.toBeInTheDocument();
    expect(
      screen.queryByTestId(`coupon-no-discount-badge-${plainCoupon.id}`),
    ).not.toBeInTheDocument();
  });

  it('keeps every existing card action on a badged row', async () => {
    const user = userEvent.setup();
    mockApi([taggedCoupon]);
    renderPage();
    await openCouponsTab(user);

    await screen.findByTestId(`coupon-tag-badge-${taggedCoupon.id}`);
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit code VIP25' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Toggle code VIP25' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete code VIP25' })).toBeInTheDocument();
    expect(screen.getByText('No expiry')).toBeInTheDocument();
  });
});
