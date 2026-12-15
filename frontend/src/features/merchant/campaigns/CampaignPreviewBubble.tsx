import { useTranslation } from 'react-i18next';
import { composeCampaignPreview, isLatinOnly } from './campaign-rules';

/**
 * v0.6.0 F2b — the live Telegram bubble (§5.5 “preview the message as the buyer
 * will see it”).
 *
 * Three things are deliberate here:
 *  1. **Alignment is logical.** Telegram shows an incoming message on the leading
 *     edge, so `justify-start` is the right edge in `fa` and the left edge in `en`
 *     with no direction branch and no physical side utility.
 *  2. **The body is a text node.** No `dangerouslySetInnerHTML` anywhere in this
 *     feature: the merchant's own text and the substituted values are rendered as
 *     text, so a customer named `<b>x</b>` shows literally (which is exactly what
 *     the server's `HtmlEncode` guarantees) and nothing typed here can ever become
 *     markup.
 *  3. `dir` flips to `ltr` only for a fully-Latin body, so an English message does
 *     not get its punctuation mirrored by the surrounding Persian bubble.
 */
export interface CampaignPreviewBubbleProps {
  body: string;
  shopName: string;
  customerName: string;
  /** Already-resolved label of the optional CTA button, or `null` for none. */
  ctaLabel: string | null;
}

export function CampaignPreviewBubble({
  body,
  shopName,
  customerName,
  ctaLabel,
}: CampaignPreviewBubbleProps) {
  const { t } = useTranslation();
  const text = composeCampaignPreview(body, { customerName, shopName });

  return (
    <figure className="space-y-2">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-label text-foreground">{t('merchant.campaigns.previewLabel')}</span>
        <span className="text-caption text-muted-foreground">
          {t('merchant.campaigns.previewHint')}
        </span>
      </figcaption>

      <div className="flex justify-start">
        <div className="flex max-w-[85%] flex-col gap-2 rounded-card border border-border bg-muted px-3 py-2 shadow-xs">
          {/* The real message opens with the server's header line — `📢 … «shop»`
              (`CampaignMessageBuilder.BuildHeader`). The emoji is part of that line,
              so the preview carries it too instead of showing a header the buyer
              never receives. The shop name is isolated so `«»` cannot mirror
              around an ASCII shop name. */}
          <p className="text-caption text-muted-foreground">
            <span aria-hidden="true">📢 </span>
            {t('merchant.campaigns.previewHeader')} «<bdi>{shopName}</bdi>»
          </p>
          {text.trim() === '' ? (
            <p className="text-body text-muted-foreground">
              {t('merchant.campaigns.bodyPlaceholder')}
            </p>
          ) : (
            <p
              data-testid="campaign-preview-body"
              dir={isLatinOnly(text) ? 'ltr' : 'auto'}
              className="whitespace-pre-wrap break-words text-body text-foreground [unicode-bidi:plaintext]"
            >
              {text}
            </p>
          )}
          {ctaLabel ? (
            <p className="rounded-control border border-primary-soft bg-card px-3 py-1.5 text-center text-caption font-medium text-primary-soft-foreground">
              {ctaLabel}
            </p>
          ) : null}
          <p className="rounded-control border border-border bg-card px-3 py-1.5 text-center text-caption font-medium text-muted-foreground">
            {t('merchant.campaigns.previewOptOut')}
          </p>
        </div>
      </div>
    </figure>
  );
}
