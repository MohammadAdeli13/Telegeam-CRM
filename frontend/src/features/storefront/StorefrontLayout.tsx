import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  Info,
  Menu,
  PackageSearch,
  Search,
  ShoppingBag,
  ShoppingCart,
  Store,
  X,
} from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Link,
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import {
  hasExplicitLanguagePreference,
  normalizeLanguage,
  setAppLanguage,
} from '@/shared/lib/i18n';
import { syncTelegramBackButton } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { ErrorState, LoadingState } from '@/shared/ui/state-views';
import { ToolbarControls } from '@/shared/ui/toolbar-controls';
import { useStorefrontCart } from './cart-context';
import { StorefrontCartProvider } from './StorefrontCartProvider';

/**
 * The menu overlay's row grammar: one 44 px row per destination, active state
 * carried by the same soft-primary pair the merchant panel uses.
 *
 * W3-5 adds the About & Support entry to this list only — the bottom tab bar
 * stays at three items, because a fourth icon would crowd a 360 px viewport and
 * the About page is not a primary shopping destination.
 */
const menuRowClass = ({ isActive }: { isActive: boolean }) =>
  cn(
    'flex min-h-11 items-center gap-3 rounded-control px-3 text-body font-medium transition-colors duration-150 motion-reduce:transition-none',
    isActive ? 'bg-primary-soft text-primary-soft-foreground' : 'text-foreground hover:bg-muted',
  );

/**
 * Storefront chrome (DESIGN_SPEC §4 fixed bars, §5 sticky chrome = `z-30`).
 *
 * One row, exactly like `templates/storefront-header.ref.tsx`: logo + shop name
 * (start) · inline search that collapses to an icon button below `md` (middle) ·
 * cart with a live badge + menu trigger (end). There is never a second toolbar;
 * navigation and the theme/language controls live in the menu overlay, and the
 * mobile bottom tab bar stays the primary navigation on 360–375 px.
 *
 * Search is a URL concern only: submitting navigates to `/s/<slug>?q=<term>` and
 * the catalog page owns the query. Nothing is filtered in the layout.
 *
 * The menu overlay is `ModalDialog` — the repo's existing dialog built on the
 * single overlay arbiter (`useOverlayBehaviour`). It is deliberately not the
 * Radix `components/ui/sheet`: that primitive is not referenced by any runtime
 * import today, so adopting it adds ~12.4 kB gzip to total JS and breaks the
 * DESIGN_SPEC §7 budget (measured 298,262 B vs the 291,840 B ceiling).
 */
export function StorefrontLayout() {
  const { shopSlug = '' } = useParams();
  return (
    <StorefrontCartProvider shopSlug={shopSlug}>
      <StorefrontShell shopSlug={shopSlug} />
    </StorefrontCartProvider>
  );
}

