import { Download } from '@/shared/ui/icons';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { absoluteImageUrl, downloadImage, type DownloadOutcome } from '@/shared/lib/image-download';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import type { components } from '@/types/api';
import { downloadOutcomeMessageKey, refinementMessage } from './refinement-messages';

type ProductDto = components['schemas']['ProductDto'];

export function ProductQrDialog({ product, shopSlug, onClose }: { product: ProductDto | null; shopSlug: string; onClose: () => void }) {
  const { i18n } = useTranslation();
  const [outcome, setOutcome] = useState<DownloadOutcome | null>(null);
  const productId = product?.id ?? null;
  useEffect(() => {
    setOutcome(null);
  }, [productId]);
  const shortId = product?.shortId;
  const url = shortId && shopSlug ? absoluteImageUrl(`/api/v1/public/shops/${encodeURIComponent(shopSlug)}/products/${encodeURIComponent(shortId)}/qr.png`) : '';
  const label = refinementMessage('qrProductLabel', i18n.language);
  // F2 — only an explicit success may print «بارگیری … آغاز شد»; a refused sheet
  // gets its own neutral copy and an unsupported path the failure copy.
  const outcomeKey = downloadOutcomeMessageKey(outcome);
  const outcomeTone =
    outcome === 'downloaded'
      ? 'text-success-foreground'
      : outcome === 'refused'
        ? 'text-muted-foreground'
        : 'text-destructive-soft-foreground';
  return (
    <ModalDialog open={product !== null} title={label} onClose={onClose}>
      <div className="space-y-3">
        {url ? <img src={url} alt={label} className="mx-auto size-48 rounded-control border border-border bg-card" /> : <p role="alert" className="text-caption text-destructive-soft-foreground">{refinementMessage('qrFailed', i18n.language)}</p>}
        {url ? <Button type="button" variant="outline" className="w-full" onClick={() => downloadImage(url, `product-${shortId}-qr.png`, setOutcome)}>
          <Download className="size-4 shrink-0" aria-hidden="true" />
          <span>{refinementMessage('downloadImageLabel', i18n.language)}</span>
        </Button> : null}
        {outcomeKey ? <p role="status" className={`text-caption ${outcomeTone}`}>{refinementMessage(outcomeKey, i18n.language)}</p> : null}
      </div>
    </ModalDialog>
  );
}
