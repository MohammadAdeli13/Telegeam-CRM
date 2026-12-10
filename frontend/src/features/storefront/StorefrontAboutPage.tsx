import {
  Globe,
  Info,
  Instagram,
  Mail,
  MessageCircle,
  Phone,
  Send,
  Store,
  type IconComponent,
} from '@/shared/ui/icons';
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
 * Storefront «About & Support» (W3-5, extended by W6-8 and W7-1/W7-4/W7-5/W7-6) —
 * `/s/:shopSlug/about`.
 *
 * Server state is already in the tree: `StorefrontLayout` owns the
 * `['storefront-shop', slug]` query and hands the shop down through the outlet
 * context, so this page never fetches. It reads the merchant-authored display
 * fields the backend projects and renders each section only when its value is
 * non-empty — a shop that published nothing keeps the designed `EmptyState`.
 *
 * W7-4 — every support account is one button whose label sits INSIDE it on the CTA
 * title line, with `@username` on that same row (the first one keeps
 * `data-testid="about-support"`).
 *
 * W8-8 — alignment: a support row is `justify-between`, so icon + label stay on the
 * start edge and the handle fills from the end edge (left in RTL). Every contact value
 * is an LTR run that owns the row (`dir="ltr"` + `text-start`, which is the left edge),
 * one line per entry, wrapping instead of truncating.
 *
 * W7-5 — the five contact channels come from one descriptor array instead of five
 * copy-pasted blocks: icon centred with its title, values listed below the title,
 * each value its own actionable line (`tel:`, `mailto:`, `openTelegramLink`, anchor).
 * Multi-value channels render every entry.
 *
 * W7-6 — the header logo frame is `size-16` (an emitted selector), fixed at every
 * breakpoint: the next spacing step up is vetoed by DESIGN_SPEC §6.5, and naming that
 * utility in this file would make Tailwind emit it (the scanner reads comments), so it
 * is described here rather than written. The title block keeps `min-w-0`.
 *
 * Handles, phone numbers and URLs are machine values: `dir="ltr"` on a `<bdi>` plus
 * `[unicode-bidi:isolate]` so they never re-shuffle inside the Persian block. Nothing
 * here is truncated except the one-line account label; `break-words` wraps the rest.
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

/** A website is only actionable as an absolute https URL. */
function websiteValue(raw: string): string {
  const value = raw.trim();
  return value.startsWith('https://') ? value : '';
}

const trimValue = (raw: string): string => raw.trim();

/**
 * W7-1 — the plural list wins as soon as it yields one usable entry; a pre-W7 shop
 * (or an older cached payload) still gets a one-item list from its legacy scalar.
 * This mirrors the projection's F-3 rule, so the buyer never sees a different value
 * than the merchant saved.
 */
function contactValues(
  list: readonly string[] | undefined,
  scalar: string | null | undefined,
  normalise: (raw: string) => string,
): string[] {
  const values = (list ?? []).map(normalise).filter((value) => value.length > 0);
  if (values.length === 0) {
    const legacy = normalise(scalar ?? '');
    return legacy ? [legacy] : [];
  }
  return [...new Set(values)];
}

/** W7-5 (lever L3) — one descriptor per channel; the card renders this array once. */
interface ContactChannel {
  icon: IconComponent;
  title: string;
  values: string[];
  href: (value: string) => string;
  telegram?: boolean;
  external?: boolean;
}

