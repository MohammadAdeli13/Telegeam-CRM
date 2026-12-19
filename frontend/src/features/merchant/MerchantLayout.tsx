import {
  ChevronDown,
  ExternalLink,
  LayoutDashboard,
  Package,
  Settings,
  ShoppingBag,
  Store,
  Users,
} from '@/shared/ui/icons';
import type { IconComponent } from '@/shared/ui/icons';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, NavLink, Outlet } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { usePermissions, type PermissionCode } from '@/features/auth/permissions';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { formatNumber, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { ToolbarControls } from '@/shared/ui/toolbar-controls';

/**
 * TASKS.md row 3.1 (shell) — grouped, mobile-first merchant shell.
 *
 * The header carries the shop identity only: `name` over `slug` beside the logo.
 * The current page/section name is never printed in the chrome (the page renders
 * its own `h1`), so the two surfaces cannot disagree about where the merchant is.
 * Groups exist for the desktop sidebar, while the bottom bar stays a single flat
 * five-item row.
 *
 * ADR chunk 4 §4.2 L1 — both surfaces render their links through ONE
 * `MerchantNavLink`, so the active-state affordance (`aria-current="page"`, emitted
 * by `NavLink` itself) can never drift between desktop and mobile again.
 */

interface NavItem {
  to: string;
  end: boolean;
  key: string;
  icon: IconComponent;
  /**
   * v0.8.0 §7.2 — the code that must be held for the tab to be painted. Absent
   * means "always shown": the dashboard and the settings hub are the two
   * destinations every membership may open (settings filters its own sections).
   * Hiding is cosmetic — the route gate and the API are the real authority.
   */
  code?: PermissionCode;
}

interface NavGroup {
  key: string;
  items: NavItem[];
}

const DASHBOARD_ITEM: NavItem = {
  to: '/merchant',
  end: true,
  key: 'merchant.nav.dashboard',
  icon: LayoutDashboard,
};

const NAV_GROUPS: NavGroup[] = [
  {
    key: 'merchant.nav.groupOverview',
    items: [DASHBOARD_ITEM],
  },
  {
    key: 'merchant.nav.groupSales',
    items: [
      {
        to: '/merchant/products',
        end: false,
        key: 'merchant.nav.products',
        icon: Package,
        code: 'products.read',
      },
      {
        to: '/merchant/orders',
        end: false,
        key: 'merchant.nav.orders',
        icon: ShoppingBag,
        code: 'orders.read',
      },
      {
        to: '/merchant/customers',
        end: false,
        key: 'merchant.nav.customers',
        icon: Users,
        code: 'customers.read',
      },
    ],
  },
  {
    key: 'merchant.nav.groupAccount',
    items: [{ to: '/merchant/settings', end: false, key: 'merchant.nav.settings', icon: Settings }],
  },
];

type NavVariant = 'desktop' | 'mobile';

const NAV_LINK_CLASS: Record<NavVariant, ({ isActive }: { isActive: boolean }) => string> = {
  desktop: ({ isActive }) =>
    cn(
      'flex min-h-11 items-center gap-3 rounded-control px-3 py-2 text-sm font-medium transition-colors',
      isActive
        ? 'bg-primary/15 text-primary-text'
        : 'text-muted-foreground hover:bg-muted hover:text-foreground',
    ),
  mobile: ({ isActive }) =>
    cn(
      'relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 px-0.5 py-1.5 transition-colors',
      isActive ? 'text-primary-text' : 'text-muted-foreground hover:text-foreground',
    ),
};

interface MerchantNavLinkProps {
  item: NavItem;
  variant: NavVariant;
  /**
   * Wave 10 B-3 — a bottom-tab counter. Rendered only when `count > 0`, so a
   * quiet shop keeps the five-tab bar byte-identical to the pre-Wave-10 bar.
   */
  badge?: { count: number; label: string; digits: string };
}

/** The one nav-link renderer mapped into both shells (L1). */
function MerchantNavLink({ item, variant, badge }: MerchantNavLinkProps) {
  const { t } = useTranslation();
  const { to, end, icon: Icon } = item;
  const label = t(item.key);
  const showBadge = badge !== undefined && badge.count > 0;

  return (
    <NavLink to={to} end={end} className={NAV_LINK_CLASS[variant]}>
      {variant === 'desktop' ? (
        <>
          <Icon className="size-4 shrink-0" aria-hidden="true" />
          <span>{label}</span>
        </>
      ) : (
        ({ isActive }) => (
          <>
            {isActive ? (
              <span
                className="absolute inset-x-4 top-0 h-0.5 rounded-full bg-primary"
                aria-hidden="true"
              />
            ) : null}
            <span>
              <Icon className="size-5" aria-hidden="true" />
            </span>
            {/* v0.8.1 §B3 — the counter is anchored to the TAB (the `relative`
                `NavLink`), not to the icon: `top-2` puts its top edge 8 px down,
                clear of the 2 px active underline at `top-0`, and `end-1.5` is a
                non-negative inset from the tab's inline end, so the pill stays
                fully inside the tab in both directions. Previously `-end-1.5`
                + `top-0` on the icon span let the pill crowd the underline and
                poke past the tab's end edge at 360/375 px. */}
            {showBadge ? (
              <span
                aria-hidden="true"
                className="absolute end-1.5 top-2 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-caption leading-none text-destructive-foreground tabular-nums"
              >
                {badge.digits}
              </span>
            ) : null}
            <span className="text-caption w-full text-center leading-tight">{label}</span>
            {showBadge ? <span className="sr-only"> {badge.label}</span> : null}
          </>
        )
      )}
    </NavLink>
  );
}

export function MerchantLayout() {
  const { t, i18n } = useTranslation();
  const { status, session } = useAuth();
  const lang = normalizeLanguage(i18n.language);
  const activeShop = session?.activeTenant;
  const tenantKey = activeShop?.id ?? 'none';

  /**
   * v0.8.0 §7.2 — one predicate, computed once, applied to one catalogue.
   *
   * `navGroups` is derived per render from the immutable `NAV_GROUPS` module
   * constant and the memoised `can` from `usePermissions()`, so no copy of
   * server state is parked in local state and the array identity churn is
   * irrelevant (it is passed straight into `.map`). The owner passes every code
   * (`can` short-circuits on `MerchantOwner`), so his five items and their order
   * are byte-identical to the pre-RBAC shell.
   */
  const { can } = usePermissions();
  const navGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.code || can(item.code)),
  })).filter((group) => group.items.length > 0);
  const navItems = navGroups.flatMap((group) => group.items);

  /** A staff membership sees fewer than five tabs: the row stays one line, never six. */
  const bottomBarStyle =
    navItems.length === 5
      ? undefined
      : { gridTemplateColumns: `repeat(${Math.max(navItems.length, 1)}, minmax(0, 1fr))` };

  /** Display-only role marker for a `MerchantStaff`. It gates nothing. */
  const showStaffBadge = activeShop?.role === 'MerchantStaff';

  /**
   * Wave 10 B-3 — the «سفارش‌ها» tab counter.
   *
   * Source: `GET /api/v1/merchant/orders?page=1&pageSize=1&status=Pending` — the
   * cheapest honest total (one row, the server's own `total`), and the exact
   * request shape + cache key MerchantOrdersPage uses for its per-status counts
   * (`['merchant', tenantKey, 'order-count', 'Pending', 'any', '']`), so on the
   * orders route the two observers share one cached number instead of paying for
   * a second request. Nothing is written to localStorage; a failed or pending
   * query simply renders no badge.
   */
  const pendingCountQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'order-count', 'Pending', 'any', ''] as const,
    enabled: status === 'authenticated' && Boolean(activeShop),
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/orders', {
        params: { query: { page: 1, pageSize: 1, status: 'Pending' } },
      });
      if (error || !data) {
        throw new Error('Failed to load pending order count');
      }
      return toNumber(data.total);
    },
  });
  const pendingCount = pendingCountQuery.data ?? 0;
  const pendingBadge =
    pendingCount > 0
      ? {
          count: pendingCount,
          digits: formatNumber(pendingCount, lang),
          label: t('merchant.dashboard.urgentCount', { count: formatNumber(pendingCount, lang) }),
        }
      : undefined;

  if (status === 'unauthenticated' || status === 'reopen_required') {
    return <Navigate to="/auth" replace />;
  }

  if (status === 'authenticated' && session && !session.activeTenant) {
    return <Navigate to={session.tenants.length === 0 ? '/onboarding' : '/auth'} replace />;
  }

  return (
    // v0.8.1 §B1 — the shell is the outer clamp: every child column is
    // width-bounded (`min-w-0 max-w-full`) and clips on the inline axis, so a wide
    // child (the Orders table) scrolls inside its own box and can never push the
    // page and the fixed bottom bar outside the WebView frame.
    <div className="flex min-h-dvh w-full max-w-full min-w-0 flex-col overflow-x-clip bg-background text-foreground lg:flex-row">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
      >
        {t('app.skipToContent')}
      </a>

      {/* Desktop persistent sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-e border-border bg-card p-4 lg:flex">
        <Link
          to="/auth"
          aria-label={t('merchant.switchShop')}
          className="mb-5 flex min-h-11 items-center justify-between gap-2 rounded-control border border-transparent p-1.5 transition-colors hover:border-border hover:bg-muted"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-control bg-primary/15 text-primary-text">
              {activeShop?.logoUrl ? (
                <img src={activeShop.logoUrl} alt="" className="size-full object-cover" />
              ) : (
                <Store className="size-5" aria-hidden="true" />
              )}
            </div>
            <p className="text-section-title min-w-0 truncate text-foreground">
              {activeShop?.name ?? t('app.name')}
            </p>
          </div>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Link>

        <nav aria-label={t('merchant.nav.ariaLabel')} className="flex flex-1 flex-col gap-4">
          {navGroups.map((group) => (
            <div key={group.key} className="space-y-1">
              <p className="text-caption px-3 text-muted-foreground">{t(group.key)}</p>
              {group.items.map((item) => (
                <MerchantNavLink key={item.to} item={item} variant="desktop" />
              ))}
            </div>
          ))}
        </nav>

        {activeShop ? (
          <Button asChild variant="outline" size="sm" className="mt-4 w-full justify-center">
            <Link to={`/s/${activeShop.slug}`}>
              <ExternalLink className="size-4" aria-hidden="true" />
              {t('merchant.previewStorefront')}
            </Link>
          </Button>
        ) : null}
      </aside>

      {/* Main area */}
      <div className="flex min-w-0 max-w-full flex-1 flex-col overflow-x-clip">
        {/* Match the storefront rhythm: `safe-top` on the bar, one h-14 row inside. */}
        <header className="safe-top sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur-sm">
          <div className="flex h-14 w-full items-center justify-between gap-2 px-4">
            {/* Shop switcher: logo + name over slug on every breakpoint. The header
                never carries the current page/section name. */}
            <Link
              to="/auth"
              aria-label={t('merchant.switchShop')}
              className="flex min-h-11 min-w-0 items-center gap-2 rounded-control pe-2 transition-colors hover:bg-muted"
            >
              <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-control bg-primary/15 text-primary-text">
                {activeShop?.logoUrl ? (
                  <img src={activeShop.logoUrl} alt="" className="size-full object-cover" />
                ) : (
                  <Store className="size-4" aria-hidden="true" />
                )}
              </div>
              {/* W4-7 — name and slug share one start-aligned column; the switcher
                  chevron is a sibling of that column, so it can never push the name
                  off its start edge. The slug's `dir="ltr"` isolate wraps only the
                  text span, never the block that carries `text-start`. */}
              <div className="flex min-w-0 items-center gap-1.5 text-start">
                <div className="min-w-0 text-start">
                  <p className="text-section-title min-w-0 truncate text-start text-foreground">
                    {activeShop?.name ?? t('app.name')}
                  </p>
                  <p className="text-caption min-w-0 truncate text-start text-muted-foreground">
                    <span dir="ltr" className="[unicode-bidi:isolate]">
                      {activeShop?.slug ?? ''}
                    </span>
                  </p>
                </div>
                {/* v0.8.0 §5.4 — display-only role marker. `shrink-0` keeps it whole
                    while the shop name (the only flexible child) truncates first, so
                    the switcher row still fits one line at 360 px. It gates nothing. */}
                {showStaffBadge ? (
                  <Badge variant="info" className="shrink-0">
                    {t('roles.MerchantStaff')}
                  </Badge>
                ) : null}
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              </div>
            </Link>

            <div className="flex min-w-0 shrink-0 items-center gap-2">
              <Button asChild variant="ghost" size="sm" className="hidden lg:inline-flex">
                <Link to="/auth">{t('merchant.switchShop')}</Link>
              </Button>
              <ToolbarControls />
            </div>
          </div>
        </header>

        <main
          id="main-content"
          className="mx-auto w-full max-w-full min-w-0 flex-1 overflow-x-clip"
        >
          {/* v0.8.1 §B1 — the reading-width cap lives on the inner box so `<main>`
              itself carries both `max-w-full` and `min-w-0` (a max-w-5xl on the
              same element would win the cascade and defeat the clamp). Padding
              moved with the cap so the 1024px box is byte-for-byte the old one. */}
          <div className="mx-auto w-full max-w-5xl min-w-0 px-4 pt-4 pb-28 lg:pb-10">
            <Outlet />
          </div>
        </main>
      </div>

      {/* Mobile bottom tab bar — five destinations or fewer, safe-area padded */}
      <nav
        aria-label={t('merchant.nav.ariaLabelMobile')}
        className="safe-bottom fixed inset-x-0 bottom-0 z-30 w-full max-w-full border-t border-border bg-card/95 backdrop-blur-sm lg:hidden"
      >
        <ul className="grid grid-cols-5" style={bottomBarStyle}>
          {navItems.map((item) => (
            <li key={item.to}>
              <MerchantNavLink
                item={item}
                variant="mobile"
                badge={item.to === '/merchant/orders' ? pendingBadge : undefined}
              />
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
