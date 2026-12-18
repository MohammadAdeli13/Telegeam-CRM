import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { PERMISSION_CODES } from '@/features/auth/permissions';
import { MerchantLayout } from '@/features/merchant/MerchantLayout';
import { apiClient } from '@/shared/api/client';
import { clearSession, setSession, type StoredSession } from '@/shared/api/session';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.8.0 §7.2 — the tab bar is filtered by the membership's codes, and a
 * `MerchantStaff` gets one display-only role marker in the shop switcher.
 *
 * The assertions are made against the *rendered links* (role + `href`), never
 * against the module-level catalogue, so a regression in the predicate cannot
 * hide behind a green unit test on the constant. Every case also asserts the
 * owner's five-item order is untouched and that the bar can never grow a sixth
 * column: the RBAC filter must not reshape the shell for the person who pays
 * for it.
 *
 * Harness copied verbatim from `merchant-nav-badge.test.tsx`: the same
 * `apiClient` mock (the shell reads one `Pending` order count), the same
 * session shape through the real `setSession`, the same `AppProviders`.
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

const baseTenant = {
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

/**
 * A session whose *active* tenant carries `role` and, when given, `permissions`.
 * `permissions === undefined` models a session minted by an older client (§6.5),
 * while `[]` models a member to whom the server granted nothing — both must fail
 * closed. The result is cast to `StoredSession` exactly as the existing shell
 * tests do; `useActiveMembership()` reads only `activeTenant.role` and
 * `activeTenant.permissions` from it.
 */
function makeSession(role: string, permissions?: readonly string[]): StoredSession {
  const activeTenant = permissions === undefined ? { ...baseTenant, role } : { ...baseTenant, role, permissions };
  return {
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
}

function renderShell(pathname = '/merchant') {
  return render(
    <AppProviders telegram={browserTelegramEnv}>
      <MemoryRouter initialEntries={[pathname]}>
        <Routes>
          <Route path="/merchant" element={<MerchantLayout />}>
            <Route index element={<p>dashboard-stub</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </AppProviders>,
  );
}

/** The flat bottom bar — the surface a 360 px member actually uses. */
function mobileNav() {
  return screen.getByRole('navigation', { name: 'منوی پنل در موبایل' });
}

function tabHrefs(): string[] {
  return within(mobileNav())
    .getAllByRole('link')
    .map((link) => link.getAttribute('href') ?? '');
}

/** The owner's five destinations, in the order the shell has always shown them. */
const OWNER_TABS = [
  '/merchant',
  '/merchant/products',
  '/merchant/orders',
  '/merchant/customers',
  '/merchant/settings',
];

beforeEach(() => {
  setAppLanguage('fa');
  clearSession();
  getMock.mockReset();
  // The shell's only request: the «سفارش‌ها» counter. Zero keeps the bar quiet.
  getMock.mockImplementation(async () => ({
    data: { items: [], total: 0, page: 1, pageSize: 1 },
    response: new Response(),
  }) as never);
});

describe('merchant nav filtered by membership codes (v0.8.0 PR-2)', () => {
  it('shows the owner the identical five items, in the identical order, all enabled', async () => {
    setSession(makeSession('MerchantOwner', PERMISSION_CODES));
    renderShell();
    await screen.findByText('dashboard-stub');

    expect(tabHrefs()).toEqual(OWNER_TABS);

    const tabs = within(mobileNav()).getAllByRole('link');
    expect(tabs).toHaveLength(5);
    for (const tab of tabs) {
      // "enabled" = a real navigable anchor: an href, and no aria-disabled flag.
      expect(tab.getAttribute('href')).not.toBe('');
      expect(tab).not.toHaveAttribute('aria-disabled', 'true');
    }

    // Five columns, exactly as the pre-RBAC bar shipped — no inline override.
    const row = within(mobileNav()).getAllByRole('listitem');
    expect(row).toHaveLength(5);
    expect(mobileNav().querySelector('ul')).toHaveClass('grid-cols-5');
    expect(mobileNav().querySelector('ul')?.getAttribute('style')).toBeNull();
  });

  it('shows products to a member holding only products.read', async () => {
    setSession(makeSession('MerchantStaff', ['products.read']));
    renderShell();
    await screen.findByText('dashboard-stub');

    expect(tabHrefs()).toEqual(['/merchant', '/merchant/products', '/merchant/settings']);
    // Absent, not disabled: a tab he cannot use is not in his bar at all.
    expect(within(mobileNav()).queryByRole('link', { name: /سفارش‌ها/ })).toBeNull();
    expect(within(mobileNav()).queryByRole('link', { name: /مشتریان/ })).toBeNull();
    // Settings always stays — its sections gate themselves.
    expect(within(mobileNav()).getByRole('link', { name: 'تنظیمات' })).toBeInTheDocument();
  });

  it('shows orders and customers, and no products, to a member holding those two codes', async () => {
    setSession(makeSession('MerchantStaff', ['orders.read', 'customers.read']));
    renderShell();
    await screen.findByText('dashboard-stub');

    expect(tabHrefs()).toEqual(['/merchant', '/merchant/orders', '/merchant/customers', '/merchant/settings']);
    expect(within(mobileNav()).queryByRole('link', { name: /محصولات/ })).toBeNull();
    expect(within(mobileNav()).getByRole('link', { name: /سفارش‌ها/ })).toBeInTheDocument();
    expect(within(mobileNav()).getByRole('link', { name: /مشتریان/ })).toBeInTheDocument();
  });

  it('fails closed for an empty permissions array: only dashboard and settings remain', async () => {
    setSession(makeSession('MerchantStaff', []));
    renderShell();
    await screen.findByText('dashboard-stub');

    expect(tabHrefs()).toEqual(['/merchant', '/merchant/settings']);
  });

  it('fails closed for a session with no permissions field at all', async () => {
    setSession(makeSession('MerchantStaff'));
    renderShell();
    await screen.findByText('dashboard-stub');

    expect(tabHrefs()).toEqual(['/merchant', '/merchant/settings']);
  });

  it('renders the staff role badge once, and never for the owner', async () => {
    setSession(makeSession('MerchantStaff', ['products.read']));
    const { unmount } = renderShell();
    await screen.findByText('dashboard-stub');

    const badges = screen.getAllByText('همکار فروش');
    expect(badges).toHaveLength(1);

    // `getByText` also fails on a second match, so "exactly once" is asserted twice.
    const badge = screen.getByText('همکار فروش');
    // Display-only: a plain span inside the switcher, with the soft token variant
    // and no interactive semantics of its own.
    expect(badge.tagName).toBe('SPAN');
    expect(badge.closest('button')).toBeNull();
    expect(badge).not.toHaveAttribute('role');
    expect(badge.className).toContain('bg-info-soft');
    expect(badge.className).toContain('shrink-0');

    // It sits in the shop switcher, which stays a live link to /auth.
    const switcher = badge.closest('a');
    expect(switcher).not.toBeNull();
    expect(switcher).toHaveAttribute('aria-label', 'تغییر فروشگاه');
    expect(switcher).toHaveAttribute('href', '/auth');

    unmount();

    setSession(makeSession('MerchantOwner', PERMISSION_CODES));
    renderShell();
    await screen.findByText('dashboard-stub');
    expect(screen.queryAllByText('همکار فروش')).toHaveLength(0);
    // The badge never gates a control: the owner keeps all five tabs.
    expect(tabHrefs()).toEqual(OWNER_TABS);
  });

  it('keeps the bottom bar single-line with five or fewer columns for a staff member', async () => {
    setSession(makeSession('MerchantStaff', ['products.read']));
    renderShell();
    await screen.findByText('dashboard-stub');

    const links = within(mobileNav()).getAllByRole('link');
    expect(links.length).toBeLessThanOrEqual(5);

    const row = mobileNav().querySelector('ul');
    // Three destinations → three explicit tracks; never a sixth, never two lines.
    expect(row?.getAttribute('style')).toContain('repeat(3, minmax(0, 1fr))');
    expect(row?.getAttribute('style')).not.toContain('repeat(6');
  });
});
