import { describe, expect, it } from 'vitest';
import { isTextEntryField } from './lib/audit-input-font.mjs';
import {
  evaluateTouchTarget,
  hasNoPaintBox,
  isInlineTextLink,
  TOUCH_TARGET_MIN,
} from './lib/audit-touch-target.mjs';
import { evaluateGeometry, LIGHT_CARD_SEPARATION_FLOOR } from './lib/audit-geometry.mjs';
import { THEME_PROFILES } from './lib/tg-theme-profiles.mjs';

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

/* ------------------------------------------------------- geometry ruler */

/**
 * The `--geometry` ruler (ui-light-mode §3/§4) is the gate that decides whether a
 * light-mode layout ships, so its decisions are pinned here: the harness only
 * feeds it measured rects, exactly like the 44x44 ruler above.
 */

/** One visible control, positioned by its box. */
function boxedControl({
  id = 1,
  selector = 'button.a',
  left = 16,
  right = 176,
  top = 100,
  height = 44,
  parent = 'div.row#1',
  ancestorIds = [0],
  clip = null,
} = {}) {
  return {
    id,
    selector,
    left,
    right,
    top,
    bottom: top + height,
    height,
    centerY: top + height / 2,
    parent,
    ancestorIds,
    clip,
  };
}

function pageOf(overrides = {}) {
  return {
    innerWidth: 375,
    docScrollWidth: 375,
    bodyScrollWidth: 375,
    controls: [],
    nav: { found: false, tabs: 0, labels: [] },
    surfaces: { '--background': '#F2F6F3', '--card': '#FFFFFF', '--border': '#D9E2DC' },
    ...overrides,
  };
}

describe('geometry: surface-bounds — header, bottom nav and orders surface inside the viewport', () => {
  it('passes anchored chrome flush to the viewport and ignores absent surfaces', () => {
    const result = evaluateGeometry(
      pageOf({
        surfaceRects: [
          { name: 'header', selector: 'header', present: true, left: 0, right: 375 },
          { name: 'bottom-nav', selector: 'nav', present: true, left: 0, right: 375 },
          { name: 'orders-surface', selector: '[data-testid="quick-orders-surface"]', present: true, left: 0, right: 375 },
          { name: 'absent', selector: '[data-testid="absent"]', present: false },
        ],
      }),
      { lightMode: true },
    );

    expect(result.checks['surface-bounds'].pass).toBe(true);
    expect(result.checks['surface-bounds'].actuals.surfaces).toEqual({
      header: { left: 0, right: 375 },
      'bottom-nav': { left: 0, right: 375 },
      'orders-surface': { left: 0, right: 375 },
    });
  });

  it('FAILS a surface that stops short of the trailing edge (RTL width bug)', () => {
    // v0.8.2 review fix (qasec M3) — `right <= innerWidth + ε` alone accepted a surface
    // that collapsed short of the far edge; both edges are now ±1.
    const result = evaluateGeometry(
      pageOf({
        surfaceRects: [
          { name: 'orders-surface', selector: '[data-testid="quick-orders-surface"]', present: true, left: 0, right: 360 },
        ],
      }),
      { lightMode: true },
    );

    expect(result.pass).toBe(false);
    expect(result.checks['surface-bounds'].offenders.map((offender) => offender.selector)).toEqual([
      '[data-testid="quick-orders-surface"]',
    ]);
  });

  it('FAILS a surface that crosses the viewport edge or drifts left', () => {
    const result = evaluateGeometry(
      pageOf({
        surfaceRects: [
          { name: 'header', selector: 'header', present: true, left: 0, right: 390 },
          { name: 'bottom-nav', selector: 'nav', present: true, left: -24, right: 351 },
        ],
      }),
      { lightMode: false },
    );

    expect(result.pass).toBe(false);
    expect(result.checks['surface-bounds'].offenders.map((offender) => offender.selector)).toEqual([
      'header',
      'nav',
    ]);
  });
});

