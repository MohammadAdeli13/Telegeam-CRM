import { AlertTriangle, LogIn, Send, Store } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { buildOpenInTelegramUrl, readShopSlugFromPath } from '@/app/tma-entry';
import { apiClient } from '@/shared/api/client';
import { Card } from '@/shared/ui/card';
import { Button } from '@/shared/ui/button';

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
    <div className="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center gap-4 px-4 py-8">
      <header className="flex items-center gap-2.5">
        <div className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
          <Store className="size-5" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-base font-bold text-foreground">{t('app.name')}</h1>
          <p className="truncate text-xs text-muted-foreground">{t('app.tagline')}</p>
        </div>
      </header>

      <Card className="space-y-4">
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-foreground">{t('openInTelegram.title')}</h2>
          <p className="text-sm text-muted-foreground">{t('openInTelegram.desc')}</p>
        </div>

        {shopName ? (
          <p className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground">
            {t('openInTelegram.shopContext', { name: shopName })}
          </p>
        ) : null}

        <Button asChild className="w-full">
          <a href={openUrl} rel="noopener noreferrer">
            <Send className="size-4" aria-hidden="true" />
            <span>{t('openInTelegram.button')}</span>
          </a>
        </Button>

        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>{t('openInTelegram.hint')}</span>
        </p>

        <Button type="button" variant="outline" className="w-full" onClick={onRecheck}>
          <LogIn className="size-4" aria-hidden="true" />
          <span>{t('openInTelegram.retry')}</span>
        </Button>
      </Card>
    </div>
  );
}
