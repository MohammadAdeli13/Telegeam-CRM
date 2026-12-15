import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import '@/shared/lib/i18n-v070-merchant-a';
import {
  campaignCreatedAt,
  campaignProblemKey,
  cancelCampaign,
  getCampaign,
  listCampaigns,
  type CampaignDto,
} from '@/shared/api/campaigns';
import { formatDateTime, formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { triggerHaptic } from '@/shared/lib/telegram';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { EmptyState, ErrorState, LoadingState } from '@/shared/ui/state-views';
import { Pagination } from '@/shared/ui/pagination';
import { StatusIcon } from '@/shared/ui/status-icon';
import {
  CAMPAIGN_PAGE_SIZE,
  CAMPAIGN_POLL_INTERVAL_MS,
  campaignProgressPercent,
  campaignProgressSegments,
  campaignStatusBadgeVariant,
  campaignStatusCopyKey,
  campaignStatusIconKey,
  isCampaignActive,
} from './campaign-rules';

/**
 * v0.6.0 F2b — «تاریخچهٔ ارسال‌ها» (§5.5).
 *
 * Polling is scoped: the list refreshes only while at least one card is still
 * Queued/Sending, and each active card additionally polls its own detail endpoint
 * every 5 s. React Query pauses an interval while the document is hidden
 * (`refetchIntervalInBackground` defaults to false), which is the “only while the
 * tab is visible” half of the rule — no visibility listener is needed.
 */
export function CampaignHistoryTab({ tenantKey }: { tenantKey: string }) {
  const { t, i18n } = useTranslation();
  const language = normalizeLanguage(i18n.language);
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [cancelTarget, setCancelTarget] = useState<CampaignDto | null>(null);
  const [cancelMessage, setCancelMessage] = useState<{ key: string; failed: boolean } | null>(null);

  const listQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'campaigns', page],
    queryFn: async () => {
      const result = await listCampaigns({ page, pageSize: CAMPAIGN_PAGE_SIZE });
      if (result.error || !result.data) {
        throw result.error ?? { code: 'campaign_list_failed' };
      }
      return result.data;
    },
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      return items.some((campaign) => isCampaignActive(campaign.status))
        ? CAMPAIGN_POLL_INTERVAL_MS
        : false;
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (campaignId: string) => {
      const result = await cancelCampaign(campaignId);
      if (result.error) {
        throw result.error;
      }
      return result.data;
    },
    onSuccess: (_data, campaignId) => {
      triggerHaptic('success');
      setCancelMessage({ key: 'merchant.campaigns.cancelled', failed: false });
      setCancelTarget(null);
      void queryClient.invalidateQueries({ queryKey: ['merchant', tenantKey, 'campaigns'] });
      void queryClient.invalidateQueries({
        queryKey: ['merchant', tenantKey, 'campaigns', campaignId],
      });
    },
    onError: (error) => {
      triggerHaptic('error');
      setCancelMessage({ key: campaignProblemKey(error), failed: true });
      setCancelTarget(null);
    },
  });

  const items = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;

  if (listQuery.isLoading) {
    return <LoadingState rows={2} />;
  }

  if (listQuery.isError) {
    return (
      <ErrorState
        title={t('merchant.campaigns.historyLoadFailed')}
        message={t(campaignProblemKey(listQuery.error))}
        onRetry={() => void listQuery.refetch()}
      />
    );
  }

  return (
    <div className="space-y-3">
      {cancelMessage ? (
        <p
          role={cancelMessage.failed ? 'alert' : 'status'}
          className={
            cancelMessage.failed ? 'text-caption text-destructive' : 'text-caption text-success-foreground'
          }
        >
          {t(cancelMessage.key)}
        </p>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          title={t('merchant.campaigns.historyEmptyTitle')}
          description={t('merchant.campaigns.historyEmptyBody')}
        />
      ) : (
        <ul className="space-y-3">
          {items.map((campaign) => (
            <li key={campaign.id}>
              <CampaignCard
                campaign={campaign}
                tenantKey={tenantKey}
                language={language}
                onCancel={() => setCancelTarget(campaign)}
              />
            </li>
          ))}
        </ul>
      )}

      {total > CAMPAIGN_PAGE_SIZE ? (
        <div data-testid="campaigns-pagination">
          <Pagination page={page} pageSize={CAMPAIGN_PAGE_SIZE} total={total} onPageChange={setPage} />
        </div>
      ) : null}

      <ConfirmDialog
        open={cancelTarget !== null}
        title={t('merchant.campaigns.cancelTitle')}
        description={t('merchant.campaigns.cancelBody')}
        confirmLabel={t('merchant.campaigns.cancelConfirm')}
        cancelLabel={t('merchant.campaigns.confirmClose')}
        busy={cancelMutation.isPending}
        onConfirm={() => {
          if (cancelTarget) {
            cancelMutation.mutate(cancelTarget.id);
          }
        }}
        onCancel={() => setCancelTarget(null)}
      />
    </div>
  );
}

