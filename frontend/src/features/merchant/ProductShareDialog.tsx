import { Check, Download, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, problemMessage } from '@/shared/api/client';
import { downloadImage } from '@/shared/lib/image-download';
import {
  canShareMessage,
  copyTextToClipboard,
  sharePreparedMessage,
  triggerHaptic,
} from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import type { components } from '@/types/api';

type ChannelPost = components['schemas']['ChannelPostDto'];
type ProductDto = components['schemas']['ProductDto'];

/**
 * W5.2 — the prepared channel post for one product.
 *
 * The post itself is text-only by contract (title, price, deep link): the API's
 * Bot API payload stays `type: "article"`, so the panel must never promise a
 * photo. The tap handler is synchronous — a usable prepared id goes to the
 * client's share sheet in the same gesture, and every other case copies the
 * caption in that same tick (an awaited POST would lose the gesture inside a
 * mobile WebView).
 */
export function ProductShareDialog({
  product,
  onClose,
}: {
  product: ProductDto | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [qrFailed, setQrFailed] = useState<string | null>(null);
  const [post, setPost] = useState<ChannelPost | null>(null);
  const [postError, setPostError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const productId = product?.id ?? null;

  useEffect(() => {
    if (!productId) {
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setQrUrl(null);
    setQrFailed(null);
    setPost(null);
    setPostError(null);
    setCopied(false);

    void (async () => {
      try {
        const { data, error } = await apiClient.GET('/api/v1/merchant/products/{id}/qr.svg', {
          params: { path: { id: productId } },
          parseAs: 'blob',
        });
        if (error || !(data instanceof Blob)) {
          throw error ?? new Error('qr_unavailable');
        }
        if (cancelled) {
          return;
        }
        objectUrl = URL.createObjectURL(data);
        setQrUrl(objectUrl);
      } catch (error) {
        if (!cancelled) {
          setQrFailed(problemMessage(error, t, 'merchant.share.qrFailed'));
        }
      }
    })();

    void (async () => {
      try {
        const { data, error } = await apiClient.POST(
          '/api/v1/merchant/products/{id}/channel-post',
          { params: { path: { id: productId } } },
        );
        if (error || !data) {
          throw error ?? new Error('Post unavailable');
        }
        if (!cancelled) {
          setPost(data);
        }
      } catch (error) {
        if (!cancelled) {
          setPostError(problemMessage(error, t, 'merchant.share.postUnavailable'));
        }
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [productId, t]);

  /**
   * Synchronous by design: nothing is awaited before the fallback is issued.
   * `copyTextToClipboard` is fire-and-forget from this gesture, so a refused
   * clipboard leaves the visible fallback hint in place instead of a toast.
   */
  const sendToTelegram = () => {
    if (!post) {
      return;
    }
    const preparedId =
      post.prepared && post.preparedMessageId && canShareMessage()
        ? post.preparedMessageId
        : null;
    if (preparedId && sharePreparedMessage(preparedId)) {
      triggerHaptic('success');
      return;
    }
    void (async () => {
      const ok = await copyTextToClipboard(post.captionText);
      triggerHaptic(ok ? 'success' : 'error');
      if (ok) {
        setCopied(true);
      }
    })();
  };

  return (
    <ModalDialog
      open={product !== null}
      title={t('merchant.share.channelPost')}
      onClose={onClose}
    >
      <div className="space-y-3">
        {qrFailed ? (
          <p
            role="alert"
            className="rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-caption text-destructive-soft-foreground"
          >
            {qrFailed}
          </p>
        ) : qrUrl ? (
          <img
            src={qrUrl}
            alt={t('merchant.share.qrProduct')}
            className="mx-auto size-40 rounded-control border border-border bg-card"
          />
        ) : null}

        {qrUrl ? (
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => downloadImage(qrUrl, 'product-qr.svg')}
          >
            <Download className="size-4 shrink-0" aria-hidden="true" />
            <span>{t('merchant.share.downloadQr')}</span>
          </Button>
        ) : null}

        {postError ? (
          <p
            role="alert"
            className="rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-caption text-destructive-soft-foreground"
          >
            {postError}
          </p>
        ) : null}

        {post ? (
          <div className="space-y-2 rounded-control border border-border bg-background p-3">
            <h3 className="text-card-title text-foreground">{post.title}</h3>
            <bdi className="block tabular-nums text-body font-semibold text-foreground">
              {post.priceLabel}
            </bdi>
            <p dir="ltr" className="break-all text-caption text-primary-text">
              {post.deepLink}
            </p>
          </div>
        ) : null}

        {post ? (
          <>
            <Button type="button" className="w-full" onClick={sendToTelegram}>
              {copied ? (
                <Check className="size-4 shrink-0" aria-hidden="true" />
              ) : (
                <Send className="size-4 shrink-0" aria-hidden="true" />
              )}
              <span>
                {copied ? t('merchant.share.copied') : t('merchant.share.sendToTelegram')}
              </span>
            </Button>
            {!post.prepared ? (
              <p className="text-caption text-muted-foreground">
                {t('merchant.share.postUnavailable')}
              </p>
            ) : null}
          </>
        ) : null}
      </div>
    </ModalDialog>
  );
}
