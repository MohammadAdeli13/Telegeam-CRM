import i18n from '@/shared/lib/i18n';
import copyEn from '@/locales/v070-merchant-b.en.json';
import copyFa from '@/locales/v070-merchant-b.fa.json';

/**
 * v0.4.0 §2.2 / §7.1 / §7.2 / §8 copy for the storefront channel surfaces
 * (LANE FE-D), loaded outside the entry chunk.
 *
 * Same contract as `i18n-v070-storefront.ts`: the strings merge into the running
 * i18next instance the moment a module that renders them is evaluated, so they
 * travel with the route chunk that needs them and never enter the entry bundle.
 * Every file that reads a `merchantB.*` key imports this for its side effect.
 *
 * `deep` + `overwrite`: `merchantB` is a fresh top-level namespace here — the
 * copy-parity test fails the build if a key shadows anything in the eager or the
 * earlier lazy bundles, if the two languages disagree on the key set, or if the
 * interpolation slots drift.
 */
i18n.addResourceBundle('fa', 'translation', copyFa, true, true);
i18n.addResourceBundle('en', 'translation', copyEn, true, true);
