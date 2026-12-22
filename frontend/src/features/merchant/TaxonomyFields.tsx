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

interface TaxonomyPickerProps {
  value: string | null;
  displayPath?: string | null;
  onChange: (leafSlug: string | null, pathFa: string | null) => void;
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
  const pick = (slug: string, path: string) => {
    onChange(slug, path);
    close();
  };

  return <section className="space-y-2" aria-label={t('taxonomy.category')}>
    <div className="flex items-center gap-2">
      <p className="min-w-0 flex-1 text-caption text-foreground">{value ? displayPath ?? value : t('taxonomy.notSelected')}</p>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>{t(value ? 'taxonomy.change' : 'taxonomy.choose')}</Button>
      {value ? <Button type="button" variant="ghost" onClick={() => onChange(null, null)}>{t('taxonomy.unlink')}</Button> : null}
    </div>
    {open ? <BottomSheet open onClose={close} title={t('taxonomy.choose')} size="tall">
      <div className="space-y-3">
        <label className="block text-label text-foreground" htmlFor="taxonomy-search">{t('taxonomy.search')}</label>
        <Input id="taxonomy-search" value={search} onChange={(event) => setSearch(event.target.value)} autoComplete="off" />
        {search.trim() ? results.isPending ? <p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loading')}</p> : results.isError ? <ErrorState title={taxonomyError(results.error)} onRetry={() => void results.refetch()} /> : results.data?.length ? <ul className="space-y-1">{results.data.map((leaf) => <li key={leaf.slug}><Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-start whitespace-normal text-start" onClick={() => pick(leaf.slug, leaf.pathFa)}><span><span className="block">{leaf.titleFa}</span><span className="block text-caption text-muted-foreground">{leaf.pathFa}</span></span></Button></li>)}</ul> : <p className="text-caption text-muted-foreground">{t('taxonomy.noResults')}</p> : tree.isPending ? <p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loading')}</p> : tree.isError ? <ErrorState title={taxonomyError(tree.error)} onRetry={() => void tree.refetch()} /> : <div className="space-y-3">
          {!root ? <ul className="space-y-1">{tree.data?.map((item) => <li key={item.slug}><Button type="button" variant="ghost" className="w-full justify-start" onClick={() => setRoot(item)}>{item.titleFa}</Button></li>)}</ul> : <>
            <Button type="button" variant="outline" onClick={() => { setRoot(null); setMiddle(null); }}>{t('taxonomy.back')} · {root.titleFa}</Button>
            <ul className="space-y-1">{root.children.map((item) => <li key={item.slug}><Button type="button" variant={middle?.slug === item.slug ? 'secondary' : 'ghost'} className="w-full justify-start" onClick={() => setMiddle(item)}>{item.titleFa}</Button></li>)}</ul>
            {middle ? children.isPending ? <p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loading')}</p> : children.isError ? <ErrorState title={problemMessage(children.error, t, 'taxonomy.error')} onRetry={() => void children.refetch()} /> : <ul className="space-y-1 border-t border-border pt-2">{children.data?.map((leaf) => <li key={leaf.slug}><Button type="button" variant="ghost" className="h-auto min-h-11 w-full justify-start whitespace-normal text-start" onClick={() => pick(leaf.slug, `${root.titleFa} / ${middle.titleFa} / ${leaf.titleFa}`)}>{leaf.titleFa}</Button></li>)}</ul> : null}
          </>}
        </div>}
      </div>
    </BottomSheet> : null}
  </section>;
}

interface TaxonomyAttributesProps {
  leafSlug: string | null;
  values: Record<string, string | number | boolean>;
  onChange: (values: Record<string, string | number | boolean>, types?: Record<string, string>) => void;
}

export function TaxonomyAttributes({ leafSlug, values, onChange }: TaxonomyAttributesProps) {
  const { t } = useTranslation();
  const leaf = useTaxonomyLeaf(leafSlug);
  if (!leafSlug) return null;
  if (leaf.isPending) return <p role="status" className="text-caption text-muted-foreground">{t('taxonomy.loadingAttributes')}</p>;
  if (leaf.isError || !leaf.data) return <ErrorState title={problemMessage(leaf.error, t, 'taxonomy.error')} onRetry={() => void leaf.refetch()} />;
  const change = (code: string, next: string | number | boolean | undefined) => {
    const updated = { ...values };
    if (next === undefined || next === '') delete updated[code]; else updated[code] = next;
    onChange(updated, { [code]: leaf.data?.groups.flatMap((group) => group.attributes).find((attribute) => attribute.code === code)?.dataType ?? 'text' });
  };
  return <div className="space-y-4">{leaf.data.groups.map((group) => <fieldset key={group.groupFa} className="space-y-2"><legend className="text-label font-semibold text-foreground">{group.groupFa}</legend>{group.attributes.map((attribute) => {
    const current = values[attribute.code];
    const invalid = attribute.isRequired && (current === undefined || current === '');
    const id = `tax-attr-${attribute.code}`;
    return <div key={attribute.code} className="space-y-1 rounded-control border border-border p-3">
      <label htmlFor={id} className="text-label text-foreground">{attribute.titleFa}{attribute.isRequired ? <span aria-hidden="true"> *</span> : null}</label>
      {attribute.dataType === 'select' ? <select id={id} className="min-h-11 w-full rounded-control border border-border bg-background px-3 text-input text-base text-foreground" value={typeof current === 'string' ? current : ''} aria-required={attribute.isRequired} aria-invalid={invalid} onChange={(event) => change(attribute.code, event.target.value || undefined)}><option value="">{t('taxonomy.select')}</option>{attribute.options.map((option) => <option key={option.code} value={option.code}>{option.labelFa}</option>)}</select> : attribute.dataType === 'boolean' ? <Switch id={id} checked={current === true} ariaLabel={attribute.titleFa} onCheckedChange={(next) => change(attribute.code, next)} /> : <div className="flex items-center gap-2"><Input id={id} type={attribute.dataType === 'number' ? 'number' : 'text'} inputMode={attribute.dataType === 'number' ? 'decimal' : undefined} value={typeof current === 'string' || typeof current === 'number' ? String(current) : ''} aria-required={attribute.isRequired} aria-invalid={invalid} onChange={(event) => change(attribute.code, attribute.dataType === 'number' ? (event.target.value === '' ? undefined : Number(event.target.value)) : event.target.value)} />{attribute.unit?.symbol ? <span className="shrink-0 rounded-control bg-muted px-2 py-1 text-caption text-foreground">{attribute.unit.symbol}</span> : null}</div>}
      {invalid ? <p role="alert" className="text-caption text-destructive">{t('taxonomy.required')}</p> : null}
    </div>;
  })}</fieldset>)}</div>;
}
