import '@/shared/lib/i18n-v040';
import '@/shared/lib/i18n-v070-merchant-b';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Suspense, lazy, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { formatDateTime, formatMoney, formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { FilterChips } from '@/shared/ui/filter-chips';
import { Check, Inbox } from '@/shared/ui/icons';
import { EmptyState, ErrorState, LoadingState } from '@/shared/ui/state-views';
import type { components } from '@/types/api';
import { channelCodeMessage, channelProblem } from './channel-copy';
import { DraftsOverflowMenu } from './drafts-overflow-menu';
import { MERCHANT_FEATURE, useMerchantFeatures } from './useMerchantFeatures';

type DraftListItem = components['schemas']['ChannelDraftListItemDto'];
type CompleteResult = components['schemas']['CompleteDraftsResult'];

const ChannelDraftSheet = lazy(() =>
  import('./ChannelDraftSheet').then((module) => ({ default: module.ChannelDraftSheet })),
);

const STATUS_FILTERS = ['ready', 'collecting', 'completed', 'discarded', 'expired'] as const;
type StatusFilter = 'all' | (typeof STATUS_FILTERS)[number];

const PAGE_SIZE = 20;

function isStatusFilter(value: string | null): value is StatusFilter {
  return value !== null && (value === 'all' || (STATUS_FILTERS as readonly string[]).includes(value));
}

/**
 * F2.2 — the drafts inbox at `/merchant/channel/drafts`.
 *
 * The list is a *queue*, not a catalog: it is cursor-paged, it can be filtered by the
 * lifecycle status the backend reports, and every row that is still `ready` can be
 * picked and completed in one atomic-per-draft batch whose report is shown draft by
 * draft (the endpoint answers `{completed, failed}` — a partial success is a normal
 * outcome, so it is rendered as one).
 *
 * State ownership: the filter lives in the URL (`?status=`, deep-linkable), the
 * cursor belongs to the query layer, and only the selection + the open sheet are
 * component state.
 */
export function MerchantChannelDraftsPage() {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const tenantKey = session?.activeTenant?.id ?? 'none';
  const currency = session?.activeTenant?.currency ?? 'IRT';

  const { flags, isLoading: flagsLoading } = useMerchantFeatures(tenantKey);
  const ingestionOn = flags[MERCHANT_FEATURE.channelIngestion] === true;

  const [searchParams, setSearchParams] = useSearchParams();
  const rawStatus = searchParams.get('status');
  const statusFilter: StatusFilter = isStatusFilter(rawStatus) ? rawStatus : 'all';

  const [selected, setSelected] = useState<string[]>([]);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [completion, setCompletion] = useState<CompleteResult | null>(null);
  const [discardId, setDiscardId] = useState<string | null>(null);
  const [endOpen, setEndOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // One minute is the TTL granularity a merchant can act on; the interval only keeps
  // the countdown honest while the page is mounted.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const draftsKey = ['merchant', tenantKey, 'channel-drafts', statusFilter] as const;
  const draftsQuery = useInfiniteQuery({
    queryKey: draftsKey,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }): Promise<components['schemas']['ChannelDraftListDto']> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/channel/drafts', {
        params: {
          query: {
            status: statusFilter === 'all' ? undefined : statusFilter,
            cursor: pageParam,
            limit: PAGE_SIZE,
          },
        },
      });
      if (error || !data) {
        throw error ?? new Error('drafts_unavailable');
      }
      return data;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: ingestionOn && tenantKey !== 'none',
    retry: false,
  });

  const rows: DraftListItem[] = draftsQuery.data?.pages.flatMap((page) => page.items) ?? [];
  // §8 — a draft without a price cannot become a product, so it is never a candidate for
  // bulk completion: not in «انتخاب همه», not selectable on the card either.
  const readyIds = rows
    .filter((row) => row.status === 'ready' && row.price != null)
    .map((row) => row.id);

  const completeMutation = useMutation({
    mutationFn: async (ids: string[]): Promise<CompleteResult> => {
      const { data, error } = await apiClient.POST('/api/v1/merchant/channel/drafts/complete', {
        body: { ids },
      });
      if (error || !data) {
        throw error ?? new Error('draft_complete_failed');
      }
      return data;
    },
    onSuccess: (result) => {
      setCompletion(result);
      setSelected([]);
      setNotice(null);
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'channel-drafts'] });
    },
    onError: (error) => {
      setCompletion(null);
      setNotice({ tone: 'error', text: channelProblem(error, t) });
    },
  });

  const discardMutation = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await apiClient.POST('/api/v1/merchant/channel/drafts/{id}/discard', {
        params: { path: { id } },
      });
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      setDiscardId(null);
      setNotice({ tone: 'ok', text: t('channel.discard.done') });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'channel-drafts'] });
    },
    onError: (error) => {
      setDiscardId(null);
      setNotice({ tone: 'error', text: channelProblem(error, t) });
    },
  });

  const endSessionMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await apiClient.POST('/api/v1/merchant/channel/session/end');
      if (error || !data) {
        throw error ?? new Error('session_end_failed');
      }
      return data;
    },
    onSuccess: (result) => {
      setEndOpen(false);
      setNotice({
        tone: 'ok',
        text: t('channel.session.ended', { count: formatNumber(result.session.draftCount, lang) }),
      });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'channel-drafts'] });
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'channel'] });
    },
    onError: (error) => {
      setEndOpen(false);
      setNotice({ tone: 'error', text: channelProblem(error, t) });
    },
  });

  const toggleSelected = (id: string) => {
    setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  };

  const titleFor = (draftId: string) =>
    rows.find((row) => row.id === draftId)?.title ?? t('channel.drafts.untitled');

  const featureOff =
    !flagsLoading && (!ingestionOn || tenantKey === 'none') ? (
      <EmptyState
        icon={<Inbox className="size-6" strokeWidth={1.75} aria-hidden="true" />}
        title={t('channel.drafts.title')}
        description={t('errors.feature_disabled')}
        action={
          <Button asChild variant="outline" className="min-h-11">
            <Link to="/merchant/products">{t('merchant.nav.products')}</Link>
          </Button>
        }
      />
    ) : null;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-page-title text-foreground">{t('channel.drafts.title')}</h1>
          <p className="text-caption text-muted-foreground">{t('channel.drafts.subtitle')}</p>
        </div>
        {ingestionOn && tenantKey !== 'none' ? (
          <DraftsOverflowMenu
            items={[
              {
                label: t('merchantB.drafts.endSession'),
                onSelect: () => setEndOpen(true),
                destructive: true,
              },
            ]}
          />
        ) : null}
      </div>

      {featureOff}

      {!featureOff ? (
        <>
          <FilterChips<StatusFilter>
            ariaLabel={t('channel.drafts.filtersLabel')}
            mode="single"
            selected={statusFilter === 'all' ? [] : [statusFilter]}
            onClear={() => setSearchParams({}, { replace: true })}
            onToggle={(value) =>
              setSearchParams(value === statusFilter ? {} : { status: value }, { replace: true })
            }
            options={STATUS_FILTERS.map((status) => ({
              value: status,
              label: t(`merchantB.drafts.filter.${status}`, {
                defaultValue: t(`channel.statuses.${status}`, { defaultValue: status }),
              }),
            }))}
          />

          {notice ? (
            <p
              role={notice.tone === 'error' ? 'alert' : 'status'}
              className={cn(
                'rounded-control border px-3 py-2 text-caption',
                notice.tone === 'error'
                  ? 'border-destructive bg-destructive-soft text-destructive'
                  : 'border-border bg-muted text-foreground',
              )}
            >
              {notice.text}
            </p>
          ) : null}

          {selected.length > 0 ? (
            <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-control border border-border bg-card p-3">
              <p className="text-caption text-foreground">
                {t('merchantB.drafts.selectedCount', { count: formatNumber(selected.length, lang) })}
              </p>
              <Button
                type="button"
                className="min-h-11"
                disabled={completeMutation.isPending}
                onClick={() => completeMutation.mutate(selected)}
              >
                {completeMutation.isPending ? t('channel.drafts.completePending') : t('merchantB.drafts.convert')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="min-h-11"
                onClick={() => setSelected([])}
              >
                {t('merchantB.drafts.clearSelection')}
              </Button>
              {readyIds.length > selected.length ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11"
                  onClick={() => setSelected(readyIds)}
                >
                  {t('channel.drafts.selectAll')}
                </Button>
              ) : null}
            </div>
          ) : null}

          {completion ? (
            <section className="space-y-2 rounded-control border border-border bg-card p-3">
              <h2 className="text-section-title text-foreground">{t('channel.drafts.completeTitle')}</h2>
              {completion.completed.length === 0 && completion.failed.length === 0 ? (
                <p className="text-caption text-muted-foreground">{t('channel.drafts.completeNone')}</p>
              ) : null}
              {completion.completed.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-caption text-success-foreground">
                    {t('channel.drafts.completeCompleted', {
                      count: formatNumber(completion.completed.length, lang),
                    })}
                  </p>
                  <ul className="space-y-1 text-caption">
                    {completion.completed.map((item) => (
                      <li key={item.draftId} className="flex flex-wrap items-center gap-2">
                        <span className="text-foreground">{titleFor(item.draftId)}</span>
                        <Link to={`/merchant/products?product=${item.productId}`} className="text-primary-text underline-offset-2 hover:underline">
                          {t('merchantB.drafts.openProduct')}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {completion.failed.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-caption text-destructive">
                    {t('channel.drafts.completeFailed', {
                      count: formatNumber(completion.failed.length, lang),
                    })}
                  </p>
                  <ul className="space-y-1 text-caption">
                    {completion.failed.map((item) => (
                      <li key={item.draftId} className="flex flex-wrap items-center gap-2">
                        <span className="text-foreground">{titleFor(item.draftId)}</span>
                        <span className="text-muted-foreground">{channelCodeMessage(item.errorCode, t)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : null}

          {draftsQuery.isLoading ? <LoadingState rows={3} /> : null}

          {draftsQuery.isError ? (
            <ErrorState message={t('channel.loadFailed')} onRetry={() => void draftsQuery.refetch()} />
          ) : null}

          {!draftsQuery.isLoading && !draftsQuery.isError && rows.length === 0 ? (
            <EmptyState
              icon={<Inbox className="size-6" strokeWidth={1.75} aria-hidden="true" />}
              title={t('channel.drafts.title')}
              description={statusFilter === 'all' ? t('channel.drafts.empty') : t('channel.drafts.emptyFiltered')}
            />
          ) : null}

          <ul className="space-y-3">
            {rows.map((row) => {
              const active = row.status === 'ready' || row.status === 'collecting';
              // §8 — the list item can arrive with `price` absent rather than `null`; the old
              // `!== null` guard let `undefined` through to `formatMoney` («undefined تومان»).
              const price = row.price;
              const missingPrice = price == null;
              const selectable = row.status === 'ready' && !missingPrice;
              const checked = selected.includes(row.id);
              const msLeft = Math.max(0, new Date(row.expiresAt).getTime() - now);
              const expired = msLeft <= 0;
              const hours = Math.floor(msLeft / 3_600_000);
              const minutes = Math.floor((msLeft % 3_600_000) / 60_000);
              // The preview starts with the same title the card prints above it — printing
              // both was the duplicate QA flagged.
              const previewLines = (row.captionPreview ?? '').split('\n');
              const previewBody =
                row.title && previewLines[0]?.trim() === row.title.trim()
                  ? previewLines.slice(1).join('\n').trim()
                  : (row.captionPreview ?? '');
              return (
                <li key={row.id} className="space-y-3 rounded-card border border-border bg-card p-4 text-card-foreground">
                  <div className="flex flex-wrap items-center gap-2 text-caption">
                    {selectable ? (
                      <span className="inline-flex items-center">
                        {/* §B2 audit fix — the 20 px input was measured as the touch target.
                            The native input now fills a 44 px hit box (invisible, keeps
                            Space + form semantics) and a sibling span draws the 20 px box
                            through `peer-checked`, the same shape as the orders list. */}
                        <span className="relative grid size-11 shrink-0 place-items-center">
                          <input
                            id={`channel-draft-select-${row.id}`}
                            type="checkbox"
                            className="peer absolute inset-0 m-0 size-11 cursor-pointer appearance-none rounded-control bg-transparent text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                            checked={checked}
                            onChange={() => toggleSelected(row.id)}
                          />
                          <span
                            aria-hidden="true"
                            className="pointer-events-none grid size-5 place-items-center rounded-[4px] border border-border bg-background text-primary-foreground peer-checked:border-primary peer-checked:bg-primary [&>svg]:opacity-0 peer-checked:[&>svg]:opacity-100"
                          >
                            <Check className="size-3.5" strokeWidth={2.5} />
                          </span>
                        </span>
                        <label htmlFor={`channel-draft-select-${row.id}`} className="ms-2 text-muted-foreground">
                          {t('channel.drafts.select')}
                        </label>
                      </span>
                    ) : null}
                    <span
                      className={cn(
                        'rounded-badge border px-2.5 py-0.5 font-medium',
                        missingPrice && row.status === 'ready'
                          ? 'border-warning-foreground/40 bg-warning-soft text-warning-foreground'
                          : 'border-border bg-muted text-foreground',
                      )}
                    >
                      {missingPrice && row.status === 'ready'
                        ? t('merchantB.drafts.needsPrice')
                        : t(`channel.statuses.${row.status}`, { defaultValue: row.status })}
                    </span>
                    {/* §8 — only a draft that is still being kept has a hold window: a
                        completed/removed/expired row has no timer to count down. */}
                    {active ? (
                      <span
                        data-testid="draft-timer"
                        className={cn('tabular-nums', expired ? 'text-destructive' : 'text-muted-foreground')}
                      >
                        {expired
                          ? t('merchantB.drafts.holdExpired')
                          : t('merchantB.drafts.remaining', {
                              hours: formatNumber(hours, lang),
                              minutes: formatNumber(minutes, lang),
                            })}
                      </span>
                    ) : null}
                    {row.duplicateOfProductId ? (
                      <Link
                        to={`/merchant/products?product=${row.duplicateOfProductId}`}
                        /* §B2 audit fix — a 22.8 px pill is not a hit target: the anchor now
                           is a 44 px row (inline-flex + min-h-11) and the pill keeps its
                           visual weight through the badge radius + padding. */
                        className="inline-flex min-h-11 items-center rounded-badge border border-warning-foreground/40 bg-warning-soft px-2.5 text-warning-foreground underline-offset-2 hover:underline"
                      >
                        {t('channel.drafts.duplicate')}
                      </Link>
                    ) : null}
                  </div>

                  <div className="space-y-1">
                    <h2 className="text-section-title text-foreground">
                      {row.title ?? t('channel.drafts.untitled')}
                    </h2>
                    {missingPrice ? (
                      <p data-testid="draft-price" className="text-body text-muted-foreground">
                        {t('merchantB.drafts.priceMissing')}
                      </p>
                    ) : (
                      <p data-testid="draft-price" className="tabular-nums text-body text-foreground">
                        <bdi>{formatMoney(price, currency, lang)}</bdi>
                      </p>
                    )}
                    {previewBody ? (
                      <p className="line-clamp-2 text-caption text-muted-foreground">{previewBody}</p>
                    ) : null}
                    <p className="text-caption text-muted-foreground">
                      {t('channel.drafts.mediaCount', { count: formatNumber(row.mediaCount, lang) })} ·{' '}
                      {formatDateTime(row.createdAt, lang)}
                    </p>
                  </div>

                  {missingPrice && row.status === 'ready' ? (
                    <p className="rounded-control border border-warning-foreground/40 bg-warning-soft px-3 py-2 text-caption text-warning-foreground">
                      {t('merchantB.drafts.needsPriceHint')}
                    </p>
                  ) : null}

                  {row.status === 'collecting' ? (
                    <p className="rounded-control border border-border bg-muted px-3 py-2 text-caption text-muted-foreground">
                      {t('channel.drafts.collectingHint')}
                    </p>
                  ) : null}

                  {/* §8 — «بررسی» and «حذف» carry the same weight; the destructive action is a
                      red outline, and a draft that is no longer active has nothing to delete. */}
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 flex-1 sm:flex-none"
                      onClick={() => setActiveDraftId(row.id)}
                    >
                      {t('channel.drafts.review')}
                    </Button>
                    {active ? (
                      <Button
                        type="button"
                        variant="outline"
                        data-testid="draft-trash"
                        className="min-h-11 flex-1 border-destructive-soft-foreground/40 text-destructive-soft-foreground hover:bg-destructive-soft sm:flex-none"
                        onClick={() => setDiscardId(row.id)}
                      >
                        {t('merchantB.drafts.trash')}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>

          {draftsQuery.hasNextPage ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11 w-full"
              disabled={draftsQuery.isFetchingNextPage}
              onClick={() => void draftsQuery.fetchNextPage()}
            >
              {draftsQuery.isFetchingNextPage ? t('channel.drafts.loadMorePending') : t('channel.drafts.loadMore')}
            </Button>
          ) : null}

          {ingestionOn ? (
            <Suspense fallback={null}>
              <ChannelDraftSheet
                draftId={activeDraftId}
                tenantKey={tenantKey}
                currency={currency}
                mergeTargets={rows.map((row) => ({
                  id: row.id,
                  title: row.title ?? t('channel.drafts.untitled'),
                }))}
                onClose={() => setActiveDraftId(null)}
                onChanged={setNotice}
              />
            </Suspense>
          ) : null}
        </>
      ) : null}

      <ConfirmDialog
        open={discardId !== null}
        title={t('merchantB.drafts.trashTitle', { title: discardId ? titleFor(discardId) : '' })}
        description={t('merchantB.drafts.trashBody')}
        confirmLabel={t('merchantB.drafts.trash')}
        busy={discardMutation.isPending}
        onConfirm={() => {
          if (discardId) {
            discardMutation.mutate(discardId);
          }
        }}
        onCancel={() => setDiscardId(null)}
      />

      <ConfirmDialog
        open={endOpen}
        title={t('merchantB.drafts.endSessionTitle')}
        description={t('merchantB.drafts.endSessionBody')}
        confirmLabel={t('merchantB.drafts.endSession')}
        busy={endSessionMutation.isPending}
        onConfirm={() => endSessionMutation.mutate()}
        onCancel={() => setEndOpen(false)}
      />
    </div>
  );
}
