import { useTranslation } from 'react-i18next';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Textarea } from '@/shared/ui/textarea';
import {
  CUSTOM_SPECS_MAX_ROWS,
  CUSTOM_SPEC_TITLE_MAX,
  CUSTOM_SPEC_VALUE_MAX,
  type CustomSpecRow,
} from './custom-specs';

interface ProductCustomSpecsProps {
  rows: CustomSpecRow[];
  onChange: (rows: CustomSpecRow[]) => void;
  disabled?: boolean;
}

/** Free-form specifications editor, rendered only for an allowCustomAttributes leaf (other-products). */
export function ProductCustomSpecs({ rows, onChange, disabled }: ProductCustomSpecsProps) {
  const { t } = useTranslation();
  const titles = rows.map((row) => row.title.trim().toLowerCase());
  const update = (index: number, patch: Partial<CustomSpecRow>) => onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= rows.length) return;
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
      return <div key={index} className="space-y-2 rounded-control border border-border p-3">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={`custom-spec-title-${index}`}>{t('merchant.products.customSpecs.titleLabel')}</Label>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" className="min-h-11" disabled={disabled || index === 0} onClick={() => move(index, -1)} aria-label={t('merchant.products.customSpecs.moveRowUp')}>↑</Button>
            <Button type="button" variant="ghost" className="min-h-11" disabled={disabled || index === rows.length - 1} onClick={() => move(index, 1)} aria-label={t('merchant.products.customSpecs.moveRowDown')}>↓</Button>
            <Button type="button" variant="ghost" className="min-h-11" disabled={disabled} onClick={() => onChange(rows.filter((_, i) => i !== index))} aria-label={t('merchant.products.customSpecs.removeRow')}>{t('merchant.products.customSpecs.removeRow')}</Button>
          </div>
        </div>
        <Input id={`custom-spec-title-${index}`} dir="auto" className="min-h-11 text-base" maxLength={CUSTOM_SPEC_TITLE_MAX} placeholder={t('merchant.products.customSpecs.titlePlaceholder')} aria-invalid={titleInvalid} disabled={disabled} value={row.title} onChange={(event) => update(index, { title: event.target.value })} />
        <Label htmlFor={`custom-spec-value-${index}`}>{t('merchant.products.customSpecs.valueLabel')}</Label>
        <Textarea id={`custom-spec-value-${index}`} dir="auto" className="min-h-11 text-base" maxLength={CUSTOM_SPEC_VALUE_MAX} placeholder={t('merchant.products.customSpecs.valuePlaceholder')} aria-invalid={valueInvalid} disabled={disabled} value={row.value} onChange={(event) => update(index, { value: event.target.value })} />
        {titleInvalid || valueInvalid ? <p role="alert" className="text-caption text-destructive">{t('merchant.catalog.specValidationEmpty')}</p> : null}
      </div>;
    })}
    <div className="flex items-center justify-between gap-2">
      <p className="text-caption text-muted-foreground">{t('merchant.products.customSpecs.limits')}</p>
      <Button type="button" variant="outline" className="min-h-11" disabled={disabled || rows.length >= CUSTOM_SPECS_MAX_ROWS} onClick={() => onChange([...rows, { title: '', value: '' }])}>{t('merchant.products.customSpecs.addRow')}</Button>
    </div>
  </div>;
}

export default ProductCustomSpecs;
