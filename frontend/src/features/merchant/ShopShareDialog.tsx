import { Download, QrCode } from '@/shared/ui/icons';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/features/auth/auth-context';
import { absoluteImageUrl, downloadImage, type DownloadOutcome } from '@/shared/lib/image-download';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { downloadOutcomeMessageKey, refinementMessage } from './refinement-messages';

export function ShopShareDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { i18n } = useTranslation();
  const { session } = useAuth();
  const [outcome, setOutcome] = useState<DownloadOutcome | null>(null);
  const slug = session?.activeTenant?.slug ?? '';
  const url = slug ? absoluteImageUrl(`/api/v1/public/shops/${encodeURIComponent(slug)}/qr.png`) : '';
  const language = i18n.language;
  const label = refinementMessage('qrShopLabel', language);
  // F2 — the success sentence belongs to an explicit `downloaded` only.
  const outcomeKey = downloadOutcomeMessageKey(outcome);
  const outcomeTone =
    outcome === 'downloaded'
      ? 'text-success-foreground'
      : outcome === 'refused'
        ? 'text-muted-foreground'
        : 'text-destructive-soft-foreground';
  return (
    <ModalDialog open={open} title={label} onClose={onClose}>
      <div className="space-y-3">
        {url ? <img src={url} alt={label} className="mx-auto size-48 rounded-control border border-border bg-card" /> : <p role="alert" className="text-caption text-destructive-soft-foreground">{refinementMessage('qrFailed', language)}</p>}
        {url ? <Button type="button" variant="outline" className="w-full" onClick={() => downloadImage(url, 'shop-qr.png', setOutcome)}>
          <QrCode className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <Download className="size-4 shrink-0" aria-hidden="true" />
          <span>{refinementMessage('downloadImageLabel', language)}</span>
        </Button> : null}
        {outcomeKey ? <p role="status" className={`text-caption ${outcomeTone}`}>{refinementMessage(outcomeKey, language)}</p> : null}
      </div>
    </ModalDialog>
  );
}
