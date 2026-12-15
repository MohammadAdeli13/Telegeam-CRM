import i18n from '@/shared/lib/i18n';
import copyEn from '@/locales/v060.en.json';
import copyFa from '@/locales/v060.fa.json';

/**
 * v0.6.0 copy, loaded outside the entry chunk.
 *
 * Same contract as `i18n-v040.ts`: the strings merge into the running i18next
 * instance the moment a module that renders them is evaluated, so they travel
 * with the lazy surface that needs them instead of with the app shell (the entry
 * ceiling is a hard 130,000 B that must not move).
 *
 * Import it for its side effect only (`import '@/shared/lib/i18n-v060';`) from any
 * module that resolves one of these keys through `t()`.
 *
 * `deep` + `overwrite`: the bundles sit under namespaces the base files already own
 * (`merchant.settings.*`, `merchant.digital.*`, `buyer.digital.*`,
 * `storefront.backInStock.*`), and shallow-merge would drop siblings still in the main
 * files. Overwrite is safe because every path added here is a new leaf — the digital
 * problem codes and the two back-in-stock refusals of ADR-0020 — so no base string is
 * shadowed; `src/test/v060-copy-parity.test.tsx` fails the build if a future key
 * reintroduces a shadowed or duplicated path.
 */
i18n.addResourceBundle('fa', 'translation', copyFa, true, true);
i18n.addResourceBundle('en', 'translation', copyEn, true, true);
