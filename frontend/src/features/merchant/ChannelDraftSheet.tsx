import '@/shared/lib/i18n-v040';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { formatDateTime, formatRemainingTime } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { ModalDialog } from '@/shared/ui/dialog';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Select } from '@/shared/ui/select';
import { ErrorState, LoadingState } from '@/shared/ui/state-views';
import { Textarea } from '@/shared/ui/textarea';
import type { components } from '@/types/api';
import { channelProblem } from './channel-copy';

type ChannelDraft = components['schemas']['ChannelDraftDto'];
type CategoryDto = components['schemas']['CategoryDto'];

export interface ChannelDraftSheetProps {
  draftId: string | null;
  tenantKey: string;
  /** Other drafts the merchant can merge this one *into* (same shop). */
  mergeTargets: ReadonlyArray<{ id: string; title: string }>;
  onClose: () => void;
  /** Bubbles the outcome to the page's notice line, then the list refreshes. */
  onChanged: (feedback: { tone: 'ok' | 'error'; text: string }) => void;
}

const EDITABLE = new Set(['ready', 'collecting']);

/**
 * F2.2 — one draft, read and edited in a sheet.
 *
 * The media is already in the channel: nothing here re-uploads it. Every action that
 * moves or drops a draft says what happens to that media *before* it runs — merge
 * keeps the target's messages and folds the source's media into them, discard leaves
 * the channel messages alone and only drops the shop's staging row.
 */
