import '@/shared/lib/i18n-v040';
import '@/shared/lib/i18n-v070-merchant-b';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { apiClient } from '@/shared/api/client';
import { formatDateTime, formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { ModalDialog } from '@/shared/ui/dialog';
import { ImageOff, X } from '@/shared/ui/icons';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { Select } from '@/shared/ui/select';
import { ErrorState, LoadingState } from '@/shared/ui/state-views';
import { Textarea } from '@/shared/ui/textarea';
import type { components } from '@/types/api';
import { channelCodeMessage, channelProblem } from './channel-copy';

type ChannelDraft = components['schemas']['ChannelDraftDto'];
type CategoryDto = components['schemas']['CategoryDto'];
type CompleteResult = components['schemas']['CompleteDraftsResult'];

export interface ChannelDraftSheetProps {
  draftId: string | null;
  tenantKey: string;
  /** Shop currency code (`IRT`/`IRR`) — the price label names its unit. */
  currency: string;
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
 * keeps the target's messages and folds the source's media into them, delete leaves
 * the channel messages alone and only drops the shop's staging row.
 *
 * §8 — the title row (and its ×) is pinned (`stickyHeader`), the two timestamps live
 * in the pinned header line with an explicit label each, and «تبدیل به محصول» is a
 * first-class action instead of a detour through the list's bulk bar.
 */
export function ChannelDraftSheet({
  draftId,
  tenantKey,
  currency,
  mergeTargets,
  onClose,
  onChanged,
}: ChannelDraftSheetProps) {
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
  // §8 — the completion banner names the draft (its title becomes the product name)
  // and can be dismissed with its own ×; the raw draft id never surfaces.
  const [converted, setConverted] = useState<{ productId: string; title: string } | null>(null);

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

  const convertMutation = useMutation({
    mutationFn: async (): Promise<CompleteResult> => {
      if (!draft) {
        throw new Error('draft_unavailable');
      }
      const { data, error } = await apiClient.POST('/api/v1/merchant/channel/drafts/complete', {
        body: { ids: [draft.id] },
      });
      if (error || !data) {
        throw error ?? new Error('draft_complete_failed');
      }
      return data;
    },
    onSuccess: (result) => {
      const item = result.completed[0];
      if (!item) {
        onChanged({ tone: 'error', text: channelCodeMessage(result.failed[0]?.errorCode, t) });
        return;
      }
      setConverted({ productId: item.productId, title: draft?.title ?? t('channel.drafts.untitled') });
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

  const duplicateProductId = draft?.duplicateOfProductId ?? null;
  const missingPrice = draft ? draft.price == null : true;
  const draftName = draft?.title ?? t('channel.drafts.untitled');

  // §8 — both instants are labelled, so «ساخته‌شده» and «نگه‌داری تا» can no longer be
  // mistaken for each other; they ride the pinned header line.
  const headerMeta = draft
    ? `${t('merchantB.drafts.createdAt', { when: formatDateTime(draft.createdAt, lang) })} · ${t(
        'merchantB.drafts.keptUntil',
        { when: formatDateTime(draft.expiresAt, lang) },
      )}`
    : undefined;

  return (
    <>
      <ModalDialog
        open={Boolean(draftId)}
        title={t('channel.review.title')}
        description={headerMeta}
        onClose={onClose}
        className="sm:max-w-lg"
        stickyHeader
      >
        {draftQuery.isLoading ? <LoadingState rows={2} /> : null}

        {draftQuery.isError ? (
          <ErrorState message={t('channel.loadFailed')} onRetry={() => void draftQuery.refetch()} />
        ) : null}

        {draft ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-caption">
              <span className="rounded-badge border border-border bg-muted px-2.5 py-0.5 font-medium text-foreground">
                {missingPrice && draft.status === 'ready'
                  ? t('merchantB.drafts.needsPrice')
                  : t(`channel.statuses.${draft.status}`, { defaultValue: draft.status })}
              </span>
              {duplicateProductId ? (
                <span className="rounded-badge border border-warning-foreground/40 bg-warning-soft px-2.5 py-0.5 text-warning-foreground">
                  {t('channel.drafts.duplicate')}
                </span>
              ) : null}
            </div>

            {converted ? (
              <div
                role="status"
                data-testid="draft-completion-banner"
                className="flex items-start justify-between gap-2 rounded-control border border-success-foreground/40 bg-success-soft px-3 py-2 text-caption text-success-foreground"
              >
                <p className="min-w-0 break-words">
                  {t('merchantB.drafts.convertDone', { title: converted.title })}{' '}
                  <Link
                    to={`/merchant/products?product=${converted.productId}`}
                    className="underline underline-offset-2"
                  >
                    {t('merchantB.drafts.openProduct')}
                  </Link>
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="-me-2 -mt-1 shrink-0"
                  aria-label={t('common.close')}
                  onClick={() => setConverted(null)}
                >
                  <X className="size-4" aria-hidden="true" />
                </Button>
              </div>
            ) : null}

            <section className="space-y-1">
              <h3 className="text-label text-muted-foreground">{t('merchantB.drafts.captionTitle')}</h3>
              {/* The draft caption is the raw text the merchant wrote in the channel,
                  so it has no markup to parse: one `<p>` per caption, same tokens. */}
              <div className="rounded-control border border-border bg-background p-3">
                <p data-testid="channel-draft-caption" className="whitespace-pre-wrap break-words text-body text-foreground">
                  {draft.caption}
                </p>
              </div>
            </section>

            <section className="space-y-1">
              <h3 className="text-label text-muted-foreground">{t('channel.review.media')}</h3>
              {draft.media.length === 0 ? (
                <p className="flex items-center gap-2 text-caption text-muted-foreground">
                  <ImageOff className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  {t('channel.review.mediaEmpty')}
                </p>
              ) : (
                <ul className="divide-y divide-border text-caption">
                  {draft.media.map((item, index) => (
                    <li
                      key={`${item.kind}-${item.position}`}
                      className="flex items-center justify-between gap-2 py-1.5"
                    >
                      <span className="flex min-w-0 items-center gap-2 text-foreground">
                        {/* §8 — no thumbnail URL exists on `ChannelDraftMediaDto`, so the
                            row carries its position instead of a repeated «عکس — ذخیره شد». */}
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {t('merchantB.drafts.mediaIndex', {
                            index: formatNumber(index + 1, lang),
                            total: formatNumber(draft.media.length, lang),
                          })}
                        </span>
                        <span className="truncate">
                          {t(`channel.media.kinds.${item.kind}`, { defaultValue: item.kind })}
                        </span>
                      </span>
                      <span className={item.stored ? 'shrink-0 text-muted-foreground' : 'shrink-0 text-destructive'}>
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
                    <Label htmlFor="channel-draft-price">
                      {t('merchantB.drafts.priceUnit', { unit: t(`currencies.${currency}`, { defaultValue: currency }) })}
                    </Label>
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
                    rows={4}
                    className="field-sizing-content min-h-24"
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                  />
                </div>
                {/* §8 — the three actions below share one column and one weight, so
                    «ذخیرهٔ تغییرات» is no longer a lone full-width button floating above
                    «تبدیل به محصول» / «حذف پیش‌نویس». */}
                <Button type="submit" variant="outline" className="min-h-11 w-full" disabled={patchMutation.isPending}>
                  {patchMutation.isPending ? t('common.saving') : t('merchantB.drafts.saveChanges')}
                </Button>
              </form>
            ) : (
              <p className="rounded-control border border-border bg-muted px-3 py-2 text-caption text-muted-foreground">
                {t('channel.drafts.readOnly')}
              </p>
            )}

            {editable || draft.status === 'completed' ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="flex flex-col justify-between gap-2 rounded-control border border-border p-3">
                  {draft.status === 'completed' ? (
                    <>
                      <p className="break-words text-caption text-muted-foreground">
                        {t('merchantB.drafts.convertDone', { title: draftName })}
                      </p>
                      {draft.productId ? (
                        <Link
                          to={`/merchant/products?product=${draft.productId}`}
                          className="inline-flex min-h-11 items-center justify-center rounded-control border border-border px-4 text-label text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card"
                        >
                          {t('merchantB.drafts.viewProduct')}
                        </Link>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <p className="text-caption text-muted-foreground">
                        {missingPrice ? t('merchantB.drafts.needsPriceHint') : t('merchantB.drafts.convertHint')}
                      </p>
                      <Button
                        type="button"
                        className="min-h-11"
                        disabled={missingPrice || convertMutation.isPending}
                        onClick={() => convertMutation.mutate()}
                      >
                        {convertMutation.isPending ? t('channel.drafts.completePending') : t('merchantB.drafts.convert')}
                      </Button>
                    </>
                  )}
                </div>

                {editable ? (
                  <div className="flex flex-col justify-between gap-2 rounded-control border border-destructive-soft-foreground/40 p-3">
                    <p className="text-caption text-muted-foreground">{t('merchantB.drafts.trashBody')}</p>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 border-destructive-soft-foreground/40 text-destructive-soft-foreground hover:bg-destructive-soft"
                      disabled={discardMutation.isPending}
                      onClick={() => setDiscardOpen(true)}
                    >
                      {t('merchantB.drafts.deleteDraft')}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {editable ? (
              <div className="space-y-2 rounded-control border border-border p-3">
                <h3 className="text-label text-foreground">{t('merchantB.drafts.mergeTarget')}</h3>
                <p className="text-caption text-muted-foreground">{t('merchantB.drafts.mergeHint')}</p>
                <Select
                  id="channel-draft-merge-target"
                  aria-label={t('merchantB.drafts.mergeTarget')}
                  value={mergeTarget}
                  onChange={(event) => setMergeTarget(event.target.value)}
                >
                  <option value="">{t('merchantB.drafts.mergePlaceholder')}</option>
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
                  className="min-h-11 w-full"
                  disabled={mergeTarget === '' || mergeMutation.isPending}
                  onClick={() => setMergeOpen(true)}
                >
                  {t('channel.merge.action')}
                </Button>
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

      {/* §8 — the confirm names the draft, so the merchant sees *which* one goes. */}
      <ConfirmDialog
        open={discardOpen}
        title={t('merchantB.drafts.trashTitle', { title: draftName })}
        description={t('merchantB.drafts.trashBody')}
        confirmLabel={t('merchantB.drafts.deleteDraft')}
        busy={discardMutation.isPending}
        onConfirm={() => discardMutation.mutate()}
        onCancel={() => setDiscardOpen(false)}
      />
    </>
  );
}
