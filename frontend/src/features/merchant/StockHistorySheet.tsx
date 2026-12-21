import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { formatNumber, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { triggerHaptic } from '@/shared/lib/telegram';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { FilterChips } from '@/shared/ui/filter-chips';
import { ArrowLeft } from '@/shared/ui/icons';
import { createIcon } from '@/shared/ui/icons/create-icon';
import { ErrorState, EmptyState, LoadingState } from '@/shared/ui/state-views';

type ProductDto = import('@/types/api').components['schemas']['ProductDto'];

export const HistoryIcon = createIcon([
  'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8',
  'M3 3v5h5',
  'M12 7v5l4 2',
]);

export type StockHistoryFilter = 'all' | 'manual' | 'orders';

const PAGE_SIZE = 20;

const SOURCE_KEYS: Record<string, string> = {
  ManualAdjustment: 'merchant.catalog.stockHistorySourceManual',
  OrderPlaced: 'merchant.catalog.stockHistorySourceOrderPlaced',
  OrderCancelled: 'merchant.catalog.stockHistorySourceOrderCancelled',
  OrderExpired: 'merchant.catalog.stockHistorySourceOrderExpired',
};

/**
 * Local date and time, joined by the panel-wide ` · ` separator (v0.5.0 item 7).
 *
 * `dateStyle: 'short'` + `timeStyle: 'short'` on one formatter puts a locale comma
 * between them, which reads as a single machine string; the rest of the merchant
 * panel separates a date from a time with ` · ` (U+00B7 between two spaces), so the
 * two halves are formatted apart and joined here. Both halves stay numeric, and a
 * Persian date is `۱۴۰۵/۹/۲۱ · ۱۸:۵۶`, which resolves correctly in an RTL line.
 */
function formatTimestamp(iso: string, lang: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const locale = lang === 'fa' ? 'fa-IR-u-ca-persian' : 'en-US';
  const day = new Intl.DateTimeFormat(locale, { dateStyle: 'short' }).format(date);
  const time = new Intl.DateTimeFormat(locale, { timeStyle: 'short' }).format(date);
  return `${day} \u00b7 ${time}`;
}

export function StockHistorySheet({
  product,
  tenantKey,
  open = true,
  onClose,
}: {
  product: ProductDto;
  tenantKey: string;
  open?: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const [filter, setFilter] = useState<StockHistoryFilter>('all');

  const historyQuery = useInfiniteQuery({
    queryKey: ['merchant', tenantKey, 'stock-history', product.id, filter],
    enabled: open,
    initialPageParam: 1,
    queryFn: async ({ pageParam }) => {
      const { data, error } = await apiClient.GET(
        '/api/v1/merchant/products/{id}/stock-history',
        {
          params: {
            path: { id: product.id },
            query: { page: pageParam, pageSize: PAGE_SIZE, filter },
          },
        },
      );
      if (error || !data) {
        throw error instanceof Error ? error : new Error('stock_history_failed');
      }
      return data;
    },
    getNextPageParam: (lastPage) => {
      const page = Number(lastPage.page ?? 1);
      const pageSize = Number(lastPage.pageSize ?? PAGE_SIZE);
      return page * pageSize < Number(lastPage.total ?? 0) ? page + 1 : undefined;
    },
  });

  const items = historyQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const total = toNumber(historyQuery.data?.pages[0]?.total, items.length);
  const filterOptions = [
    { value: 'all' as const, label: t('merchant.catalog.stockHistoryFilterAll') },
    { value: 'manual' as const, label: t('merchant.catalog.stockHistoryFilterManual') },
    { value: 'orders' as const, label: t('merchant.catalog.stockHistoryFilterOrders') },
  ];

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={t('merchant.catalog.stockHistoryTitle')}
      description={product.name}
      size="tall"
      headerClassName="border-b border-border pb-3"
    >
      <div className="space-y-3 pt-3 pb-2">
        <FilterChips
          options={filterOptions}
          selected={[filter]}
          mode="single"
          ariaLabel={t('merchant.catalog.stockHistoryTitle')}
          onToggle={(value) => {
            triggerHaptic('selection');
            setFilter(value);
          }}
        />

        {historyQuery.isLoading ? (
          <LoadingState rows={3} />
        ) : historyQuery.isError ? (
          <ErrorState onRetry={() => void historyQuery.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<HistoryIcon className="size-6" />}
            description={t('merchant.catalog.stockHistoryEmpty')}
          />
        ) : (
          <>
            <ul className="space-y-2.5">
              {items.map((item) => {
                const delta = toNumber(item.delta);
                const before = toNumber(item.stockBefore);
                const after = toNumber(item.stockAfter);
                const sourceKey = SOURCE_KEYS[item.source];
                // Shop wording for a manual adjustment follows its sign: stock
                // went up (restock) or down (reduction); a zero delta stays the
                // undifferentiated «اصلاح موجودی» / Stock adjustment.
                const sourceLabel =
                  item.source === 'ManualAdjustment' && delta !== 0
                    ? t(
                        delta > 0
                          ? 'merchant.catalog.stockHistorySourceManualIncrease'
                          : 'merchant.catalog.stockHistorySourceManualDecrease',
                      )
                    : sourceKey
                      ? t(sourceKey)
                      : item.source;
                return (
                  <li
                    key={item.id}
                    className="space-y-1 rounded-control border border-border bg-card p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <time
                        dateTime={item.createdAtUtc}
                        className="tabular-nums text-caption text-muted-foreground"
                      >
                        {formatTimestamp(item.createdAtUtc, lang)}
                      </time>
                      <bdi
                        className={cn(
                          'shrink-0 tabular-nums text-body font-bold',
                          delta > 0
                            ? 'text-success-foreground'
                            : delta < 0
                              ? 'text-destructive-soft-foreground'
                              : 'text-muted-foreground',
                        )}
                      >
                        {delta === 0
                          ? formatNumber(0, lang)
                          : `${delta > 0 ? '+' : '−'}${formatNumber(Math.abs(delta), lang)}`}
                      </bdi>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-foreground">
                      {item.variantId ? <span>{item.variantLabel ?? ''} <bdi dir="ltr" className="inline-block [unicode-bidi:isolate]">{item.variantId}</bdi></span> : null}
                      <bdi className="tabular-nums">{formatNumber(before, lang)}</bdi>
                      <ArrowLeft
                        className="size-3.5 shrink-0 text-muted-foreground rtl:rotate-0 ltr:rotate-180"
                        aria-hidden="true"
                      />
                      <bdi className="tabular-nums">{formatNumber(after, lang)}</bdi>
                      <span className="text-muted-foreground" aria-hidden="true">
                        ·
                      </span>
                      <span>{sourceLabel}</span>
                      {item.orderNumber != null ? (
                        <bdi dir="ltr" className="tabular-nums">
                          #{formatNumber(toNumber(item.orderNumber), lang, { useGrouping: false })}
                        </bdi>
                      ) : null}
                    </div>

                    {item.variantId ? (
                      <p className="text-caption text-muted-foreground">
                        {item.variantLabel ?? ''}{' '}
                        <bdi dir="ltr" className="inline-block [unicode-bidi:isolate]">{item.variantId}</bdi>
                      </p>
                    ) : null}
                    {item.reason ? (
                      <p className="text-caption text-muted-foreground">
                        {t('merchant.catalog.stockHistoryReason', { reason: item.reason })}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>

            {items.length < total ? (
              <Button
                type="button"
                variant="outline"
                className="min-h-11 w-full"
                disabled={historyQuery.isFetchingNextPage}
                onClick={() => {
                  triggerHaptic('selection');
                  void historyQuery.fetchNextPage();
                }}
              >
                {t('merchant.catalog.stockHistoryLoadMore')}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </BottomSheet>
  );
}
