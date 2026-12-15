import '@/shared/lib/i18n-v040';
import '@/shared/lib/i18n-v070-merchant-b';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { ConfirmDialog } from '@/shared/ui/confirm-dialog';
import { Info, Send, ShieldAlert } from '@/shared/ui/icons';
import { Input } from '@/shared/ui/input';
import { Label } from '@/shared/ui/label';
import { ErrorState, LoadingState } from '@/shared/ui/state-views';
import type { components } from '@/types/api';
import { channelProblem, parseChannelReference } from './channel-copy';
import { MERCHANT_FEATURE, useMerchantFeatures } from './useMerchantFeatures';

type ChannelStatus = components['schemas']['ChannelStatusDto'];
type ChannelLink = components['schemas']['ChannelLinkDto'];

/**
 * F2.1 — the shop ↔ channel link, inside the settings page.
 *
 * Shown only when `channel.ingestion` is on: the flag gates the *panel*, and the
 * endpoints re-check it server side, so a stale `true` here can only ever surface
 * `403 feature_disabled` (rendered as copy), never a silent success.
 *
 * Connect answers `channel_already_linked` / `channel_permission_denied` /
 * `channel_invalid`; those land on the error line and the success line is cleared, so
 * the panel never shows a green result next to a failed request.
 */
