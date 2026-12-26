import { useTranslation } from 'react-i18next';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Textarea } from '@/shared/ui/textarea';
import {
  CUSTOM_SPECS_MAX_ROWS,
  CUSTOM_SPEC_TITLE_MAX,
  CUSTOM_SPEC_VALUE_MAX,
  createCustomSpecDraftRow,
  type CustomSpecDraftRow,
  type CustomSpecRow,
} from './custom-specs';

interface ProductCustomSpecsProps {
  rows: CustomSpecDraftRow[];
  onChange: (rows: CustomSpecDraftRow[]) => void;
  disabled?: boolean;
}

/**
 * Free-form specifications editor, rendered only for an allowCustomAttributes leaf (other-products).
 *
 * A6 — rows are keyed and wired by the UI-only `uiId`, never by array index, so
 * reorder/remove keeps each input mounted with its own value. `uiId` is stripped
 * by `customSpecsPayload` before anything reaches the wire.
 */
export function ProductCustomSpecs({ rows, onChange, disabled }: ProductCustomSpecsProps) {
  const { t } = useTranslation();
  const titles = rows.map((row) => row.title.trim().toLowerCase());
  const update = (uiId: string, patch: Partial<CustomSpecRow>) =>
    onChange(rows.map((row) => (row.uiId === uiId ? { ...row, ...patch } : row)));
  const move = (uiId: string, delta: number) => {
    const index = rows.findIndex((row) => row.uiId === uiId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= rows.length) return;
    const next = [...rows];
    const a = next[index];
    const b = next[target];
    if (!a || !b) return;
    next[index] = b;
    next[target] = a;
    onChange(next);
  };
  return <div className="space-y-3">
    {rows.map((row, index) => {
      const title = row.title.trim();
      const value = row.value.trim();
      const titleInvalid = !title || title.length > CUSTOM_SPEC_TITLE_MAX || titles.indexOf(title.toLowerCase()) !== index;
      const valueInvalid = !value || value.length > CUSTOM_SPEC_VALUE_MAX;
      const titleId = `custom-spec-title-${row.uiId}`;
      const valueId = `custom-spec-value-${row.uiId}`;
      return <div key={row.uiId} className="space-y-2 rounded-control border border-border p-3">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={titleId}>{t('merchant.products.customSpecs.titleLabel')}</Label>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" className="min-h-11" disabled={disabled || index === 0} onClick={() => move(row.uiId, -1)} aria-label={t('merchant.products.customSpecs.moveRowUp')}>↑</Button>
            <Button type="button" variant="ghost" className="min-h-11" disabled={disabled || index === rows.length - 1} onClick={() => move(row.uiId, 1)} aria-label={t('merchant.products.customSpecs.moveRowDown')}>↓</Button>
            <Button type="button" variant="ghost" className="min-h-11" disabled={disabled} onClick={() => onChange(rows.filter((item) => item.uiId !== row.uiId))} aria-label={t('merchant.products.customSpecs.removeRow')}>{t('merchant.products.customSpecs.removeRow')}</Button>
          </div>
        </div>
        <Input id={titleId} dir="auto" className="min-h-11 text-base" maxLength={CUSTOM_SPEC_TITLE_MAX} placeholder={t('merchant.products.customSpecs.titlePlaceholder')} aria-invalid={titleInvalid} disabled={disabled} value={row.title} onChange={(event) => update(row.uiId, { title: event.target.value })} />
        <Label htmlFor={valueId}>{t('merchant.products.customSpecs.valueLabel')}</Label>
        <Textarea id={valueId} dir="auto" className="min-h-11 text-base" maxLength={CUSTOM_SPEC_VALUE_MAX} placeholder={t('merchant.products.customSpecs.valuePlaceholder')} aria-invalid={valueInvalid} disabled={disabled} value={row.value} onChange={(event) => update(row.uiId, { value: event.target.value })} />
        {titleInvalid || valueInvalid ? <p role="alert" className="text-caption text-destructive">{t('merchant.catalog.specValidationEmpty')}</p> : null}
      </div>;
    })}
    <div className="flex items-center justify-between gap-2">
      <p className="text-caption text-muted-foreground">{t('merchant.products.customSpecs.limits')}</p>
      <Button type="button" variant="outline" className="min-h-11" disabled={disabled || rows.length >= CUSTOM_SPECS_MAX_ROWS} onClick={() => onChange([...rows, createCustomSpecDraftRow()])}>{t('merchant.products.customSpecs.addRow')}</Button>
    </div>
  </div>;
}

export default ProductCustomSpecs;
