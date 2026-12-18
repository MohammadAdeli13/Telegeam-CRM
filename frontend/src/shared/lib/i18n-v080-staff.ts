import i18n from '@/shared/lib/i18n';
import copyEn from '@/locales/v080-staff.en.json';
import copyFa from '@/locales/v080-staff.fa.json';

/**
 * v0.8.0 staff / invitation copy, loaded outside the entry chunk.
 *
 * Same contract as `i18n-v070-variants.ts`: the strings merge into the running
 * i18next instance the moment a module that renders them is evaluated, so they
 * travel with the two lazy surfaces that read them — the staff settings body and
 * `/invite/:token` — instead of with the app shell. Per §7.5 the keys are never
 * merged into the eager `fa.json`/`en.json`: doing so would move entry bytes for
 * strings only two lazy routes read.
 *
 * Import it for its side effect only (`import '@/shared/lib/i18n-v080-staff';`)
 * from any module that resolves one of these keys through `t()`.
 *
 * `deep` + `overwrite`: `staff.*` is a new root namespace (the base files stop at
 * `merchant.*`), so nothing is shadowed today. Overwrite is kept so that a later
 * PR appending sheet labels to the same two files (the top-level shape is fixed
 * for exactly that reason) cannot half-merge: the file is the whole namespace,
 * and `src/test/v080-copy-parity.test.ts` fails if fa/en drift apart or a code
 * loses its label.
 *
 * Permission labels are keyed by the code itself, split on the code's own dots
 * (`staff.permissions.codes.<group>.<action>.label`) because i18next's default
 * `keySeparator` is `.` — a literal `"orders.manage"` object key would be read as
 * a nested path and would never resolve. §7.5's rule holds either way: the
 * code→label mapping lives in these files, never in a `Record` in a component.
 */
i18n.addResourceBundle('fa', 'translation', copyFa, true, true);
i18n.addResourceBundle('en', 'translation', copyEn, true, true);
