import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  KeyRound,
  LogIn,
  PlusCircle,
  Store,
} from '@/shared/ui/icons';
import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/shared/lib/cn';
import { getDirection, normalizeLanguage } from '@/shared/lib/i18n';
import { triggerHaptic } from '@/shared/lib/telegram';
import { ErrorState, EmptyState, LoadingState } from '@/shared/ui/state-views';
import { ToolbarControls } from '@/shared/ui/toolbar-controls';
import { useAuth } from './auth-context';

/**
 * v0.8.1 §C2 — the `/auth` brand wordmark is the Latin mark in both languages.
 * It is a local constant on purpose: the global `app.name` («جرس» / JARAS) stays
 * as it is for every other surface, so nothing else churns for this screen.
 */
const AUTH_BRAND = 'JARAS';

/**
 * `/auth` — DESIGN_SPEC v1 rebuild (Chunk 1).
 *
 * Contract preserved: same routes/redirects, same three states, same handlers, the
 * ADR-0004 §3.8 progressive disclosure (storefront lookup + dev sign-in collapsed,
 * never persisted). Appearance only, plus the three owner-reported defects:
 *   (a) the tagline renders in full at 375 px (two lines, no ellipsis);
 *   (b) the sign-in icon mirrors in Persian (`rtl:rotate-180`);
 *   (c) auth failures are localized and the raw server detail stays in
 *       `data-error-detail` — never as visible English prose in `fa`.
 */
