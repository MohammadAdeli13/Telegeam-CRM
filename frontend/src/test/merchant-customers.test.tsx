import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantCustomersPage } from '@/features/merchant/MerchantCustomersPage';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatMoney, formatNumber, formatOrderCode } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * TASKS.md row 3.11 — merchant customers.
 *
 * The direct-chat target comes only from fields the page already holds (username →
 * phone → numeric Telegram id); the numeric id is rendered with Persian digits behind
 * a friendly label, never as the API field name.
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

function mockApi() {
  getMock.mockImplementation(async (path) => {
    if (path === '/api/v1/merchant/tags') {
      return { data: tags, response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/customers') {
      return { data: page([sara, reza], 2), response: new Response() } as never;
    }
    if (path === '/api/v1/merchant/customers/{id}') {
      return { data: sara, response: new Response() } as never;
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

describe('MerchantCustomersPage (v0.2.5 Wave 3C)', () => {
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

  it('links the bold direct-chat CTA to the customer username', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    const profileButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(profileButtons[0] as HTMLElement);

    const cta = await screen.findByRole('link', { name: 'چت مستقیم در تلگرام' });
    expect(cta).toHaveAttribute('href', 'https://t.me/sara_m');
  });

  it('falls back to the phone number when the customer has no username', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(screen.getByRole('button', { name: 'چت مستقیم با رضا کریمی' }));

    expect(openTelegramUrlMock).toHaveBeenCalledWith('tel:+989121234567');
  });

  it('uses the username deep link from the list quick action', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'چت مستقیم با سارا محمدی' }));
    expect(openTelegramUrlMock).toHaveBeenCalledWith('https://t.me/sara_m');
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

    const money = await screen.findByText(formatMoney(900_000, 'IRT', 'fa'));
    expect(money).toHaveClass('tabular-nums');
    expect(screen.getByText(`#${formatOrderCode(ORDER_ID, 1103, 'fa')}`)).toBeInTheDocument();
    expect(
      screen.getByText(`${formatNumber(1, 'fa')} سفارش`),
    ).toBeInTheDocument();
  });

  it('never prints the raw Telegram id field or its Latin digits', async () => {
    const user = userEvent.setup();
    mockApi();
    renderPage();

    const profileButtons = await screen.findAllByRole('button', { name: 'پروفایل' });
    await user.click(profileButtons[0] as HTMLElement);
    await screen.findByRole('link', { name: 'چت مستقیم در تلگرام' });

    const text = document.body.textContent ?? '';
    expect(text).not.toContain('telegram_id');
    expect(text).not.toContain('telegramUserId');
    expect(text).not.toContain(String(CUSTOMER_TELEGRAM_ID));
    // The friendly label carries the value in Persian digits instead.
    expect(text).toContain('آیدی تلگرام');
    expect(text).toContain(formatNumber(CUSTOMER_TELEGRAM_ID, 'fa', { useGrouping: false }));
  });

  it('renders an announced skeleton list while the customers load', () => {
    getMock.mockImplementation(() => new Promise(() => {}) as never);
    renderPage();

    const status = screen.getByRole('status', { name: 'در حال بارگذاری...' });
    expect(status).toHaveAttribute('aria-busy', 'true');
  });
});
