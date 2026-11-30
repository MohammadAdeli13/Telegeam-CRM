import { useQuery } from '@tanstack/react-query';
import { ShoppingBag, ShoppingCart, Store } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router';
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
import { ErrorState, LoadingState } from '@/shared/ui/state-views';
import { ToolbarControls } from '@/shared/ui/toolbar-controls';
import { useStorefrontCart } from './cart-context';
import { StorefrontCartProvider } from './StorefrontCartProvider';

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
  const { totalCount } = useStorefrontCart();
  const lang = normalizeLanguage(i18n.language);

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
  const formatBadge = (count: number) =>
    count > 99 ? `${formatNumber(99, lang)}+` : formatNumber(count, lang);

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
      >
        {t('app.skipToContent')}
      </a>

      <header className="safe-top sticky top-0 z-20 border-b border-border bg-surface/95 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2.5">
          {/*
           * Minimal brand header (ADR-0004 §3.2): the shop name is the only shop
           * text in the chrome. The shop address is never rendered, and the icon is
           * decorative because the name sits next to it.
           */}
          <Link
            to={shop ? `/s/${shopSlug}` : '/auth'}
            className="flex min-w-0 flex-1 items-center gap-2.5"
          >
            <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-primary/15 text-primary">
              {shop?.logoUrl ? (
                <img src={shop.logoUrl} alt="" className="size-full object-cover" />
              ) : (
                <Store className="size-5" aria-hidden="true" />
              )}
            </span>
            <p className="type-display truncate text-foreground">
              {shop ? shop.name : t('app.name')}
            </p>
          </Link>

          {/* Desktop header navigation — the mobile bottom bar owns the same entries. */}
          {shop ? (
            <nav aria-label={t('storefront.nav.label')} className="hidden items-center gap-1 lg:flex">
              {navItems.map(({ to, end, key, icon: Icon, badge }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    cn(
                      'inline-flex min-h-11 items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors',
                      isActive
                        ? 'bg-primary/15 text-primary'
                        : 'text-muted-foreground hover:bg-surface-elevated hover:text-foreground',
                    )
                  }
                >
                  <Icon className="size-4" aria-hidden="true" />
                  <span>{t(key)}</span>
                  {badge > 0 ? (
                    <span className="tabular-nums inline-flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[11px] font-bold text-primary-foreground">
                      {formatBadge(badge)}
                    </span>
                  ) : null}
                </NavLink>
              ))}
            </nav>
          ) : null}

          <div className="shrink-0">
            <ToolbarControls />
          </div>
        </div>
      </header>

      <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-4 pt-4 pb-28 lg:pb-10">
        {shopQuery.isLoading ? (
          <LoadingState rows={3} />
        ) : shopQuery.isError ? (
          <ErrorState onRetry={() => void shopQuery.refetch()} />
        ) : shop === null ? (
          <div className="mx-auto max-w-lg py-6">
            <ErrorState
              title={t('storefront.shopNotFoundTitle')}
              message={t('storefront.shopNotFoundDesc')}
              action={
                <Button asChild>
                  <Link to="/auth">{t('storefront.backHome')}</Link>
                </Button>
              }
            />
          </div>
        ) : shop ? (
          <Outlet context={shop} />
        ) : null}
      </main>

      {/* Mobile bottom tab bar */}
      {shop ? (
        <nav
          aria-label={t('storefront.nav.label')}
          className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface/95 backdrop-blur-sm lg:hidden"
        >
          <ul className="mx-auto grid max-w-3xl grid-cols-3">
            {navItems.map(({ to, end, key, icon: Icon, badge }) => (
              <li key={to}>
                <NavLink
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    cn(
                      'relative flex min-h-14 flex-col items-center justify-center gap-1 px-2 py-1.5 text-xs font-medium transition-colors',
                      isActive ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                    )
                  }
                >
                  <span className="relative">
                    <Icon className="size-5" aria-hidden="true" />
                    {badge > 0 ? (
                      <span className="tabular-nums absolute -top-1.5 -end-2.5 flex min-w-4.5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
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
    </div>
  );
}
