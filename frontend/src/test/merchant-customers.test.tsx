import { fireEvent, render, screen, waitFor, within, act } from '@testing-library/react';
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
 * TASKS.md C4-10..C4-12 (chunk-4 wave C4-C) + W5-4 — merchant customers.
 *
 * The list is `main ol > li` rows: a real direct-chat anchor per row (username →
 * `https://t.me/<username>`, else a registered phone → `https://t.me/+<e164>`,
 * else the numeric Telegram id → `tg://user?id=<id>`), a 44 px expand button
 * whose inline region holds the profile grid + order history, the add/edit form
 * in a BottomSheet, and tag management in an inline panel.
 *
 * W5-4 pins the navigation contract: every `https://t.me/` chat goes through
 * `openTelegramLink` synchronously in the click handler and never through
 * `WebApp.openLink` (Android's WebView rejects `tg://` there, which is what made
 * the tap a bare haptic after #30), and the numeric id stays on the anchor.
 */

const { hapticMock, openTelegramLinkMock } = vi.hoisted(() => ({
  hapticMock: vi.fn(),
  openTelegramLinkMock: vi.fn(),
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
    openTelegramLink: openTelegramLinkMock,
  };
});

const CUSTOMER_ID = '22222222-2222-2222-2222-222222222222';
const PHONE_ONLY_ID = '33333333-3333-3333-3333-333333333333';
const ID_ONLY_ID = '55555555-5555-5555-5555-555555555555';
const REFRESH_ID = '66666666-6666-4666-8666-666666666661';
const SYNC_ID = '77777777-7777-4777-8777-777777777771';
const COOL_ID = '88888888-8888-4888-8888-888888888881';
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
  miniAppUrl: 'https://t.me/example_bot/shop?startapp=shop_noor-gallery',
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

/** No username, a registered phone: the primary chat link is `t.me/+<digits>`. */
const reza = {
  id: PHONE_ONLY_ID,
  telegramUserId: 555666777,
  telegramUsername: null,
  displayName: 'رضا کریمی',
  phone: '09121234567',
  notes: null,
  tags: [],
  createdAt: '2026-11-05T08:00:00Z',
  updatedAt: '2026-11-20T08:00:00Z',
};

/** No username, no phone: only the numeric id, which stays on the anchor. */
const mina = {
  id: ID_ONLY_ID,
  telegramUserId: 123123123,
  telegramUsername: null,
  displayName: 'مینا رضایی',
  phone: null,
  notes: null,
  tags: [],
  createdAt: '2026-11-09T08:00:00Z',
  updatedAt: '2026-11-18T08:00:00Z',
};

/** W6-3 — numeric id only; the live read is the only way to learn a handle. */
const negar = {
  id: REFRESH_ID,
  telegramUserId: 321321321,
  telegramUsername: null,
  displayName: 'نگار تهرانی',
  phone: null,
  notes: null,
  tags: [],
  createdAt: '2026-11-10T08:00:00Z',
  updatedAt: '2026-11-19T08:00:00Z',
};

/** W6-3 — a cached handle whose refresh request never settles during the test. */
const sahar = {
  id: SYNC_ID,
  telegramUserId: 456456456,
  telegramUsername: 'sahar_cached',
  displayName: 'سحر کاشانی',
  phone: null,
  notes: null,
  tags: [],
  createdAt: '2026-11-11T08:00:00Z',
  updatedAt: '2026-11-21T08:00:00Z',
};

/** W6-3 — a cached handle the client refreshes once, then cools down for 5 min. */
const kowsar = {
  id: COOL_ID,
  telegramUserId: 654654654,
  telegramUsername: 'kowsar_handle',
  displayName: 'کوثر راد',
  phone: null,
  notes: null,
  tags: [],
  createdAt: '2026-11-12T08:00:00Z',
  updatedAt: '2026-11-22T08:00:00Z',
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

/** A minimally-typed customer row for the list fixtures (W6-3 adds a few). */
type CustomerFixture = {
  id: string;
  telegramUserId: number;
  telegramUsername: string | null;
  displayName: string;
  phone: string | null;
  notes: string | null;
  tags: { id: string; name: string; createdAt: string }[];
  createdAt: string;
  updatedAt: string;
};

function page<T>(items: T[], total: number) {
  return { items, total, page: 1, pageSize: 20 };
}

function mockApi(
  detailCustomer: Record<string, unknown> = sara,
  list: CustomerFixture[] = [sara, reza, mina],
) {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/tags') {
      return { data: tags, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/customers') {
      return { data: page(list, list.length), response: new Response() } as never;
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

async function expandCustomer(index: number) {
  const user = userEvent.setup();
  const profileButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
  await user.click(profileButtons[index] as HTMLElement);
  return user;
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
    openTelegramLinkMock.mockReset();
  });

  afterEach(() => {
    delete window.Telegram;
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('opens the expanded-card chat synchronously through openTelegramLink', async () => {
    mockApi();
    const openLink = vi.fn();
    window.Telegram = { WebApp: { openLink } };
    renderPage();

    await expandCustomer(0);
    const cta = await screen.findByRole('link', { name: 'چت مستقیم در تلگرام' });
    expect(cta).toHaveAttribute('href', 'https://t.me/sara_m');

    fireEvent.click(cta);

    // Same tick: the bridge call happens inside the click handler, not after a tick.
    expect(openTelegramLinkMock).toHaveBeenCalledWith('https://t.me/sara_m');
    expect(openLink).not.toHaveBeenCalled();
  });

  it('opens the row quick action for a username without any openLink hop', async () => {
    mockApi();
    const openLink = vi.fn();
    window.Telegram = { WebApp: { openLink } };
    renderPage();

    const chatLink = await screen.findByRole('link', { name: 'چت مستقیم با سارا محمدی' });
    expect(chatLink).toHaveAttribute('href', 'https://t.me/sara_m');

    fireEvent.click(chatLink);

    expect(openTelegramLinkMock).toHaveBeenCalledWith('https://t.me/sara_m');
    expect(openLink).not.toHaveBeenCalled();
  });

  it('sends a phone-only customer to the t.me phone link on both surfaces', async () => {
    mockApi(reza);
    renderPage();

    const expected = `https://t.me/+${normalizePhoneToE164(reza.phone).replace(/^\+/, '')}`;
    const rowLink = await screen.findByRole('link', { name: 'چت مستقیم با رضا کریمی' });
    expect(rowLink).toHaveAttribute('href', expected);
    expect(rowLink.getAttribute('href')).toMatch(/^https:\/\/t\.me\/\+989\d{9}$/);
    expect(rowLink.getAttribute('href')).not.toContain('tel:');
    expect(rowLink.getAttribute('href')).not.toContain('tg://');

    fireEvent.click(rowLink);
    expect(openTelegramLinkMock).toHaveBeenCalledWith(expected);

    await expandCustomer(1);
    const cta = await screen.findByRole('link', { name: 'چت مستقیم در تلگرام' });
    expect(cta).toHaveAttribute('href', expected);

    // The dedicated «چت با شمارهٔ ثبت‌شده» button shares the same helper.
    const phoneLink = await screen.findByRole('link', { name: 'چت با شمارهٔ ثبت‌شده' });
    expect(phoneLink).toHaveAttribute('href', expected);
  });

  it('falls back to the tg://user?id= deep link (never openLink) when the refresh returns no handle (W6-3)', async () => {
    mockApi(mina);
    const openLink = vi.fn();
    window.Telegram = { WebApp: { openLink } };
    postMock.mockImplementation(
      async () =>
        ({ data: { telegramUsername: null, synced: false }, response: new Response() }) as never,
    );
    renderPage();

    const chatLink = await screen.findByRole('link', { name: 'چت مستقیم با مینا رضایی' });
    expect(chatLink).toHaveAttribute('href', `tg://user?id=${mina.telegramUserId}`);

    fireEvent.click(chatLink);

    // W6-3 — the tap asks the Bot API first; with no handle in the answer the
    // numeric-id deep link is what opens. It still never goes through
    // `WebApp.openLink` (W5-4: Android's WebView rejects that scheme there).
    await waitFor(() => {
      expect(openTelegramLinkMock).toHaveBeenCalledWith(`tg://user?id=${mina.telegramUserId}`);
    });
    expect(hapticMock).toHaveBeenCalledWith('light');
    expect(openLink).not.toHaveBeenCalled();
    expect(openTelegramLinkMock).not.toHaveBeenCalledWith(expect.stringContaining('https://t.me/'));

    // The anchor — and its deep link — survives the refresh, so the next tap
    // starts from the same place.
    const stillNumeric = await screen.findByRole('link', { name: 'چت مستقیم با مینا رضایی' });
    expect(stillNumeric).toHaveAttribute('href', `tg://user?id=${mina.telegramUserId}`);
  });

  it('copies the telegram id from the icon and flips it to a check mark', async () => {
    const user = userEvent.setup();
    mockApi(reza);
    renderPage();

    await expandCustomer(1);

    // userEvent installs its own clipboard stub on setup, so the spy has to be
    // defined after the last interaction helper was created.
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const region = await screen.findByRole('region', { name: 'رضا کریمی' });
    expect(region.textContent).toContain('حریم خصوصی');

    const copy = within(region).getByRole('button', { name: 'کپی آیدی تلگرام' });
    expect(copy.className).toContain('size-11');
    expect(copy.className).toContain('shrink-0');
    await user.click(copy);

    expect(hapticMock).toHaveBeenCalledWith('success');
    expect(writeText).toHaveBeenCalledWith(String(reza.telegramUserId));
    await waitFor(() => {
      expect(within(region).getByRole('button', { name: 'کپی شد' })).toBeInTheDocument();
    });
  });

  it('names the copy control for what it copies: username vs telegram id (M2)', async () => {
    const user = userEvent.setup();
    mockApi(sara);
    renderPage();

    await expandCustomer(0);

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    const region = await screen.findByRole('region', { name: 'سارا محمدی' });
    // The column shows @sara_m, so the control copies that value — and its accessible
    // name says so, instead of claiming it copies the numeric id.
    const copy = within(region).getByRole('button', { name: 'کپی نام کاربری' });
    await user.click(copy);
    expect(writeText).toHaveBeenCalledWith('@sara_m');
  });

  it('renders the same privacy hint for a username and an id-only customer', async () => {
    mockApi(sara);
    const { unmount } = renderPage();
    await expandCustomer(0);
    const usernameRegion = await screen.findByRole('region', { name: 'سارا محمدی' });
    expect(usernameRegion.textContent).toContain('حریم خصوصی');
    unmount();

    mockApi(mina);
    renderPage();
    await expandCustomer(2);
    const idRegion = await screen.findByRole('region', { name: 'مینا رضایی' });
    expect(idRegion.textContent).toContain('حریم خصوصی');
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
    expect(within(region).getByText('۹۰,۰۰۰ تومان')).toBeInTheDocument();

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
    mockApi();
    renderPage();

    await expandCustomer(0);

    const chipGroup = await screen.findByRole('group', { name: 'برچسب‌های مشتری' });
    const user = userEvent.setup();
    const chips = within(chipGroup).getAllByRole('button');
    expect(chips).toHaveLength(2);
    // No duplicated chip for the already attached tag.
    // The chip label is bidi-isolated (FSI/PDI), so match the visible hash + name.
    expect(within(chipGroup).getAllByRole('button', { name: /#VIP/ })).toHaveLength(1);
    expect(within(chipGroup).getByRole('button', { name: /#VIP/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(within(chipGroup).getByRole('button', { name: /#عمده/ }));
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledWith('/api/v1/merchant/customers/{id}/tags', {
        params: { path: { id: CUSTOMER_ID } },
        body: { tagId: 'tag-wholesale' },
      });
    });

    await waitFor(() => {
      expect(within(chipGroup).getByRole('button', { name: /#VIP/ })).not.toBeDisabled();
    });
    await user.click(within(chipGroup).getByRole('button', { name: /#VIP/ }));
    await user.click(await screen.findByRole('button', { name: 'تأیید' }));
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith(
        '/api/v1/merchant/customers/{id}/tags/{tagId}',
        { params: { path: { id: CUSTOMER_ID, tagId: 'tag-vip' } } },
      );
    });
  });

  it('creates tags in the tag manager and deletes one through the shared ConfirmDialog (P1-13)', async () => {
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

    // The delete goes through the shared confirm dialog: opening it alone mutates nothing.
    const dialog = await screen.findByRole('dialog', { name: 'حذف برچسب VIP' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByText('این برچسب و پیوندهای آن به مشتریان حذف خواهد شد. ادامه می‌دهید؟')).toBeInTheDocument();
    expect(deleteMock).not.toHaveBeenCalled();

    // Cancel keeps the tag: no DELETE call, dialog closes, tag row stays.
    await user.click(within(dialog).getByRole('button', { name: 'انصراف' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'حذف برچسب VIP' })).toBeNull();
    });
    expect(deleteMock).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'حذف برچسب VIP' })).toBeInTheDocument();

    // Confirm fires the exact same endpoint the old direct delete used.
    await user.click(screen.getByRole('button', { name: 'حذف برچسب VIP' }));
    await user.click(await screen.findByRole('button', { name: 'تأیید' }));
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith('/api/v1/merchant/tags/{id}', {
        params: { path: { id: 'tag-vip' } },
      });
    });
  });

  it('routes the per-customer tag removal through the shared ConfirmDialog too (P1-13)', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();
    await expandCustomer(0);

    const chipGroup = await screen.findByRole('group', { name: 'برچسب‌های مشتری' });
    await user.click(within(chipGroup).getByRole('button', { name: /#VIP/ }));

    const dialog = await screen.findByRole('dialog', { name: 'حذف برچسب VIP' });
    expect(within(dialog).getByText('این برچسب از این مشتری برداشته می‌شود. ادامه می‌دهید؟')).toBeInTheDocument();
    expect(deleteMock).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'انصراف' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(deleteMock).not.toHaveBeenCalled();

    await user.click(within(chipGroup).getByRole('button', { name: /#VIP/ }));
    await user.click(within(await screen.findByRole('dialog', { name: 'حذف برچسب VIP' })).getByRole('button', { name: 'تأیید' }));
    await waitFor(() => {
      expect(deleteMock).toHaveBeenCalledWith(
        '/api/v1/merchant/customers/{id}/tags/{tagId}',
        { params: { path: { id: CUSTOMER_ID, tagId: 'tag-vip' } } },
      );
    });
  });

  it('summarises the order history with formatted money and order numbers', async () => {
    mockApi();
    renderPage();

    await expandCustomer(0);

    // W3-7 — the row prints the order's IRR snapshot converted into the shop's
    // IRT unit (10:1), not the raw snapshot number relabelled as toman.
    const money = await screen.findByText(formatMoney(90_000, 'IRT', 'fa'));
    expect(money).toHaveClass('tabular-nums');
    expect(screen.getByText(`#${formatOrderCode(ORDER_ID, 1103, 'fa')}`)).toBeInTheDocument();
    expect(screen.getByText(`${formatNumber(1, 'fa')} سفارش`)).toBeInTheDocument();
  });

  it('renders the @username as the telegram-id value and never repeats it under the name', async () => {
    mockApi();
    renderPage();

    await expandCustomer(0);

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
    // D4 — the phone lives once in the row header; the expanded region never repeats it.
    expect(text).not.toContain(sara.phone);
    const card = region.closest('li') as HTMLElement;
    expect(card.textContent?.match(/09121234567/g)).toHaveLength(1);
  });

  it('falls back to the numeric telegram id when the customer has no username', async () => {
    mockApi(reza);
    renderPage();

    await expandCustomer(1);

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
    mockApi();
    renderPage();

    await expandCustomer(0);

    const region = await screen.findByRole('region', { name: 'سارا محمدی' });
    const run = (await within(region).findAllByText('@sara_m'))[0] as HTMLElement;

    // W3-2: the `dir="ltr"` run lives on the inner span — never on the block box.
    // W6-1: the run and its copy control now share one inline row (proved by the
    // dedicated W6-1 case), so the run itself only truncates and isolates within it.
    expect(run.className).toContain('truncate');
    expect(run.className).toContain('[unicode-bidi:isolate]');
    const row = run.parentElement as HTMLElement;
    expect(row).not.toHaveAttribute('dir');
    expect(row.className).toContain('inline-flex');
    expect(row.className).toContain('items-center');
    expect(row.className).toContain('gap-1.5');

    const column = row.parentElement as HTMLElement;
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

  it('keeps the Telegram value and its copy control on one inline row (W6-1)', async () => {
    mockApi(sara);
    const { unmount } = renderPage();

    await expandCustomer(0);
    const usernameRegion = await screen.findByRole('region', { name: 'سارا محمدی' });
    await within(usernameRegion).findByRole('link', { name: 'چت مستقیم در تلگرام' });

    const usernameValue = within(usernameRegion).getByText('@sara_m');
    const usernameCopy = within(usernameRegion).getByRole('button', { name: 'کپی نام کاربری' });
    const row = usernameValue.parentElement as HTMLElement;

    // One row: the value and the icon button are siblings, so the icon can never
    // wrap below the value or hang off the wrong edge in RTL.
    expect(usernameCopy.parentElement).toBe(row);
    expect(row.className).toContain('inline-flex');
    expect(row.className).toContain('items-center');
    expect(row.className).toContain('gap-1.5');
    expect(usernameCopy.className).toContain('shrink-0');
    expect(usernameCopy.className).toContain('size-11');
    // «آیدی تلگرام» stays above the row, in the same start-aligned column.
    const column = row.parentElement as HTMLElement;
    expect(column.className).toContain('flex-col');
    expect(column.className).toContain('text-start');
    expect(column.firstElementChild?.textContent).toBe('آیدی تلگرام');
    unmount();

    // The numeric-id shape keeps its own aria-label and the same single row.
    mockApi(mina);
    renderPage();
    await expandCustomer(2);
    const idRegion = await screen.findByRole('region', { name: 'مینا رضایی' });
    await within(idRegion).findByRole('link', { name: 'چت مستقیم در تلگرام' });

    const idValue = within(idRegion).getByText(
      formatNumber(mina.telegramUserId, 'fa', { useGrouping: false }),
    );
    const idCopy = within(idRegion).getByRole('button', { name: 'کپی آیدی تلگرام' });
    expect(idCopy.parentElement).toBe(idValue.parentElement);
    expect((idValue.parentElement as HTMLElement).className).toContain('inline-flex');
  });

  it('renders the pagination footer only when the list has a second page (W6-2)', async () => {
    mockApi();
    const { unmount } = renderPage();
    await screen.findByText('سارا محمدی');

    // Single page (total 3 <= pageSize 20): the card ends on the last row — no
    // leftover `border-t px-3 py-2` band and no hairline under it.
    const list = screen.getByRole('list');
    expect((list.parentElement as HTMLElement).lastElementChild).toBe(list);
    expect(screen.queryByRole('button', { name: 'قبلی' })).toBeNull();
    unmount();

    getMock.mockImplementation(async (path) => {
      if (path === '/api/v1/merchant/tags') {
        return { data: tags, response: new Response() } as never;
      }
      if (path === '/api/v1/merchant/customers') {
        return { data: page([sara, reza, mina], 45), response: new Response() } as never;
      }
      return { data: null, response: new Response() } as never;
    });
    renderPage();

    // More than one page: the footer comes back with its divider and its padding.
    const previous = await screen.findByRole('button', { name: 'قبلی' });
    const footer = previous.parentElement?.parentElement as HTMLElement;
    expect(footer.className).toContain('border-t');
    expect(footer.className).toContain('px-3');
    expect(footer.className).toContain('py-2');
    expect(screen.getByText('۱–۲۰ از ۴۵')).toBeInTheDocument();
  });

  it('renders an announced skeleton list while the customers load', () => {
    getMock.mockImplementation(() => new Promise(() => {}) as never);
    renderPage();

    const status = screen.getByRole('status', { name: 'در حال بارگذاری...' });
    expect(status).toHaveAttribute('aria-busy', 'true');
  });

  it('refreshes a numeric-id customer, opens the fresh handle and merges it into the list (W6-3)', async () => {
    mockApi(negar, [negar]);
    let resolveRefresh: (value: unknown) => void = () => undefined;
    const refresh = new Promise((resolve) => {
      resolveRefresh = resolve;
    });
    postMock.mockImplementation(async () => (await refresh) as never);
    renderPage();

    const chatLink = await screen.findByRole('link', { name: 'چت مستقیم با نگار تهرانی' });
    expect(chatLink).toHaveAttribute('href', `tg://user?id=${negar.telegramUserId}`);

    fireEvent.click(chatLink);

    // While the read is in flight the control is a disabled spinner named by the
    // frozen locale string. It carries neither `aria-busy` nor `role=alert`: the
    // ui-audit harness fails any page that shows either.
    const busy = screen.getByRole('button', { name: 'در حال به‌روزرسانی آیدی تلگرام…' });
    expect(busy).toBeDisabled();
    expect(busy).not.toHaveAttribute('aria-busy');
    expect(busy.querySelector('svg')?.getAttribute('class')).toContain('animate-spin');
    expect(screen.queryByRole('link', { name: 'چت مستقیم با نگار تهرانی' })).toBeNull();

    await act(async () => {
      resolveRefresh({
        data: { telegramUsername: 'negar_tg', synced: true },
        response: new Response(),
      });
    });

    expect(postMock).toHaveBeenCalledWith(
      '/api/v1/merchant/customers/{id}/refresh-telegram',
      { params: { path: { id: REFRESH_ID } } },
    );
    expect(openTelegramLinkMock).toHaveBeenCalledWith('https://t.me/negar_tg');
    expect(openTelegramLinkMock).not.toHaveBeenCalledWith(expect.stringContaining('tg://'));

    // The handle landed in the cached page, so the row is a t.me link now and
    // the busy control is gone.
    const refreshedLink = await screen.findByRole('link', { name: 'چت مستقیم با نگار تهرانی' });
    expect(refreshedLink).toHaveAttribute('href', 'https://t.me/negar_tg');
    expect(screen.queryByRole('button', { name: 'در حال به‌روزرسانی آیدی تلگرام…' })).toBeNull();
  });

  it('opens the cached handle synchronously while the refresh is still pending (W6-3)', async () => {
    mockApi(sahar, [sahar]);
    // Never resolves: the tap must not wait on the network for its link.
    postMock.mockImplementation(() => new Promise<never>(() => undefined));
    renderPage();

    const chatLink = await screen.findByRole('link', { name: 'چت مستقیم با سحر کاشانی' });
    expect(chatLink).toHaveAttribute('href', 'https://t.me/sahar_cached');

    fireEvent.click(chatLink);

    // Same tick, no spinner: the cached link opened before the promise settled.
    expect(openTelegramLinkMock).toHaveBeenCalledWith('https://t.me/sahar_cached');
    expect(postMock).toHaveBeenCalledWith(
      '/api/v1/merchant/customers/{id}/refresh-telegram',
      { params: { path: { id: SYNC_ID } } },
    );
    expect(screen.queryByRole('button', { name: 'در حال به‌روزرسانی آیدی تلگرام…' })).toBeNull();
  });

  it('suppresses a second refresh for the same customer inside the five-minute cooldown (W6-3)', async () => {
    mockApi(kowsar, [kowsar]);
    postMock.mockImplementation(
      async () =>
        ({ data: { telegramUsername: 'kowsar_handle', synced: true }, response: new Response() }) as never,
    );
    renderPage();

    const chatLink = await screen.findByRole('link', { name: 'چت مستقیم با کوثر راد' });

    fireEvent.click(chatLink);
    await waitFor(() => {
      expect(postMock).toHaveBeenCalledTimes(1);
    });

    // Second tap inside the window: the cached handle opens again, nothing is sent.
    fireEvent.click(chatLink);
    expect(openTelegramLinkMock).toHaveBeenCalledTimes(2);
    expect(postMock).toHaveBeenCalledTimes(1);
  });

  it('keeps each customer fact once: identity in the row header, stats only in «آمار خرید» (D4)', async () => {
    const saraWithStats = {
      ...sara,
      stats: {
        orderCount: 2,
        totalSpent: 900_000,
        currency: 'IRT',
        lastOrderAt: '2026-11-27T09:30:00Z',
        unconvertedOrderCount: 0,
      },
    };
    mockApi(saraWithStats, [saraWithStats]);
    renderPage();

    const nameNode = await screen.findByText('سارا محمدی');
    const row = nameNode.closest('li') as HTMLElement;

    // Collapsed row: identity renders once, purchase stats are not duplicated here.
    expect(row.textContent?.match(/سارا محمدی/g)).toHaveLength(1);
    expect(row.textContent?.match(/09121234567/g)).toHaveLength(1);
    expect(row.textContent?.match(/@sara_m/g)).toHaveLength(1);
    expect(within(row).queryByText('تعداد سفارش')).toBeNull();
    expect(within(row).queryByText('مجموع خرید')).toBeNull();

    // D4 — long Latin handles and phone runs truncate with an ellipsis and are
    // bidi-isolated, so they can never clip mid-glyph or reorder the row.
    for (const value of ['@sara_m', '09121234567']) {
      const span = within(row).getByText(value);
      expect(span).toHaveAttribute('dir', 'ltr');
      expect(span).toHaveClass(
        'inline-block',
        'max-w-full',
        'truncate',
        'align-bottom',
        '[unicode-bidi:isolate]',
      );
    }

    await expandCustomer(0);
    const region = await screen.findByRole('region', { name: 'سارا محمدی' });
    const card = region.closest('li') as HTMLElement;

    // Expanded card: the inner profile header no longer repeats name or phone,
    // and the purchase stats appear exactly once inside «آمار خرید».
    expect(card.textContent?.match(/سارا محمدی/g)).toHaveLength(1);
    expect(card.textContent?.match(/09121234567/g)).toHaveLength(1);
    expect(region.textContent).not.toContain('09121234567');
    expect(within(region).queryByText('سارا محمدی')).toBeNull();
    expect(within(region).getByRole('heading', { name: 'آمار خرید' })).toBeInTheDocument();
    expect(within(card).getAllByText('تعداد سفارش')).toHaveLength(1);
    expect(within(card).getAllByText('مجموع خرید')).toHaveLength(1);
  });

  it('renders a Persian tag badge RTL and a Latin tag badge LTR, each isolated (D4)', async () => {
    const tagged = {
      ...sara,
      tags: [
        { id: 'tag-fixed', name: 'مشتری ثابت', createdAt: '2026-11-03T08:00:00Z' },
        { id: 'tag-vip', name: 'VIP', createdAt: '2026-11-01T08:00:00Z' },
      ],
    };
    mockApi(tagged, [tagged]);
    renderPage();

    const persian = await screen.findByText('#مشتری ثابت');
    expect(persian).toHaveAttribute('dir', 'rtl');
    expect(persian).toHaveClass('[unicode-bidi:isolate]');

    const latin = screen.getByText('#VIP');
    expect(latin).toHaveAttribute('dir', 'ltr');
    expect(latin).toHaveClass('[unicode-bidi:isolate]');
  });
});
