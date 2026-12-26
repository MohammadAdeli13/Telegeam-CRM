import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ExternalLink,
  Heart,
  Info,
  Menu,
  PackageSearch,
  Send,
  ShoppingBag,
  ShoppingCart,
  Store,
  type IconComponent,
} from '@/shared/ui/icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router';
import {
  buildMiniAppLink,
  getMiniAppBaseLink,
  setMiniAppBaseLink,
} from '@/app/tma-entry';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import {
  hasExplicitLanguagePreference,
  normalizeLanguage,
  setAppLanguage,
} from '@/shared/lib/i18n';
import { isInsideTelegram, syncTelegramBackButton } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { ErrorState, LoadingState } from '@/shared/ui/state-views';
import { ToolbarControls } from '@/shared/ui/toolbar-controls';
import { useStorefrontCart } from './cart-context';
import { OpenInTelegramPage } from './OpenInTelegramPage';
import { StorefrontCartProvider } from './StorefrontCartProvider';
import { useFavoriteShop } from './wishlist';
// The v0.3.5-a copy (`storefront.webMode.*`) ships with this chunk, not the shell.
import '@/shared/lib/i18n-v035a';
// v0.6.0 copy (`storefront.shopSave.*`, digital delivery) ships with this chunk.
import '@/shared/lib/i18n-v060';
import type { components } from '@/types/api';

type StorefrontShopDto = components['schemas']['StorefrontShopDto'];

/**
 * The shop DTO as the contract generates it. v0.3.5-a carries
 * `allowPublicWebCatalog` on `GET /storefront/{shopSlug}` (required, `@default false`),
 * so web mode reads the generated field directly — no local widening remains.
 */
export type StorefrontShop = StorefrontShopDto;

/** The shop DTO a browser visitor is allowed to read (ADR-0015 §3.3). */
export interface StorefrontWebContext {
  /** `true` = browser visitor of an opted-in shop: read-only catalog (ADR-0015 §4). */
  webMode: boolean;
  /** Shop-level Telegram deep link, or `null` until `/public/config` answers. */
  orderInTelegramHref: string | null;
  /**
   * v0.6.0 §1 — `true` only for an authenticated in-Telegram session. Pages read
   * this off the outlet context instead of calling `useAuth` themselves: the shell
   * already resolved the session, and a page that mounts without the provider (the
   * catalogue's own tests do exactly that) must not throw.
   */
  wishlistEnabled: boolean;
  /**
   * v0.4.1 §D-BIS-2 — `true` only while an in-Telegram session is still resolving
   * (`status === 'bootstrapping'`, no session yet). The PDP turns this into a
   * *disabled bell with an explanation* instead of a tap that silently no-ops, and
   * it stays a distinct state from public web (no account, no notification target).
   */
  wishlistPending?: boolean;
}

/**
 * ADR-0015 §3.2/§4: a browser visitor of a shop that has *not* opted into the web
 * catalog answers `401 telegram_auth_required`. That is not a failure — it is the
 * flag-off path, and the shell renders the exact lock screen the gate renders.
 */
class StorefrontAccessDeniedError extends Error {}

/**
 * `/api/v1/public/config` is not in the generated types yet (the file is owned by
 * LANE-B), so the path is typed through the same client instance.
 */
const getPublicConfig = apiClient.GET as unknown as (
  path: '/api/v1/public/config',
) => Promise<{ data?: { miniAppBaseLink: string | null } | null }>;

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

/** One bottom-tab / menu row: an in-app route, or the Telegram app itself. */
type NavEntry =
  | {
      kind: 'route';
      to: string;
      end: boolean;
      label: string;
      icon: IconComponent;
      badge: number;
      /**
       * v0.6.0 §11.4 — the four-tab bar needs labels that fit a 90 px cell at
       * 360 px (`سفارش‌ها`, not `سفارش‌های من`), while the menu sheet keeps the
       * longer, unchanged v0.4.0 wording. `undefined` = one label for both.
       */
      tabLabel?: string;
    }
  | { kind: 'telegram'; href: string; label: string; icon: IconComponent };

