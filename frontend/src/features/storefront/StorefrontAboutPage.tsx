import {
  Globe,
  Info,
  Instagram,
  Mail,
  MessageCircle,
  Phone,
  Send,
  Store,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { toLatinDigits } from '@/shared/lib/format';
import { openTelegramLink } from '@/shared/lib/telegram';
import { Button } from '@/shared/ui/button';
import { Card } from '@/shared/ui/card';
import { EmptyState } from '@/shared/ui/state-views';
import type { components } from '@/types/api';

type StorefrontShop = components['schemas']['StorefrontShopDto'];
type StorefrontSupportAccount = components['schemas']['StorefrontSupportAccountDto'];

/**
 * Storefront «About & Support» (W3-5, extended by W6-8) — `/s/:shopSlug/about`.
 *
 * Server state is already in the tree: `StorefrontLayout` owns the
 * `['storefront-shop', slug]` query and hands the shop down through the outlet
 * context, so this page never fetches. It reads the merchant-authored display
 * fields the backend projects and renders each section only when its value is
 * non-empty — a shop that published nothing keeps the designed `EmptyState`.
 *
 * W6-8 adds the structured contact block: every support account is its own
 * «گفت‌وگو در تلگرام» button (the first one keeps `data-testid="about-support"`;
 * the label sits under it and is omitted when the merchant left it empty), and
 * phone / email / channel / Instagram / website render as anchors that the
 * device can actually act on (`tel:`, `mailto:`, `t.me`, `instagram.com`) while
 * working hours and the shop address stay plain labelled rows. A website is only
 * rendered when it is an absolute `https://` URL — the backend drops anything
 * else, and a stale cache must not turn `javascript:` or `http://` into a tap.
 *
 * Handles, phone numbers and URLs are machine values: `dir="ltr"` plus
 * `[unicode-bidi:isolate]` so they never re-shuffle inside the Persian block.
 * Nothing here is truncated except the one-line machine values inside their own
 * flex child; merchant copy wraps (`break-words`).
 */

/**
 * Values that are machine-shaped (address, handle, phone, id) read best LTR.
 * `*` is allowed so the fixture's masked phone (`+982****5678`) — and any
 * merchant copy that masks digits the same way — stays an isolated run.
 */
const IDENTIFIER_VALUE = /^[@+]?[A-Za-z0-9._:*/-]+$/;

function isIdentifierValue(value: string): boolean {
  return IDENTIFIER_VALUE.test(value) && !value.includes(' ');
}

/** The API already normalises account handles; strip a stray `@`/`t.me/` anyway. */
function telegramHandle(raw: string): string {
  return raw
    .trim()
    .replace(/^@/, '')
    .replace(/^https?:\/\/t\.me\//i, '')
    .replace(/^t\.me\//i, '');
}

/** Instagram accepts a bare handle or a pasted profile URL; both become a handle. */
function instagramHandle(raw: string): string {
  return raw
    .trim()
    .replace(/^https?:\/\/(www\.)?instagram\.com\//i, '')
    .replace(/^instagram\.com\//i, '')
    .replace(/^@/, '')
    .replace(/[/?#].*$/, '');
}

/** `tel:` needs Latin digits; the visible value stays exactly as the merchant wrote it. */
function telHref(value: string): string {
  return `tel:${toLatinDigits(value).replace(/[^\d+]/g, '')}`;
}

export function StorefrontAboutPage() {
  const { t } = useTranslation();
  const shop = useOutletContext<StorefrontShop>();

  const storeBio = shop.storeBio?.trim() ?? '';
  const supportTelegram = telegramHandle(shop.supportTelegram ?? '');
  const shippingNote = shop.shippingNote?.trim() ?? '';
  const customFields = (shop.customFields ?? []).filter((field) => field.value.trim().length > 0);

  const supportPhone = shop.supportPhone?.trim() ?? '';
  const supportEmail = shop.supportEmail?.trim() ?? '';
  const channelHandle = telegramHandle(shop.telegramChannel ?? '');
  const instagramRaw = shop.instagram?.trim() ?? '';
  const instaHandle = instagramRaw ? instagramHandle(instagramRaw) : '';
  const website = shop.website?.trim() ?? '';
  const workingHours = shop.workingHours?.trim() ?? '';
  const shopAddress = shop.shopAddress?.trim() ?? '';

  // W6-8 — the structured list is authoritative; a payload without it (an older
  // cached shop) still exposes the legacy single handle as one unlabelled account.
  const structuredAccounts = (shop.supportTelegramAccounts ?? []).filter(
    (account) => telegramHandle(account.username).length > 0,
  );
  const supportAccounts: StorefrontSupportAccount[] =
    structuredAccounts.length > 0
      ? structuredAccounts
      : supportTelegram
        ? [{ label: null, username: supportTelegram }]
        : [];

  // A website is only actionable as an absolute https URL.
  const websiteHref = website.startsWith('https://') ? website : '';
  const hasChannels = Boolean(
    supportPhone ||
      supportEmail ||
      channelHandle ||
      instaHandle ||
      websiteHref ||
      workingHours ||
      shopAddress,
  );

  const hasDetails = Boolean(
    storeBio || supportAccounts.length > 0 || shippingNote || hasChannels || customFields.length > 0,
  );

  // An empty translation removes the subtitle instead of rendering a blank line.
  const subtitle = t('storefront.aboutTitle').trim();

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

      {supportAccounts.length > 0 ? (
        <Card className="space-y-2">
          <h2 className="text-card-title text-foreground">
            {t('storefront.aboutSupportHeading')}
          </h2>
          <ul className="space-y-2">
            {supportAccounts.map((account, index) => {
              const handle = telegramHandle(account.username);
              const url = `https://t.me/${handle}`;
              const label = account.label?.trim();
              return (
                <li key={`${handle}-${index}`} className="space-y-1">
                  {/* W6-8 — one real t.me button per account; the audit fixture
                      pins `about-support` on the first one. */}
                  <Button asChild variant="outline" className="w-full justify-start">
                    <a
                      href={url}
                      data-testid={index === 0 ? 'about-support' : undefined}
                      aria-label={
                        label
                          ? `${t('storefront.aboutSupportCta')} ${label} @${handle}`
                          : `${t('storefront.aboutSupportCta')} @${handle}`
                      }
                      onClick={(event) => {
                        event.preventDefault();
                        openTelegramLink(url);
                      }}
                    >
                      <MessageCircle
                        className="size-4 shrink-0"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 text-start">
                        {t('storefront.aboutSupportCta')}
                      </span>
                      <span
                        dir="ltr"
                        className="shrink-0 text-caption text-muted-foreground [unicode-bidi:isolate]"
                      >
                        @{handle}
                      </span>
                    </a>
                  </Button>
                  {label ? (
                    <p className="text-caption text-muted-foreground text-start">{label}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}

      {hasChannels ? (
        <Card className="space-y-3">
          <h2 className="text-card-title text-foreground">
            {t('storefront.aboutContactHeading')}
          </h2>
          <ul className="space-y-2">
            {supportPhone ? (
              <li>
                <Button asChild variant="outline" className="w-full justify-start">
                  <a href={telHref(supportPhone)}>
                    <Phone className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span className="min-w-0 flex-1 text-start">
                      <span className="block">{t('storefront.aboutCallCta')}</span>
                      <span
                        dir="ltr"
                        className="tabular-nums block truncate text-caption text-muted-foreground [unicode-bidi:isolate]"
                      >
                        {supportPhone}
                      </span>
                    </span>
                  </a>
                </Button>
              </li>
            ) : null}

            {supportEmail ? (
              <li>
                <Button asChild variant="outline" className="w-full justify-start">
                  <a href={`mailto:${supportEmail}`}>
                    <Mail className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span className="min-w-0 flex-1 text-start">
                      <span className="block">{t('storefront.aboutEmailCta')}</span>
                      <span
                        dir="ltr"
                        className="block truncate text-caption text-muted-foreground [unicode-bidi:isolate]"
                      >
                        {supportEmail}
                      </span>
                    </span>
                  </a>
                </Button>
              </li>
            ) : null}

            {channelHandle ? (
              <li>
                <Button asChild variant="outline" className="w-full justify-start">
                  <a
                    href={`https://t.me/${channelHandle}`}
                    onClick={(event) => {
                      event.preventDefault();
                      openTelegramLink(`https://t.me/${channelHandle}`);
                    }}
                  >
                    <Send className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span className="min-w-0 flex-1 text-start">
                      <span className="block">{t('storefront.aboutChannelCta')}</span>
                      <span
                        dir="ltr"
                        className="block truncate text-caption text-muted-foreground [unicode-bidi:isolate]"
                      >
                        @{channelHandle}
                      </span>
                    </span>
                  </a>
                </Button>
              </li>
            ) : null}

            {instaHandle ? (
              <li>
                <Button asChild variant="outline" className="w-full justify-start">
                  <a
                    href={`https://instagram.com/${instaHandle}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Instagram className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span className="min-w-0 flex-1 text-start">
                      <span className="block">{t('storefront.aboutInstagramCta')}</span>
                      <span
                        dir="ltr"
                        className="block truncate text-caption text-muted-foreground [unicode-bidi:isolate]"
                      >
                        @{instaHandle}
                      </span>
                    </span>
                  </a>
                </Button>
              </li>
            ) : null}

            {websiteHref ? (
              <li>
                <Button asChild variant="outline" className="w-full justify-start">
                  <a href={websiteHref} target="_blank" rel="noopener noreferrer">
                    <Globe className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    <span className="min-w-0 flex-1 text-start">
                      <span className="block">{t('storefront.aboutWebsiteCta')}</span>
                      <span
                        dir="ltr"
                        className="block truncate text-caption text-muted-foreground [unicode-bidi:isolate]"
                      >
                        {website}
                      </span>
                    </span>
                  </a>
                </Button>
              </li>
            ) : null}
          </ul>

          {workingHours || shopAddress ? (
            <dl className="space-y-2 border-t border-border pt-3">
              {workingHours ? (
                <div className="space-y-0.5 text-start">
                  <dt className="text-caption text-muted-foreground">
                    {t('storefront.aboutWorkingHoursLabel')}
                  </dt>
                  <dd className="break-words text-body text-foreground">{workingHours}</dd>
                </div>
              ) : null}
              {shopAddress ? (
                <div className="space-y-0.5 text-start">
                  <dt className="text-caption text-muted-foreground">
                    {t('storefront.aboutAddressLabel')}
                  </dt>
                  <dd className="break-words text-body text-foreground">
                    <span dir="auto" className="[unicode-bidi:isolate]">
                      {shopAddress}
                    </span>
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : null}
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