export function AuthPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { status, session, telegram, authError, signInWithInitData, switchTenant } = useAuth();
  const [shopSlug, setShopSlug] = useState('');
  const [devInitData, setDevInitData] = useState('');
  const [busyShopId, setBusyShopId] = useState<string | null>(null);
  // ADR-0004 §3.8 — storefront lookup and the dev sign-in are secondary: collapsed, never persisted.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedToggleId = useId();
  const advancedId = useId();

  const dir = getDirection(normalizeLanguage(i18n.language));
  const DirectionalArrow = dir === 'rtl' ? ArrowLeft : ArrowRight;
  // "Back" points toward the start line: right in RTL, left in LTR.
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;
  // Defect (c): the stored value is a code, so this re-translates on every render.
  const errorText = authError ? t(`auth.errors.${authError.code}`) : null;

  const handleOpenStorefront = (event: FormEvent) => {
    event.preventDefault();
    const cleaned = shopSlug.trim().toLowerCase();
    if (!cleaned) {
      return;
    }
    triggerHaptic('light');
    void navigate(`/s/${encodeURIComponent(cleaned)}`);
  };

  const handleTelegramReSignIn = async () => {
    if (!telegram.initDataRaw) {
      return;
    }
    triggerHaptic('light');
    const next = await signInWithInitData(telegram.initDataRaw);
    if (!next) {
      return;
    }
    if (next.activeTenant) {
      void navigate('/merchant', { replace: true });
    } else if (next.tenants.length === 0) {
      void navigate('/onboarding', { replace: true });
    }
  };

  const handleDevLogin = async (event: FormEvent) => {
    event.preventDefault();
    const next = await signInWithInitData(devInitData);
    if (!next) {
      return;
    }
    if (next.activeTenant) {
      void navigate('/merchant', { replace: true });
    } else if (next.tenants.length === 0) {
      void navigate('/onboarding', { replace: true });
    }
  };

  const handleSelectShop = async (tenantId: string) => {
    setBusyShopId(tenantId);
    triggerHaptic('selection');
    try {
      const updated = await switchTenant(tenantId);
      if (updated?.activeTenant) {
        void navigate('/merchant', { replace: true });
      }
    } finally {
      setBusyShopId(null);
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-lg flex-col">
      {/* §4 top app bar: h-14, sticky, card surface, one row — brand + toolbar only. */}
      <header className="safe-top sticky top-0 z-30 flex h-[calc(3.5rem+var(--app-safe-top))] shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-muted text-muted-foreground">
            <Store className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-card-title text-foreground">{AUTH_BRAND}</h1>
            {/* Defect (a): full subtitle, two lines allowed — never an ellipsis at 375 px. */}
            <p className="line-clamp-2 text-caption text-muted-foreground">{t('app.tagline')}</p>
          </div>
        </div>
        <ToolbarControls />
      </header>

      <main id="main-content" className="flex flex-1 flex-col gap-4 px-4 py-4">
        {status === 'bootstrapping' ? (
          <section aria-labelledby="auth-progress" className="space-y-4">
            <h2 id="auth-progress" className="text-section-title text-foreground">
              {t('auth.authenticating')}
            </h2>
            <LoadingState rows={2} />
          </section>
        ) : null}

        {status === 'reopen_required' ? (
          <ErrorState
            title={t('auth.reopenTitle')}
            message={t('auth.reopenDesc')}
            detail={authError?.detail}
            onRetry={telegram.initDataRaw ? () => void handleTelegramReSignIn() : undefined}
          />
        ) : null}

        {status === 'authenticated' && session ? (
          <section aria-labelledby="auth-shop-picker" className="flex flex-col gap-4">
            <Card>
              <CardHeader className="flex flex-row items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 id="auth-shop-picker" className="text-section-title text-foreground">
                    {t('auth.selectShopTitle')}
                  </h2>
                  <p className="mt-1 text-caption text-muted-foreground">
                    {t('auth.selectShopDesc')}
                  </p>
                </div>
                {session.activeTenant ? (
                  <Button asChild variant="outline" size="sm" className="shrink-0 gap-1.5">
                    <Link to="/merchant">
                      <BackIcon
                        className="size-4 text-muted-foreground"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>{t('auth.backToDashboard')}</span>
                    </Link>
                  </Button>
                ) : null}
              </CardHeader>

              {authError ? (
                <p
                  role="alert"
                  data-error-detail={authError.detail ?? undefined}
                  className="mx-4 rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-body text-destructive-soft-foreground"
                >
                  {authError.code === 'staff_access_expired'
                    ? t('errors.staff_access_expired')
                    : t(`auth.errors.${authError.code}`)}
                </p>
              ) : null}

              <div className="flex flex-col gap-4 px-4 pb-4">
                {session.tenants.length > 0 ? (
                  <ul className="flex flex-col gap-2">
                    {session.tenants.map((shop) => {
                      const isActive = session.activeTenant?.id === shop.id;
                      const roleLabel = t(`roles.${shop.role}`, { defaultValue: shop.role });
                      return (
                        <li key={shop.id}>
                          <button
                            type="button"
                            disabled={busyShopId === shop.id}
                            onClick={() => void handleSelectShop(shop.id)}
                            className={cn(
                              'flex min-h-14 w-full cursor-pointer items-center justify-between gap-3 rounded-control border border-border bg-background px-3.5 py-2.5 text-start',
                              'transition-colors duration-150 hover:bg-muted active:scale-[0.99] motion-reduce:transition-none',
                              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                              'disabled:pointer-events-none disabled:opacity-50',
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-3">
                              <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-badge bg-muted text-muted-foreground">
                                {shop.logoUrl ? (
                                  <img src={shop.logoUrl} alt="" className="size-full object-cover" />
                                ) : (
                                  <Store className="size-4" strokeWidth={1.75} aria-hidden="true" />
                                )}
                              </span>
                              <span className="min-w-0">
                                <span className="block truncate text-start text-card-title text-foreground">
                                  {shop.name}
                                </span>
                                <span className="block truncate text-start text-caption text-muted-foreground">
                                  <bdi dir="ltr">{shop.slug}</bdi>
                                </span>
                              </span>
                            </span>
                            <span className="flex shrink-0 items-center gap-2">
                              <span className="flex flex-col items-end gap-1">
                                {isActive ? (
                                  <Badge variant="success">{t('auth.activeBadge')}</Badge>
                                ) : null}
                                <Badge variant="outline">{roleLabel}</Badge>
                              </span>
                              <DirectionalArrow
                                className="size-4 text-muted-foreground"
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <EmptyState
                    embedded
                    title=""
                    description={t('auth.emptyShops')}
                    icon={<Store className="size-6" strokeWidth={1.75} aria-hidden="true" />}
                  />
                )}

                <Button
                  asChild
                  variant={session.tenants.length > 0 ? 'outline' : 'default'}
                  className="w-full"
                >
                  <Link to="/onboarding">
                    <PlusCircle className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    {t('auth.createNewShop')}
                  </Link>
                </Button>
              </div>
            </Card>
          </section>
        ) : null}

        {status === 'unauthenticated' ? (
          <section aria-labelledby="auth-entry" className="flex flex-col gap-4">
            <Card className="space-y-4">
              <CardHeader>
                <h2 id="auth-entry" className="text-section-title text-foreground">
                  {t('auth.outsideTelegramTitle')}
                </h2>
                <p className="text-caption text-muted-foreground">{t('auth.outsideTelegramDesc')}</p>
              </CardHeader>

              {errorText ? (
                <p
                  role="alert"
                  data-error-detail={authError?.detail ?? undefined}
                  className="rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-body text-destructive-soft-foreground"
                >
                  {errorText}
                </p>
              ) : null}

              {/* v0.8.1 §C1 — a failed cold start keeps the diagnostic on screen
                  and offers an explicit retry that re-runs the same POST with the
                  raw initData; the translated alert above carries the message. */}
              {errorText && telegram.initDataRaw ? (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => void handleTelegramReSignIn()}
                >
                  {t('app.retry')}
                </Button>
              ) : null}

              {telegram.initDataRaw ? (
                /* Tier-1 CTA: the only brand-blue surface on this screen. */
                <Button
                  type="button"
                  size="lg"
                  onClick={() => void handleTelegramReSignIn()}
                  className="w-full"
                >
                  <LogIn
                    className="size-4 rtl:rotate-180"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  {t('auth.signInWithTelegram')}
                </Button>
              ) : null}
            </Card>

            {/* ADR-0004 §3.8 — secondary entry points: collapsed by default, never persisted. */}
            <div className="space-y-3">
              <button
                type="button"
                id={advancedToggleId}
                aria-expanded={advancedOpen}
                aria-controls={advancedId}
                onClick={() => setAdvancedOpen((current) => !current)}
                className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border border-border bg-card px-3 text-start text-caption text-foreground transition-colors duration-150 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background motion-reduce:transition-none"
              >
                <span>{t('merchant.catalog.advancedToggle')}</span>
                <ChevronDown
                  className={cn(
                    'size-4 shrink-0 transition-transform',
                    advancedOpen && 'rotate-180',
                  )}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>

              <div
                id={advancedId}
                role="region"
                aria-labelledby={advancedToggleId}
                hidden={!advancedOpen}
                className="flex flex-col gap-4"
              >
                <Card>
                  <CardHeader>
                    <h2 className="text-card-title text-foreground">
                      {t('auth.openStorefrontTitle')}
                    </h2>
                  </CardHeader>
                  <form onSubmit={handleOpenStorefront} className="flex flex-col gap-3">
                    <div>
                      <Label htmlFor="shop-slug-input">{t('auth.shopSlugLabel')}</Label>
                      <Input
                        id="shop-slug-input"
                        dir="ltr"
                        type="text"
                        inputMode="text"
                        autoCapitalize="none"
                        spellCheck={false}
                        value={shopSlug}
                        onChange={(e) => setShopSlug(e.target.value)}
                        placeholder={t('auth.shopSlugPlaceholder')}
                        autoComplete="off"
                      />
                    </div>
                    <Button type="submit" variant="outline" className="w-full">
                      <Store className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      {t('auth.openStorefrontCta')}
                    </Button>
                  </form>
                </Card>

                {import.meta.env.DEV ? (
                  <Card>
                    <CardHeader>
                      <h2 className="flex items-center gap-2 text-card-title text-foreground">
                        <KeyRound
                          className="size-4 text-muted-foreground"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        {t('auth.devInitDataLabel')}
                      </h2>
                    </CardHeader>
                    <form onSubmit={(e) => void handleDevLogin(e)} className="flex flex-col gap-3">
                      <div>
                        <Label htmlFor="dev-init-data">{t('auth.devInitDataLabel')}</Label>
                        <Input
                          id="dev-init-data"
                          dir="ltr"
                          type="text"
                          inputMode="text"
                          autoComplete="off"
                          autoCapitalize="none"
                          spellCheck={false}
                          value={devInitData}
                          onChange={(e) => setDevInitData(e.target.value)}
                          placeholder={t('auth.devInitDataPlaceholder')}
                        />
                      </div>
                      <Button type="submit" variant="secondary" className="w-full">
                        {t('auth.devSignInCta')}
                      </Button>
                    </form>
                  </Card>
                ) : null}
              </div>
            </div>
          </section>
        ) : null}
      </main>
    </div>
  );
}