/**
 * Storefront chrome (DESIGN_SPEC §4 fixed bars, §5 sticky chrome = `z-30`).
 *
 * One row, exactly like `templates/storefront-header.ref.tsx`: logo + shop name
 * (start) · language and theme controls · menu trigger (end). There is never a
 * second toolbar. Search is not part of the chrome any more — the catalog page
 * owns its own search field and the `?q=` URL state it writes; the desktop row
 * keeps a cart entry because the bottom tab bar is phone-only.
 *
 * v0.3.5-a adds the **web mode** branch (ADR-0015 §4). When the visitor is *not*
 * inside Telegram and the shop's `allowPublicWebCatalog` is on, the chrome keeps
 * the same two bars but the navigation changes: no cart, no orders, no badge —
 * shop / about / open-in-Telegram instead, and one slim banner above `main`. Every
 * buy action becomes a deep link built by `app/tma-entry.ts`. In Telegram the
 * markup is byte-identical to v0.3.0-c.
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
  const { session, status: authStatus } = useAuth();
  const { totalCount } = useStorefrontCart();
  const lang = normalizeLanguage(i18n.language);

  const [menuOpen, setMenuOpen] = useState(false);
  // Frozen for the session: the WebView identity cannot change after mount.
  const [insideTelegram] = useState(() => isInsideTelegram());
  const [telegramBaseLink, setTelegramBaseLinkState] = useState<string | null>(() =>
    getMiniAppBaseLink(),
  );

  // Navigating always dismisses the menu overlay.
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  const shopQuery = useQuery({
    queryKey: ['storefront-shop', shopSlug],
    staleTime: 0,
    refetchOnWindowFocus: true,
    enabled: Boolean(shopSlug),
    queryFn: async () => {
      const { data, error, response } = await apiClient.GET('/api/v1/storefront/{shopSlug}', {
        params: { path: { shopSlug } },
      });
      if (response.status === 401) {
        throw new StorefrontAccessDeniedError('telegram_auth_required');
      }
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

  /** ADR-0015 §4 — the browser branch exists only for an opted-in shop. */
  const webMode = !insideTelegram && shopQuery.data?.allowPublicWebCatalog === true;

  /**
   * v0.6.0 §3 — «ذخیره این فروشگاه». Public web and a signed-out browser never
   * touch `/favorites`: the summary is requested only for an in-Telegram session,
   * and the same hook owns the optimistic write for the menu row.
   */
  const favoriteShop = useFavoriteShop(shopSlug, Boolean(session) && !webMode);
  /** The menu row exists only where the write is legal. */
  const showShopSave = Boolean(session) && !webMode;
  /**
   * v0.4.1 §D-BIS-2 — in Telegram, not web mode, and the initData sign-in has not
   * answered yet. Distinct from both `showShopSave` (write legal) and web mode (no
   * account at all): the PDP shows a disabled bell plus its reason, never a control
   * whose tap is swallowed by the `enabled` guard.
   */
  const wishlistPending = insideTelegram && !webMode && !session && authStatus === 'bootstrapping';

  /**
   * Deep links are deployment configuration, never a literal: `/public/config` is
   * the only source of the base link, and `app/tma-entry.ts` is the only builder.
   * The query is inert in Telegram, so the Mini App makes exactly zero extra calls.
   */
  const configQuery = useQuery({
    queryKey: ['public-config'],
    enabled: webMode,
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: async () => {
      const { data } = await getPublicConfig('/api/v1/public/config');
      return data ?? null;
    },
  });

  useEffect(() => {
    if (!webMode || !configQuery.data) {
      return;
    }
    setMiniAppBaseLink(configQuery.data.miniAppBaseLink);
    setTelegramBaseLinkState(getMiniAppBaseLink());
  }, [webMode, configQuery.data]);

  const orderInTelegramHref: string | null = webMode
    ? (telegramBaseLink ? buildMiniAppLink(shopSlug) : null)
    : null;

  const shop = shopQuery.data;
  const cartLabel =
    totalCount > 0
      ? t('storefront.cartAriaLabel', { count: totalCount })
      : t('storefront.nav.cart');
  const formatBadge = (count: number) => (count > 99 ? '99+' : formatNumber(count, lang));

  const routeEntry = (
    to: string,
    end: boolean,
    label: string,
    icon: IconComponent,
    badge = 0,
    tabLabel?: string,
  ): NavEntry => ({ kind: 'route', to, end, label, icon, badge, tabLabel });

  /**
   * One navigation source of truth for the tab bar and the menu sheet. Web mode
   * drops cart/orders entirely (they need `initData`) and collapses the buy action
   * into the Telegram link, so a browser visitor can never reach a 401 screen.
   *
   * v0.6.0 §11.4 — in Telegram the bar is four tabs. `tabLabel` is the short form
   * that survives a 90 px cell at 360 px; the menu keeps the v0.4.0 wording, so no
   * existing copy key changes meaning. The Saved badge is the wishlist count from
   * `/favorites/summary` — the same query the menu row writes.
   */
  const navItems: NavEntry[] = webMode
    ? [
        routeEntry(`/s/${shopSlug}`, true, t('storefront.nav.shop'), Store),
        routeEntry(`/s/${shopSlug}/about`, false, t('storefront.nav.about'), Info),
        ...(orderInTelegramHref
          ? [
              {
                kind: 'telegram' as const,
                href: orderInTelegramHref,
                label: t('storefront.webMode.openInTelegram'),
                icon: Send,
              },
            ]
          : []),
      ]
    : [
        routeEntry(`/s/${shopSlug}`, true, t('storefront.nav.shop'), Store, 0, t('storefront.tabs.shop')),
        routeEntry(
          `/s/${shopSlug}/favorites`,
          false,
          t('storefront.favorites.title'),
          Heart,
          favoriteShop.count,
          t('storefront.tabs.saved'),
        ),
        routeEntry(
          `/s/${shopSlug}/cart`,
          false,
          t('storefront.nav.cart'),
          ShoppingCart,
          totalCount,
          t('storefront.tabs.cart'),
        ),
        routeEntry(
          `/s/${shopSlug}/orders`,
          false,
          t('storefront.nav.orders'),
          ShoppingBag,
          0,
          t('storefront.tabs.orders'),
        ),
      ];

  /**
   * The sheet carries every destination, including About & Support (W3-5) — which
   * stays out of the phone tab bar because a fourth tab crowds a 360 px viewport.
   * In web mode About is already a tab, so the sheet mirrors the bar exactly.
   */
  const menuItems: NavEntry[] = webMode
    ? navItems
    : [
        ...navItems,
        routeEntry(`/s/${shopSlug}/about`, false, t('storefront.nav.about'), Info),
      ];

  if (shopQuery.error instanceof StorefrontAccessDeniedError) {
    // Flag off: the exact lock screen the gate renders. No chrome, no data.
    return (
      <OpenInTelegramPage
        pathname={location.pathname}
        onRecheck={() => {
          void shopQuery.refetch();
        }}
      />
    );
  }

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
      >
        {t('app.skipToContent')}
      </a>

      {/* §5 sticky chrome. One row: brand · language/theme · cart (desktop) · menu.
          Search lives on the catalog page itself, so the header carries no search
          control and no cart icon on the phone (the bottom tab bar owns that). */}
      <header className="sticky top-0 z-30 border-b border-border bg-card pt-[var(--app-safe-top)]">
        <div className="mx-auto flex h-14 w-full max-w-md items-center justify-between gap-2 px-4 lg:max-w-3xl">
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

          <div className="flex shrink-0 items-center gap-1">
            <ToolbarControls />

            {/* The bottom tab bar is phone-only, so desktop keeps a cart entry here.
                Web mode has no cart: the same slot opens the shop in Telegram. */}
            {webMode ? (
              orderInTelegramHref ? (
                <a
                  href={orderInTelegramHref}
                  rel="noopener noreferrer"
                  aria-label={t('storefront.webMode.openInTelegram')}
                  data-testid="web-order-desktop"
                  className="relative hidden size-11 shrink-0 items-center justify-center rounded-control text-foreground transition-colors duration-150 hover:bg-muted motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card lg:flex"
                >
                  <Send className="size-5" strokeWidth={1.75} aria-hidden="true" />
                </a>
              ) : null
            ) : (
              <>
                <Link
                  to={`/s/${shopSlug}/cart`}
                  aria-label={cartLabel}
                  className="relative hidden size-11 shrink-0 items-center justify-center rounded-control text-foreground transition-colors duration-150 hover:bg-muted motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card lg:flex"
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
              </>
            )}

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
        </div>
      </header>

      {/* ADR-0015 §4 — the one web-mode affordance in the chrome: a slim, muted
          strip (no brand blue) that says where the buy action lives. */}
      {webMode ? (
        <div
          data-testid="storefront-web-banner"
          className="border-b border-border bg-muted"
        >
          <p className="mx-auto w-full max-w-md px-4 py-2 text-caption text-muted-foreground lg:max-w-3xl">
            {t('storefront.webMode.banner')}
          </p>
        </div>
      ) : null}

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
        className="mx-auto w-full max-w-full min-w-0 flex-1 overflow-x-clip px-4 pt-4 pb-28 lg:max-w-3xl lg:pb-10"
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
          <Outlet
            context={
              {
                ...shop,
                webMode,
                orderInTelegramHref,
                wishlistEnabled: showShopSave,
                wishlistPending,
              } satisfies StorefrontShop & StorefrontWebContext
            }
          />
        ) : null}
      </main>

      {/* Mobile bottom tab bar — the primary navigation on 360–375 px. */}
      {shop ? (
        <nav
          aria-label={t('storefront.nav.label')}
          className="safe-bottom fixed inset-x-0 bottom-0 z-30 w-full max-w-full border-t border-border bg-card lg:hidden"
        >
          <ul
            className={cn(
              'mx-auto grid max-w-md',
              // v0.6.0 §11.4 — four tabs in Telegram, three in the browser.
              webMode ? 'grid-cols-3' : 'grid-cols-4',
            )}
          >
            {navItems.map((entry) => (
              <li key={entry.label} className="min-w-0">
                {entry.kind === 'route' ? (
                  <NavLink
                    to={entry.to}
                    end={entry.end}
                    className={({ isActive }) =>
                      cn(
                        'relative flex min-h-14 flex-col items-center justify-center gap-1 px-2 py-1.5 text-caption font-medium transition-colors duration-150 motion-reduce:transition-none',
                        isActive ? 'text-primary-text' : 'text-muted-foreground hover:text-foreground',
                      )
                    }
                  >
                    <span className="relative inline-flex size-6 items-center justify-center">
                      <entry.icon className="size-5" strokeWidth={1.75} aria-hidden="true" />
                      {entry.badge > 0 ? (
                        <span
                          aria-hidden="true"
                          className="absolute -end-2 top-0 flex min-h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold leading-none tabular-nums text-primary-foreground"
                        >
                          {formatBadge(entry.badge)}
                        </span>
                      ) : null}
                    </span>
                    <span className="min-w-0 text-center">{entry.tabLabel ?? entry.label}</span>
                  </NavLink>
                ) : (
                  <a
                    href={entry.href}
                    rel="noopener noreferrer"
                    data-testid="web-order-tab"
                    className="relative flex min-h-14 flex-col items-center justify-center gap-1 px-2 py-1.5 text-caption font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground motion-reduce:transition-none"
                  >
                    <span className="relative inline-flex size-6 items-center justify-center">
                      <entry.icon className="size-5" strokeWidth={1.75} aria-hidden="true" />
                    </span>
                    <span>{entry.label}</span>
                  </a>
                )}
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
      >
        <nav aria-label={t('storefront.nav.label')} className="flex flex-col gap-1">
          {menuItems.map((entry) =>
            entry.kind === 'route' ? (
              <NavLink
                key={entry.label}
                to={entry.to}
                end={entry.end}
                onClick={() => {
                  setMenuOpen(false);
                }}
                className={menuRowClass}
              >
                <entry.icon className="size-5" strokeWidth={1.75} aria-hidden="true" />
                <span className="flex-1">{entry.label}</span>
                {entry.badge > 0 ? (
                  <span className="tabular-nums text-caption font-semibold">
                    {formatBadge(entry.badge)}
                  </span>
                ) : null}
              </NavLink>
            ) : (
              <a
                key={entry.label}
                href={entry.href}
                rel="noopener noreferrer"
                onClick={() => {
                  setMenuOpen(false);
                }}
                className="flex min-h-11 items-center gap-3 rounded-control px-3 text-body font-medium text-foreground transition-colors duration-150 hover:bg-muted motion-reduce:transition-none"
              >
                <entry.icon className="size-5" strokeWidth={1.75} aria-hidden="true" />
                <span className="flex-1">{entry.label}</span>
                <ExternalLink className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              </a>
            ),
          )}
        </nav>

        {/*
          ADR-0020 §2 §2.1.1 / v0.4.1 §B — no palette or theme entry lives in this
          sheet. The theme affordance is the single light ⇄ dark toggle that
          `ToolbarControls` renders in this header (and in the merchant panel), so
          it applies to every screen instead of only the screens a shopper opens
          this sheet on. The retired `contrast` mode is unreachable from the UI.
        */}

        {/*
          v0.6.0 §3 — «ذخیره این فروشگاه». A control, not a destination, so it
          sits behind the same hairline as the theme picker and does not close the
          sheet: the optimistic heart has to stay visible. Hidden in public web and
          for a signed-out browser, where `/favorites` must never be called.
        */}
        {showShopSave ? (
          <div className="mt-1 border-t border-border pt-1">
            <button
              type="button"
              aria-pressed={favoriteShop.isSaved}
              aria-label={
                favoriteShop.isSaved ? t('storefront.shopSave.remove') : t('storefront.shopSave.add')
              }
              onClick={favoriteShop.toggle}
              className="flex min-h-11 w-full items-center gap-3 rounded-control px-3 text-start transition-colors duration-150 hover:bg-muted motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Heart
                className={cn('size-5 shrink-0', favoriteShop.isSaved && 'text-destructive')}
                strokeWidth={1.75}
                fill={favoriteShop.isSaved ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">
                <span className="block text-body font-medium text-foreground">
                  {favoriteShop.isSaved
                    ? t('storefront.shopSave.remove')
                    : t('storefront.shopSave.add')}
                </span>
                <span className="mt-0.5 block text-caption text-muted-foreground">
                  {t('storefront.shopSave.description')}
                </span>
              </span>
            </button>
            {favoriteShop.failure ? (
              <p role="status" aria-live="polite" className="px-3 pt-1 text-caption text-destructive">
                {t('storefront.shopSave.failed')}
              </p>
            ) : null}
          </div>
        ) : null}
      </ModalDialog>
    </div>
  );
}
