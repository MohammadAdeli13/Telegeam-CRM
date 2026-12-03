/**
 * D-C5-5 — re-export shim, not an implementation.
 *
 * The single `Button` lives in `@/shared/ui/button`; this path is kept only so
 * the auth/entry routes and `src/test/ui-foundation.test.tsx` keep their import
 * contract. The canonical primitive now carries the API superset the entry
 * routes need (`size="lg"` = 48px target + `text-input` + weight 400).
 */
export { Button, type ButtonProps } from '@/shared/ui/button';
