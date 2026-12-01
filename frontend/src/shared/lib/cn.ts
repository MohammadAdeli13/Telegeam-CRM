/**
 * `cn` for the shell layer.
 *
 * Delegates to the DESIGN_SPEC v1 merge (`src/lib/utils.ts`) so both layers share
 * one conflict resolver. That matters as soon as a class string mixes a §3 type
 * role with a colour — `cn('text-caption', 'text-muted-foreground')` must keep
 * BOTH (size + colour); a plain `twMerge` classifies `text-caption` as a colour
 * and silently drops one of them.
 */
export { cn } from '@/lib/utils';
