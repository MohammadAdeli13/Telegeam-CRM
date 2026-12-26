import { Check, Copy, Share2 } from '@/shared/ui/icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePermissions } from '@/features/auth/permissions';
import { apiClient } from '@/shared/api/client';
import { openTelegramLink, copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import type { components } from '@/types/api';
import { buildChannelPostPreview, isAllowedLinkHref, readComposedFollowUp } from './channel-post-preview';
import type { PreviewAnchor } from './channel-post-preview';
import { ChannelPostMessage } from './ChannelPostMessage';
import { ChannelPublishPanel } from './ChannelPublishPanel';
import { refinementMessage } from './refinement-messages';
import '@/shared/lib/i18n-v070-merchant-b';

type ChannelPost = components['schemas']['ChannelPostDto'];
type ProductDto = components['schemas']['ProductDto'];

/**
 * The product share sheet.
 *
 * v0.5.0 item 2 — the channel surface lives in exactly one place. The old third
 * «ارسال به کانال» button here posted through a *second* endpoint and reported its
 * own state, so this sheet could claim a delivered post while the panel above it
 * said "nothing published". Only «ارسال به تلگرام» (the OS/TMA share window) and
 * «کپی متن» remain; publishing belongs to `<ChannelPublishPanel>`.
 */
export function ProductShareDialog({ product, onClose }: { product: ProductDto | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { can } = usePermissions();
  const canPost = can('channel.post');
  const [post, setPost] = useState<ChannelPost | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const productId = product?.id ?? null;
  const language = i18n.language;
  // §A.8 — the preview is the *parsed* payload, not a re-composition of it: the
  // split between caption and follow-up is decided by the server (media caption
  // ceiling vs. plain 4096), and the client only reads what came back. The old
  // `VISIBLE_CAPTION_LIMIT` arithmetic invented a «پیام دوم» for text-only products
  // (QA review 2026-12-14 §M1); it is gone, so `t.me/share/url?text=…` and the
  // preview can no longer disagree.
  const preview = post
    ? buildChannelPostPreview({
        captionHtml: post.captionHtml,
        captionText: post.captionText,
        ...readComposedFollowUp(post),
      })
    : null;
  // The deep link is our own API field, but it still has to survive a payload
  // that lost its `<a>` block: the same allowlist that guards markup anchors
  // guards this one, so a broken link can never become a live `href`.
  const ctaFallback: PreviewAnchor | null = post && isAllowedLinkHref(post.deepLink)
    ? { href: post.deepLink, label: t('merchantB.post.buyLink') }
    : null;

  useEffect(() => {
    if (!productId || !canPost) return;
    let cancelled = false;
    setPost(null); setError(null); setFeedback(null); setLoading(true);
    void apiClient.POST('/api/v1/merchant/products/{id}/channel-post', { params: { path: { id: productId } } })
      .then(({ data, error: requestError }) => {
        if (cancelled) return;
        if (requestError || !data) throw requestError ?? new Error('post_unavailable');
        setPost(data);
      })
      .catch(() => { if (!cancelled) setError(refinementMessage('channelSendFailed', language)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [productId, language, t, canPost]);

  const sendToTelegram = () => {
    if (!post) return;
    const query = new URLSearchParams({ url: post.deepLink, text: post.captionText });
    openTelegramLink(`https://t.me/share/url?${query.toString()}`);
  };
  const copyText = async () => {
    if (!post) return;
    const ok = await copyTextToClipboard(post.captionText);
    setCopied(ok);
    setFeedback(refinementMessage(ok ? 'copied' : 'copyFailed', language));
    triggerHaptic(ok ? 'success' : 'error');
  };

  return <ModalDialog open={product !== null} title={t('merchant.share.channelPost')} onClose={onClose}>
    <div className="space-y-3">
      {loading ? <p role="status" className="text-caption text-muted-foreground">{t('common.loading')}</p> : null}
      {error ? <p role="alert" className="text-caption text-destructive-soft-foreground">{error}</p> : null}
      {post && preview ? <article className="max-h-[55dvh] space-y-3 overflow-y-auto rounded-control border border-border bg-background p-3">
        {/* F3 — one source of truth: images + the text Telegram receives. §A.8 — the
            body is parsed from `captionHtml` (quote boxes included), so the box the
            merchant approves is the box the channel gets. */}
        {post.images.length ? <div className="flex gap-2 overflow-x-auto" aria-label={refinementMessage('shareImagesLabel', language)}>{post.images.map((image, index) => <img key={`${image}-${index}`} src={image} alt={`${post.title} ${index + 1}`} className="size-24 shrink-0 rounded-control object-cover" />)}</div> : null}
        <ChannelPostMessage
          message={preview.caption}
          testId="channel-caption"
          ctaFallback={ctaFallback}
          onActivateLink={openTelegramLink}
        />
      </article> : null}
      {preview?.followUp ? <section
        data-testid="channel-follow-up"
        aria-label={t('merchantB.post.followUpTitle')}
        className="space-y-2 rounded-control border border-dashed border-border bg-background px-3 py-2"
      >
        <h4 className="text-caption font-semibold text-foreground">{t('merchantB.post.followUpTitle')}</h4>
        <ChannelPostMessage
          message={preview.followUp}
          testId="channel-follow-up-body"
          onActivateLink={openTelegramLink}
        />
        <p className="text-caption text-muted-foreground">{t('merchantB.post.followUpHint')}</p>
      </section> : null}
      {!canPost ? <p role="alert" className="text-caption text-muted-foreground">{t('errors.permission_denied')}</p> : null}
      {canPost && post && productId ? <ChannelPublishPanel productId={productId} /> : null}
      {feedback ? <p role="status" className="rounded-control border border-border bg-muted px-3 py-2 text-caption text-foreground">{feedback}</p> : null}
      {post ? <div className="grid gap-2 sm:grid-cols-2">
        <Button type="button" className="w-full" onClick={sendToTelegram}><Share2 className="size-4" aria-hidden="true"/><span>{t('merchant.share.sendToTelegram')}</span></Button>
        <Button type="button" variant="outline" className="w-full" onClick={() => void copyText()}>{copied ? <Check className="size-4" aria-hidden="true"/> : <Copy className="size-4" aria-hidden="true"/>}<span>{refinementMessage('shareCopyText', language)}</span></Button>
      </div> : null}
    </div>
  </ModalDialog>;
}
