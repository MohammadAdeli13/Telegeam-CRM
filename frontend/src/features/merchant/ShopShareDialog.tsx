import { Copy, Download, QrCode, Share2 } from '@/shared/ui/icons';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/features/auth/auth-context';
import { apiClient } from '@/shared/api/client';
import { absoluteImageUrl, downloadImage, type DownloadOutcome } from '@/shared/lib/image-download';
import { canShareMessage, copyTextToClipboard, openTelegramLink, sharePreparedMessage } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { ModalDialog } from '@/shared/ui/dialog';
import { downloadOutcomeMessageKey, refinementMessage } from './refinement-messages';
import type { components } from '@/types/api';

type ShopPreparedShareDto = components['schemas']['ShopPreparedShareDto'];

export function ShopShareDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { session } = useAuth();
  const [outcome, setOutcome] = useState<DownloadOutcome | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied'>('idle');
  const [shareBusy, setShareBusy] = useState(false);
  const pendingShare = useRef<Promise<ShopPreparedShareDto | null> | null>(null);
  const readyShare = useRef<ShopPreparedShareDto | null>(null);
  const slug = session?.activeTenant?.slug ?? '';
  const url = slug ? absoluteImageUrl(`/api/v1/public/shops/${encodeURIComponent(slug)}/qr.png`) : '';
  // §2.1: the dialog must never sit on a dead button. When the prepared-share call fails the
  // public link is composed locally from the page origin, which nginx serves under /share.
  const fallbackShareUrl = slug ? `${window.location.origin}/share/s/${encodeURIComponent(slug)}` : null;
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

  /**
   * One prepared-share request at a time. A failed call is never surfaced: the
   * actions simply stay inert, and the next tap retries.
   */
  const prepareShopShare = () =>
    apiClient.POST('/api/v1/merchant/shop/prepared-share', {}) as Promise<{
      data?: ShopPreparedShareDto | null;
      error?: unknown;
    }>;

  const requestShare = (): Promise<ShopPreparedShareDto | null> => {
    if (readyShare.current) {
      return Promise.resolve(readyShare.current);
    }
    if (!pendingShare.current) {
      pendingShare.current = prepareShopShare()
        .then(({ data }) => {
          const prepared = data?.shareUrl ? data : null;
          readyShare.current = prepared;
          return prepared;
        })
        .catch(() => null)
        .finally(() => {
          pendingShare.current = null;
        });
    }
    return pendingShare.current;
  };

  const handleShare = async () => {
    if (shareBusy) {
      return;
    }
    setShareBusy(true);
    try {
      const prepared = await requestShare();
      const shareUrl = prepared?.shareUrl ?? fallbackShareUrl;
      if (!shareUrl) {
        return;
      }
      const issued =
        prepared?.preparedMessageId && canShareMessage()
          ? sharePreparedMessage(prepared.preparedMessageId)
          : false;
      if (issued && prepared) {
        // The id is single-use: keep only the stable public URL for later taps.
        readyShare.current = { ...prepared, preparedMessageId: null };
        return;
      }
      openTelegramLink(shareUrl);
    } finally {
      setShareBusy(false);
    }
  };

  const handleCopy = async () => {
    const prepared = await requestShare();
    const shareUrl = prepared?.shareUrl ?? fallbackShareUrl;
    if (!shareUrl) {
      return;
    }
    const ok = await copyTextToClipboard(shareUrl);
    setCopyState(ok ? 'copied' : 'idle');
  };

  return (
    <ModalDialog open={open} title={label} onClose={onClose}>
      <div className="space-y-3">
        {url ? <img src={url} alt={label} className="mx-auto size-48 rounded-control border border-border bg-card" /> : <p role="alert" className="text-caption text-destructive-soft-foreground">{refinementMessage('qrFailed', language)}</p>}
        {url ? <Button type="button" variant="outline" className="w-full" onClick={() => downloadImage(url, 'shop-qr.png', setOutcome)}>
          <QrCode className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <Download className="size-4 shrink-0" aria-hidden="true" />
          <span>{refinementMessage('downloadImageLabel', language)}</span>
        </Button> : null}

        {/* Primary share: prepared Telegram card when the Bot API can issue one,
            otherwise the public share URL through the legacy sheet. */}
        <Button
          type="button"
          className="w-full"
          disabled={shareBusy}
          aria-disabled={shareBusy}
          onClick={() => void handleShare()}
        >
          <Share2 className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span>{t('merchant.shareInTelegram')}</span>
        </Button>
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={() => void handleCopy()}
        >
          <Copy className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span>{t('merchant.copyShopLink')}</span>
        </Button>
        {copyState === 'copied' ? (
          <p role="status" className="text-caption text-success-foreground">
            {t('merchant.share.shopLinkCopied')}
          </p>
        ) : null}

        {outcomeKey ? <p role="status" className={`text-caption ${outcomeTone}`}>{refinementMessage(outcomeKey, language)}</p> : null}
      </div>
    </ModalDialog>
  );
}
