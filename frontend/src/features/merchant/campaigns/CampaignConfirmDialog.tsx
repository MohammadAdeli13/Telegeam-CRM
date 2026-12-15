import { useTranslation } from 'react-i18next';
import type { CampaignPreviewDto } from '@/shared/api/campaigns';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { formatNumber } from '@/shared/lib/format';
import '@/shared/lib/i18n-v070-merchant-a';

/**
 * v0.6.0 F2b — the second step of the two-step send (§5.5).
 *
 * The numbers are the server's own preview answer, shown verbatim: the merchant
 * sees exactly how many customers matched, how many will receive the message and
 * why the rest are skipped, plus today's remaining quota. When `eligibleCount` is
 * 0 the send button is disabled — the server would accept nothing anyway, and a
 * disabled primary is a better answer than a 422.
 */
export interface CampaignConfirmDialogProps {
  open: boolean;
  preview: CampaignPreviewDto | null;
  loading: boolean;
  sending: boolean;
  /** Already-localized failure copy for the preview or the create call. */
  error?: string | null;
  language: string;
  onClose: () => void;
  onSend: () => void;
}

export function CampaignConfirmDialog({
  open,
  preview,
  loading,
  sending,
  error,
  language,
  onClose,
  onSend,
}: CampaignConfirmDialogProps) {
  const { t } = useTranslation();
  const stats: Array<{ key: string; label: string; value: number }> = preview
    ? [
        { key: 'matched', label: t('merchant.campaigns.statMatched'), value: preview.totalMatched },
        { key: 'eligible', label: t('merchant.campaigns.statEligible'), value: preview.eligibleCount },
        { key: 'optOut', label: t('merchant.campaigns.statOptOut'), value: preview.skippedOptOutCount },
        { key: 'blocked', label: t('merchant.campaigns.statBlocked'), value: preview.skippedBlockedCount },
        {
          key: 'quota',
          label: t('merchant.campaigns.statQuota'),
          value: preview.remainingDailyQuota,
        },
      ]
    : [];
  const noEligible = preview !== null && preview.eligibleCount === 0;

  return (
    <ModalDialog
      open={open}
      title={t('merchant.campaigns.confirmTitle')}
      description={t('merchant.campaigns.confirmIntro')}
      onClose={sending ? () => undefined : onClose}
      className="sm:max-w-md"
    >
      <div className="space-y-4">
        {loading && !preview ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t('merchant.campaigns.reviewLoading')}
          </p>
        ) : null}

        {preview ? (
          <div className="space-y-2">
            {/* §4.1 — the numbers below are a recipients summary; saying so keeps the
                dialog from reading as a quota report. */}
            <p className="text-label text-foreground">
              {t('merchant.campaigns.confirmRecipientsSummary')}
            </p>
            <dl className="divide-y divide-border rounded-control border border-border">
              {stats.map((stat) => (
                <div
                  key={stat.key}
                  className="flex items-baseline justify-between gap-3 px-3 py-2 text-sm"
                >
                  <dt className="text-muted-foreground">{stat.label}</dt>
                  <dd
                    data-stat={stat.key}
                    className="font-semibold tabular-nums text-foreground"
                  >
                    {formatNumber(stat.value, language)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}

        {noEligible ? (
          <p role="alert" className="text-sm text-warning-foreground">
            {t('merchant.campaigns.confirmNoEligible')}
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={sending}
            className="w-full sm:w-auto"
          >
            {t('merchant.campaigns.confirmClose')}
          </Button>
          <Button
            type="button"
            onClick={onSend}
            disabled={sending || loading || !preview || preview.eligibleCount === 0}
            className="w-full sm:w-auto"
          >
            {sending ? t('merchant.campaigns.confirmSending') : t('merchant.campaigns.confirmSend')}
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
}
