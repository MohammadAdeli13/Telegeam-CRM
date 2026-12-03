/**
 * Shared horizontal-swipe geometry — used by `LightboxImage` and the storefront PDP
 * gallery, the two touch surfaces that switch images without claiming the vertical axis.
 *
 * The rule is deliberately strict: `±40 px` of travel **and** horizontal dominance
 * (`|dx| > |dy|`). A page scroll that starts on a product image therefore never turns
 * into a slide change, which is why neither surface needs `touch-action: pan-x`.
 */
export interface SwipePoint {
  x: number;
  y: number;
}

export const SWIPE_THRESHOLD_PX = 40;

/**
 * Sign of the finger's travel on the x axis: `1` = toward larger x, `-1` = toward
 * smaller x, `0` = not a horizontal swipe. Callers map the sign to "next"/"previous"
 * through the reading direction (in RTL the next image is reached by swiping the
 * other way).
 */
export function swipeDirection(start: SwipePoint, end: SwipePoint): -1 | 0 | 1 {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  if (Math.abs(deltaX) < SWIPE_THRESHOLD_PX || Math.abs(deltaX) <= Math.abs(deltaY)) {
    return 0;
  }
  return deltaX > 0 ? 1 : -1;
}
