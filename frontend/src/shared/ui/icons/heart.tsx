import { createIcon } from './create-icon';

/**
 * Wishlist heart (v0.6.0 §1). One closed stroke path, so the same glyph reads as
 * an outline when `fill="none"` and as a solid heart when the caller passes
 * `fill="currentColor"` — saved vs. unsaved needs no second icon.
 */
export const Heart = createIcon([
  'M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z',
]);
