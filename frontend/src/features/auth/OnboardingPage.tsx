import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, ArrowRight, ChevronDown, Store } from '@/shared/ui/icons';
import { useEffect, useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiClient, extractProblemMessage, problemMessage, type ProblemTranslator } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { getDirection, normalizeLanguage } from '@/shared/lib/i18n';
import { pushTelegramBackButton, triggerHaptic } from '@/shared/lib/telegram';
import { Select } from '@/shared/ui/select';
import { ToolbarControls } from '@/shared/ui/toolbar-controls';
import type { components } from '@/types/api';
import { useAuth } from './auth-context';

const onboardingSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9-]{3,40}$/),
  defaultLanguage: z.enum(['fa', 'en']),
  currency: z.enum(['IRT', 'IRR', 'USD', 'EUR']),
});

type OnboardingValues = z.infer<typeof onboardingSchema>;

type CreateShopBody = components['schemas']['CreateMerchantRequest'];

/**
 * openapi-fetch resolves `{ error }` for every non-2xx answer and only rejects
 * when `fetch` itself fails. Tagging the two outcomes keeps "the network is
 * down" distinguishable from "the server said no" at the call site.
 */
async function createShop(body: CreateShopBody) {
  try {
    return { sent: true as const, result: await apiClient.POST('/api/v1/merchants', { body }) };
  } catch {
    return { sent: false as const };
  }
}

/** docs/requests/fix-shop-creation-and-limit-2026-12.md §2 — 10 owned shops per Telegram account. */
const MAX_OWNED_SHOPS = 10;

/**
 * A rejected `POST /api/v1/merchants` is either a coded problem (`slug_taken`,
 * `shop_limit_reached`, `tenant_isolation_violation`, …) or an ASP.NET
 * `ValidationProblem` that carries only per-field `errors` (`{ Slug: [...] }`).
 * Map those fields onto this form's own validation copy, so a 400 names the
 * input to fix; the network sentence stays reserved for a fetch that threw.
 */
function validationProblemMessage(error: unknown, t: ProblemTranslator): string | null {
  if (!error || typeof error !== 'object') {
    return null;
  }
  const fieldErrors = (error as { errors?: unknown }).errors;
  if (!fieldErrors || typeof fieldErrors !== 'object') {
    return null;
  }
  const fields = Object.keys(fieldErrors as Record<string, unknown>).map((field) =>
    field.toLowerCase(),
  );
  const messages = [
    fields.some((field) => field.includes('slug')) ? t('onboarding.validationSlug') : null,
    fields.some((field) => field.includes('name')) ? t('onboarding.validationName') : null,
  ].filter((message): message is string => message !== null);
  return messages.length > 0 ? messages.join(' ') : null;
}

/**
 * `/onboarding` — DESIGN_SPEC v1 rebuild (Chunk 1), plus the wave-11 fixes from
 * `docs/requests/fix-shop-creation-and-limit-2026-12.md`:
 *
 * - a rejected create is described by its problem `code` (`problemMessage`) or,
 *   for a 400, by the field the server rejected — the «the server is unreachable»
 *   sentence is reserved for a `fetch` that actually threw;
 * - the slug field lowercases as the user types (`Test` becomes `test`) and the
 *   zod schema keeps `^[a-z0-9-]{3,40}$` as the pre-submit gate;
 * - at 10 owned shops the create button is disabled with a visible, announced
 *   reason (the backend is still authoritative: a 409 shows the same copy).
 *
 * Same `POST /api/v1/merchants`, same BackButton registration, same progressive
 * disclosure. A failed create stores the raw problem detail in
 * `data-error-detail` and shows localized copy, so an English backend string can
 * never appear in the Persian UI.
 */
