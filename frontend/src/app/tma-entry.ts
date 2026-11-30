/**
 * Telegram-Mini-App entry helpers (ADR-0003 §3.8). This is the *only* place a raw
 * `t.me` Mini App URL is composed, and it uses the frozen BotFather address from
 * the ADR. Real shop/product links always come from the API DTOs.
 */
export const TMA_BOT_SHOP_URL = 'https://t.me/Tlgrm_CRM_bot/SHOP';

const SHOP_PATH_PATTERN = /^\/s\/([a-z0-9-]{3,40})(?:\/|$)/i;

export function isTmaEnforcementEnabled(): boolean {
  return import.meta.env.VITE_ENFORCE_TMA_ONLY !== 'false';
}

export function readShopSlugFromPath(pathname: string): string | null {
  const match = SHOP_PATH_PATTERN.exec(pathname);
  const slug = match?.[1]?.toLowerCase();
  return slug && slug.length > 0 ? slug : null;
}

export function buildOpenInTelegramUrl(shopSlug: string | null): string {
  return shopSlug ? `${TMA_BOT_SHOP_URL}?startapp=shop_${shopSlug}` : TMA_BOT_SHOP_URL;
}

/**
 * Product deep link (ADR-0003 §3.2): `shop_<slug>__p_<shortId>`. The short id is
 * the API DTO field — never a client-composed id or a web path.
 */
export function buildProductMiniAppLink(shopSlug: string, productShortId: string): string {
  return `${TMA_BOT_SHOP_URL}?startapp=shop_${shopSlug}__p_${productShortId}`;
}
