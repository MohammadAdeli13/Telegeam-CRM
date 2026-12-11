import type { components } from '@/types/api';

export type StorefrontShopDto = components['schemas']['StorefrontShopDto'];

/**
 * One complete `StorefrontShopDto`, the shape `GET /storefront/{shopSlug}` returns.
 *
 * Test files must spread this instead of hand-rolling a shop object: the DTO grows
 * with every backend wave (v0.3.5-a added the required `allowPublicWebCatalog`), and
 * a local literal turns each of those into a typecheck failure in a dozen unrelated
 * files — or, worse, silently ships `undefined` to a page that trusts the contract.
 * Override only the fields the case is about.
 */
export function storefrontShopFixture(
  overrides: Partial<StorefrontShopDto> = {},
): StorefrontShopDto {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    slug: 'demo-shop',
    name: 'Demo Shop',
    defaultLanguage: 'fa',
    currency: 'IRT',
    logoUrl: null,
    defaultProductImageUrl: null,
    requireOrderApproval: false,
    showStockCount: false,
    lowStockThreshold: 5,
    enableCardToCard: true,
    enablePayOnDelivery: true,
    cardNumber: null,
    cardHolderName: null,
    bankName: null,
    paymentExpiryMinutes: 60,
    miniAppUrl: null,
    storeBio: null,
    supportTelegram: null,
    supportTelegramAccounts: [],
    supportPhone: null,
    supportPhones: [],
    supportEmail: null,
    supportEmails: [],
    telegramChannel: null,
    telegramChannels: [],
    instagram: null,
    instagrams: [],
    website: null,
    websites: [],
    workingHours: null,
    shopAddress: null,
    shippingNote: null,
    customFields: [],
    // ADR-0015 §3.2 — required since v0.3.5-a; off is the safe default (Telegram-only).
    allowPublicWebCatalog: false,
    ...overrides,
  };
}
