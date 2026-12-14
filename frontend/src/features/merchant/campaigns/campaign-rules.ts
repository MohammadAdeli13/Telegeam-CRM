import type { CampaignAudienceType, CampaignDraftRequest, CampaignStatus } from '@/shared/api/campaigns';
import type { StatusIconKey } from '@/shared/ui/status-icon-map';

/**
 * v0.6.0 F2b — the pure rules behind the campaign composer and history card.
 *
 * No React, no DOM, no `fetch`: everything here is a value in, value out, so the
 * limits, the token substitution and the preview escaping are unit-testable on
 * their own instead of only through the page.
 */

/** `MerchantCampaigns.Title` is `max 120`; `CampaignMessageBuilder` rejects more. */
export const CAMPAIGN_TITLE_MAX = 120;
/** `MerchantCampaigns.MessageBody` is `max 2000` after the substitution preview. */
export const CAMPAIGN_BODY_MAX = 2000;
/** `campaign_audience_invalid` for `InactiveDays` outside 1..365. */
export const INACTIVE_DAYS_MIN = 1;
export const INACTIVE_DAYS_MAX = 365;
/** Contract §11 “poll the detail endpoint every ~5 s”. */
export const CAMPAIGN_POLL_INTERVAL_MS = 5000;
/** History page size — one screen of cards, matching the other merchant tabs. */
export const CAMPAIGN_PAGE_SIZE = 20;

/** The two substitution tokens the server understands inside the body. */
export const TOKEN_CUSTOMER_NAME = '{customer_name}';
export const TOKEN_SHOP_NAME = '{shop_name}';

const KNOWN_TOKENS = [TOKEN_CUSTOMER_NAME, TOKEN_SHOP_NAME] as const;
/** Any other `{token}` is removed by the message builder, never left visible (§5.5). */
const ANY_TOKEN = /\{[A-Za-z_]+\}/g;

const HTML_ENTITIES: ReadonlyArray<readonly [string, string]> = [
  ['&', '&amp;'],
  ['<', '&lt;'],
  ['>', '&gt;'],
  ['"', '&quot;'],
  ["'", '&#39;'],
];

/**
 * `System.Net.WebUtility.HtmlEncode`, the exact primitive
 * `CampaignMessageBuilder` applies to every substituted value **after**
 * replacement (§5.5) — encoding first would let `&amp;` be re-encoded and let a
 * placeholder be built out of user text.
 */
export function escapeTelegramHtml(value: string): string {
  return HTML_ENTITIES.reduce((acc, [raw, entity]) => acc.split(raw).join(entity), value);
}

/**
 * The inverse of `escapeTelegramHtml`, used only for the on-screen preview.
 *
 * Telegram parses the server's HTML, so the buyer sees the *literal* characters
 * of a substituted value; decoding after escaping reproduces that character for
 * character while proving the value can never be markup. The two functions are a
 * documented round-trip, not a shortcut: `composeCampaignPreview` is asserted to
 * return the literal value for hostile input.
 */
function decodeTelegramHtml(value: string): string {
  return HTML_ENTITIES.reduce((acc, [raw, entity]) => acc.split(entity).join(raw), value);
}

export interface PreviewValues {
  /** A stand-in for `{customer_name}` — the merchant does not pick a recipient yet. */
  customerName: string;
  shopName: string;
}

/**
 * The bubble text exactly as the buyer will read it: known tokens substituted
 * (escaped like the server does, then decoded for display), every unknown
 * `{token}` dropped, and the merchant's own line breaks preserved.
 */
export function composeCampaignPreview(body: string, values: PreviewValues): string {
  let text = body;
  for (const token of KNOWN_TOKENS) {
    const value = token === TOKEN_CUSTOMER_NAME ? values.customerName : values.shopName;
    text = text.split(token).join(decodeTelegramHtml(escapeTelegramHtml(value)));
  }
  return text.replace(ANY_TOKEN, '');
}

/**
 * Inserts a token at the caret (or replaces the selection), so the quick-insert
 * buttons behave like typing rather than always appending at the end.
 */
export function insertTokenAt(
  value: string,
  token: string,
  selectionStart: number | null,
  selectionEnd: number | null,
): { next: string; caret: number } {
  const max = value.length;
  const start = Math.min(Math.max(selectionStart ?? max, 0), max);
  const end = Math.min(Math.max(selectionEnd ?? start, start), max);
  const next = `${value.slice(0, start)}${token}${value.slice(end)}`;
  return { next, caret: start + token.length };
}

/**
 * `true` when a text is entirely ASCII — i.e. a Latin-script value that must not
 * inherit the surrounding RTL direction inside a Persian bubble.
 */
