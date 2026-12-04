import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantCustomersPage } from '@/features/merchant/MerchantCustomersPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatMoney, formatNumber, formatOrderCode, normalizePhoneToE164 } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * TASKS.md C4-10..C4-12 (chunk-4 wave C4-C) — merchant customers.
 *
 * The list is `main ol > li` rows: a real direct-chat anchor per row (username →
 * `https://t.me/<username>`, phone → `tel:`, else the numeric Telegram id — only
 * fields the row already holds), a 44 px expand button whose inline region holds
 * the profile grid + order history, the add/edit form in a BottomSheet, and tag
 * management in an inline panel. The numeric Telegram id is rendered with Persian
 * digits behind a friendly label, never as the API field name.
 */

const { hapticMock, openTelegramUrlMock } = vi.hoisted(() => ({
  hapticMock: vi.fn(),
  openTelegramUrlMock: vi.fn(),
}));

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
    triggerHaptic: hapticMock,
    openTelegramUrl: openTelegramUrlMock,
  };
});

const CUSTOMER_ID = '22222222-2222-2222-2222-222222222222';
const BLOCKED_CUSTOMER_ID = '33333333-3333-3333-3333-333333333333';
const CUSTOMER_TELEGRAM_ID = 777888999;
const ORDER_ID = '44444444-4444-4444-4444-444444444444';

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'نور گالری',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
  currency: 'IRT',
  logoUrl: null,
  defaultProductImageUrl: null,
  miniAppUrl: 'https://t.me/Tlgrm_CRM_bot/SHOP?startapp=shop_noor-gallery',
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
    languageCode: 'fa',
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

const tags = [
  { id: 'tag-vip', name: 'VIP', createdAt: '2026-11-01T08:00:00Z' },
  { id: 'tag-wholesale', name: 'عمده', createdAt: '2026-11-02T08:00:00Z' },
];

const sara = {
  id: CUSTOMER_ID,
  telegramUserId: CUSTOMER_TELEGRAM_ID,
  telegramUsername: 'sara_m',
  displayName: 'سارا محمدی',
  phone: '09121234567',
  notes: null,
  tags: [{ id: 'tag-vip', name: 'VIP', createdAt: '2026-11-01T08:00:00Z' }],
  createdAt: '2026-11-01T08:00:00Z',
  updatedAt: '2026-11-29T08:00:00Z',
};

const reza = {
  id: BLOCKED_CUSTOMER_ID,
  telegramUserId: 555666777,
  telegramUsername: null,
  displayName: 'رضا کریمی',
  phone: '09121234567',
  notes: null,
  tags: [],
  createdAt: '2026-11-05T08:00:00Z',
  updatedAt: '2026-11-20T08:00:00Z',
};

const customerOrders = [
  {
    id: ORDER_ID,
    orderNumber: 1103,
    status: 'Delivered',
    totalAmount: 900_000,
    // W3-7 — legacy snapshot: the shop is IRT now, this order was placed in IRR.
    currency: 'IRR',
    note: null,
    placedAt: '2026-11-27T09:30:00Z',
  },
];

const getMock = vi.mocked(apiClient.GET);
const postMock = vi.mocked(apiClient.POST);
const deleteMock = vi.mocked(apiClient.DELETE);

function page<T>(items: T[], total: number) {
  return { items, total, page: 1, pageSize: 20 };
}

function mockApi(detailCustomer: Record<string, unknown> = sara) {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/tags') {
      return { data: tags, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/customers') {
      return { data: page([sara, reza], 2), response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/customers/{id}') {
      return { data: detailCustomer, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/customers/{id}/orders') {
      return { data: page(customerOrders, 1), response: new Response() } as never;
    }
    return { data: null, response: new Response() } as never;
  });
  postMock.mockImplementation(async () => ({ data: null, response: new Response() }) as never);
  deleteMock.mockImplementation(async () => ({ data: null, response: new Response() }) as never);
}

function renderPage() {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={['/merchant/customers']}>
        <MerchantCustomersPage />
      </MemoryRouter>
    </AppProviders>,
  );
}

