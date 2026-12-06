import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { MerchantLayout } from '@/features/merchant/MerchantLayout';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import { formatNumber } from '@/shared/lib/format';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * Wave 10 B-3 — the «سفارش‌ها» counter on the merchant bottom bar.
 *
 * Source of truth: `GET /api/v1/merchant/orders?page=1&pageSize=1&status=Pending`,
 * i.e. the server's own `total` for one `pageSize=1` row. The badge must be
 * invisible at zero, must not disturb the flat five-tab row, and must not write
 * anything to localStorage (the shell is read-only).
 */
vi.mock('@/shared/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/shared/api/client')>();
  return {
    ...actual,
    apiClient: {
      GET: vi.fn(),
      POST: vi.fn(),
      PATCH: vi.fn(),
      PUT: vi.fn(),
      DELETE: vi.fn(),
    },
  };
});

const getMock = vi.mocked(apiClient.GET);

const browserTelegramEnv = {
  inTelegram: false,
  initDataRaw: null,
  startParam: null,
  colorScheme: 'dark' as const,
  userLanguageCode: null,
};

const activeTenant = {
  id: '00000000-0000-0000-0000-000000000002',
  slug: 'noor-gallery',
  name: 'نور گالری',
  role: 'MerchantOwner',
  defaultLanguage: 'fa',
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
    languageCode: 'fa',
  },
  tenants: [activeTenant],
  activeTenant,
} as unknown as StoredSession;

function renderShell(pathname = '/merchant') {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[pathname]}>
        <Routes>
          <Route path="/merchant" element={<MerchantLayout />}>
            <Route index element={<p>dashboard-stub</p>} />
            <Route path="orders" element={<p>orders-stub</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AppProviders>,
  );
}

function mockPendingTotal(total: number) {
  getMock.mockImplementation(async () => ({
    data: { items: [], total, page: 1, pageSize: 1 },
    response: new Response(),
  }) as never);
}

beforeEach(() => {
  setAppLanguage('fa');
  clearSession();
  setSession(session);
  getMock.mockReset();
});

describe('merchant bottom-nav pending counter (Wave 10 B-3)', () => {
  it('reads the cheapest honest source and badges the orders tab', async () => {
    mockPendingTotal(7);
    renderShell();
    await screen.findByText('dashboard-stub');

    const mobileNav = screen.getByRole('navigation', { name: 'منوی پنل در موبایل' });
    // Still exactly five destinations — the counter never adds a sixth.
    expect(within(mobileNav).getAllByRole('link')).toHaveLength(5);

    await waitFor(() =>
      expect(getMock).toHaveBeenCalledWith('/api/v1/merchant/orders', {
        params: { query: { page: 1, pageSize: 1, status: 'Pending' } },
      }),
    );

    const ordersTab = within(mobileNav).getByRole('link', { name: /سفارش‌ها/ });
    expect(within(ordersTab).getByText(formatNumber(7, 'fa'))).toBeInTheDocument();
    // The visual bubble is decorative; the count travels in the accessible name.
    expect(ordersTab.textContent).toContain(
      `مورد در انتظار اقدام`,
    );
    expect(
      within(mobileNav)
        .getByRole('link', { name: /مشتریان/ })
        .textContent,
    ).not.toContain('در انتظار اقدام');
  });

  it('renders nothing at all when no order awaits action', async () => {
    mockPendingTotal(0);
    renderShell();
    await screen.findByText('dashboard-stub');
    await waitFor(() => expect(getMock).toHaveBeenCalled());

    const mobileNav = screen.getByRole('navigation', { name: 'منوی پنل در موبایل' });
    const ordersTab = within(mobileNav).getByRole('link', { name: 'سفارش‌ها' });
    expect(ordersTab.querySelector('span.rounded-full')).toBeNull();
    expect(ordersTab.textContent).not.toContain('در انتظار اقدام');
  });

  it('never persists the counter to localStorage', async () => {
    mockPendingTotal(3);
    renderShell();
    await screen.findByText('dashboard-stub');
    await waitFor(() =>
      expect(
        within(screen.getByRole('navigation', { name: 'منوی پنل در موبایل' })).getByText(
          formatNumber(3, 'fa'),
        ),
      ).toBeInTheDocument(),
    );

    // The shell is read-only for the count: no `pending`/`badge`/`count` key may appear.
    const written = Object.keys(window.localStorage).filter((key) =>
      /pending|badge|count|nav/i.test(key),
    );
    expect(written).toEqual([]);
  });
});
