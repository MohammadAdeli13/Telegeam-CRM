import { Check, Copy, Send, Share2 } from '@/shared/ui/icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, extractProblemCode } from '@/shared/api/client';
import { openTelegramLink, copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import type { components } from '@/types/api';
import { ChannelPublishPanel } from './ChannelPublishPanel';
import { refinementMessage } from './refinement-messages';

type ChannelPost = components['schemas']['ChannelPostDto'];
type ProductDto = components['schemas']['ProductDto'];

export function ProductShareDialog({ product, onClose }: { product: ProductDto | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [post, setPost] = useState<ChannelPost | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const productId = product?.id ?? null;
  const language = i18n.language;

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
  const sendToChannel = async () => {
    if (!productId || sending) return;
    setSending(true); setFeedback(null);
    try {
      const { data, error: requestError } = await apiClient.POST('/api/v1/merchant/products/{id}/channel-post/send', { params: { path: { id: productId } } });
      if (requestError || !data) throw requestError ?? new Error('channel_send_failed');
      setFeedback(refinementMessage('channelSuccess', language, { id: data.messageId, count: data.mediaCount }));
      triggerHaptic('success');
    } catch (cause) {
      const code = extractProblemCode(cause);
      if (code === 'channel_partial_send_failed') {
        setFeedback(t('errors.channel_partial_send_failed'));
      } else {
        const key = code === 'channel_not_configured' ? 'channelNotConfigured' : code === 'channel_invalid' ? 'channelInvalid' : code === 'channel_permission_denied' ? 'channelPermission' : 'channelSendFailed';
        setFeedback(refinementMessage(key, language));
      }
      triggerHaptic('error');
    } finally { setSending(false); }
  };

  return <ModalDialog open={product !== null} title={t('merchant.share.channelPost')} onClose={onClose}>
    <div className="space-y-3">
      {loading ? <p role="status" className="text-caption text-muted-foreground">{t('common.loading')}</p> : null}
      {error ? <p role="alert" className="text-caption text-destructive-soft-foreground">{error}</p> : null}
      {post ? <article className="max-h-[55dvh] space-y-3 overflow-y-auto rounded-control border border-border bg-background p-3">
        {/* F3 — one source of truth: images + the literal caption Telegram receives.
            `ChannelPostCaption.BuildText` already starts with the title and ends with the
            deep link, so a separate <h3>/link line would print both twice. */}
        {post.images.length ? <div className="flex gap-2 overflow-x-auto" aria-label={refinementMessage('shareImagesLabel', language)}>{post.images.map((image, index) => <img key={`${image}-${index}`} src={image} alt={`${post.title} ${index + 1}`} className="size-24 shrink-0 rounded-control object-cover" />)}</div> : null}
        <p data-testid="channel-caption" className="whitespace-pre-wrap break-words text-body text-foreground">{post.captionText}</p>
      </article> : null}
      {post && productId ? <ChannelPublishPanel productId={productId} /> : null}
      {feedback ? <p role="status" className="rounded-control border border-border bg-muted px-3 py-2 text-caption text-foreground">{feedback}</p> : null}
      {post ? <div className="grid gap-2 sm:grid-cols-3">
        <Button type="button" className="w-full" onClick={sendToTelegram}><Share2 className="size-4" aria-hidden="true"/><span>{t('merchant.share.sendToTelegram')}</span></Button>
        <Button type="button" variant="outline" className="w-full" onClick={() => void copyText()}>{copied ? <Check className="size-4" aria-hidden="true"/> : <Copy className="size-4" aria-hidden="true"/>}<span>{refinementMessage('shareCopyText', language)}</span></Button>
        <Button type="button" variant="outline" className="w-full" disabled={sending} onClick={() => void sendToChannel()}><Send className="size-4" aria-hidden="true"/><span>{sending ? t('common.saving') : refinementMessage('shareSendChannel', language)}</span></Button>
      </div> : null}
    </div>
  </ModalDialog>;
}
