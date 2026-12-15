import { Check, Copy, Share2 } from '@/shared/ui/icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '@/shared/api/client';
import { openTelegramLink, copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import type { components } from '@/types/api';
import { NO_CAPTION_LIMIT, splitCaptionForPreview, VISIBLE_CAPTION_LIMIT } from './channel-post-preview';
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
  const [post, setPost] = useState<ChannelPost | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const productId = product?.id ?? null;
  const language = i18n.language;
  // §7.2.a — the preview is the message that will actually be sent, so the media
  // caption budget only applies when the post carries media. A text-only product goes
  // out as a plain message (no 1024 captions cap), and `t.me/share/url?text=…` has no
  // cap at all: applying `VISIBLE_CAPTION_LIMIT` there invented a «پیام دوم» split
  // (QA review 2026-12-14 §M1).
  const captionLimit = post && post.images.length > 0 ? VISIBLE_CAPTION_LIMIT : NO_CAPTION_LIMIT;
  const preview = post
    ? splitCaptionForPreview(
        {
          captionText: post.captionText,
          deepLink: post.deepLink,
          compareAtPriceLabel: post.compareAtPriceLabel ?? null,
        },
        captionLimit,
      )
    : null;

  useEffect(() => {
    if (!productId) return;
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
  }, [productId, language, t]);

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
        {/* F3 — one source of truth: images + the text Telegram receives. §7.2.b — the
            caption renders as the real post does (bold title, Persian-digit money, the
            specification lines and the description), and the deep link is one labelled
            anchor instead of a bare URL wrapped over three lines. */}
        {post.images.length ? <div className="flex gap-2 overflow-x-auto" aria-label={refinementMessage('shareImagesLabel', language)}>{post.images.map((image, index) => <img key={`${image}-${index}`} src={image} alt={`${post.title} ${index + 1}`} className="size-24 shrink-0 rounded-control object-cover" />)}</div> : null}
        <p data-testid="channel-caption" className="whitespace-pre-wrap break-words text-body text-foreground">
          <strong className="font-semibold">{preview.captionLines[0]}</strong>
          {preview.captionLines.length > 1 ? `\n${preview.captionLines.slice(1).join('\n')}` : null}
        </p>
        <a
          data-testid="channel-caption-link"
          href={post.deepLink}
          onClick={(event) => { event.preventDefault(); openTelegramLink(post.deepLink); }}
          className="inline-flex min-h-11 items-center break-all rounded-control text-body font-medium text-primary underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          {preview.linkLabel || t('merchantB.post.buyLink')}
        </a>
      </article> : null}
      {preview?.hasFollowUp ? <section
        data-testid="channel-follow-up"
        aria-label={t('merchantB.post.followUpTitle')}
        className="space-y-1 rounded-control border border-dashed border-border bg-muted px-3 py-2"
      >
        <h4 className="text-caption font-semibold text-foreground">{t('merchantB.post.followUpTitle')}</h4>
        <p className="whitespace-pre-wrap break-words text-body text-foreground">{preview.followUpLines.join('\n')}</p>
        <p className="text-caption text-muted-foreground">{t('merchantB.post.followUpHint')}</p>
      </section> : null}
      {post && productId ? <ChannelPublishPanel productId={productId} /> : null}
      {feedback ? <p role="status" className="rounded-control border border-border bg-muted px-3 py-2 text-caption text-foreground">{feedback}</p> : null}
      {post ? <div className="grid gap-2 sm:grid-cols-2">
        <Button type="button" className="w-full" onClick={sendToTelegram}><Share2 className="size-4" aria-hidden="true"/><span>{t('merchant.share.sendToTelegram')}</span></Button>
        <Button type="button" variant="outline" className="w-full" onClick={() => void copyText()}>{copied ? <Check className="size-4" aria-hidden="true"/> : <Copy className="size-4" aria-hidden="true"/>}<span>{refinementMessage('shareCopyText', language)}</span></Button>
      </div> : null}
    </div>
  </ModalDialog>;
}
