/**
 * Telegram Mini App entry helpers.
 *
 * The bot identity is deployment configuration, never a frontend constant: the
 * host injects the absolute base link (`https://t.me/<bot>/<short-name>`) via
 * `setMiniAppBaseLink`, usually from `/api/v1/public/config`. Until that value is
 * known, no absolute link may be invented — the helpers return `null` (deep
 * links) or the webview-relative `?startapp=` navigation.
 */
let __baseLink: string | null = null;

const SHOP_PATH_PATTERN = /^\/s\/([a-z0-9-]{3,40})(?:\/|$)/i;

export function isTmaEnforcementEnabled(): boolean {
  return import.meta.env.VITE_ENFORCE_TMA_ONLY !== 'false';
}

export function readShopSlugFromPath(pathname: string): string | null {
  const match = SHOP_PATH_PATTERN.exec(pathname);
  const slug = match?.[1]?.toLowerCase();
  return slug && slug.length > 0 ? slug : null;
}

/** Stores the runtime Mini App base link. Empty values clear it; trailing `/`s are trimmed. */
export function setMiniAppBaseLink(value: string | null | undefined): void {
  const trimmed = value?.trim() ?? '';
  const normalised = trimmed.replace(/\/+$/, '');
  __baseLink = normalised.length > 0 ? normalised : null;
}

export function getMiniAppBaseLink(): string | null {
  return __baseLink;
}

/**
 * Deep link for a shop or product (ADR-0003 §3.2). `null` means the runtime base
 * link is not known yet — callers must not invent one.
 */
export function buildMiniAppLink(shopSlug: string, productShortId?: string): string | null {
  if (!__baseLink) {
    return null;
  }
  const startParam = productShortId
    ? `shop_${shopSlug}__p_${productShortId}`
    : `shop_${shopSlug}`;
  return `${__baseLink}?startapp=${startParam}`;
}

/**
 * Product deep link (ADR-0003 §3.2): `shop_<slug>__p_<shortId>`. The short id is
 * the API DTO field — never a client-composed id or a web path.
 */
export function buildProductMiniAppLink(
  shopSlug: string,
  productShortId: string,
): string | null {
  return buildMiniAppLink(shopSlug, productShortId);
}

/**
 * CTA target for the browser fallback: an absolute deep link once the runtime
 * base link is known, otherwise the relative `?startapp=...` the Mini App WebView
 * navigates to internally (`''` when the shop is unknown too).
 */
export function buildOpenInTelegramUrl(shopSlug: string | null): string {
  if (!shopSlug) {
    return __baseLink ?? '';
  }
  return buildMiniAppLink(shopSlug) ?? `?startapp=shop_${shopSlug}`;
}
