import { createIcon } from './create-icon';

/**
 * The third theme option's glyph: a circle split by its vertical diameter, the
 * conventional "contrast" mark. Stroke-only like every other icon in the set (no
 * baked colour, no fill), so it inherits `currentColor` in all three themes.
 */
export const Contrast = createIcon([
  'M12 3C16.9706 3 21 7.02944 21 12C21 16.9706 16.9706 21 12 21C7.02944 21 3 16.9706 3 12C3 7.02944 7.02944 3 12 3Z',
  'M12 3V21',
]);
