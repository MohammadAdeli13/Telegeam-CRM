import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  digitalDownloadUrl,
  digitalProblemKey,
  fileSizeParts,
  mintDigitalDownloadToken,
  resendOrderDigitalDelivery,
  type BuyerDigitalDeliveryDto,
} from '@/shared/api/digital';
import { formatNumber } from '@/shared/lib/format';
import '@/shared/lib/i18n-v060';
import '@/shared/lib/i18n-v070-storefront';
import { normalizeLanguage } from '@/shared/lib/i18n';
import { copyTextToClipboard, triggerHaptic } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { Check, Copy, Download, Package, Send } from '@/shared/ui/icons';

/**
 * The buyer's «اقلام تحویل‌شده» card.
 *
 * §5.1 / §5.4 — the server only includes `digitalDeliveries` for the buyer's own
 * order, and only `Delivered` rows; this component renders exactly those, so an
 * order with no delivered digital item shows nothing at all.
 *
 * The download is the one place a secret could leak into the document: the token
 * is minted on demand (2-minute TTL) and handed straight to `window.open`. It is
 * never put in `href`, never in a `<link>`, never in the URL bar of this page and
 * never logged, so it cannot survive in the DOM or in a screenshot of the card.
 */
export function DigitalDeliveryCard({
  shopSlug,
  orderId,
  deliveries,
}: {
  shopSlug: string;
  orderId: string;
  deliveries: BuyerDigitalDeliveryDto[];
}) {
  const { t, i18n } = useTranslation();
  const lang = normalizeLanguage(i18n.language);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [pendingDownload, setPendingDownload] = useState<string | null>(null);

  const downloadMutation = useMutation({
    mutationFn: async (deliveryId: string) => {
      setPendingDownload(deliveryId);
      const response = await mintDigitalDownloadToken(shopSlug, orderId, deliveryId);
      if (response.error || !response.data) {
        throw response.error ?? new Error('download token failed');
      }
      return response.data;
    },
    onSuccess: (token) => {
      setPendingDownload(null);
      /* The token goes to the window, not to React state or JSX. */
      const opened = window.open(digitalDownloadUrl(token.token), '_blank', 'noopener,noreferrer');
      if (opened) {
        triggerHaptic('success');
        setFailure(null);
        return;
      }
      triggerHaptic('error');
      setFailure('buyer.digital.downloadBlocked');
    },
    onError: (error) => {
      setPendingDownload(null);
      triggerHaptic('error');
      setFailure(digitalProblemKey(error, 'buyer'));
    },
  });

  const resendMutation = useMutation({
    mutationFn: async () => {
      const response = await resendOrderDigitalDelivery(shopSlug, orderId);
      if (response.error || !response.data) {
        throw response.error ?? new Error('resend failed');
      }
      return response.data;
    },
    onSuccess: () => {
      triggerHaptic('success');
      setFailure(null);
      setNotice(t('buyer.digital.resendSent'));
    },
    onError: (error) => {
      triggerHaptic('error');
      setNotice(null);
      setFailure(digitalProblemKey(error, 'buyer'));
    },
  });

  const delivered = deliveries.filter((delivery) => delivery.status === 'Delivered');
  if (delivered.length === 0) {
    return null;
  }

  const handleCopy = async (value: string, key: string) => {
    const ok = await copyTextToClipboard(value);
    if (ok) {
      triggerHaptic('success');
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
      setFailure(null);
      return;
    }
    triggerHaptic('error');
    setFailure('storefront.digital.copyFailed');
  };

  return (
    <Card className="space-y-3" data-testid="buyer-digital-card">
      <h2 className="flex items-center gap-1.5 text-section-title text-foreground">
        <Package className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        {t('buyer.digital.title')}
      </h2>

      <ul className="space-y-3">
        {delivered.map((delivery) => {
          const size = delivery.file ? fileSizeParts(delivery.file.sizeBytes) : null;
          return (
            <li key={delivery.deliveryId} className="space-y-2 rounded-control border border-border p-3">
              <p className="text-card-title text-foreground">{delivery.productName}</p>

              {delivery.items.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-caption text-muted-foreground">{t('buyer.digital.codesLabel')}</p>
                  {delivery.items.map((item) => {
                    const key = `${delivery.deliveryId}-${item.index}`;
                    return (
                      <div key={key} className="flex items-center gap-2">
                        <code
                          dir="ltr"
                          className="min-w-0 flex-1 break-all rounded-control bg-muted px-2 py-1 text-start font-mono text-caption text-foreground [unicode-bidi:isolate]"
                        >
                          {item.value}
                        </code>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="shrink-0"
                          aria-label={t(copiedKey === key ? 'storefront.digital.copied' : 'storefront.digital.copy')}
                          onClick={() => void handleCopy(item.value, key)}
                        >
                          {copiedKey === key ? (
                            <Check className="size-4 text-success-foreground" strokeWidth={1.75} aria-hidden="true" />
                          ) : (
                            <Copy className="size-4" strokeWidth={1.75} aria-hidden="true" />
                          )}
                          <span>{copiedKey === key ? t('storefront.digital.copied') : t('storefront.digital.copy')}</span>
                        </Button>
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {delivery.deliveryNote ? (
                <div className="space-y-1">
                  <p className="text-caption text-muted-foreground">{t('buyer.digital.noteLabel')}</p>
                  <p className="whitespace-pre-line text-body text-foreground">{delivery.deliveryNote}</p>
                </div>
              ) : null}

              {delivery.file?.hasDownload ? (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <bdi
                      dir="ltr"
                      className="min-w-0 truncate text-start text-caption text-muted-foreground [unicode-bidi:isolate]"
                    >
                      {delivery.file.fileName}
                    </bdi>
                    {size ? (
                      <span className="shrink-0 text-caption tabular-nums text-muted-foreground">
                        <bdi>{formatNumber(size.value, lang, { maximumFractionDigits: 1 })}</bdi>{' '}
                        {t(size.unit === 'mb' ? 'buyer.digital.sizeMb' : 'buyer.digital.sizeKb')}
                      </span>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={pendingDownload === delivery.deliveryId}
                    onClick={() => downloadMutation.mutate(delivery.deliveryId)}
                  >
                    <Download className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    {pendingDownload === delivery.deliveryId
                      ? t('buyer.digital.downloadPreparing')
                      : t('buyer.digital.download')}
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="w-full"
        disabled={resendMutation.isPending}
        onClick={() => resendMutation.mutate()}
      >
        <Send className="size-4" strokeWidth={1.75} aria-hidden="true" />
        {resendMutation.isPending ? t('buyer.digital.resending') : t('buyer.digital.resend')}
      </Button>

      {failure ? (
        <p role="status" className="text-caption text-destructive-soft-foreground">
          {t(failure)}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-caption text-success-foreground">
          {notice}
        </p>
      ) : null}
    </Card>
  );
}