export function ChannelDraftSheet({ draftId, tenantKey, mergeTargets, onClose, onChanged }: ChannelDraftSheetProps) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();

  const [title, setTitle] = useState('');
  const [price, setPrice] = useState('');
  const [description, setDescription] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [mergeTarget, setMergeTarget] = useState('');
  const [discardOpen, setDiscardOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);

  const draftKey = ['merchant', tenantKey, 'channel-draft', draftId ?? 'none'] as const;
  const draftsKey = ['merchant', tenantKey, 'channel-drafts'] as const;

  const draftQuery = useQuery({
    queryKey: draftKey,
    queryFn: async (): Promise<ChannelDraft> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/channel/drafts/{id}', {
        params: { path: { id: draftId ?? '' } },
      });
      if (error || !data) {
        throw error ?? new Error('draft_unavailable');
      }
      return data;
    },
    enabled: Boolean(draftId),
    retry: false,
    staleTime: 0,
  });

  const categoryQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'categories', 100],
    queryFn: async (): Promise<CategoryDto[]> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/categories', {
        params: { query: { page: 1, pageSize: 100 } },
      });
      if (error || !data) {
        throw new Error('categories_unavailable');
      }
      return data.items;
    },
    enabled: Boolean(draftId),
    retry: false,
    staleTime: 5 * 60_000,
  });

  const draft = draftQuery.data ?? null;
  const editable = draft ? EDITABLE.has(draft.status) : false;

  // Form state is seeded once per draft; the query stays the source of truth for
  // everything the sheet *displays* (status, media, duplicate flags).
  useEffect(() => {
    if (!draft) {
      return;
    }
    setTitle(draft.title ?? '');
    setPrice(draft.price === null ? '' : String(draft.price));
    setDescription(draft.description ?? '');
    setCategoryId(draft.categoryId ?? '');
  }, [draft]);

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: draftKey });
    void queryClient.invalidateQueries({ queryKey: draftsKey });
  };

  const patchMutation = useMutation({
    mutationFn: async () => {
      if (!draft) {
        throw new Error('draft_unavailable');
      }
      const parsedPrice = price.trim() === '' ? null : Number(price);
      const { data, error } = await apiClient.PATCH('/api/v1/merchant/channel/drafts/{id}', {
        params: { path: { id: draft.id } },
        body: {
          title: title.trim() === '' ? null : title.trim(),
          price: parsedPrice === null || Number.isFinite(parsedPrice) ? parsedPrice : null,
          description: description.trim() === '' ? null : description.trim(),
          categoryId: categoryId === '' ? null : categoryId,
        },
      });
      if (error || !data) {
        throw error ?? new Error('draft_patch_failed');
      }
      return data;
    },
    onSuccess: () => {
      onChanged({ tone: 'ok', text: t('channel.review.saved') });
      refresh();
    },
    onError: (error) => {
      onChanged({ tone: 'error', text: channelProblem(error, t) });
    },
  });

  const mergeMutation = useMutation({
    mutationFn: async () => {
      if (!draft) {
        throw new Error('draft_unavailable');
      }
      const { data, error } = await apiClient.POST('/api/v1/merchant/channel/drafts/merge', {
        body: { sourceId: draft.id, targetId: mergeTarget },
      });
      if (error || !data) {
        throw error ?? new Error('draft_merge_failed');
      }
      return data;
    },
    onSuccess: () => {
      setMergeOpen(false);
      onChanged({ tone: 'ok', text: t('channel.merge.done') });
      refresh();
      onClose();
    },
    onError: (error) => {
      setMergeOpen(false);
      onChanged({ tone: 'error', text: channelProblem(error, t) });
    },
  });

  const discardMutation = useMutation({
    mutationFn: async () => {
      if (!draft) {
        throw new Error('draft_unavailable');
      }
      const { error } = await apiClient.POST('/api/v1/merchant/channel/drafts/{id}/discard', {
        params: { path: { id: draft.id } },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      setDiscardOpen(false);
      onChanged({ tone: 'ok', text: t('channel.discard.done') });
      refresh();
      onClose();
    },
    onError: (error) => {
      setDiscardOpen(false);
      onChanged({ tone: 'error', text: channelProblem(error, t) });
    },
  });

  const remaining = draft ? formatRemainingTime(draft.expiresAt, Date.now(), lang) : null;
  const duplicateProductId = draft?.duplicateOfProductId ?? null;

  return (
    <>
      <ModalDialog
        open={Boolean(draftId)}
        title={t('channel.review.title')}
        onClose={onClose}
        className="sm:max-w-lg"
      >
      {draftQuery.isLoading ? <LoadingState rows={2} /> : null}

      {draftQuery.isError ? (
        <ErrorState message={t('channel.loadFailed')} onRetry={() => void draftQuery.refetch()} />
      ) : null}

      {draft ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-caption">
            <span className="rounded-badge border border-border bg-muted px-2.5 py-0.5 font-medium text-foreground">
              {t(`channel.statuses.${draft.status}`, { defaultValue: draft.status })}
            </span>
            {remaining ? (
              <span className={cn('tabular-nums', remaining.expired ? 'text-destructive' : 'text-muted-foreground')}>
                <bdi dir="ltr">{remaining.text}</bdi>
              </span>
            ) : null}
            <span className="text-muted-foreground">{formatDateTime(draft.createdAt, lang)}</span>
            {duplicateProductId ? (
              <span className="rounded-badge border border-warning-foreground/40 bg-warning-soft px-2.5 py-0.5 text-warning-foreground">
                {t('channel.drafts.duplicate')}
              </span>
            ) : null}
          </div>

          <section className="space-y-1">
            <h3 className="text-label text-muted-foreground">{t('channel.review.caption')}</h3>
            <p className="whitespace-pre-wrap break-words rounded-control border border-border bg-background p-3 text-caption text-foreground">
              {draft.caption}
            </p>
          </section>

          <section className="space-y-1">
            <h3 className="text-label text-muted-foreground">{t('channel.review.media')}</h3>
            {draft.media.length === 0 ? (
              <p className="text-caption text-muted-foreground">{t('channel.review.mediaEmpty')}</p>
            ) : (
              <ul className="space-y-1 text-caption">
                {draft.media.map((item) => (
                  <li key={`${item.kind}-${item.position}`} className="flex items-center justify-between gap-2">
                    <span className="text-foreground">
                      {t(`channel.media.kinds.${item.kind}`, { defaultValue: item.kind })}
                    </span>
                    <span className={item.stored ? 'text-muted-foreground' : 'text-destructive'}>
                      {item.stored
                        ? t('channel.review.mediaStored')
                        : item.error
                          ? t('channel.review.mediaFailed')
                          : t('channel.review.mediaPending')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {editable ? (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                patchMutation.mutate();
              }}
            >
              <div className="space-y-1">
                <Label htmlFor="channel-draft-title">{t('channel.review.titleLabel')}</Label>
                <Input
                  id="channel-draft-title"
                  value={title}
                  maxLength={120}
                  onChange={(event) => setTitle(event.target.value)}
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="channel-draft-price">{t('channel.review.priceLabel')}</Label>
                  <Input
                    id="channel-draft-price"
                    dir="ltr"
                    inputMode="decimal"
                    value={price}
                    onChange={(event) => setPrice(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="channel-draft-category">{t('channel.review.categoryLabel')}</Label>
                  <Select
                    id="channel-draft-category"
                    value={categoryId}
                    onChange={(event) => setCategoryId(event.target.value)}
                  >
                    <option value="">{t('channel.review.categoryPlaceholder')}</option>
                    {(categoryQuery.data ?? []).map((category) => (
                      <option key={category.id} value={category.id}>
                        {lang === 'fa' ? category.name : (category.nameEn ?? category.name)}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="channel-draft-description">{t('channel.review.descriptionLabel')}</Label>
                <Textarea
                  id="channel-draft-description"
                  rows={3}
                  className="field-sizing-content min-h-11"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </div>
              <Button type="submit" className="min-h-11" disabled={patchMutation.isPending}>
                {patchMutation.isPending ? t('common.saving') : t('channel.review.save')}
              </Button>
            </form>
          ) : (
            <p className="rounded-control border border-border bg-muted px-3 py-2 text-caption text-muted-foreground">
              {t('channel.drafts.readOnly')}
            </p>
          )}

          {editable ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="flex flex-col gap-2 rounded-control border border-border p-3">
                <Label htmlFor="channel-draft-merge-target">{t('channel.merge.target')}</Label>
                <Select
                  id="channel-draft-merge-target"
                  value={mergeTarget}
                  onChange={(event) => setMergeTarget(event.target.value)}
                >
                  <option value="">{t('channel.merge.placeholder')}</option>
                  {mergeTargets
                    .filter((candidate) => candidate.id !== draft.id)
                    .map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.title}
                      </option>
                    ))}
                </Select>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={mergeTarget === '' || mergeMutation.isPending}
                  onClick={() => setMergeOpen(true)}
                >
                  {t('channel.merge.action')}
                </Button>
              </div>
              <div className="flex flex-col gap-2 rounded-control border border-destructive bg-card p-3">
                <p className="text-caption text-muted-foreground">{t('channel.discard.hint')}</p>
                <Button
                  type="button"
                  variant="destructive"
                  className="min-h-11"
                  disabled={discardMutation.isPending}
                  onClick={() => setDiscardOpen(true)}
                >
                  {t('channel.drafts.discard')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      </ModalDialog>

      <ConfirmDialog
        open={mergeOpen}
        title={t('channel.merge.confirmTitle')}
        description={t('channel.merge.confirmBody')}
        confirmLabel={t('channel.merge.action')}
        busy={mergeMutation.isPending}
        onConfirm={() => mergeMutation.mutate()}
        onCancel={() => setMergeOpen(false)}
      />

      <ConfirmDialog
        open={discardOpen}
        title={t('channel.discard.title')}
        description={t('channel.discard.body')}
        confirmLabel={t('channel.drafts.discard')}
        busy={discardMutation.isPending}
        onConfirm={() => discardMutation.mutate()}
        onCancel={() => setDiscardOpen(false)}
      />
    </>
  );
}
