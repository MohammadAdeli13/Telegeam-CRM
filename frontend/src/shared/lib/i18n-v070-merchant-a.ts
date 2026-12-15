import copyEn from '@/locales/v070-merchant-a.en.json';
import copyFa from '@/locales/v070-merchant-a.fa.json';
import i18n from '@/shared/lib/i18n';

/**
 * v0.4.0 QA-sweep merchant copy, loaded outside the entry chunk.
 *
 * Same contract as `i18n-v060.ts`: the strings merge into the running i18next
 * instance the moment a module that renders them is evaluated, so they travel
 * with the lazy surface that needs them (the campaign composer/history, the
 * orders table, the order detail and the print dialog) instead of with the app
 * shell.
 *
 * Import it for its side effect only (`import '@/shared/lib/i18n-v070-merchant-a';`)
 * from any module that resolves one of these keys through `t()`.
 *
 * `deep` + `overwrite`: the leaves sit under namespaces the base files already
 * own (`merchant.*`), and shallow-merge would drop siblings still in the main
 * files. Overwrite is safe because every path added here is a new leaf
 * (`merchant.campaigns.charCounter`, `merchant.orders.finalTotal`,
 * `merchant.print.free`, …), so no base string is shadowed —
 * `src/test/v060-copy-parity.test.tsx` fails the build if a future
 * key reintroduces a shadowed or duplicated path.
 */
i18n.addResourceBundle('fa', 'translation', copyFa, true, true);
i18n.addResourceBundle('en', 'translation', copyEn, true, true);
