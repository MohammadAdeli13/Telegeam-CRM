import { useTranslation } from 'react-i18next';
import { EmptyState, ErrorState, LoadingState } from '@/shared/ui/state-views';
import { Tag } from '@/shared/ui/icons';
import { formatNumber, toNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { useUsedCategories, type UsedCategory } from './taxonomy-api';

interface MerchantUsedCategoriesTabProps {
  tenantKey: string;
  onSelect: (category: UsedCategory) => void;
}

/**
 * A3 — read-only view over `GET /merchant/taxonomy/used-categories`.
 * The API owns filtering (count >= 1) and ordering; this surface never creates,
 * edits or deletes a category — clicking a row filters the Products tab.
 */
export function MerchantUsedCategoriesTab({ tenantKey, onSelect }: MerchantUsedCategoriesTabProps) {
  const { t, i18n } = useTranslation();
  const language = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language);
  const query = useUsedCategories(tenantKey);

  if (query.isLoading) return <LoadingState rows={3} />;
  if (query.isError) {
    return <ErrorState message={t('taxonomy.usedCategories.error')} onRetry={() => void query.refetch()} />;
  }
  const categories = query.data ?? [];
  if (categories.length === 0) {
    return (
      <EmptyState
        embedded
        description={t('taxonomy.usedCategories.empty')}
        icon={<Tag className="size-6" strokeWidth={1.75} aria-hidden="true" />}
      />
    );
  }

  return (
    <section aria-label={t('taxonomy.usedCategories.title')} className="space-y-3">
      <h2 className="text-label font-semibold text-foreground">{t('taxonomy.usedCategories.title')}</h2>
      <ul className="space-y-2.5">
        {categories.map((category) => {
          const total = toNumber(category.totalProductCount);
          const active = toNumber(category.activeProductCount);
          const inactive = toNumber(category.inactiveProductCount);
          return (
            <li key={category.globalCategoryId}>
              <button
                type="button"
                onClick={() => onSelect(category)}
                aria-label={`${t('taxonomy.usedCategories.openProducts')}: ${category.pathFa}`}
                className="flex min-h-11 w-full items-center justify-between gap-3 rounded-control border border-border bg-card p-3 text-start transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 items-start gap-2">
                  <Tag className="mt-0.5 size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <span className="min-w-0 space-y-1">
                    <bdi dir="auto" className="block truncate text-label font-medium text-foreground">
                      {category.titleFa}
                    </bdi>
                    <bdi dir="auto" className="block truncate text-caption text-muted-foreground">
                      {category.pathFa}
                    </bdi>
                  </span>
                </span>
                <span className="shrink-0 space-y-1 text-end">
                  <span className="block whitespace-nowrap text-label font-semibold tabular-nums text-foreground">
                    {t('taxonomy.usedCategories.productsCount', {
                      products: formatNumber(total, language),
                    })}
                  </span>
                  <span className="block whitespace-nowrap text-caption tabular-nums text-muted-foreground">
                    {t('taxonomy.usedCategories.activeCount', {
                      products: formatNumber(active, language),
                    })}
                    {' · '}
                    {t('taxonomy.usedCategories.inactiveCount', {
                      products: formatNumber(inactive, language),
                    })}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