export function OnboardingPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const { session, refreshSessionAfterShopCreated } = useAuth();
  const [serverError, setServerError] = useState<{ message: string; detail: string | null } | null>(
    null,
  );
  // ADR-0004 §3.8 — default language and currency are secondary; collapsed by default and never persisted.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedToggleId = useId();
  const advancedId = useId();

  const lang = normalizeLanguage(i18n.language);
  const BackIcon = getDirection(lang) === 'rtl' ? ArrowRight : ArrowLeft;
  const canGoBack = Boolean(session && session.tenants.length > 0);
  // Only shops the caller owns count toward the backend cap; a shop they merely
  // staff (role `MerchantStaff`) must not consume one of the ten slots.
  const ownedShopCount = (session?.tenants ?? []).filter(
    (tenant) => tenant.role === 'MerchantOwner',
  ).length;
  const shopLimitReached = ownedShopCount >= MAX_OWNED_SHOPS;

  useEffect(() => {
    if (!canGoBack) {
      return;
    }
    return pushTelegramBackButton(() => {
      void navigate('/auth');
    });
  }, [canGoBack, navigate]);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<OnboardingValues>({
    resolver: zodResolver(onboardingSchema),
    defaultValues: {
      name: '',
      slug: '',
      defaultLanguage: 'fa',
      currency: 'IRT',
    },
  });

  // Kept whole so the slug field can lowercase the value *and* hand the event
  // back to react-hook-form's own onChange (registration stays intact).
  const slugField = register('slug');

  const onSubmit = async (values: OnboardingValues) => {
    if (shopLimitReached) {
      return;
    }
    setServerError(null);

    const outcome = await createShop({
      name: values.name,
      slug: values.slug,
      defaultLanguage: values.defaultLanguage,
      currency: values.currency,
    });

    if (!outcome.sent) {
      // `fetch` itself rejected — the one and only case for the network copy.
      triggerHaptic('error');
      setServerError({ message: t('app.errorGeneric'), detail: null });
      return;
    }

    const { data, error } = outcome.result;

    if (error || !data) {
      triggerHaptic('error');
      setServerError({
        // L-3 — allow-listed codes render their own sentence (`slug_taken`,
        // `shop_limit_reached`, `tenant_isolation_violation`); a 400 names the
        // field it rejected. Neither may borrow the network sentence.
        message: validationProblemMessage(error, t) ?? problemMessage(error, t, 'app.errorTitle'),
        detail: extractProblemMessage(error, '') || null,
      });
      return;
    }

    triggerHaptic('success');
    const updated = await refreshSessionAfterShopCreated(data.id);
    if (updated?.activeTenant) {
      void navigate('/merchant', { replace: true });
    }
  };

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-lg flex-col">
      <header className="safe-top sticky top-0 z-30 flex h-[calc(3.5rem+var(--app-safe-top))] shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-4">
        <div className="flex min-w-0 items-center gap-2">
          {canGoBack ? (
            <Button
              asChild
              variant="ghost"
              size="icon"
              aria-label={t('onboarding.backToShops')}
              className="shrink-0"
            >
              <Link to="/auth">
                <BackIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
              </Link>
            </Button>
          ) : (
            <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-muted text-muted-foreground">
              <Store className="size-5" strokeWidth={1.75} aria-hidden="true" />
            </span>
          )}
          <h1 className="truncate text-card-title text-foreground">{t('app.name')}</h1>
        </div>
        <ToolbarControls />
      </header>

      <main id="main-content" className="flex-1 px-4 py-4">
        <Card>
          <CardHeader>
            <h2 className="text-section-title text-foreground">{t('onboarding.title')}</h2>
            <p className="text-caption text-muted-foreground">{t('onboarding.subtitle')}</p>
          </CardHeader>

          <form
            onSubmit={(e) => void handleSubmit(onSubmit)(e)}
            className="space-y-4 px-4 pb-4"
            noValidate
          >
            <div>
              <Label htmlFor="shop-name">{t('onboarding.nameLabel')}</Label>
              <Input
                id="shop-name"
                type="text"
                inputMode="text"
                autoComplete="off"
                placeholder={t('onboarding.namePlaceholder')}
                aria-invalid={Boolean(errors.name)}
                aria-describedby={errors.name ? 'shop-name-error' : undefined}
                {...register('name')}
              />
              {errors.name ? (
                <p id="shop-name-error" className="mt-1.5 text-caption text-destructive-soft-foreground">
                  {t('onboarding.validationName')}
                </p>
              ) : null}
            </div>

            <div>
              <Label htmlFor="shop-slug">{t('onboarding.slugLabel')}</Label>
              <Input
                id="shop-slug"
                dir="ltr"
                type="text"
                inputMode="text"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder={t('onboarding.slugPlaceholder')}
                aria-invalid={Boolean(errors.slug)}
                aria-describedby="shop-slug-helper"
                {...slugField}
                onChange={(event) => {
                  // The slug is lowercase by contract: normalise as the user types so
                  // the field shows what will be submitted, not just the request body.
                  event.target.value = event.target.value.toLowerCase();
                  void slugField.onChange(event);
                }}
              />
              <p
                id="shop-slug-helper"
                className={cn(
                  'mt-1.5 break-words text-caption',
                  errors.slug ? 'text-destructive-soft-foreground' : 'text-muted-foreground',
                )}
              >
                {errors.slug ? t('onboarding.validationSlug') : t('onboarding.slugHelper')}
              </p>
            </div>

            {/* ADR-0004 §3.8 — default language and currency: collapsed by default, never persisted. */}
            <div className="rounded-control border border-border">
              <button
                type="button"
                id={advancedToggleId}
                aria-expanded={advancedOpen}
                aria-controls={advancedId}
                onClick={() => setAdvancedOpen((current) => !current)}
                className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control px-3 text-start text-caption text-foreground transition-colors duration-150 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card motion-reduce:transition-none"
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
                className="grid grid-cols-1 gap-3 border-t border-border px-3 py-3 sm:grid-cols-2"
              >
                <div>
                  <Label htmlFor="shop-lang">{t('onboarding.languageLabel')}</Label>
                  <Select id="shop-lang" {...register('defaultLanguage')}>
                    <option value="fa">{t('app.persian')}</option>
                    <option value="en">{t('app.english')}</option>
                  </Select>
                </div>

                <div>
                  <Label htmlFor="shop-currency">{t('onboarding.currencyLabel')}</Label>
                  <Select id="shop-currency" {...register('currency')}>
                    <option value="IRT">{t('currencies.IRT')}</option>
                    <option value="IRR">{t('currencies.IRR')}</option>
                    <option value="USD">{t('currencies.USD')}</option>
                    <option value="EUR">{t('currencies.EUR')}</option>
                  </Select>
                </div>
              </div>
            </div>

            {serverError ? (
              <p
                role="alert"
                data-error-detail={serverError.detail ?? undefined}
                className="rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-body text-destructive-soft-foreground"
              >
                {serverError.message}
              </p>
            ) : null}

            {shopLimitReached ? (
              <p
                id="shop-limit-notice"
                role="status"
                className="rounded-control border border-warning-foreground/40 bg-warning-soft px-3 py-2 text-caption text-warning-foreground"
              >
                {t('onboarding.shopLimitReached')}
              </p>
            ) : null}

            <Button
              type="submit"
              size="lg"
              disabled={isSubmitting || shopLimitReached}
              aria-describedby={shopLimitReached ? 'shop-limit-notice' : undefined}
              className="w-full"
            >
              {isSubmitting ? t('onboarding.submitting') : t('onboarding.submit')}
            </Button>
          </form>
        </Card>
      </main>
    </div>
  );
}
