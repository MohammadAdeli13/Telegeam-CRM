import '@/shared/lib/i18n-v040';
import '@/shared/lib/i18n-v070-merchant-b';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient } from '@/shared/api/client';
import { cn } from '@/shared/lib/cn';
import { formatDateTime, formatNumber } from '@/shared/lib/format';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { Button } from '@/shared/ui/button';
import { RefreshCw, Send } from '@/shared/ui/icons';
import type { components } from '@/types/api';
import { channelCodeMessage, channelProblem } from './channel-copy';
import { useIdempotencyKey } from './idempotency-key';
import { MERCHANT_FEATURE, useMerchantFeatures } from './useMerchantFeatures';

type PostState = components['schemas']['ChannelPostStateDto'];

const STATUS_VARIANT: Record<string, string> = {
  published: 'border-success-foreground/40 bg-success-soft text-success-foreground',
  edited: 'border-info-foreground/40 bg-info-soft text-info-foreground',
  failed: 'border-destructive-soft-foreground/40 bg-destructive-soft text-destructive-soft-foreground',
  deleted: 'border-border bg-muted text-muted-foreground',
};

/**
 * F2.3 — publish + live sync for one product's channel post.
 *
 * Two different truths are kept apart on purpose:
 *
 *  - the *button* only ever queues a publish (`POST /channel/posts/publish` with an
 *    `Idempotency-Key`, 202). A replay of the same key returns the same body and is
 *    labelled «already queued», never «published»;
 *  - the *badge* shows what the bot actually persisted (`GET /channel/posts`), so a
 *    caption edit is never reported as live before the outbox worker delivered it.
 *
 * Nothing here fires on a price/stock edit: the backend outbox owns caption sync.
 */
export function ChannelPublishPanel({ productId }: { productId: string }) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const tenantKey = session?.activeTenant?.id ?? 'none';
  const { flags } = useMerchantFeatures(tenantKey);
  const publishingOn = flags[MERCHANT_FEATURE.channelPublishing] === true;
  const captionSyncOn = flags[MERCHANT_FEATURE.channelCaptionSync] === true;

  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const postKey = ['merchant', tenantKey, 'channel-post', productId] as const;
  const postQuery = useQuery({
    queryKey: postKey,
    queryFn: async (): Promise<PostState | null> => {
      // 404 means "never published for this product": the panel shows the empty line
      // and the single publish action, instead of an error the merchant cannot act on.
      const { data } = await apiClient.GET('/api/v1/merchant/channel/posts', {
        params: { query: { productId } },
      });
      return data ?? null;
    },
    enabled: publishingOn && tenantKey !== 'none',
    retry: false,
    // The outbox worker writes the row asynchronously; the badge asks again on open.
    staleTime: 15_000,
  });

  const { idempotencyKey, resetIdempotencyKey } = useIdempotencyKey(
    `channel-publish:${productId}`,
    publishingOn,
  );

  const publishMutation = useMutation({
    mutationFn: async () => {
      const result = await apiClient.POST('/api/v1/merchant/channel/posts/publish', {
        body: { productId },
        headers: { 'Idempotency-Key': idempotencyKey },
      });
      if (result.error || !result.data) {
        throw result.error ?? new Error('channel_publish_failed');
      }
      const headers = result.response?.headers as Headers | undefined;
      const replay =
        typeof headers?.get === 'function' && headers.get('Idempotent-Replay') === 'true';
      return { queued: result.data, replay };
    },
    onSuccess: ({ queued, replay }) => {
      setFeedback({
        tone: 'ok',
        text: replay
          ? t('channel.publish.replay')
          : t('merchantB.post.queued', { revision: formatNumber(queued.revision, lang) }),
      });
      resetIdempotencyKey();
      void queryClient.invalidateQueries({ queryKey: postKey });
    },
    onError: (error) => {
      setFeedback({ tone: 'error', text: channelProblem(error, t) });
    },
  });

  if (!publishingOn || tenantKey === 'none') {
    return null;
  }

  const post = postQuery.data ?? null;
  const statusVariant = post ? (STATUS_VARIANT[post.status] ?? STATUS_VARIANT.deleted) : '';
  // §7.2.c — once a post is live the action is an update, not a first publish.
  const isLive = post?.status === 'published' || post?.status === 'edited';

  return (
    <section className="space-y-2 rounded-control border border-border bg-card p-3" aria-label={t('channel.publish.title')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-label text-foreground">{t('channel.publish.title')}</h3>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="min-h-11"
          disabled={postQuery.isFetching}
          onClick={() => void postQuery.refetch()}
        >
          <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden="true" />
          <span>{t('channel.publish.refresh')}</span>
        </Button>
      </div>

      {postQuery.isLoading ? (
        <p role="status" className="text-caption text-muted-foreground">
          {t('channel.publish.loading')}
        </p>
      ) : null}

      {!postQuery.isLoading && !post ? (
        <p className="text-caption text-muted-foreground">{t('channel.publish.none')}</p>
      ) : null}

      {post ? (
        <div className="space-y-1 text-caption">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn('rounded-badge border px-2.5 py-0.5 font-medium', statusVariant)}>
              {t(`channel.publish.statuses.${post.status}`, { defaultValue: post.status })}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {t('channel.publish.messages', { count: formatNumber(post.messageIds.length, lang) })}
              <span aria-hidden="true"> · </span>
              {t('channel.publish.revision', { revision: formatNumber(post.publishedRevision, lang) })}
            </span>
          </div>
          <p className="text-muted-foreground">{formatDateTime(post.updatedAt, lang)}</p>
          {post.lastError ? (
            <p className="text-destructive-soft-foreground">
              {t('channel.publish.lastError')} {channelCodeMessage(post.lastError, t)}
            </p>
          ) : null}
        </div>
      ) : null}

      <p className="text-caption text-muted-foreground">
        {captionSyncOn ? t('channel.publish.syncHintOn') : t('channel.publish.syncHintOff')}
      </p>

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

      <Button
        type="button"
        variant="outline"
        className="min-h-11 w-full"
        disabled={publishMutation.isPending}
        onClick={() => publishMutation.mutate()}
      >
        <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
        <span>
          {publishMutation.isPending
            ? t('channel.publish.pending')
            : isLive
              ? t('merchantB.post.updateAction')
              : t('channel.publish.action')}
        </span>
      </Button>
    </section>
  );
}
