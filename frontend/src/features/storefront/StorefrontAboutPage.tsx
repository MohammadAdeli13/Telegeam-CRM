import { Info, MessageCircle, Store } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { openTelegramLink } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { EmptyState } from '@/shared/ui/state-views';
import type { components } from '@/types/api';

type StorefrontShop = components['schemas']['StorefrontShopDto'];

/**
 * Storefront «About & Support» (W3-5 frontend) — `/s/:shopSlug/about`.
 *
 * Server state is already in the tree: `StorefrontLayout` owns the
 * `['storefront-shop', slug]` query and hands the shop down through the outlet
 * context, so this page never fetches. It reads the merchant-authored display
 * fields the backend now projects (`storeBio`, `supportTelegram`,
 * `shippingNote`, `customFields`) and renders each section only when its value
 * is non-empty.
 *
 * The support handle is a real link (`https://t.me/<handle>`) opened through the
 * WebView bridge, and it renders inside `dir="ltr"` + isolate so a Latin handle
 * never re-shuffles inside the Persian paragraph. Nothing here is truncated:
 * merchant copy is user-facing content, so values wrap (`break-words`).
 *
 * When the merchant published none of the four fields the page shows the
 * shared `EmptyState` (embedded — no extra card, no skeleton, no error styling):
 * an about page with nothing to say is a designed state, not a failure.
 */

/** Values that are machine-shaped (address, handle, phone, id) read best LTR. */
const IDENTIFIER_VALUE = /^[@+]?[A-Za-z0-9._:/-]+$/;

function isIdentifierValue(value: string): boolean {
  return IDENTIFIER_VALUE.test(value) && !value.includes(' ');
}

export function StorefrontAboutPage() {
  const { t } = useTranslation();
  const shop = useOutletContext<StorefrontShop>();

  const storeBio = shop.storeBio?.trim() ?? '';
  const supportTelegram = shop.supportTelegram?.trim() ?? '';
  const shippingNote = shop.shippingNote?.trim() ?? '';
  const customFields = (shop.customFields ?? []).filter((field) => field.value.trim().length > 0);

  const hasDetails = Boolean(
    storeBio || supportTelegram || shippingNote || customFields.length > 0,
  );

  // An empty translation removes the subtitle instead of rendering a blank line.
  const subtitle = t('storefront.aboutTitle').trim();
  const supportHandle = supportTelegram ? `@${supportTelegram}` : '';
  const supportUrl = supportTelegram ? `https://t.me/${supportTelegram}` : '';

  return (
    <div className="space-y-4 pb-2">
      <header className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-control bg-primary text-body font-bold text-primary-foreground"
        >
          {shop.logoUrl ? (
            <img src={shop.logoUrl} alt="" className="size-full object-cover" />
          ) : (
            <Store className="size-5" strokeWidth={1.75} />
          )}
        </span>
        <div className="min-w-0 space-y-0.5">
          <h1 className="break-words text-page-title text-foreground">{shop.name}</h1>
          {subtitle ? <p className="text-caption text-muted-foreground">{subtitle}</p> : null}
        </div>
      </header>

      {storeBio ? (
        <p className="whitespace-pre-line text-body leading-[1.65] text-foreground">{storeBio}</p>
      ) : null}

      {supportTelegram ? (
        <Card className="space-y-2">
          <h2 className="text-card-title text-foreground">
            {t('storefront.aboutSupportHeading')}
          </h2>
          <Button asChild variant="outline" className="w-full justify-start">
            <a
              href={supportUrl}
              data-testid="about-support"
              aria-label={`${t('storefront.aboutSupportCta')} ${supportHandle}`}
              onClick={(event) => {
                event.preventDefault();
                openTelegramLink(supportUrl);
              }}
            >
              <MessageCircle className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span className="min-w-0 flex-1 text-start">{t('storefront.aboutSupportCta')}</span>
              <span
                dir="ltr"
                className="shrink-0 text-caption text-muted-foreground [unicode-bidi:isolate]"
              >
                {supportHandle}
              </span>
            </a>
          </Button>
        </Card>
      ) : null}

      {shippingNote ? (
        <Card className="space-y-1 bg-muted">
          <h2 className="text-card-title text-foreground">
            {t('storefront.aboutShippingHeading')}
          </h2>
          <p className="whitespace-pre-line text-body leading-[1.65] text-muted-foreground">
            {shippingNote}
          </p>
        </Card>
      ) : null}

      {customFields.length > 0 ? (
        <Card className="space-y-3">
          <h2 className="text-card-title text-foreground">
            {t('storefront.aboutDetailsHeading')}
          </h2>
          <dl className="space-y-2">
            {customFields.map((field) => (
              <div key={field.key} className="space-y-0.5 text-start">
                <dt className="text-caption text-muted-foreground">{field.key}</dt>
                <dd className="break-words text-body text-foreground text-start">
                  {isIdentifierValue(field.value) ? (
                    <span dir="ltr" className="[unicode-bidi:isolate]">
                      {field.value}
                    </span>
                  ) : (
                    field.value
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      ) : null}

      {!hasDetails ? (
        <section data-testid="about-empty">
          <EmptyState
            embedded
            icon={<Info className="size-6" strokeWidth={1.75} aria-hidden="true" />}
            title={t('storefront.aboutEmptyTitle')}
            description={t('storefront.aboutEmptyDesc')}
          />
        </section>
      ) : null}
    </div>
  );
}