export function isLatinOnly(value: string): boolean {
  // Code-point scan rather than a range regex: `\u0000` inside a character class
  // trips `no-control-regex`, and the intent (every char is ASCII) reads clearer.
  if (value.length === 0) {
    return false;
  }
  for (const char of value) {
    if (char.codePointAt(0)! > 0x7f) {
      return false;
    }
  }
  return true;
}

/** `true` for a whole number inside 1..365 (the server's `campaign_audience_invalid` range). */
export function isValidInactiveDays(value: string): boolean {
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) {
    return false;
  }
  const days = Number(normalized);
  return days >= INACTIVE_DAYS_MIN && days <= INACTIVE_DAYS_MAX;
}

/**
 * Composer validation as copy keys (never prose, so a language switch re-renders
 * the sentence). `ByTag` without a tag and `InactiveDays` outside 1..365 are the
 * server's own `campaign_audience_invalid` predicates, checked before submit.
 */
export function draftProblemKeys(
  draft: CampaignDraftRequest,
  extra: { tagId: string | null; inactiveDays: string; ctaProductId: string | null },
): string[] {
  const problems: string[] = [];
  if (draft.title.trim() === '') {
    problems.push('merchant.campaigns.errorTitleRequired');
  } else if (draft.title.length > CAMPAIGN_TITLE_MAX) {
    problems.push('merchant.campaigns.errorTitleTooLong');
  }
  if (draft.messageBody.trim() === '') {
    problems.push('merchant.campaigns.errorBodyRequired');
  } else if (draft.messageBody.length > CAMPAIGN_BODY_MAX) {
    problems.push('merchant.campaigns.errorBodyTooLong');
  }
  if (draft.audienceType === 'ByTag' && !extra.tagId) {
    problems.push('merchant.campaigns.errorTagRequired');
  }
  if (draft.audienceType === 'InactiveDays' && !isValidInactiveDays(extra.inactiveDays)) {
    problems.push('merchant.campaigns.errorInactiveDays');
  }
  if (draft.ctaType === 'Product' && !extra.ctaProductId) {
    problems.push('merchant.campaigns.errorProductRequired');
  }
  return problems;
}

/** Only a Queued/Sending campaign still moves; nothing else is worth polling. */
export function isCampaignActive(status: CampaignStatus): boolean {
  return status === 'Queued' || status === 'Sending';
}

/** The progress bar ratio, clamped: `sentCount` can never exceed `eligibleCount`. */
export function campaignProgressPercent(sentCount: number, eligibleCount: number): number {
  const eligible = Number.isFinite(eligibleCount) && eligibleCount > 0 ? eligibleCount : 0;
  const sent = Number.isFinite(sentCount) && sentCount > 0 ? sentCount : 0;
  if (eligible === 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((sent / eligible) * 100)));
}

/** One shape per status, from the shared F1a map (§2 “beyond colour”, AC-8). */
export function campaignStatusIconKey(status: CampaignStatus): StatusIconKey {
  switch (status) {
    case 'Sending':
      return 'campaign.sending';
    case 'Completed':
      return 'campaign.completed';
    case 'Cancelled':
      return 'campaign.cancelled';
    case 'Failed':
      return 'campaign.failed';
    case 'Queued':
    default:
      return 'campaign.queued';
  }
}

export function campaignStatusBadgeVariant(
  status: CampaignStatus,
): 'info' | 'default' | 'success' | 'secondary' | 'destructive' {
  switch (status) {
    case 'Sending':
      return 'default';
    case 'Completed':
      return 'success';
    case 'Cancelled':
      return 'secondary';
    case 'Failed':
      return 'destructive';
    case 'Queued':
    default:
      return 'info';
  }
}

/** `statusQueued` … `statusFailed` in the lazy v0.6.0 bundle. */
export function campaignStatusCopyKey(status: CampaignStatus): string {
  const leaf =
    status === 'Sending'
      ? 'statusSending'
      : status === 'Completed'
        ? 'statusCompleted'
        : status === 'Cancelled'
          ? 'statusCancelled'
          : status === 'Failed'
            ? 'statusFailed'
            : 'statusQueued';
  return `merchant.campaigns.${leaf}`;
}

/** The four audience options, in the order the picker renders them. */
export const AUDIENCE_OPTIONS: ReadonlyArray<{
  value: CampaignAudienceType;
  copyKey: string;
}> = [
  { value: 'All', copyKey: 'merchant.campaigns.audienceAll' },
  { value: 'ByTag', copyKey: 'merchant.campaigns.audienceByTag' },
  { value: 'InactiveDays', copyKey: 'merchant.campaigns.audienceInactive' },
  { value: 'PaidBuyers', copyKey: 'merchant.campaigns.audiencePaid' },
];