describe('geometry: page-overflow and control-contained', () => {
  it('passes a clean page and records the numeric actuals', () => {
    const result = evaluateGeometry(pageOf({ controls: [boxedControl()] }), { lightMode: true });

    expect(result.pass).toBe(true);
    expect(result.checks['page-overflow'].actuals).toMatchObject({ innerWidth: 375, docScrollWidth: 375 });
    expect(result.checks['control-contained'].actuals).toMatchObject({ controls: 1, offenders: 0 });
  });

  it('FAILS when the document scrolls wider than the viewport', () => {
    const result = evaluateGeometry(pageOf({ docScrollWidth: 381, bodyScrollWidth: 381 }), { lightMode: false });

    expect(result.pass).toBe(false);
    expect(result.failures.map((failure) => failure.check)).toContain('geometry:page-overflow');
  });

  it.each([360, 375])('keeps the zero-waiver overflow and surface bounds contract at %dpx', (width) => {
    const result = evaluateGeometry(
      pageOf({
        innerWidth: width,
        docScrollWidth: width,
        bodyScrollWidth: width,
        surfaceRects: [
          { name: 'header', selector: 'header', present: true, left: 0, right: width },
          { name: 'bottom-nav', selector: 'nav', present: true, left: 0, right: width },
          { name: 'orders-surface', selector: '[data-testid="quick-orders-surface"]', present: true, left: 0, right: width },
        ],
        requiredSurfaceNames: ['header', 'bottom-nav', 'orders-surface'],
      }),
      { lightMode: false },
    );

    expect(result.checks['page-overflow'].actuals.epsilon).toBe(0);
    expect(result.checks['surface-bounds'].actuals.innerWidth).toBe(width);
    expect(result.checks['surface-bounds'].pass).toBe(true);
  });

  it('fails even a fractional scroll-width overflow because the mobile gate has zero waiver', () => {
    const result = evaluateGeometry(pageOf({ docScrollWidth: 375.25 }), { lightMode: false });
    expect(result.failures.map((failure) => failure.check)).toContain('geometry:page-overflow');
  });

  it('FAILS a control that escapes the viewport and one that escapes its clip box', () => {
    const result = evaluateGeometry(
      pageOf({
        controls: [
          boxedControl({ id: 1, selector: 'button.wide', left: 300, right: 420 }),
          boxedControl({
            id: 2,
            selector: 'button.clipped',
            left: 150,
            right: 250,
            clip: { selector: 'div.scroller', left: 0, right: 200 },
          }),
        ],
      }),
      { lightMode: false },
    );

    const offenders = result.checks['control-contained'].offenders;
    expect(result.pass).toBe(false);
    expect(offenders.map((offender) => offender.selector)).toEqual(['button.wide', 'button.clipped']);
    expect(offenders[0].detail).toContain('420');
  });
});

describe('geometry: row-align and row-overlap', () => {
  it('passes two controls of equal height on one baseline', () => {
    const result = evaluateGeometry(
      pageOf({
        controls: [
          boxedControl({ id: 1, selector: 'button.left', left: 16, right: 100, height: 44 }),
          boxedControl({ id: 2, selector: 'button.right', left: 108, right: 200, height: 44 }),
        ],
      }),
      { lightMode: false },
    );

    expect(result.checks['row-align'].actuals.worstHeightDelta).toBe(0);
    expect(result.checks['row-align'].pass).toBe(true);
    expect(result.checks['row-overlap'].pass).toBe(true);
  });

  it('FAILS a 44px button beside a 20px chip in the same row, and records the worst delta', () => {
    const result = evaluateGeometry(
      pageOf({
        controls: [
          boxedControl({ id: 1, selector: 'button.tall', left: 16, right: 100, height: 44 }),
          boxedControl({ id: 2, selector: 'a.chip', left: 108, right: 200, top: 112, height: 20 }),
        ],
      }),
      { lightMode: false },
    );

    expect(result.pass).toBe(false);
    expect(result.checks['row-align'].actuals.worstHeightDelta).toBe(24);
    expect(result.failures.map((failure) => failure.check)).toContain('geometry:row-align');
    const align = result.failures.find((failure) => failure.check === 'geometry:row-align');
    expect(align.detail).toContain('heightDelta');
    expect(align.members).toHaveLength(2);
  });

  it('FAILS two same-row controls that collide, but not a control nested in another', () => {
    const collision = evaluateGeometry(
      pageOf({
        controls: [
          boxedControl({ id: 1, selector: 'button.a', left: 16, right: 176 }),
          boxedControl({ id: 2, selector: 'button.b', left: 100, right: 260 }),
        ],
      }),
      { lightMode: false },
    );
    expect(collision.checks['row-overlap'].pass).toBe(false);
    expect(collision.failures.map((failure) => failure.check)).toContain('geometry:row-overlap');

    const nested = evaluateGeometry(
      pageOf({
        controls: [
          boxedControl({ id: 1, selector: 'button.outer', left: 16, right: 176, ancestorIds: [0] }),
          boxedControl({ id: 2, selector: 'span.inner', left: 40, right: 80, ancestorIds: [0, 1] }),
        ],
      }),
      { lightMode: false },
    );
    expect(nested.checks['row-overlap'].pass).toBe(true);
  });

  it('does not group controls that are more than 4px apart vertically', () => {
    const result = evaluateGeometry(
      pageOf({
        controls: [
          boxedControl({ id: 1, selector: 'button.a', top: 100, height: 44 }),
          boxedControl({ id: 2, selector: 'button.b', top: 200, height: 20 }),
        ],
      }),
      { lightMode: false },
    );

    expect(result.checks['row-align'].actuals.rows).toBe(0);
    expect(result.checks['row-align'].pass).toBe(true);
  });
});

