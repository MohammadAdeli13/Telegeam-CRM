import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RequirePermission } from '@/features/auth/RequirePermission';
import type { AuthContextValue } from '@/features/auth/auth-context';
import type { StoredSession, TenantSummary } from '@/shared/api/session';
import type { TelegramEnvironment } from '@/shared/lib/telegram';
import '@/shared/lib/i18n';
import { setAppLanguage } from '@/shared/lib/i18n';

/**
 * v0.8.0 §7.2 last row + §8.4 F7 — `RequirePermission` is the direct-URL fallback
 * for a staff member who types a route whose code he does not hold.
 *
 * Every assertion here is about the *fail-closed* rule (§7.2): an empty array, an
 * absent field (a pre-wave session, a shape the API has not filled yet) and an
 * unknown code all deny, and only `MerchantOwner` passes before the array is
 * consulted (§2.4 step 3). The panel is the shipped in-shell card — a heading, a
 * one-line reason, one CTA to the dashboard — never a redirect, a blank screen or
 * a 404 (§1069). The copy comes from the EAGER bundles (`merchant.noAccess.*`),
 * which is the point of the entry-budget fix: this component ships in the entry
 * chunk and must not pull the lazy v080 overlay with it (§7.4).
 */

const { auth } = vi.hoisted(() => ({ auth: { current: null as unknown } }));

vi.mock('@/features/auth/auth-context', () => ({
  useAuth: () => auth.current,
}));

const TELEGRAM: TelegramEnvironment = {
  inTelegram: true,
  initDataRaw: 'query_id=AAH&hash=deadbeef',
  startParam: null,
  colorScheme: 'dark',
  userLanguageCode: 'fa',
};

function tenant(role: string, permissions: string[], isExpired = false): TenantSummary {
  return {
    id: '00000000-0000-4000-8000-000000000002',
    slug: 'noor-gallery',
    name: 'گالری نور',
    role,
    defaultLanguage: 'fa',
    currency: 'IRT',
    logoUrl: null,
    defaultProductImageUrl: null,
    miniAppUrl: 'https://t.me/example_bot/shop?startapp=shop_noor-gallery',
    permissions,
    accessExpiresAtUtc: null,
    isExpired,
  };
}
function setMembership(activeTenant: TenantSummary | null) {
  const session: StoredSession = {
    accessToken: 'header.payload.signature-for-tests',
    expiresAt: '2099-01-01T00:00:00Z',
    user: {
      id: '00000000-0000-4000-8000-000000000001',
      telegramUserId: 100000001,
      username: 'noor_staff',
      firstName: 'Noor',
      lastName: null,
      languageCode: 'fa',
    },
    tenants: activeTenant ? [activeTenant] : [],
    activeTenant,
  };

  auth.current = {
    status: 'authenticated',
    session,
    telegram: TELEGRAM,
    authError: null,
    signInWithInitData: vi.fn(),
    switchTenant: vi.fn(),
    refreshSessionAfterShopCreated: vi.fn(),
    updateActiveTenant: vi.fn(),
    signOut: vi.fn(),
  } satisfies AuthContextValue;
}

function renderGuarded(code: 'orders.read' | 'products.manage' = 'orders.read') {
  return render(
    <MemoryRouter initialEntries={['/merchant/orders']}>
      <Routes>
        <Route
          path="/merchant/orders"
          element={
            <RequirePermission code={code}>
              <div>orders-body</div>
            </RequirePermission>
          }
        />
        <Route path="/merchant" element={<div>dashboard-body</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

const NO_ACCESS_TITLE = 'دسترسی به این بخش باز نیست';
const NO_ACCESS_REASON =
  'نقش شما در این فروشگاه اجازه دیدن این صفحه را ندارد. اگر به آن نیاز دارید، از مالک فروشگاه بخواهید دسترسی را بدهد.';
const DASHBOARD_CTA = 'داشبورد';

function expectDenied() {
  expect(screen.queryByText('orders-body')).toBeNull();
  expect(screen.getByRole('heading', { name: NO_ACCESS_TITLE })).toBeInTheDocument();
  expect(screen.getByText(NO_ACCESS_REASON)).toBeInTheDocument();
  const link = screen.getByRole('link', { name: DASHBOARD_CTA });
  expect(link).toHaveAttribute('href', '/merchant');
}

describe('RequirePermission (v0.8.0 §7.2 / §8.4 F7)', () => {
  beforeEach(() => {
    auth.current = null;
    setAppLanguage('fa', { explicit: false });
  });

  it('denies an empty permission array and renders the in-shell panel instead of the page', () => {
    setMembership(tenant('MerchantStaff', []));

    renderGuarded();

    expectDenied();
  });

  it('denies an absent permissions field rather than assuming access', () => {
    const legacyTenant = tenant('MerchantStaff', []);
    delete (legacyTenant as { permissions?: string[] }).permissions;
    setMembership(legacyTenant);

    renderGuarded();

    expectDenied();
  });

  it('denies an unknown code — the array is an exact allow-list, not a prefix or case match', () => {
    setMembership(tenant('MerchantStaff', ['orders.manage', 'orders.Read', 'orders.read.all']));

    renderGuarded('orders.read');

    expectDenied();
  });

  it('denies an unauthenticated session (no active tenant)', () => {
    setMembership(null);

    renderGuarded();

    expectDenied();
  });

  it('shows localized expired-access guidance even when the membership has the required code', () => {
    setMembership(tenant('MerchantStaff', ['orders.read'], true));

    renderGuarded();

    expect(screen.queryByText('orders-body')).toBeNull();
    expect(
      screen.getByText(
        'دسترسی شما به این فروشگاه منقضی شده است. از مالک فروشگاه بخواهید دسترسی را تمدید کند یا فروشگاه دیگری انتخاب کنید.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: DASHBOARD_CTA })).toHaveAttribute('href', '/merchant');
  });

  it('passes a staff member holding exactly the code through to the children', () => {
    setMembership(tenant('MerchantStaff', ['orders.manage', 'orders.read']));

    renderGuarded('orders.read');

    expect(screen.getByText('orders-body')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: NO_ACCESS_TITLE })).toBeNull();
  });

  it('passes the owner through an empty code array (§2.4 step 3: Role wins before the array)', () => {
    setMembership(tenant('MerchantOwner', []));

    renderGuarded('orders.read');

    expect(screen.getByText('orders-body')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: NO_ACCESS_TITLE })).toBeNull();
  });

  it('gates per code: the same staff member is allowed one route and denied the next', () => {
    setMembership(tenant('MerchantStaff', ['orders.read']));

    const view = renderGuarded('products.manage');
    expectDenied();
    view.unmount();

    renderGuarded('orders.read');
    expect(screen.getByText('orders-body')).toBeInTheDocument();
  });

  it('names its section for a screen reader and sends the CTA to the dashboard tab', async () => {
    setMembership(tenant('MerchantStaff', []));
    const user = userEvent.setup();

    renderGuarded();

    // `<section aria-labelledby>` is a named region, so the denial is not just
    // visual: a screen reader announces "دسترسی به این بخش باز نیست، region".
    expect(screen.getByRole('region', { name: NO_ACCESS_TITLE })).toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: DASHBOARD_CTA }));

    expect(screen.getByText('dashboard-body')).toBeInTheDocument();
    expect(screen.queryByText('orders-body')).toBeNull();
  });
});