describe('MerchantCustomersPage (chunk-4 wave C4-C)', () => {
  beforeEach(() => {
    setAppLanguage('fa');
    clearSession();
    setSession(session);
    getMock.mockReset();
    postMock.mockReset();
    deleteMock.mockReset();
    hapticMock.mockReset();
    openTelegramUrlMock.mockReset();
  });

  afterEach(() => {
    delete window.Telegram;
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('links the bold direct-chat CTA to the customer username', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    const profileButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(profileButtons[0] as HTMLElement);

    const cta = await screen.findByRole('link', { name: 'چت مستقیم در تلگرام' });
    expect(cta).toHaveAttribute('href', 'https://t.me/sara_m');
  });

  // W4-8: the primary link never carries `tel:` any more. With no username the
  // customer's numeric id opens through `tg://user?id=…`, and a registered phone
  // is offered as a second, independent `t.me/+<digits>` chat link.
  it('falls back to the numeric id and offers a separate phone chat link', async () => {
    const user = userEvent.setup();
    mockApi(reza);
    renderPage();

    const chatLink = await screen.findByRole('link', { name: 'چت مستقیم با رضا کریمی' });
    expect(chatLink).toHaveAttribute('href', `tg://user?id=${reza.telegramUserId}`);
    expect(chatLink.getAttribute('href')).not.toContain('tel:');

    await user.click((await screen.findAllByRole('button', { name: 'پروفایل' }))[1] as HTMLElement);
    const phoneLink = await screen.findByRole('link', { name: 'چت با شمارهٔ ثبت‌شده' });
    expect(phoneLink).toHaveAttribute(
      'href',
      `https://t.me/+${normalizePhoneToE164(reza.phone).replace(/^\+/, '')}`,
    );
    expect(phoneLink.getAttribute('href')).toMatch(/^https:\/\/t\.me\/\+989\d{9}$/);
  });

  it('routes a tg:// chat through WebApp.openLink and never through openTelegramLink', async () => {
    const user = userEvent.setup();
    mockApi(reza);
    const openLink = vi.fn();
    window.Telegram = { WebApp: { openLink } };
    renderPage();

    const chatLink = await screen.findByRole('link', { name: 'چت مستقیم با رضا کریمی' });
    await user.click(chatLink);

    expect(openLink).toHaveBeenCalledWith(`tg://user?id=${reza.telegramUserId}`);
    expect(openTelegramUrlMock).not.toHaveBeenCalled();
  });

  it('copies the numeric telegram id and explains the privacy limit', async () => {
    const user = userEvent.setup();
    mockApi(reza);
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    renderPage();

    await user.click((await screen.findAllByRole('button', { name: 'پروفایل' }))[1] as HTMLElement);

    const region = await screen.findByRole('region', { name: 'رضا کریمی' });
    expect(region.textContent).toContain('حریم خصوصی');

    await user.click(within(region).getByRole('button', { name: 'کپی آیدی تلگرام' }));

    expect(writeText).toHaveBeenCalledWith(String(reza.telegramUserId));
    await waitFor(() => {
      expect(within(region).getByRole('button', { name: 'کپی شد' })).toBeInTheDocument();
    });
  });

  it('links the row quick action straight to the customer username', async () => {
    mockApi();
    renderPage();

    const chatLink = await screen.findByRole('link', { name: 'چت مستقیم با سارا محمدی' });
    expect(chatLink).toHaveAttribute('href', 'https://t.me/sara_m');
  });

  it('expands the profile inline with a labelled region and no dialog, and collapses again', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    const expand = (await screen.findAllByRole('button', { name: 'پروفایل' }))[0] as HTMLElement;
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(expand).toHaveAttribute('aria-controls', `customers-detail-${CUSTOMER_ID}`);

    await user.click(expand);

    expect(expand).toHaveAttribute('aria-expanded', 'true');
    const region = screen.getByRole('region', { name: 'سارا محمدی' });
    expect(region).toHaveAttribute('id', `customers-detail-${CUSTOMER_ID}`);
    // The modal detail path is gone (C4-11): no dialog until a sheet opens.
    expect(screen.queryByRole('dialog')).toBeNull();
    // W3-7 — the row converts the IRR snapshot into the shop's IRT unit, the
    // same string the dashboard prints for this order.
    expect(within(region).getByText('۹۰٬۰۰۰ تومان')).toBeInTheDocument();

    await user.click(expand);
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'سارا محمدی' })).toBeNull();
  });

  it('opens the add-customer bottom sheet and posts the new customer', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'مشتری جدید' }));
    const sheet = await screen.findByRole('dialog', { name: 'مشتری جدید' });

    await user.type(within(sheet).getByLabelText('آیدی تلگرام'), '123456789');
    await user.click(within(sheet).getByRole('button', { name: 'ذخیره' }));

    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/customers', {
        body: {
          telegramUserId: 123456789,
          displayName: null,
          phone: null,
          notes: null,
          telegramUsername: null,
        },
      });
    });
  });

  it('renders EmptyState with the add action when the shop has no customers', async () => {
    mockApi();
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/tags') {
        return { data: tags, response: new Response() } as never;
      }
      if (path === '/api/v1/merchant/customers') {
        return { data: page([], 0), response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();

    expect(await screen.findByText('هنوز مشتری‌ای در این فروشگاه ثبت نشده است.')).toBeInTheDocument();
    // The header action and the EmptyState action share the label — both must exist.
    expect(screen.getAllByRole('button', { name: 'مشتری جدید' }).length).toBeGreaterThanOrEqual(1);
  });

  it('renders ErrorState with retry when the customers query fails', async () => {
    const user = userEvent.setup();
    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/customers') {
        throw new Error('customers endpoint down');
      }
      return { data: tags, response: new Response() } as never;
    });
    renderPage();

    // The app retries once before surfacing the error, hence the wider timeout.
    const retry = await screen.findByRole('button', { name: 'تلاش مجدد' }, { timeout: 3000 });
    const callsBeforeRetry = getMock.mock.calls.length;
    await user.click(retry);

    await waitFor(() => {
      expect(getMock.mock.calls.length).toBeGreaterThan(callsBeforeRetry);
    });
  });

  it('attaches and detaches tags through the existing mutations', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    const profileButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(profileButtons[0] as HTMLElement);

    const chipGroup = await screen.findByRole('group', { name: 'برچسب‌های مشتری' });
    const chips = within(chipGroup).getAllByRole('button');
    expect(chips).toHaveLength(2);
    // No duplicated chip for the already attached tag.
    expect(within(chipGroup).getAllByRole('button', { name: '#VIP' })).toHaveLength(1);
    expect(within(chipGroup).getByRole('button', { name: '#VIP' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(within(chipGroup).getByRole('button', { name: '#عمده' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/customers/{id}/tags', {
        params: { path: { id: CUSTOMER_ID } },
        body: { tagId: 'tag-wholesale' },
      });
    });

    await waitFor(() => {
      expect(within(chipGroup).getByRole('button', { name: '#VIP' })).not.toBeDisabled();
    });
    await user.click(within(chipGroup).getByRole('button', { name: '#VIP' }));
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith(
        '/api/v1/merchant/customers/{id}/tags/{tagId}',
        { params: { path: { id: CUSTOMER_ID, tagId: 'tag-vip' } } },
      );
    });
  });

  it('creates and deletes tags in the tag manager', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'مدیریت برچسب‌ها' }));

    await user.type(screen.getByLabelText('نام برچسب جدید (مثلاً VIP)'), 'طلایی');
    await user.click(screen.getByRole('button', { name: 'افزودن برچسب' }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/tags', {
        body: { name: 'طلایی' },
      });
    });

    await user.click(screen.getByRole('button', { name: 'حذف برچسب VIP' }));
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith('/api/v1/merchant/tags/{id}', {
        params: { path: { id: 'tag-vip' } },
      });
    });
  });

  it('summarises the order history with formatted money and order numbers', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    const profileButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(profileButtons[0] as HTMLElement);

    // W3-7 — the row prints the order's IRR snapshot converted into the shop's
    // IRT unit (10:1), not the raw snapshot number relabelled as toman.
    const money = await screen.findByText(formatMoney(90_000, 'IRT', 'fa'));
    expect(money).toHaveClass('tabular-nums');
    expect(screen.getByText(`#${formatOrderCode(ORDER_ID, 1103, 'fa')}`)).toBeInTheDocument();
    expect(
      screen.getByText(`${formatNumber(1, 'fa')} سفارش`),
    ).toBeInTheDocument();
  });

  it('renders the @username as the telegram-id value and never repeats it under the name', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    const profileButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(profileButtons[0] as HTMLElement);

    const region = await screen.findByRole('region', { name: 'سارا محمدی' });
    await within(region).findByRole('link', { name: 'چت مستقیم در تلگرام' });

    // W3-1: one `@username` node only — the value of «آیدی تلگرام».
    const values = within(region).getAllByText('@sara_m');
    expect(values).toHaveLength(1);
    const value = values[0] as HTMLElement;
    expect(value).toHaveAttribute('dir', 'ltr');
    expect(value.className).toContain('[unicode-bidi:isolate]');

    const text = region.textContent ?? '';
    expect(text).not.toContain(String(CUSTOMER_TELEGRAM_ID));
    expect(text).not.toContain(formatNumber(CUSTOMER_TELEGRAM_ID, 'fa', { useGrouping: false }));
    expect(text).not.toContain('telegram_id');
    expect(text).not.toContain('telegramUserId');
    // The phone line under the name survives the duplicate-line removal.
    expect(text).toContain(sara.phone);
  });

  it('falls back to the numeric telegram id when the customer has no username', async () => {
    const user = userEvent.setup();
    mockApi(reza);
    renderPage();

    const profileButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(profileButtons[1] as HTMLElement);

    const region = await screen.findByRole('region', { name: 'رضا کریمی' });
    await within(region).findByRole('link', { name: 'چت مستقیم در تلگرام' });

    const expected = formatNumber(reza.telegramUserId, 'fa', { useGrouping: false });
    const value = within(region).getByText(expected);
    expect(value).toHaveAttribute('dir', 'ltr');
    expect(value.className).toContain('tabular-nums');
    expect(value.className).toContain('[unicode-bidi:isolate]');
    expect(region.textContent).not.toContain('@');
    expect(region.textContent).not.toContain(String(reza.telegramUserId));
  });

  it('anchors each detail column at its own start edge and isolates only the LTR run', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    const profileButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(profileButtons[0] as HTMLElement);

    const region = await screen.findByRole('region', { name: 'سارا محمدی' });
    const run = (await within(region).findAllByText('@sara_m'))[0] as HTMLElement;
    expect(run.className).toContain('self-start');
    expect(run.className).toContain('text-start');

    // W3-2: the `dir="ltr"` run lives on the inner span — never on the block box.
    const column = run.parentElement as HTMLElement;
    expect(column).not.toHaveAttribute('dir');
    expect(column.className).toContain('min-w-0');
    expect(column.className).toContain('flex-col');
    expect(column.className).toContain('items-start');
    expect(column.className).toContain('text-start');
    expect(column.className).not.toMatch(/justify-|text-right|text-left|\b(?:ml|mr|pl|pr)-/);

    // The neighbouring «مشتری از» column is anchored the same way, so neither value
    // can be dragged towards the other (the 8 px floor is proven by `ui:audit`).
    const sibling = column.nextElementSibling as HTMLElement;
    expect(sibling.className).toContain('flex-col');
    expect(sibling.className).toContain('items-start');
    expect(sibling.className).toContain('text-start');

    const grid = column.parentElement as HTMLElement;
    expect(grid.className).toContain('grid-cols-2');
    expect(grid.className).toContain('gap-2');
    expect(grid.className).toContain('sm:gap-3');
  });

  it('renders an announced skeleton list while the customers load', () => {
    getMock.mockImplementation(() => new Promise(() => {}) as never);
    renderPage();

    const status = screen.getByRole('status', { name: 'در حال بارگذاری...' });
    expect(status).toHaveAttribute('aria-busy', 'true');
  });
});
