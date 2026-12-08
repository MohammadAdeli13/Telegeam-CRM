import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, LogIn, Send, Store } from '@/shared/ui/icons';
import { useTranslation } from 'react-i18next';
import { buildOpenInTelegramUrl, readShopSlugFromPath } from '@/app/tma-entry';
import { apiClient } from '@/shared/api/client';
import { Button } from '@/components/ui/button';

/**
 * Brand-led browser entry (TASKS v0.2.5 row 2.7; ADR-0003 §3.8 unchanged).
 *
 * The visitor landed outside the Telegram WebView, so nothing from the storefront
 * tree is mounted. The shop name comes from the existing public redirect lookup
 * (it is the only field read from the response — no payload object is rendered),
 * and the single primary CTA is built by `buildOpenInTelegramUrl`, which preserves
 * the `startapp=shop_<slug>` parameter. The link is never composed here.
 */
export function OpenInTelegramPage({
  pathname,
  onRecheck,
}: {
  pathname: string;
  onRecheck: () => void;
}) {
  const { t } = useTranslation();
  const shopSlug = readShopSlugFromPath(pathname);

  // Optional enrichment only: never blocks the page and never renders catalogue data.
  const redirectQuery = useQuery({
    queryKey: ['public-tma-redirect', shopSlug ?? 'none'],
    enabled: Boolean(shopSlug),
    retry: false,
    staleTime: 60_000,
    queryFn: async () => {
      const { data } = await apiClient.GET('/api/v1/public/tma-redirect', {
        params: { query: { shopSlug: shopSlug ?? '' } },
      });
      return data ?? null;
    },
  });

  const shopName = redirectQuery.data?.shopName ?? null;
  const openUrl = buildOpenInTelegramUrl(shopSlug);

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center gap-6 px-4 py-8">
      <header className="space-y-3">
        <div className="flex items-center gap-2">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-muted text-muted-foreground">
            <Store className="size-5" strokeWidth={1.75} aria-hidden="true" />
          </span>
          <p className="text-caption text-muted-foreground">{t('app.name')}</p>
        </div>

        <div className="space-y-1">
          <h1 className="text-page-title text-foreground">{shopName ?? t('app.name')}</h1>
          <h2 className="text-section-title text-foreground">{t('openInTelegram.title')}</h2>
        </div>
        <p className="text-body text-muted-foreground">{t('openInTelegram.desc')}</p>
      </header>

      <div className="space-y-3">
        {/* Tier-1 CTA — the only brand-blue surface on this screen. */}
        <Button asChild size="lg" className="w-full">
          <a href={openUrl} rel="noopener noreferrer">
            <Send className="size-5" strokeWidth={1.75} aria-hidden="true" />
            <span>{t('openInTelegram.button')}</span>
          </a>
        </Button>

        <p className="flex items-start gap-2 text-caption text-muted-foreground">
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>{t('openInTelegram.hint')}</span>
        </p>
      </div>

      <Button type="button" variant="ghost" className="w-full" onClick={onRecheck}>
        <LogIn className="size-4 rtl:rotate-180" strokeWidth={1.75} aria-hidden="true" />
        <span>{t('openInTelegram.retry')}</span>
      </Button>
    </div>
  );
}
