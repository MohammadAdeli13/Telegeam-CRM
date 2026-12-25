import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import '@/shared/lib/i18n-v100-taxonomy';
import { getTaxonomyChildren, getTaxonomyTree, searchTaxonomyLeaves, taxonomyKeys, useTaxonomyLeaf, type TaxonomyNode, type TaxonomyTreeNode } from './taxonomy-api';
import { BottomSheet } from '@/shared/ui/bottom-sheet';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { ErrorState } from '@/shared/ui/state-views';
import { problemMessage } from '@/shared/api/client';
import { Switch } from '@/shared/ui/switch';
import { Label } from '@/shared/ui/label';

/** Authoritative leaf selection: server id plus the slug/path needed for detail + display. */
export interface TaxonomySelection {
  id: string;
  slug: string;
  pathFa: string;
}

interface TaxonomyPickerProps {
  value: string | null;
  displayPath?: string | null;
  onChange: (selection: TaxonomySelection | null) => void;
}

export function TaxonomyPicker({ value, displayPath, onChange }: TaxonomyPickerProps) {
  const { t } = useTranslation();
  const taxonomyError = (error: unknown) => problemMessage(error, t, 'taxonomy.error');
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [settledSearch, setSettledSearch] = useState('');
  const [root, setRoot] = useState<TaxonomyTreeNode | null>(null);
  const [middle, setMiddle] = useState<TaxonomyNode | null>(null);
  const tree = useQuery({ queryKey: taxonomyKeys.tree, queryFn: getTaxonomyTree, enabled: open, staleTime: 300_000 });
  const children = useQuery({ queryKey: ['global-taxonomy', 'children', middle?.slug ?? ''], queryFn: () => getTaxonomyChildren(middle?.slug ?? ''), enabled: open && Boolean(middle), staleTime: 300_000 });
  const results = useQuery({ queryKey: taxonomyKeys.leaves(settledSearch), queryFn: () => searchTaxonomyLeaves(settledSearch), enabled: open && settledSearch.trim().length > 0, staleTime: 60_000 });

  useEffect(() => {
    const timer = window.setTimeout(() => setSettledSearch(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  const close = () => {
    setOpen(false);
    setSearch('');
    setSettledSearch('');
    setRoot(null);
    setMiddle(null);
  };
  const pick = (selection: TaxonomySelection) => {
    onChange(selection);
    close();
  };

  return <section className="space-y-2" aria-label={t('taxonomy.category')}>
    <div className="flex flex-wrap items-center gap-2">
      <p className="min-w-0 flex-1 text-caption text-foreground"><bdi dir="auto">{value ? displayPath ?? value : t('taxonomy.notSelected')}</bdi></p>
      <Button type="button" variant="outline" className="min-h-11" onClick={() => setOpen(true)}>{t(value ? 'taxonomy.change' : 'taxonomy.choose')}</Button>
    </div>
    {open ? <BottomSheet open onClose={close} title={t('taxonomy.choose')} size="tall">
      <div className="space-y-3">
        <label className="block text-label text-foreground" htmlFor="taxonomy-search">{t('taxonomy.search')}</label>
        <Input id="taxonomy-search" className="min-h-11 text-base" value={search} onChange={(event) => setSearch(event.target.value)} autoComplete="off" inputMode="search" />
        {search.trim() ? results.isPending ? <p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loading')}</p> : results.isError ? <ErrorState title={taxonomyError(results.error)} onRetry={() => void results.refetch()} /> : results.data?.length ? <ul className="space-y-1">{results.data.map((leaf) => <li key={leaf.id}><Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-start whitespace-normal text-start" onClick={() => pick({ id: leaf.id, slug: leaf.slug, pathFa: leaf.pathFa })}><span><span className="block"><bdi dir="auto">{leaf.titleFa}</bdi></span><span className="block text-caption text-muted-foreground"><bdi dir="auto">{leaf.pathFa}</bdi></span></span></Button></li>)}</ul> : <p className="text-caption text-muted-foreground">{t('taxonomy.noResults')}</p> : tree.isPending ? <p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loading')}</p> : tree.isError ? <ErrorState title={taxonomyError(tree.error)} onRetry={() => void tree.refetch()} /> : <div className="space-y-3">
          {!root ? <ul className="space-y-1">{tree.data?.map((item) => <li key={item.id}><Button type="button" variant="ghost" className="w-full justify-start" onClick={() => setRoot(item)}>{item.titleFa}</Button></li>)}</ul> : <>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => { setRoot(null); setMiddle(null); }}>{t('taxonomy.back')} · {root.titleFa}</Button>
            <ul className="space-y-1">{root.children.map((item) => <li key={item.id}><Button type="button" variant={middle?.slug === item.slug ? 'secondary' : 'ghost'} className="w-full justify-start" onClick={() => setMiddle(item)}>{item.titleFa}</Button></li>)}</ul>
            {middle ? children.isPending ? <p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loading')}</p> : children.isError ? <ErrorState title={problemMessage(children.error, t, 'taxonomy.error')} onRetry={() => void children.refetch()} /> : <ul className="space-y-1 border-t border-border pt-2">{children.data?.filter((leaf) => leaf.isLeaf).map((leaf) => <li key={leaf.id}><Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-start whitespace-normal text-start" onClick={() => pick({ id: leaf.id, slug: leaf.slug, pathFa: `${root.titleFa} › ${middle.titleFa} › ${leaf.titleFa}` })}>{leaf.titleFa}</Button></li>)}</ul> : null}
          </>}
        </div>}
      </div>
    </BottomSheet> : null}
  </section>;
}

/**
 * A single serialized attribute answer. `optionCode` and `customText` are mutually exclusive
 * for select attributes (allowCustom leaves only); the other data types use their own slot.
 */
export interface StructuredDraftValue {
  optionCode?: string | null;
  customText?: string | null;
  numberValue?: number | null;
  booleanValue?: boolean | null;
  textValue?: string | null;
}

export type StructuredDraft = Record<string, StructuredDraftValue>;

interface TaxonomyAttributesProps {
  leafSlug: string | null;
  values: StructuredDraft;
  /** §5.3 — attribute codes the product's active variant axes already own. */
  variantAxisCodes?: readonly string[];
  onChange: (values: StructuredDraft) => void;
}

export function TaxonomyAttributes({
  leafSlug,
  values,
  variantAxisCodes = [],
  onChange,
}: TaxonomyAttributesProps) {
  const { t } = useTranslation();
  const leaf = useTaxonomyLeaf(leafSlug);
  if (!leafSlug) return null;
  if (leaf.isPending) return <p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loadingAttributes')}</p>;
  if (leaf.isError || !leaf.data) return <ErrorState title={problemMessage(leaf.error, t, 'taxonomy.error')} onRetry={() => void leaf.refetch()} />;

  const setSlot = (code: string, next: StructuredDraftValue | undefined) => {
    const updated = { ...values };
    // Choosing «custom value» in a select opens an empty free-text box; keeping that
    // empty `customText` slot is what makes the box stay on screen while typing.
    const customIntent = next !== undefined && next.customText === '' && next.optionCode === undefined;
    const blank = !next || Object.values(next).every((slot) => slot === undefined || slot === null || slot === '');
    if (blank && !customIntent) delete updated[code]; else updated[code] = next;
    onChange(updated);
  };

  return <div className="space-y-4">{leaf.data.groups.map((group) => <fieldset key={group.groupFa} className="space-y-2"><legend className="text-label font-semibold text-foreground"><bdi dir="auto">{group.groupFa}</bdi></legend>{group.attributes.map((attribute) => {
    const current = values[attribute.code];
    const answered = current && Object.values(current).some((slot) => slot !== undefined && slot !== null && slot !== '');
    const invalid = attribute.isRequired && !answered;
    const id = `tax-attr-${attribute.code}`;
    // §5.3 — an active variant axis already owns this attribute; the single-value
    // editor stays out of its way and the merchant edits it in the Variants panel.
    if (variantAxisCodes.includes(attribute.code)) {
      return <div key={attribute.code} className="space-y-1 rounded-control border border-border p-3">
        <p className="text-label text-foreground"><bdi dir="auto">{attribute.titleFa}</bdi></p>
        <p className="text-caption text-muted-foreground">{t('merchant.products.variants.managedViaVariants')}</p>
      </div>;
    }
    return <div key={attribute.code} className="space-y-1 rounded-control border border-border p-3">
      {attribute.dataType === 'boolean' ? (
        /* §5.3 bug 3 — mirrors the `VisibilityRow` wrapper exactly: one row, control at
           the start in both directions, label at the end, single accessible name. */
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={id} className="mb-0 cursor-pointer text-label text-foreground">
            <bdi dir="auto">{attribute.titleFa}</bdi>
            {attribute.isRequired ? <span aria-hidden="true"> *</span> : null}
          </Label>
          <Switch
            id={id}
            checked={current?.booleanValue === true}
            onCheckedChange={(next) => setSlot(attribute.code, { booleanValue: next })}
            ariaLabel={attribute.titleFa}
          />
        </div>
      ) : (
        <>
          <label htmlFor={id} className="text-label text-foreground"><bdi dir="auto">{attribute.titleFa}</bdi>{attribute.isRequired ? <span aria-hidden="true"> *</span> : null}</label>
          {attribute.dataType === 'select' ? <SelectControl id={id} attribute={attribute} current={current} invalid={invalid} onSelect={(code) => setSlot(attribute.code, { optionCode: code })} onCustom={(text) => setSlot(attribute.code, { customText: text })} /> : <div className="flex items-center gap-2"><Input id={id} className="min-h-11 text-base" type={attribute.dataType === 'number' ? 'number' : 'text'} inputMode={attribute.dataType === 'number' ? 'decimal' : undefined} aria-required={attribute.isRequired} aria-invalid={invalid} value={attribute.dataType === 'number' ? (current?.numberValue !== undefined && current?.numberValue !== null ? String(current.numberValue) : '') : (current?.textValue ?? '')} onChange={(event) => setSlot(attribute.code, attribute.dataType === 'number' ? { numberValue: event.target.value === '' ? undefined : Number(event.target.value) } : { textValue: event.target.value })} />{attribute.unit?.symbol ? <span className="shrink-0 rounded-control bg-muted px-2 py-1 text-caption text-foreground"><bdi>{attribute.unit.symbol}</bdi></span> : null}</div>}
        </>
      )}
      {invalid ? <p role="alert" className="text-caption text-destructive">{t('taxonomy.required')}</p> : null}
    </div>;
  })}</fieldset>)}</div>;
}

interface SelectAttribute {
  code: string;
  titleFa: string;
  isRequired: boolean;
  allowCustom: boolean;
  options: { code: string; labelFa: string }[];
}

/** Closed dropdown when allowCustom=false; option OR free text when allowCustom=true. */
function SelectControl({ id, attribute, current, invalid, onSelect, onCustom }: { id: string; attribute: SelectAttribute; current: StructuredDraftValue | undefined; invalid: boolean; onSelect: (code: string | undefined) => void; onCustom: (text: string | undefined) => void }) {
  const { t } = useTranslation();
  const usingCustom = Boolean(current?.customText);
  if (!attribute.allowCustom) {
    return <select id={id} className="min-h-11 w-full rounded-control border border-border bg-background px-3 text-input text-base text-foreground" value={current?.optionCode ?? ''} aria-required={attribute.isRequired} aria-invalid={invalid} onChange={(event) => onSelect(event.target.value || undefined)}><option value="">{t('taxonomy.select')}</option>{attribute.options.map((option) => <option key={option.code} value={option.code}>{option.labelFa}</option>)}</select>;
  }
  return <div className="space-y-2">
    <select id={id} className="min-h-11 w-full rounded-control border border-border bg-background px-3 text-input text-base text-foreground" value={usingCustom ? '__custom__' : current?.optionCode ?? ''} aria-required={attribute.isRequired} aria-invalid={invalid} onChange={(event) => {
      if (event.target.value === '__custom__') onCustom(''); else onSelect(event.target.value || undefined);
    }}><option value="">{t('taxonomy.select')}</option>{attribute.options.map((option) => <option key={option.code} value={option.code}>{option.labelFa}</option>)}<option value="__custom__">{t('taxonomy.customValuePlaceholder')}</option></select>
    {usingCustom || current?.customText === '' ? <Input aria-label={t('taxonomy.customValuePlaceholder')} className="min-h-11 text-base" placeholder={t('taxonomy.customValuePlaceholder')} value={current?.customText ?? ''} onChange={(event) => onCustom(event.target.value)} /> : null}
  </div>;
}
