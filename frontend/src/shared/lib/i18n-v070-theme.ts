import i18n from '@/shared/lib/i18n';
import copyEn from '@/locales/v070-theme.en.json';
import copyFa from '@/locales/v070-theme.fa.json';

/**
 * v0.4.0 §2.1 copy for the three-mode theme picker, loaded outside the entry chunk.
 *
 * Same contract as `i18n-v060.ts`: the strings merge into the running i18next
 * instance the moment a module that renders them is evaluated, so they travel with
 * the surface that needs them. The picker's *panel* is a lazily imported chunk
 * (`shared/ui/theme-mode-menu.tsx`) and imports this file for its side effect, so
 * the four labels never land in the entry bundle — the entry ceiling is a hard
 * 130,000 B and must not move.
 *
 * `deep` + `overwrite`: `theme` is a fresh top-level namespace here, but overwrite
 * keeps the merge predictable if a future v07x file extends it. Both files carry an
 * identical key set and the same interpolation slots — `v060-copy-parity.test.ts`
 * fails the build otherwise, and it also pins that these keys do not exist in the
 * eager bundles (a duplicate would make the lazy merge pointless).
 */
i18n.addResourceBundle('fa', 'translation', copyFa, true, true);
i18n.addResourceBundle('en', 'translation', copyEn, true, true);
