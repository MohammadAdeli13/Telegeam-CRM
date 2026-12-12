import i18n from '@/shared/lib/i18n';
import copyEn from '@/locales/v030c.en.json';
import copyFa from '@/locales/v030c.fa.json';

/**
 * v0.3.0-c copy, loaded outside the entry chunk.
 *
 * The wave's 80 new strings cost 1,867 B gzip when they sat in the two locale
 * files that `shared/lib/i18n` imports eagerly, and the entry ceiling is a hard
 * 130,000 B that must not move. They now live in `locales/v030c.{fa,en}.json` and
 * are merged into the running i18next instance the moment a module that renders
 * them is evaluated — every consumer is a lazy route or a lazy sheet, so the copy
 * arrives with the surface that needs it and never with the app shell.
 *
 * v0.5.0 added the checkout's mandatory-phone sentences
 * (`storefront.checkout.phoneRequired` / `phoneInvalid`) here for the same reason:
 * the cart is a lazy route, so the entry chunk stays flat while the two most-read
 * error strings still ship with the page that renders them.
 *
 * `deep` + `overwrite` matter: the bundles sit under existing namespaces
 * (`orders.*`, `merchant.coupons.*`, `storefront.checkout.*`), so a shallow merge
 * would drop every sibling key that is still in the main files.
 *
 * Import it for its side effect only (`import '@/shared/lib/i18n-v030c';`) from
 * any module that resolves one of these keys through `t()`.
 */
i18n.addResourceBundle('fa', 'translation', copyFa, true, true);
i18n.addResourceBundle('en', 'translation', copyEn, true, true);

export const V030C_COPY_NAMESPACES = [
  'orders.filters',
  'orders.bulk',
  'orders.print',
  'merchant.coupons',
  'storefront.checkout',
] as const;