describe('geometry: nav-single-line', () => {
  it('passes four single-line labels and FAILS a clipped one', () => {
    const labels = [
      { selector: 'span.one', scrollWidth: 40, clientWidth: 40, clientHeight: 16, lineHeight: 16 },
      { selector: 'span.two', scrollWidth: 40, clientWidth: 40, clientHeight: 16, lineHeight: 16 },
      { selector: 'span.three', scrollWidth: 40, clientWidth: 40, clientHeight: 16, lineHeight: 16 },
      { selector: 'span.four', scrollWidth: 40, clientWidth: 40, clientHeight: 16, lineHeight: 16 },
    ];
    const clean = evaluateGeometry(pageOf({ nav: { found: true, tabs: 4, labels } }), { lightMode: false });
    expect(clean.checks['nav-single-line'].pass).toBe(true);
    expect(clean.checks['nav-single-line'].actuals.tabs).toBe(4);

    const clipped = evaluateGeometry(
      pageOf({
        nav: {
          found: true,
          tabs: 4,
          labels: [...labels.slice(0, 3), { ...labels[3], selector: 'span.four', scrollWidth: 70 }],
        },
      }),
      { lightMode: false },
    );
    expect(clipped.checks['nav-single-line'].pass).toBe(false);
    expect(clipped.failures.map((failure) => failure.check)).toContain('geometry:nav-single-line');
  });

  it('records "no bottom navigation" without failing', () => {
    const result = evaluateGeometry(pageOf(), { lightMode: false });

    expect(result.checks['nav-single-line'].pass).toBe(true);
    expect(result.checks['nav-single-line'].actuals.found).toBe(false);
  });
});

describe('geometry: surface-separation', () => {
  it('records cardVsBackground/borderVsCard as numbers', () => {
    const result = evaluateGeometry(pageOf(), { lightMode: true });

    expect(result.surfaces.cardVsBackground).toBeGreaterThan(LIGHT_CARD_SEPARATION_FLOOR);
    expect(typeof result.surfaces.borderVsCard).toBe('number');
    expect(result.checks['surface-separation'].pass).toBe(true);
  });

  it('FAILS a light palette whose card does not separate from the canvas', () => {
    const result = evaluateGeometry(
      pageOf({ surfaces: { '--background': '#FFFFFF', '--card': '#FDFDFD', '--border': '#D9E2DC' } }),
      { lightMode: true },
    );

    expect(result.surfaces.cardVsBackground).toBeLessThan(LIGHT_CARD_SEPARATION_FLOOR);
    expect(result.checks['surface-separation'].pass).toBe(false);
    expect(result.failures.map((failure) => failure.check)).toContain('geometry:surface-separation');
  });

  it('FAILS a drop of more than 0.005 against the recorded before-run', () => {
    const measured = pageOf({ surfaces: { '--background': '#F2F6F3', '--card': '#FFFFFF', '--border': '#D9E2DC' } });
    const actual = evaluateGeometry(measured, { lightMode: true }).surfaces.cardVsBackground;

    const kept = evaluateGeometry(measured, { lightMode: true, baseline: { cardVsBackground: actual - 0.004 } });
    expect(kept.checks['surface-separation'].pass).toBe(true);

    const regressed = evaluateGeometry(measured, { lightMode: true, baseline: { cardVsBackground: actual + 0.006 } });
    expect(regressed.checks['surface-separation'].pass).toBe(false);
    expect(regressed.failures[0].detail).toContain('dropped');
  });

  it('does not apply the light floor in dark mode', () => {
    const result = evaluateGeometry(
      pageOf({ surfaces: { '--background': '#0B0F0C', '--card': '#0F1511', '--border': '#1D2A22' } }),
      { lightMode: false },
    );

    expect(result.checks['surface-separation'].pass).toBe(true);
  });
});

describe('tg-theme-profiles — the moved table is still the single source', () => {
  it('keeps the same profiles in the same order', () => {
    expect(Object.keys(THEME_PROFILES)).toEqual(['green-amoled', 'white-blue', 'light-green', 'hostile']);
  });

  it('keeps each profile scheme and canvas policy', () => {
    expect(THEME_PROFILES['green-amoled']).toMatchObject({ scheme: 'dark', canvasPolicy: 'inherit' });
    expect(THEME_PROFILES['white-blue']).toMatchObject({ scheme: 'light', canvasPolicy: 'adjust' });
    // ui-light-mode §2.1 — the day canvas is walked into the luminance band on
    // every light client (the dull `#E4F2E5` canvas was the reported bug), so a
    // light profile may move lightness only: hue <=12°, chroma capped, band gated.
    expect(THEME_PROFILES['light-green']).toMatchObject({ scheme: 'light', canvasPolicy: 'adjust' });
    expect(THEME_PROFILES.hostile).toMatchObject({ scheme: 'dark', canvasPolicy: 'repair' });
  });

  it('still seeds the owner-reported light and amoled palettes verbatim', () => {
    expect(THEME_PROFILES['light-green'].themeParams).toMatchObject({
      bg_color: '#E4F2E5',
      section_bg_color: '#D6EBD8',
      accent_text_color: '#2E7D32',
    });
    expect(THEME_PROFILES['green-amoled'].themeParams).toMatchObject({
      bg_color: '#000000',
      text_color: '#FFFFFF',
      button_color: '#76C442',
    });
  });
});
