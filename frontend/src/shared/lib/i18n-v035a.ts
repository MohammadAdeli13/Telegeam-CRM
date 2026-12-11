import i18n from '@/shared/lib/i18n';
import copyEn from '@/locales/v035a.en.json';
import copyFa from '@/locales/v035a.fa.json';

/**
 * v0.3.5-a copy, loaded outside the entry chunk.
 *
 * Same contract as `i18n-v030c.ts`: the wave's 57 new strings are merged into the
 * running i18next instance the moment a module that renders them is evaluated, so
 * they arrive with the lazy route/sheet that needs them instead of with the app
 * shell (the entry ceiling is a hard 130,000 B that must not move).
 *
 * The eight `errors.print_document_*` / `errors.print_download_not_found` leaves moved
 * here from the base bundles in the v0.3.5-a budget pass: they were the entry-chunk
 * regression (the copy, not any eager import). They are safe to lazy-load because the
 * only surface that can render them is the lazy `OrderPrintDialog` (the print POST and
 * the download ladder both live there), which imports this module for its side effect —
 * a code that arrives on any other surface falls back to `app.errorGeneric` instead of
 * printing a raw key. `src/test/b6-copy-parity.test.ts` pins that these eight paths
 * resolve from *this* bundle and from no base bundle.
 *
 * `deep` + `overwrite` matter: the bundles sit under existing namespaces
 * (`filters.*`, `errors.*`, `orders.print.*`, `merchant.*`, `storefront.*`), so a shallow
 * merge would drop every sibling key that is still in the main files.
 *
 * Every subtree below is a *new* path — `filters.*Picker.*` and
 * `orders.print.downloadFile.*` exist only here, and `errors.*` adds leaves under an
 * object both bundles already own (merged, never replaced), so nothing shadows a string
 * leaf that the base or v0.3.0-c bundles already ship (`filters.category`,
 * `orders.print.download`, `errors.slug_taken` … stay single strings owned by those
 * bundles). An object shadowing a string leaf is what makes `t()` resolve to an object
 * at runtime, and `src/test/b6-copy-parity.test.ts` fails the build if a future key
 * reintroduces it.
 *
 * Import it for its side effect only (`import '@/shared/lib/i18n-v035a';`) from
 * any module that resolves one of these keys through `t()`.
 */
i18n.addResourceBundle('fa', 'translation', copyFa, true, true);
i18n.addResourceBundle('en', 'translation', copyEn, true, true);

export const V035A_COPY_NAMESPACES = [
  'filters.provincePicker',
  'filters.cityPicker',
  'filters.categoryPicker',
  'filters.productPicker',
  'errors.print_document_orders_required',
  'errors.print_document_too_many_orders',
  'errors.print_document_doc_type_invalid',
  'errors.print_document_paper_size_invalid',
  'errors.print_document_lang_invalid',
  'errors.print_document_too_large',
  'errors.print_document_nothing_to_render',
  'errors.print_download_not_found',
  'orders.print.downloadFile',
  'merchant.allowPublicWebCatalog',
  'storefront.webMode',
] as const;