function StorefrontShell({ shopSlug }: { shopSlug: string }) {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  const { session } = useAuth();
  const { totalCount } = useStorefrontCart();
  const lang = normalizeLanguage(i18n.language);

  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchParams] = useSearchParams();
  const queryParam = searchParams.get('q') ?? '';
  const [searchTerm, setSearchTerm] = useState(queryParam);

  // The URL is the source of truth for the search term (the catalog reads `?q=`).
  useEffect(() => {
    setSearchTerm(queryParam);
  }, [queryParam]);

  // Navigating always dismisses the menu overlay.
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  const shopQuery = useQuery({
    queryKey: ['storefront-shop', shopSlug],
    enabled: Boolean(shopSlug),
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/storefront/{shopSlug}', {
        params: { path: { shopSlug } },
      });
      if (response.status === 404) {
        return null;
      }
      if (error || !data) {
        throw new Error('Failed to load shop');
      }
      return data;
    },
  });

  useEffect(() => {
    const defaultLang = shopQuery.data?.defaultLanguage;
    if (defaultLang && !hasExplicitLanguagePreference()) {
      setAppLanguage(normalizeLanguage(defaultLang), { explicit: false });
    }
  }, [shopQuery.data?.defaultLanguage]);

  const isOrderDetail = location.pathname.includes(`/s/${shopSlug}/orders/`);
  const isProductDetail = location.pathname.includes(`/s/${shopSlug}/products/`);
  const isCart = location.pathname === `/s/${shopSlug}/cart`;
  const showBack = isOrderDetail || isProductDetail || isCart;

  /**
   * Owner/admin return path (wave 1, item 6). The role gate reads the session's
   * tenant list — the same list the merchant panel trusts — and never storage:
   * a customer, or an owner viewing *another* shop's storefront, gets nothing
   * rendered (not an empty bar, not a disabled control).
   */
  const canReturnToShopPanel = Boolean(
    session?.tenants.some(
      (tenant) =>
        tenant.slug === shopSlug &&
        (tenant.role === 'MerchantOwner' || tenant.role === 'MerchantStaff'),
    ),
  );

  useEffect(() => {
    const target = isOrderDetail ? `/s/${shopSlug}/orders` : `/s/${shopSlug}`;
    return syncTelegramBackButton(showBack, () => {
      void navigate(target);
    });
  }, [isOrderDetail, navigate, shopSlug, showBack]);

  const navItems = [
    { to: `/s/${shopSlug}`, end: true, key: 'storefront.nav.shop', icon: Store, badge: 0 },
    {
      to: `/s/${shopSlug}/cart`,
      end: false,
      key: 'storefront.nav.cart',
      icon: ShoppingCart,
      badge: totalCount,
    },
    {
      to: `/s/${shopSlug}/orders`,
      end: false,
      key: 'storefront.nav.orders',
      icon: ShoppingBag,
      badge: 0,
    },
  ] as const;

  const shop = shopQuery.data;
  const cartLabel =
    totalCount > 0
      ? t('storefront.cartAriaLabel', { count: totalCount })
      : t('storefront.nav.cart');
  const formatBadge = (count: number) => (count > 99 ? '99+' : formatNumber(count, lang));

  const handleSearchSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const term = searchTerm.trim();
    setSearchOpen(false);
    void navigate({
      pathname: `/s/${shopSlug}`,
      search: term ? `?q=${encodeURIComponent(term)}` : '',
    });
  };

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
      >
        {t('app.skipToContent')}
      </a>

      {/* §5 sticky chrome. One row: brand · search · cart · menu. */}
      <header className="safe-top sticky top-0 z-30 border-b border-border bg-card">
        <div className="mx-auto flex h-14 w-full max-w-md items-center justify-between gap-2 px-4 lg:max-w-3xl">
          {searchOpen ? (
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <form role="search" onSubmit={handleSearchSubmit} className="min-w-0 flex-1">
                <label className="relative block">
                  <span className="sr-only">{t('storefront.searchLabel')}</span>
                  <Search
                    className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    name="q"
                    autoFocus
                    autoComplete="off"
                    value={searchTerm}
                    onChange={(event) => {
                      setSearchTerm(event.target.value);
                    }}
                    placeholder={t('storefront.searchPlaceholder')}
                    className="h-11 w-full rounded-control border border-transparent bg-muted ps-10 pe-4 text-input text-foreground transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                  />
                </label>
              </form>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t('common.close')}
                onClick={() => {
                  setSearchOpen(false);
                }}
              >
                <X className="size-5" strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </div>
          ) : (
            <>
              {/* Brand: initial tile + single-line name; the initial is decorative. */}
              <Link
                to={shop ? `/s/${shopSlug}` : '/auth'}
                className="flex min-h-11 min-w-0 items-center gap-2"
              >
                <span
                  aria-hidden="true"
                  className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-control bg-primary text-body font-bold text-primary-foreground"
                >
                  {shop?.logoUrl ? (
                    <img src={shop.logoUrl} alt="" className="size-full object-cover" />
                  ) : (
                    <span>{shop ? shop.name.slice(0, 1) : <Store className="size-5" strokeWidth={1.75} />}</span>
                  )}
                </span>
                <span className="truncate text-card-title text-foreground">
                  {shop ? shop.name : t('app.name')}
                </span>
              </Link>

              {/* Inline search — desktop/tablet only; 16px input, 44px tall. */}
              <form
                role="search"
                onSubmit={handleSearchSubmit}
                className="hidden min-w-0 flex-1 justify-center md:flex"
              >
                <label className="relative block w-full max-w-sm">
                  <span className="sr-only">{t('storefront.searchLabel')}</span>
                  <Search
                    className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    name="q"
                    autoComplete="off"
                    value={searchTerm}
                    onChange={(event) => {
                      setSearchTerm(event.target.value);
                    }}
                    placeholder={t('storefront.searchPlaceholder')}
                    className="h-11 w-full rounded-control border border-transparent bg-muted ps-10 pe-4 text-input text-foreground transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                  />
                </label>
              </form>

              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('common.search')}
                  aria-expanded={searchOpen}
                  onClick={() => {
                    setSearchOpen(true);
                  }}
                  className="md:hidden"
                >
                  <Search className="size-5" strokeWidth={1.75} aria-hidden="true" />
                </Button>

                <Link
                  to={`/s/${shopSlug}/cart`}
                  aria-label={cartLabel}
                  className="relative inline-flex size-11 items-center justify-center rounded-control text-foreground transition-colors duration-150 hover:bg-muted motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                >
                  <ShoppingCart className="size-5" strokeWidth={1.75} aria-hidden="true" />
                  {totalCount > 0 ? (
                    <span
                      aria-hidden="true"
                      className="absolute -end-0.5 -top-0.5 grid min-w-5 place-items-center rounded-full bg-primary px-1 text-[10px] font-medium leading-none tabular-nums text-primary-foreground"
                    >
                      {formatBadge(totalCount)}
                    </span>
                  ) : null}
                </Link>

                {/* The badge itself is decorative; this is what announces a change. */}
                <span className="sr-only" aria-live="polite">
                  {totalCount > 0 ? cartLabel : ''}
                </span>

                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t('storefront.openMenu')}
                  aria-haspopup="dialog"
                  aria-expanded={menuOpen}
                  onClick={() => {
                    setMenuOpen(true);
                  }}
                >
                  <Menu className="size-5" strokeWidth={1.75} aria-hidden="true" />
                </Button>
              </div>
            </>
          )}
        </div>
      </header>

      {canReturnToShopPanel ? (
        <div className="border-b border-border bg-muted" data-testid="storefront-panel-return">
          <div className="mx-auto w-full max-w-md px-4 py-2 lg:max-w-3xl">
            <Button asChild variant="outline" className="w-full justify-start">
              <Link to="/merchant">
                <ArrowLeft
                  className="size-4 shrink-0 rtl:rotate-180"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span className="min-w-0 truncate">{t('storefront.backToShopPanel')}</span>
              </Link>
            </Button>
          </div>
        </div>
      ) : null}

      <main
        id="main-content"
        className="mx-auto w-full max-w-md flex-1 px-4 pt-4 pb-28 lg:max-w-3xl lg:pb-10"
      >
        {shopQuery.isLoading ? (
          <LoadingState rows={3} />
        ) : shopQuery.isError ? (
          <ErrorState onRetry={() => void shopQuery.refetch()} />
        ) : shop === null ? (
          // C2-A7: a real not-found screen — no error card, no role="alert".
          <section
            data-testid="shop-not-found"
            className="mx-auto flex max-w-md flex-col items-center gap-3 py-10 text-center"
          >
            <span className="grid size-12 place-items-center rounded-card bg-muted text-muted-foreground">
              <PackageSearch className="size-6" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <h1 className="text-page-title text-foreground">{t('storefront.shopNotFoundTitle')}</h1>
            <p className="text-body text-muted-foreground">{t('storefront.shopNotFoundDesc')}</p>
            <Button asChild>
              <Link to="/auth">{t('storefront.backHome')}</Link>
            </Button>
          </section>
        ) : shop ? (
          <Outlet context={shop} />
        ) : null}
      </main>

      {/* Mobile bottom tab bar — the primary navigation on 360–375 px. */}
      {shop ? (
        <nav
          aria-label={t('storefront.nav.label')}
          className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card lg:hidden"
        >
          <ul className="mx-auto grid max-w-md grid-cols-3">
            {navItems.map(({ to, end, key, icon: Icon, badge }) => (
              <li key={to}>
                <NavLink
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    cn(
                      'relative flex min-h-14 flex-col items-center justify-center gap-1 px-2 py-1.5 text-caption font-medium transition-colors duration-150 motion-reduce:transition-none',
                      isActive ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                    )
                  }
                >
                  <span className="relative">
                    <Icon className="size-5" strokeWidth={1.75} aria-hidden="true" />
                    {badge > 0 ? (
                      <span
                        aria-hidden="true"
                        className="absolute -end-2.5 -top-1.5 flex min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold leading-none tabular-nums text-primary-foreground"
                      >
                        {formatBadge(badge)}
                      </span>
                    ) : null}
                  </span>
                  <span>{t(key)}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      <ModalDialog
        open={menuOpen}
        onClose={() => {
          setMenuOpen(false);
        }}
        title={t('storefront.menuTitle')}
        description={shop?.name}
      >
        <nav aria-label={t('storefront.nav.label')} className="flex flex-col gap-1">
          {navItems.map(({ to, end, key, icon: Icon, badge }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={() => {
                setMenuOpen(false);
              }}
              className={menuRowClass}
            >
              <Icon className="size-5" strokeWidth={1.75} aria-hidden="true" />
              <span className="flex-1">{t(key)}</span>
              {badge > 0 ? (
                <span className="tabular-nums text-caption font-semibold">{formatBadge(badge)}</span>
              ) : null}
            </NavLink>
          ))}

          <NavLink
            to={`/s/${shopSlug}/about`}
            onClick={() => {
              setMenuOpen(false);
            }}
            className={menuRowClass}
          >
            <Info className="size-5" strokeWidth={1.75} aria-hidden="true" />
            <span className="flex-1">{t('storefront.nav.about')}</span>
          </NavLink>
        </nav>

        <div className="mt-3 flex items-center justify-between gap-3 border-t border-border pt-3">
          <span className="text-caption text-muted-foreground">{t('app.themeToggle')}</span>
          <ToolbarControls />
        </div>
      </ModalDialog>
    </div>
  );
}
