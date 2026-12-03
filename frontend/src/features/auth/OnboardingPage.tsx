import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, ArrowRight, ChevronDown, Store } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { z } from 'zod';
import { buildOpenInTelegramUrl } from '@/app/tma-entry';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiClient, extractProblemCode, extractProblemMessage } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { getDirection, normalizeLanguage } from '@/shared/lib/i18n';
import { pushTelegramBackButton, triggerHaptic } from '@/shared/lib/telegram';
import { Select } from '@/shared/ui/select';
import { ToolbarControls } from '@/shared/ui/toolbar-controls';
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

/**
 * `/onboarding` — DESIGN_SPEC v1 rebuild (Chunk 1).
 *
 * Logic is byte-identical to v0.2.5 (same schema, same `POST /api/v1/merchants`,
 * same BackButton registration, same progressive disclosure). Appearance only,
 * plus one defect-class fix shared with `/auth`: a failed create stores the raw
 * problem detail in `data-error-detail` and shows localized copy, so an English
 * backend string can never appear in the Persian UI.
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
    watch,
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

  const slugPreview = watch('slug')?.trim().toLowerCase() || 'noor-gallery';
  // Native Mini App address (ADR-0003 §3.2): the only shop link that works —
  // browsers cannot open `/s/...` under TMA-only enforcement.
  const shopLinkPreview = buildOpenInTelegramUrl(slugPreview);

  const onSubmit = async (values: OnboardingValues) => {
    setServerError(null);
    const { data, error } = await apiClient.POST('/api/v1/merchants', {
      body: {
        name: values.name,
        slug: values.slug,
        defaultLanguage: values.defaultLanguage,
        currency: values.currency,
      },
    });

    if (error || !data) {
      triggerHaptic('error');
      const code = extractProblemCode(error);
      setServerError({
        // L-3 — one slug-taken string for every surface: `errors.slug_taken`.
        message: code === 'slug_taken' ? t('errors.slug_taken') : t('app.errorGeneric'),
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
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-2 border-b border-border bg-card px-4">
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
                spellCheck={false}
                placeholder={t('onboarding.slugPlaceholder')}
                aria-invalid={Boolean(errors.slug)}
                aria-describedby="shop-slug-helper"
                {...register('slug')}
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
              <p className="mt-1 break-words text-caption text-muted-foreground">
                {t('onboarding.slugPreviewHint')}
              </p>
              <p
                className="mt-1 truncate rounded-badge bg-muted px-2 py-1 text-caption text-foreground"
                dir="ltr"
                aria-live="polite"
                aria-atomic="true"
              >
                {shopLinkPreview}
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

            <Button type="submit" size="lg" disabled={isSubmitting} className="w-full">
              {isSubmitting ? t('onboarding.submitting') : t('onboarding.submit')}
            </Button>
          </form>
        </Card>
      </main>
    </div>
  );
}
