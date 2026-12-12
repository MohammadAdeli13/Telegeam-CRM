import i18n from '@/shared/lib/i18n';
import copyEn from '@/locales/v040.en.json';
import copyFa from '@/locales/v040.fa.json';

/**
 * v0.4.0 copy, loaded outside the entry chunk.
 *
 * Same contract as `i18n-v035a.ts`: every string is merged into the running
 * i18next instance the moment a module that renders it is evaluated, so the copy
 * travels with the lazy surface that needs it instead of with the app shell
 * (the entry ceiling is a hard 130,000 B that must not move).
 *
 * Import it for its side effect only (`import '@/shared/lib/i18n-v040';`) from any
 * merchant module that resolves one of these keys through `t()`.
 *
 * `deep` + `overwrite`: the bundles sit under namespaces the base files already own
 * (`filters.*`, `orders.*`, `errors.*`). Shallow-merge would drop siblings still in
 * the main files; overwrite is safe because every key added here is a *new* path
 * (`filters.statusesMulti.*`, `filters.paymentMethodsMulti.*`, `filters.hasTracking.*`,
 * `filters.carrier.*`, `orders.bulk.mode.*`, `orders.bulk.preview.*`, `orders.bulk.replay`,
 * `orders.bulk.reportTitle`, `orders.quick.*`, `orders.import.*`, and sixteen new
 * `errors.<code>` leaves). None of them collides with a string leaf shipped by the
 * base, v0.3.0-c or v0.3.5-a bundles, and `src/test/v040-copy-parity.test.tsx` fails
 * the build if a future key reintroduces a shadowed or duplicated path.
 */
i18n.addResourceBundle('fa', 'translation', copyFa, true, true);
i18n.addResourceBundle('en', 'translation', copyEn, true, true);

/** Namespaces this bundle owns; used by the copy-parity test to assert ownership. */
export const V040_COPY_NAMESPACES = [
  'filters.statusesMulti',
  'filters.paymentMethodsMulti',
  'filters.hasTracking',
  'filters.carrier',
  'orders.bulk.mode',
  'orders.bulk.preview',
  'orders.bulk.replay',
  'orders.bulk.reportTitle',
  'orders.quick',
  'orders.import',
  'channel',
] as const;

/** Error codes this wave surfaces; each must resolve in both v040 bundles. */
export const V040_ERROR_CODES = [
  'feature_disabled',
  'feature_dependency_unmet',
  'idempotency_key_required',
  'idempotency_key_reused',
  'idempotency_key_invalid',
  'bulk_atomic_rejected',
  'tracking_import_rejected',
  'import_too_large',
  'import_invalid_file',
  'tracking_invalid',
  'tracking_not_editable',
  'order_not_shipped',
  'duplicate_in_file',
  'ambiguous_order',
  'invalid_row',
  'invalid_filter',
  'channel_already_linked',
  'channel_not_connected',
  'channel_reference_required',
  'draft_not_found',
  'draft_not_editable',
  'draft_not_ready',
  'draft_title_missing',
  'draft_category_required',
  'session_not_open',
  'merge_invalid',
] as const;

export type V040ErrorCode = (typeof V040_ERROR_CODES)[number];

const V040_ERROR_SET = new Set<string>(V040_ERROR_CODES);

/** True when `code` belongs to this wave's lazy copy (not the base allow-list). */
export function isV040ErrorCode(code: string | null | undefined): code is V040ErrorCode {
  return typeof code === 'string' && V040_ERROR_SET.has(code);
}
