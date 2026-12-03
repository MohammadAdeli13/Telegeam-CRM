import { describe, expect, it } from 'vitest';
import { SWIPE_THRESHOLD_PX, swipeDirection } from '@/shared/lib/swipe';

/**
 * The touch contract of the two image surfaces (lightbox + PDP gallery): a slide change
 * needs `SWIPE_THRESHOLD_PX` of horizontal travel AND horizontal dominance, so a
 * vertical page scroll that starts on an image never changes the slide.
 */
describe('swipeDirection', () => {
  const origin = { x: 200, y: 200 };

  it('reports the sign of horizontal travel', () => {
    expect(swipeDirection(origin, { x: origin.x + SWIPE_THRESHOLD_PX, y: origin.y })).toBe(1);
    expect(swipeDirection(origin, { x: origin.x - SWIPE_THRESHOLD_PX, y: origin.y })).toBe(-1);
  });

  it('ignores gestures shorter than the threshold', () => {
    expect(swipeDirection(origin, { x: origin.x + SWIPE_THRESHOLD_PX - 1, y: origin.y })).toBe(0);
  });

  it('ignores a vertical drag even when it is long', () => {
    expect(swipeDirection(origin, { x: origin.x + 30, y: origin.y + 150 })).toBe(0);
  });

  it('requires horizontal dominance over the vertical axis', () => {
    // Equal travel on both axes is a diagonal scroll, not a swipe.
    expect(swipeDirection(origin, { x: origin.x + 60, y: origin.y + 60 })).toBe(0);
    expect(swipeDirection(origin, { x: origin.x + 61, y: origin.y + 60 })).toBe(1);
  });
});
