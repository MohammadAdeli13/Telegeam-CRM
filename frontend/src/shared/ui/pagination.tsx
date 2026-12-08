import { ChevronLeft, ChevronRight } from '@/shared/ui/icons';
import { useTranslation } from 'react-i18next';
import { formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from './button';

/**
 * List footer (DESIGN_SPEC §6.5): `1–10 of N` + Prev/Next outline icon buttons.
 *
 * Contract:
 *  - the range, not the page number, is the label — it answers "how much of the
 *    list am I looking at" and stays correct when `pageSize` changes;
 *  - en dash (`–`) between the bounds and `tabular-nums` on every digit, so the
 *    footer does not jitter between pages;
 *  - the arrows are one physical glyph (`ChevronLeft` / `ChevronRight`) flipped
 *    with `rtl:rotate-180`, never a language-conditional icon swap;
 *  - both buttons are 44 px (`size="icon"` → `size-11`) and are real `disabled`
 *    buttons at the ends, so keyboard focus never lands on a dead control.
 */
export function Pagination({
  page,
  pageSize,
  total,
  onPageChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (nextPage: number) => void;
}) {
  const { t, i18n } = useTranslation();
  // A single page (or an empty list) needs no footer: the content already shows
  // everything, and two disabled arrows would be pure noise.
  if (total <= 0 || total <= pageSize) {
    return null;
  }
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  const lang = normalizeLanguage(i18n.language);
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);

  return (
    <div className="flex items-center justify-between gap-2 pt-2">
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={t('common.previous')}
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
      >
        <ChevronLeft className="size-5 rtl:rotate-180" strokeWidth={1.75} aria-hidden="true" />
      </Button>

      <span className="tabular-nums whitespace-nowrap text-caption font-medium text-muted-foreground">
        {t('common.rangeOf', {
          from: formatNumber(from, lang),
          to: formatNumber(to, lang),
          total: formatNumber(total, lang),
        })}
      </span>

      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={t('common.next')}
        disabled={page >= totalPages}
        onClick={() => onPageChange(page + 1)}
      >
        <ChevronRight className="size-5 rtl:rotate-180" strokeWidth={1.75} aria-hidden="true" />
      </Button>
    </div>
  );
}