export function ChannelConnectionPanel() {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const tenantKey = session?.activeTenant?.id ?? 'none';
  const { flags } = useMerchantFeatures(tenantKey);
  const ingestionOn = flags[MERCHANT_FEATURE.channelIngestion] === true;
  const publishingOn = flags[MERCHANT_FEATURE.channelPublishing] === true;
  const captionSyncOn = flags[MERCHANT_FEATURE.channelCaptionSync] === true;

  const [reference, setReference] = useState('');
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [unlinkOpen, setUnlinkOpen] = useState(false);

  const statusKey = ['merchant', tenantKey, 'channel'] as const;
  const statusQuery = useQuery({
    queryKey: statusKey,
    queryFn: async (): Promise<ChannelStatus> => {
      const { data, error } = await apiClient.GET('/api/v1/merchant/channel');
      if (error || !data) {
        throw error ?? new Error('channel_status_unavailable');
      }
      return data;
    },
    staleTime: 30_000,
    retry: false,
    enabled: ingestionOn && tenantKey !== 'none',
  });

  const connectMutation = useMutation({
    mutationFn: async (input: { chatId: number | null; handle: string | null }) => {
      const { data, error } = await apiClient.POST('/api/v1/merchant/channel/connect', {
        body: { chatId: input.chatId, handle: input.handle },
      });
      if (error || !data) {
        throw error ?? new Error('channel_connect_failed');
      }
      return data;
    },
    onSuccess: (link: ChannelLink) => {
      setReference('');
      setFeedback({ tone: 'ok', text: t('channel.connect.success', { title: link.title }) });
      void queryClient.invalidateQueries({ queryKey: statusKey });
    },
    onError: (error) => {
      setFeedback({ tone: 'error', text: channelProblem(error, t) });
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: async () => {
      const { error } = await apiClient.DELETE('/api/v1/merchant/channel/link');
      if (error) {
        throw error;
      }
    },
    onSuccess: () => {
      setUnlinkOpen(false);
      setFeedback({ tone: 'ok', text: t('channel.link.unlinked') });
      void queryClient.invalidateQueries({ queryKey: statusKey });
    },
    onError: (error) => {
      setUnlinkOpen(false);
      setFeedback({ tone: 'error', text: channelProblem(error, t) });
    },
  });

  if (!ingestionOn || tenantKey === 'none') {
    return null;
  }

  const link = statusQuery.data?.link ?? null;
  const sessionState = statusQuery.data?.session ?? null;
  const draftCount = Number(sessionState?.draftCount ?? 0);

  const submitConnect = () => {
    const parsed = parseChannelReference(reference);
    if (!parsed) {
      setFeedback({ tone: 'error', text: t('channel.connect.invalid') });
      return;
    }
    setFeedback(null);
    connectMutation.mutate(parsed);
  };

  return (
    <div className="space-y-4">
      {statusQuery.isLoading ? <LoadingState rows={1} /> : null}

      {statusQuery.isError ? (
        <ErrorState
          message={t('channel.loadFailed')}
          onRetry={() => void statusQuery.refetch()}
        />
      ) : null}

      {link ? (
        <div className="space-y-3">
          <dl className="grid grid-cols-1 gap-2 rounded-control border border-border bg-background p-3 text-caption sm:grid-cols-2">
            <div className="space-y-0.5">
              <dt className="text-muted-foreground">{t('channel.link.titleLabel')}</dt>
              <dd className="text-foreground">{link.title}</dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-muted-foreground">{t('channel.link.username')}</dt>
              <dd className="text-foreground">
                {link.username ? <bdi dir="ltr">@{link.username}</bdi> : t('channel.link.usernameEmpty')}
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-muted-foreground">{t('channel.link.chatId')}</dt>
              <dd className="tabular-nums text-foreground">
                <bdi dir="ltr">{String(link.chatId)}</bdi>
              </dd>
            </div>
            <div className="space-y-0.5">
              <dt className="text-muted-foreground">{t('channel.link.status')}</dt>
              <dd>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 rounded-badge border px-2.5 py-0.5 text-caption font-medium',
                    link.isActive
                      ? 'border-success-foreground/40 bg-success-soft text-success-foreground'
                      : 'border-border bg-muted text-muted-foreground',
                  )}
                >
                  {link.isActive ? t('channel.link.active') : t('channel.link.inactive')}
                </span>
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm" className="min-h-11">
              <Link to="/merchant/channel/drafts">
                <span>{t('channel.openDrafts')}</span>
                {draftCount > 0 ? (
                  <span
                    data-testid="channel-drafts-badge"
                    className="tabular-nums rounded-badge bg-primary-soft px-2 text-caption text-primary-soft-foreground"
                  >
                    {formatNumber(draftCount, lang)}
                  </span>
                ) : null}
              </Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 border-destructive-soft-foreground/40 text-destructive-soft-foreground hover:bg-destructive-soft"
              disabled={unlinkMutation.isPending}
              onClick={() => setUnlinkOpen(true)}
            >
              {t('channel.link.unlink')}
            </Button>
          </div>
        </div>
      ) : statusQuery.data ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            submitConnect();
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="channel-connect-ref">{t('channel.connect.label')}</Label>
            <Input
              id="channel-connect-ref"
              dir="ltr"
              value={reference}
              maxLength={120}
              autoComplete="off"
              placeholder={t('channel.connect.placeholder')}
              onChange={(event) => {
                setReference(event.target.value);
                setFeedback(null);
              }}
            />
            <p className="text-caption text-muted-foreground">{t('channel.connect.hint')}</p>
          </div>
          <Button type="submit" className="min-h-11" disabled={connectMutation.isPending}>
            <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
            <span>
              {connectMutation.isPending ? t('channel.connect.pending') : t('channel.connect.action')}
            </span>
          </Button>
        </form>
      ) : null}

      {feedback ? (
        <p
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          className={cn(
            'rounded-control border px-3 py-2 text-caption',
            feedback.tone === 'error'
              ? 'border-destructive bg-destructive-soft text-destructive'
              : 'border-border bg-muted text-foreground',
          )}
        >
          {feedback.text}
        </p>
      ) : null}

      {!publishingOn ? (
        <p className="flex items-start gap-2 rounded-control border border-border bg-muted px-3 py-2 text-caption text-muted-foreground">
          <Info className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span>{t('channel.dependency.publishingOff')}</span>
        </p>
      ) : null}

      {publishingOn ? (
        <p className="flex items-start gap-2 rounded-control border border-border bg-muted px-3 py-2 text-caption text-muted-foreground">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span>{captionSyncOn ? t('merchantB.channel.captionSyncOn') : t('merchantB.channel.captionSyncOff')}</span>
        </p>
      ) : null}

      <ConfirmDialog
        open={unlinkOpen}
        title={t('channel.link.unlinkTitle')}
        description={t('channel.link.unlinkBody')}
        confirmLabel={t('channel.link.unlink')}
        busy={unlinkMutation.isPending}
        onConfirm={() => unlinkMutation.mutate()}
        onCancel={() => setUnlinkOpen(false)}
      />
    </div>
  );
}
