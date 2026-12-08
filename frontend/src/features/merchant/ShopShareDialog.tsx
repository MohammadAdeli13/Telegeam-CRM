import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiClient, problemMessage } from '@/shared/api/client';
import { downloadImage } from '@/shared/lib/image-download';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';

/**
 * W5.1 — the shop QR sheet. The SVG is rendered by the API, so no QR library
 * reaches the bundle; the response is turned into an object URL exactly once per
 * open and revoked on close/unmount (a leaked blob URL pins the response bytes).
 */
export function ShopShareDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    setQrUrl(null);
    setFailed(null);

    void (async () => {
      try {
        const { data, error } = await apiClient.GET('/api/v1/merchant/qr/shop.svg', {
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
        // `qr_unavailable` is mapped to its own localised copy; an unmapped
        // failure falls back to the surface's generic message.
        if (!cancelled) {
          setFailed(problemMessage(error, t, 'merchant.share.qrFailed'));
        }
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [open, t]);

  return (
    <ModalDialog
      open={open}
      title={t('merchant.share.qrShop')}
      onClose={onClose}
    >
      <div className="space-y-3">
        {failed ? (
          <p
            role="alert"
            className="rounded-control border border-destructive-soft bg-destructive-soft px-3 py-2 text-caption text-destructive-soft-foreground"
          >
            {failed}
          </p>
        ) : qrUrl ? (
          <img
            src={qrUrl}
            alt={t('merchant.share.qrShop')}
            className="mx-auto size-48 rounded-control border border-border bg-card"
          />
        ) : null}

        {qrUrl ? (
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => downloadImage(qrUrl, 'shop-qr.svg')}
          >
            <Download className="size-4 shrink-0" aria-hidden="true" />
            <span>{t('merchant.share.downloadQr')}</span>
          </Button>
        ) : null}
      </div>
    </ModalDialog>
  );
}