export function StorefrontAboutPage() {
  const { t } = useTranslation();
  const shop = useOutletContext<StorefrontShop>();

  const storeBio = shop.storeBio?.trim() ?? '';
  const supportTelegram = telegramHandle(shop.supportTelegram ?? '');
  const shippingNote = shop.shippingNote?.trim() ?? '';
  const customFields = (shop.customFields ?? []).filter((field) => field.value.trim().length > 0);

  const workingHours = shop.workingHours?.trim() ?? '';
  const shopAddress = shop.shopAddress?.trim() ?? '';

  const contactChannels: ContactChannel[] = [
    {
      icon: Phone,
      title: t('storefront.aboutCallCta'),
      values: contactValues(shop.supportPhones, shop.supportPhone, trimValue),
      href: telHref,
    },
    {
      icon: Mail,
      title: t('storefront.aboutEmailCta'),
      values: contactValues(shop.supportEmails, shop.supportEmail, trimValue),
      href: (value: string) => `mailto:${value}`,
    },
    {
      icon: Send,
      title: t('storefront.aboutChannelCta'),
      values: contactValues(shop.telegramChannels, shop.telegramChannel, telegramHandle).map(
        (handle) => `@${handle}`,
      ),
      href: (value: string) => `https://t.me/${telegramHandle(value)}`,
      telegram: true,
    },
    {
      icon: Instagram,
      title: t('storefront.aboutInstagramCta'),
      values: contactValues(shop.instagrams, shop.instagram, instagramHandle).map(
        (handle) => `@${handle}`,
      ),
      href: (value: string) => `https://instagram.com/${instagramHandle(value)}`,
      external: true,
    },
    {
      icon: Globe,
      title: t('storefront.aboutWebsiteCta'),
      values: contactValues(shop.websites, shop.website, websiteValue),
      href: (value: string) => value,
      external: true,
    },
  ].filter((channel) => channel.values.length > 0);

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

  const hasChannels = contactChannels.length > 0 || Boolean(workingHours || shopAddress);
  // The two free-text store details share one row shape and one renderer.
  const infoRows = [
    { label: t('storefront.aboutWorkingHoursLabel'), value: workingHours },
    { label: t('storefront.aboutAddressLabel'), value: shopAddress },
  ].filter((row) => row.value.length > 0);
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
          className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-control bg-primary text-body font-bold text-primary-foreground"
        >
          {shop.logoUrl ? (
            <img src={shop.logoUrl} alt="" className="size-full object-cover" />
          ) : (
            <Store className="size-8" strokeWidth={1.75} />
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
                <li key={`${handle}-${index}`}>
                  {/* W7-4 — one real t.me button per account; the label lives inside it
                      on the CTA title line and the audit fixture pins `about-support`
                      on the first one.
                      W8-8 — two balanced ends: icon + label sit on the start edge, the
                      handle is pushed to the end (left in RTL) by the row's
                      `justify-between` and keeps its own LTR isolation. */}
                  <Button asChild variant="outline" className="w-full justify-between">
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
                      <span className="flex min-w-0 items-center gap-2 text-start">
                        <MessageCircle
                          className="size-4 shrink-0"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span className="min-w-0 truncate text-label text-foreground">
                          {label || t('storefront.aboutSupportCta')}
                        </span>
                      </span>
                      <bdi
                        dir="ltr"
                        className="min-w-0 break-words tabular-nums text-caption text-muted-foreground [unicode-bidi:isolate]"
                      >
                        @{handle}
                      </bdi>
                    </a>
                  </Button>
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
            {contactChannels.map((channel) => (
              <li
                key={channel.title}
                className="rounded-control border border-border bg-card p-3"
              >
                <div className="flex items-center gap-2">
                  <channel.icon
                    className="size-4 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <p className="min-w-0 flex-1 text-start text-label text-foreground">
                    {channel.title}
                  </p>
                </div>
                <ul className="mt-0.5 space-y-0.5">
                  {channel.values.map((value) => (
                    <li key={value}>
                      <a
                        href={channel.href(value)}
                        target={channel.external ? '_blank' : undefined}
                        rel={channel.external ? 'noopener noreferrer' : undefined}
                        aria-label={`${channel.title}: ${value}`}
                        onClick={
                          channel.telegram
                            ? (event) => {
                                event.preventDefault();
                                openTelegramLink(channel.href(value));
                              }
                            : undefined
                        }
                        className="flex min-h-11 w-full items-center rounded-control px-2"
                      >
                        {/* W8-8 — the value owns the full row and renders as an LTR run, so
                            its logical start is the left edge on both page directions.
                            One line per entry, wrapping (never truncating) at 375 px. */}
                        <bdi
                          dir="ltr"
                          className="min-w-0 flex-1 break-words text-start tabular-nums text-caption text-muted-foreground [unicode-bidi:isolate]"
                        >
                          {value}
                        </bdi>
                      </a>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>

          {infoRows.length > 0 ? (
            <dl className="space-y-2 border-t border-border pt-3">
              {infoRows.map((row) => (
                <div key={row.label} className="space-y-0.5 text-start">
                  <dt className="text-label text-foreground">{row.label}</dt>
                  <dd className="min-w-0 break-words text-body text-muted-foreground">
                    <span dir="auto" className="[unicode-bidi:isolate]">
                      {row.value}
                    </span>
                  </dd>
                </div>
              ))}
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
                <dt className="text-label text-foreground">{field.key}</dt>
                <dd className="break-words text-start text-body text-muted-foreground">
                  {isIdentifierValue(field.value) ? (
                    <bdi dir="ltr" className="tabular-nums [unicode-bidi:isolate]">
                      {field.value}
                    </bdi>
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
