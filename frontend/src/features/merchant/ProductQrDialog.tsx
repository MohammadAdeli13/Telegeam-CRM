import { Download } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { absoluteImageUrl, downloadImage, type DownloadOutcome } from '@/shared/lib/image-download';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import type { components } from '@/types/api';
import { refinementMessage } from './refinement-messages';

type ProductDto = components['schemas']['ProductDto'];

export function ProductQrDialog({ product, shopSlug, onClose }: { product: ProductDto | null; shopSlug: string; onClose: () => void }) {
  const { i18n } = useTranslation();
  const [outcome, setOutcome] = useState<DownloadOutcome | null>(null);
  const shortId = product?.shortId;
  const url = shortId && shopSlug ? absoluteImageUrl(`/api/v1/public/shops/${encodeURIComponent(shopSlug)}/products/${encodeURIComponent(shortId)}/qr.png`) : '';
  const label = refinementMessage('qrProductLabel', i18n.language);
  return (
    <ModalDialog open={product !== null} title={label} onClose={onClose}>
      <div className="space-y-3">
        {url ? <img src={url} alt={label} className="mx-auto size-48 rounded-control border border-border bg-card" /> : <p role="alert" className="text-caption text-destructive-soft-foreground">{refinementMessage('qrFailed', i18n.language)}</p>}
        {url ? <Button type="button" variant="outline" className="w-full" onClick={() => downloadImage(url, `product-${shortId}-qr.png`, setOutcome)}>
          <Download className="size-4 shrink-0" aria-hidden="true" />
          <span>{refinementMessage('downloadImageLabel', i18n.language)}</span>
        </Button> : null}
        {outcome ? <p role="status" className="text-caption text-muted-foreground">{refinementMessage(outcome === 'blocked' ? 'qrFailed' : 'qrDownloaded', i18n.language)}</p> : null}
      </div>
    </ModalDialog>
  );
}
