/**
 * D-C5-5 — re-export shim, not an implementation.
 *
 * The single `Label` lives in `@/shared/ui/label` (native `<label>`, so
 * `htmlFor`/`aria-*` pass through unchanged; §6.7 persistent label above every field).
 */
export { Label, type LabelProps } from '@/shared/ui/label';
