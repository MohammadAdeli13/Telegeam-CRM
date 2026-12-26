import '@/shared/lib/i18n-v030c';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';

export interface OrderBulkBarProps {
  selectedCount: number;
  onClearSelection: () => void;
  onChangeStatus: () => void;
  onPrint: () => void;
  /**
   * v0.8.0 §7.2 — `false` for a member without `orders.manage`: the bar keeps the
   * read-only half (exit + group print) and drops the one control that leads to a
   * write, instead of painting a button whose dialog could only refuse.
   */
  allowStatusChange?: boolean;
}

/**
 * v0.3.0-c §3.2 — the floating bar of selection mode.
 *
 * It sits directly above the mobile bottom bar: `bottom` is the nav's `h-14` row
 * plus the same `--app-safe-bottom` inset the nav reserves, so on a device with a
 * home indicator the bar clears it and never covers the last card (the list grows
 * its own bottom clearance while selection mode is on). Each control is a ≥44 px
 * target and `shrink-0`, so a long localized label wraps the row instead of
 * squeezing «چاپ گروهی» into an untappable sliver.
 */
export function OrderBulkBar({
  selectedCount,
  onClearSelection,
  onChangeStatus,
  onPrint,
  allowStatusChange = true,
}: OrderBulkBarProps) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);

  return (
    <div
      className="fixed inset-x-0 bottom-[calc(var(--app-safe-bottom)+3.5rem)] z-30 border-t border-border bg-card px-3 pb-2 pt-2 shadow-lg lg:start-64 lg:bottom-0"
      role="region"
      aria-label={t('orders.bulk.selected', { count: selectedCount })}
    >
      <div className="mx-auto flex max-w-2xl flex-col gap-2">
        <p className="text-caption tabular-nums text-muted-foreground" aria-live="polite">
          {t('orders.bulk.selected', { count: formatNumber(selectedCount, lang) })}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 shrink-0"
            onClick={onClearSelection}
          >
            {t('orders.bulk.exit')}
          </Button>
          {allowStatusChange ? (
            <Button type="button" className="min-h-11 flex-1 shrink-0" onClick={onChangeStatus}>
              {t('orders.bulk.changeStatus')}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            className="min-h-11 shrink-0"
            onClick={onPrint}
          >
            {t('orders.bulk.print')}
          </Button>
        </div>
      </div>
    </div>
  );
}