function CampaignCard({
  campaign,
  tenantKey,
  language,
  onCancel,
}: {
  campaign: CampaignDto;
  tenantKey: string;
  language: string;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const active = isCampaignActive(campaign.status);

  // §5.5 — the detail endpoint is polled only for a card that is still moving.
  const detailQuery = useQuery({
    queryKey: ['merchant', tenantKey, 'campaigns', campaign.id],
    queryFn: async () => {
      const result = await getCampaign(campaign.id);
      if (result.error || !result.data) {
        throw result.error ?? { code: 'campaign_not_found' };
      }
      return result.data;
    },
    enabled: active,
    refetchInterval: active ? CAMPAIGN_POLL_INTERVAL_MS : false,
    staleTime: 0,
  });

  const live = detailQuery.data ?? campaign;
  const percent = campaignProgressPercent(live.sentCount, live.eligibleCount);
  const createdAt = campaignCreatedAt(live);
  // §4.2 — a finished campaign's bar is split into what was delivered and what was
  // not, so a 50 % delivery rate reads as a complete outcome instead of a bar that
  // stopped halfway.
  const segments = active
    ? null
    : campaignProgressSegments(live.sentCount, live.blockedCount, live.failedCount, live.eligibleCount);
  const progressText =
    live.eligibleCount > 0
      ? t('merchant.campaigns.historyProgress', {
          sent: formatNumber(live.sentCount, language),
          eligible: formatNumber(live.eligibleCount, language),
          percent: formatNumber(percent, language),
        })
      : t('merchant.campaigns.historyProgressEmpty');

  return (
    <Card className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 className="truncate text-body font-semibold text-foreground">{live.title}</h3>
          <p className="line-clamp-2 text-caption text-muted-foreground [unicode-bidi:plaintext]">
            {live.messageBody}
          </p>
        </div>
        <Badge variant={campaignStatusBadgeVariant(live.status)} className="shrink-0">
          <StatusIcon statusKey={campaignStatusIconKey(live.status)} className="size-3.5" />
          {t(campaignStatusCopyKey(live.status))}
        </Badge>
      </div>

      <div className="space-y-1">
        <div className="flex items-baseline justify-between gap-2 text-caption text-muted-foreground">
          <span>{t('merchant.campaigns.progressLabel')}</span>
          {/* «۱ از ۲ · ۵۰٪»: the delivered count leads, and the whole fraction is
              isolated so the Persian digits/٪ never reorder inside the RTL line. */}
          <bdi className="tabular-nums" data-testid="campaign-progress-text">
            {progressText}
          </bdi>
        </div>
        <div
          role="progressbar"
          aria-label={t('merchant.campaigns.progressLabel')}
          aria-valuenow={percent}
          aria-valuetext={progressText}
          aria-valuemin={0}
          aria-valuemax={100}
          className="flex h-2 w-full overflow-hidden rounded-full bg-muted"
        >
          <div
            className="h-full bg-primary transition-[width] duration-300 motion-reduce:transition-none"
            style={{ width: `${segments ? segments.sent : percent}%` }}
          />
          {segments && segments.blocked > 0 ? (
            <div className="h-full bg-warning-foreground" style={{ width: `${segments.blocked}%` }} />
          ) : null}
          {segments && segments.failed > 0 ? (
            <div className="h-full bg-destructive" style={{ width: `${segments.failed}%` }} />
          ) : null}
        </div>
      </div>

      <dl className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-control bg-muted px-2 py-1.5">
          <dt className="text-caption text-muted-foreground">
            {t('merchant.campaigns.statSentCount')}
          </dt>
          <dd className="tabular-nums text-body font-semibold text-foreground">
            {formatNumber(live.sentCount, language)}
          </dd>
        </div>
        <div className="rounded-control bg-muted px-2 py-1.5">
          <dt className="text-caption text-muted-foreground">
            {t('merchant.campaigns.statBlockedCount')}
          </dt>
          <dd className="tabular-nums text-body font-semibold text-foreground">
            {formatNumber(live.blockedCount, language)}
          </dd>
        </div>
        <div className="rounded-control bg-muted px-2 py-1.5">
          <dt className="text-caption text-muted-foreground">
            {t('merchant.campaigns.statFailedCount')}
          </dt>
          <dd className="tabular-nums text-body font-semibold text-foreground">
            {formatNumber(live.failedCount, language)}
          </dd>
        </div>
      </dl>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-caption text-muted-foreground">
          {t('merchant.campaigns.createdAt')}
          {': '}
          {/* «زمان ساخت» carries the clock time too: two campaigns sent the same day
              were indistinguishable with a date only. */}
          <bdi className="tabular-nums">
            {createdAt ? formatDateTime(createdAt, language) : '—'}
          </bdi>
        </p>
        {active ? (
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            {t('merchant.campaigns.cancelSend')}
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
