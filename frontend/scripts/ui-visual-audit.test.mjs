import { describe, expect, it } from 'vitest';
import { isTextEntryField } from './lib/audit-input-font.mjs';
import {
  evaluateTouchTarget,
  hasNoPaintBox,
  isInlineTextLink,
  TOUCH_TARGET_MIN,
} from './lib/audit-touch-target.mjs';

/**
 * The 44x44 ruler is the gate that decides whether a control ships, so its skip
 * rules are pure functions in `scripts/lib/audit-touch-target.mjs` and are
 * pinned here — no browser, no jsdom, just the measured rect and the few
 * computed style values the harness collects.
 */

const VIEWPORT = { width: 375, height: 812 };

/** A painted, hit-testable box at the top-left of the viewport. */
function rectOf(width, height, { left = 16, top = 16 } = {}) {
  return {
    width,
    height,
    left,
    top,
    right: left + width,
    bottom: top + height,
  };
}

/** Computed-style defaults for a normal, visible control. */
function styleOf(overrides = {}) {
  return {
    display: 'block',
    visibility: 'visible',
    position: 'static',
    clip: 'auto',
    clipPath: 'none',
    backgroundColor: 'rgb(255, 255, 255)',
    borderTopWidth: '0px',
    borderRightWidth: '0px',
    borderBottomWidth: '0px',
    borderLeftWidth: '0px',
    ...overrides,
  };
}

function button(overrides = {}) {
  return {
    tagName: 'button',
    hasHref: false,
    rect: rectOf(100, 100),
    style: styleOf(),
    viewport: VIEWPORT,
    ...overrides,
  };
}

describe('hasNoPaintBox — the skip rule is "no paint box", not "any clip-path"', () => {
  it('does NOT skip a 100x100 visible button with clip-path: circle()', () => {
    const input = button({ style: styleOf({ clipPath: 'circle(50% at 50% 50%)' }) });

    expect(hasNoPaintBox(input)).toBe(false);
    // Regression: the previous rule skipped on ANY non-`none` clip-path, which
    // silently exempted a fully visible, hit-testable control from the ruler.
    expect(evaluateTouchTarget(input).verdict).toBe('pass');
  });

  it('measures a rounded/clipped pill that is big enough', () => {
    const input = button({ rect: rectOf(160, 48), style: styleOf({ clipPath: 'inset(0 round 24px)' }) });

    expect(evaluateTouchTarget(input).verdict).toBe('pass');
  });

  it('skips an sr-only 1x1 inset(50%) affordance', () => {
    const input = button({
      rect: rectOf(1, 1),
      style: styleOf({ position: 'absolute', clip: 'rect(0px, 0px, 0px, 0px)', clipPath: 'inset(50%)' }),
    });

    expect(hasNoPaintBox(input)).toBe(true);
    expect(evaluateTouchTarget(input).verdict).toBe('skipped-no-paint-box');
    // Either signal is enough on its own: the 1x1 box alone already disqualifies it.
    expect(hasNoPaintBox(button({ rect: rectOf(1, 1) }))).toBe(true);
    expect(hasNoPaintBox(button({ style: styleOf({ clipPath: 'inset(50%)' }) }))).toBe(true);
  });

  it('skips unrendered and fully off-canvas boxes', () => {
    expect(hasNoPaintBox(button({ style: styleOf({ display: 'none' }) }))).toBe(true);
    expect(hasNoPaintBox(button({ style: styleOf({ visibility: 'hidden' }) }))).toBe(true);
    expect(
      hasNoPaintBox(button({ rect: rectOf(100, 100, { left: -400 }), style: styleOf({ position: 'absolute' }) })),
    ).toBe(true);
    // …but an in-viewport absolutely positioned box is still a target.
    expect(
      hasNoPaintBox(button({ rect: rectOf(100, 100, { left: 8 }), style: styleOf({ position: 'absolute' }) })),
    ).toBe(false);
  });
});

describe('isInlineTextLink — unchanged §4.4(b) exclusion', () => {
  it('still excludes an inline prose link with no fill and no borders', () => {
    const input = {
      tagName: 'a',
      hasHref: true,
      rect: rectOf(90, 18),
      style: styleOf({ display: 'inline', backgroundColor: 'rgba(0, 0, 0, 0)' }),
      viewport: VIEWPORT,
    };

    expect(isInlineTextLink(input)).toBe(true);
    expect(evaluateTouchTarget(input).verdict).toBe('skipped-inline-link');
  });

  it('does not exclude a link that is a filled block', () => {
    const input = {
      tagName: 'a',
      hasHref: true,
      rect: rectOf(90, 18),
      style: styleOf({ display: 'block' }),
      viewport: VIEWPORT,
    };

    expect(isInlineTextLink(input)).toBe(false);
    expect(evaluateTouchTarget(input).verdict).toBe('fail');
  });
});

describe('evaluateTouchTarget — the 44x44 minimum still bites', () => {
  it('FAILS a real 40x40 button', () => {
    const verdict = evaluateTouchTarget(button({ rect: rectOf(40, 40) }));

    expect(verdict.verdict).toBe('fail');
    expect(verdict.width).toBe(40);
    expect(verdict.height).toBe(40);
  });

  it('FAILS a wide-but-short button and a tall-but-narrow one', () => {
    expect(evaluateTouchTarget(button({ rect: rectOf(200, 43) })).verdict).toBe('fail');
    expect(evaluateTouchTarget(button({ rect: rectOf(43, 200) })).verdict).toBe('fail');
  });

  it('passes exactly at the minimum, and the minimum is the mandated 44', () => {
    expect(TOUCH_TARGET_MIN).toBe(44);
    expect(evaluateTouchTarget(button({ rect: rectOf(44, 44) })).verdict).toBe('pass');
    expect(evaluateTouchTarget(button({ rect: rectOf(43.9, 44) })).verdict).toBe('fail');
  });
});

describe('isTextEntryField — the ≥16px ruler measures text-entry controls only', () => {
  it('measures inputs that carry editable text', () => {
    expect(isTextEntryField({ tagName: 'input', type: null })).toBe(true);
    expect(isTextEntryField({ tagName: 'input', type: 'text' })).toBe(true);
    expect(isTextEntryField({ tagName: 'input', type: 'TEXT' })).toBe(true);
    expect(isTextEntryField({ tagName: 'input', type: 'search' })).toBe(true);
    expect(isTextEntryField({ tagName: 'input', type: 'number' })).toBe(true);
    expect(isTextEntryField({ tagName: 'input', type: 'tel' })).toBe(true);
    expect(isTextEntryField({ tagName: 'select', type: null })).toBe(true);
    expect(isTextEntryField({ tagName: 'textarea', type: null })).toBe(true);
  });

  it('skips controls that never show editable text (no iOS focus zoom)', () => {
    for (const type of ['checkbox', 'radio', 'range', 'color', 'file', 'submit', 'button', 'reset', 'image', 'hidden']) {
      expect(isTextEntryField({ tagName: 'input', type }), type).toBe(false);
    }
  });

  it('skips non-field elements entirely', () => {
    expect(isTextEntryField({ tagName: 'button', type: null })).toBe(false);
    expect(isTextEntryField({ tagName: 'div', type: null })).toBe(false);
  });
});
