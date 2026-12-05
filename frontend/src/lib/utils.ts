import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * `cn` for the DESIGN_SPEC v1 primitives.
 *
 * tailwind-merge does not know the §3 typography roles (`text-body`,
 * `text-caption`, …), so it would treat them as colours and keep both. Registering
 * them in the `text` theme group restores the two properties we rely on:
 *   cn('text-body', 'text-primary-text')  → both survive (size + colour)
 *   cn('text-body', 'text-caption')  → the later size wins
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      text: ['page-title', 'section-title', 'card-title', 'body', 'input', 'label', 'caption', 'kpi'],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
