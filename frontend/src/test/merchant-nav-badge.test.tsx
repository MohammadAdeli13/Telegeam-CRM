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

  it('anchors the counter clear of the active-tab underline and inside the tab (v0.8.1 §B3)', async () => {
    mockPendingTotal(7);
    renderShell('/merchant/orders');
    await screen.findByText('orders-stub');

    const mobileNav = screen.getByRole('navigation', { name: 'منوی پنل در موبایل' });
    const ordersTab = within(mobileNav).getByRole('link', { name: /سفارش‌ها/ });

    // The active tab owns the top 2 px of the link with its underline (`h-0.5`).
    const underline = ordersTab.querySelector('[class*="inset-x-4"]');
    expect(underline?.className).toContain('top-0');
    expect(underline?.className).toContain('h-0.5');

    const badge = await within(ordersTab).findByText(formatNumber(7, 'fa'));
    // jsdom has no layout, so the geometry contract is asserted on the classes:
    // the pill is anchored to the TAB (the `relative` NavLink), `top-2` = 8 px
    // clears the 2 px underline at `top-0`, and `end-1.5` is a NON-negative inset
    // from the tab's inline end — so the pill never touches the underline and
    // stays fully inside the tab, mirrored correctly under RTL/LTR. The old
    // `-end-1.5 top-0` anchor on the icon pushed the pill past the tab edge.
    expect(badge.className).toContain('top-2');
    expect(badge.className).not.toMatch(/-top-/);
    expect(badge.className).toContain('end-1.5');
    expect(badge.className).not.toMatch(/-end-/);
    expect(badge.className).not.toMatch(/-?(left|right)-/);

    const anchor = badge.parentElement as HTMLElement;
    expect(anchor).toBe(ordersTab);
    expect(anchor.className).toContain('relative');
    // The touch target and the screen-reader label are untouched by the move.
    expect(ordersTab.className).toContain('min-h-14');
    expect(ordersTab.textContent).toContain('مورد در انتظار اقدام');
  });
});
