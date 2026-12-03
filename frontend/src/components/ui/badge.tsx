/**
 * D-C5-5 — re-export shim, not an implementation.
 *
 * The single `Badge` lives in `@/shared/ui/badge` (soft tint + matching
 * foreground per §2, so status is never colour-alone). The canonical primitive
 * now carries `variant="outline"` for the auth role pills.
 */
export { Badge, type BadgeProps } from '@/shared/ui/badge';
