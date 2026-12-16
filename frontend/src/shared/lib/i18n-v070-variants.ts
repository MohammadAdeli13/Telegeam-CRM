import i18n from '@/shared/lib/i18n';
import copyEn from '@/locales/v070-variants.en.json';
import copyFa from '@/locales/v070-variants.fa.json';

/**
 * v0.7.0 product-variants copy, loaded outside the entry chunk.
 *
 * Same contract as `i18n-v060.ts` / `i18n-v070-storefront.ts`: the strings merge
 * into the running i18next instance the moment a module that renders them is
 * evaluated, so they travel with the lazy surface that needs them — the merchant
 * variants panel, the PDP variant selector, the cart page, both order details and
 * the currency-change wizard — instead of with the app shell. `TOTAL_JS_MAX`
 * counts this bundle either way; keeping it out of the entry is what protects
 * `ENTRY_MAX`.
 *
 * Import it for its side effect only (`import '@/shared/lib/i18n-v070-variants';`)
 * from any module that resolves one of these keys through `t()`.
 *
 * `deep` + `overwrite`: the bundles sit under namespaces the base files already own
 * (`variants.*` is new, but `storefront.*` and `merchant.currencyWizard.*` are not),
 * and shallow-merge would drop the eager siblings. Overwrite is safe because every
 * path added here is a new leaf, so no base string is shadowed —
 * `src/test/v060-copy-parity.test.tsx` fails the build if a future key reintroduces
 * a shadowed or duplicated path.
 */
i18n.addResourceBundle('fa', 'translation', copyFa, true, true);
i18n.addResourceBundle('en', 'translation', copyEn, true, true);
