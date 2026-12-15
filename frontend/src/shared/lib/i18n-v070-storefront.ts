import i18n from '@/shared/lib/i18n';
import copyEn from '@/locales/v070-storefront.en.json';
import copyFa from '@/locales/v070-storefront.fa.json';

/**
 * v0.4.0 QA-sweep copy (storefront + coupon form), loaded outside the entry chunk.
 *
 * Same contract as `i18n-v060.ts`: the strings merge into the running i18next
 * instance the moment a module that renders them is evaluated, so they travel with
 * the lazy surface that needs them (the PDP, the cart page, the favourites page, the
 * customer order detail and the coupon sheet) instead of with the app shell.
 *
 * Import it for its side effect only (`import '@/shared/lib/i18n-v070-storefront';`)
 * from any module that resolves one of these keys through `t()`.
 *
 * `deep` + `overwrite`: the bundles sit under namespaces the base files already own
 * (`storefront.*`, `merchant.coupons.*`), and shallow-merge would drop siblings still
 * in the main files. Overwrite is safe because every path added here is a new leaf
 * (`storefront.galleryCounter`, `storefront.clearCart*`, `storefront.backInStock.
 * waitingAction`, `storefront.digital.*`, `storefront.orderDetail.historyTitle`,
 * `merchant.coupons.*Plain`, …), so no base string is shadowed —
 * `src/test/v060-copy-parity.test.tsx` fails the build if a future key reintroduces a
 * shadowed or duplicated path.
 */
i18n.addResourceBundle('fa', 'translation', copyFa, true, true);
i18n.addResourceBundle('en', 'translation', copyEn, true, true);
