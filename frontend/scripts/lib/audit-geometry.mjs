/**
 * audit-geometry — the geometric-harmony ruler the mobile audit runs with
 * `--geometry` (ui-light-mode wave §3/§4, contract §6.3).
 *
 * Same split as `audit-touch-target.mjs`: the browser measures real
 * `getBoundingClientRect()` boxes and computed styles, this module owns the
 * decision. That keeps every threshold a pure, unit-testable number instead of
 * a magic value buried in a `page.evaluate`.
 *
 * Ruler (per page state, measured after the fixture's readback gate resolved):
 *
 *   - `page-overflow`    documentElement + body scrollWidth never exceed the
 *                        viewport (strict, zero waiver);
 *   - `control-contained` every visible control sits inside the viewport and
 *                        inside its nearest clipping ancestor;
 *   - `row-align`        same-row controls share one height (±2 px) and one
 *                        baseline (±2 px);
 *   - `row-overlap`      same-row controls never collide;
 *   - `nav-single-line`  bottom-nav labels are one line, never clipped;
 *   - `surface-separation` numeric `--card` vs `--background` and
 *                        `--border` vs `--card` ratios.
 */

import { contrastRatio, SURFACE_FLOOR } from './theme-invariants.mjs';

/** Sub-pixel slack: one device pixel at DSF 2 is 0.5 CSS px. */
export const GEOMETRY_EPSILON = 0.5;

/** Row grouping window — controls within this band of vertical centre are a row. */
export const ROW_CENTER_WINDOW = 4;

/** Same-row tolerance for height and baseline. */
export const ROW_ALIGN_TOLERANCE = 2;

/** A collision must overlap on BOTH axes by more than this to count. */
export const ROW_OVERLAP_TOLERANCE = 1;

/** Bottom-nav discovery band, measured from the viewport bottom. */
export const NAV_BOTTOM_BAND = 120;

/** Bottom-nav tabs required before a `<nav>` counts as the primary nav. */
export const NAV_MIN_TABS = 4;

/** A label may be at most this many line-boxes tall (one line, not two). */
export const NAV_LINE_HEIGHT_FACTOR = 1.6;

/** UI-light-mode §2.1 — the card must separate from the canvas in light mode. */
export const LIGHT_CARD_SEPARATION_FLOOR = SURFACE_FLOOR;

/** How far `cardVsBackground` may drop against the recorded before-run. */
export const CARD_SEPARATION_DROP_TOLERANCE = 0.005;

/** Reported offenders per check; the run already failed, this is for signal. */
const MAX_REPORTED = 6;

function round(value, digits = 2) {
  return Number(value.toFixed(digits));
}

function rectOf(control) {
  return {
    left: round(control.left),
    right: round(control.right),
    top: round(control.top),
    bottom: round(control.bottom),
    width: round(control.right - control.left),
    height: round(control.bottom - control.top),
  };
}

function describe(control) {
  const label = control.text ? ` "${control.text}"` : '';
  return `${control.selector}${label} [${round(control.left)},${round(control.right)}]x${round(control.height)}`;
}

/**
 * Groups controls into visual rows: same parent element AND vertical centre
 * within `ROW_CENTER_WINDOW`. Deterministic (sorted by centre, then left) so the
 * reported "worst group" is stable across runs.
 */
export function groupRows(controls) {
  const byParent = new Map();
  for (const control of controls) {
    const key = control.parent ?? 'root';
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(control);
  }

  const rows = [];
  for (const [parent, members] of byParent) {
    const sorted = [...members].sort(
      (a, b) => a.centerY - b.centerY || a.left - b.left || a.selector.localeCompare(b.selector),
    );
    let cluster = [];
    for (const control of sorted) {
      if (cluster.length === 0) {
        cluster = [control];
        continue;
      }
      if (Math.abs(control.centerY - cluster[0].centerY) <= ROW_CENTER_WINDOW) {
        cluster.push(control);
      } else {
        rows.push({ parent, controls: cluster });
        cluster = [control];
      }
    }
    if (cluster.length > 0) rows.push({ parent, controls: cluster });
  }
  return rows.filter((row) => row.controls.length >= 2);
}

/** A pair that is ancestor/descendant is containment, not a collision. */
function isNestedPair(first, second) {
  return Boolean(first.ancestorIds?.includes(second.id) || second.ancestorIds?.includes(first.id));
}

function evaluatePageOverflow(measured) {
  const { innerWidth, docScrollWidth, bodyScrollWidth } = measured;
  const okDoc = docScrollWidth <= innerWidth;
  const okBody = bodyScrollWidth <= innerWidth;
  return {
    pass: okDoc && okBody,
    actuals: { innerWidth, docScrollWidth, bodyScrollWidth, epsilon: 0 },
    detail: `documentElement.scrollWidth ${docScrollWidth} / body.scrollWidth ${bodyScrollWidth} vs innerWidth ${innerWidth}`,
    offenders: okDoc && okBody ? [] : [{ selector: 'html', detail: `${docScrollWidth}x${bodyScrollWidth} > ${innerWidth}` }],
  };
}

function evaluateControlContainment(measured) {
  const { innerWidth, controls } = measured;
  const offenders = [];
  for (const control of controls) {
    if (control.left < -GEOMETRY_EPSILON) {
      offenders.push({ selector: control.selector, detail: `left ${round(control.left)} < 0`, rect: rectOf(control) });
      continue;
    }
    if (control.right > innerWidth + GEOMETRY_EPSILON) {
      offenders.push({
        selector: control.selector,
        detail: `right ${round(control.right)} > ${innerWidth}`,
        rect: rectOf(control),
      });
      continue;
    }
    const clip = control.clip;
    if (!clip) continue;
    if (control.left < clip.left - GEOMETRY_EPSILON || control.right > clip.right + GEOMETRY_EPSILON) {
      offenders.push({
        selector: control.selector,
        detail: `escapes clipping ancestor ${clip.selector} [${round(clip.left)},${round(clip.right)}]`,
        text: control.text,
        rect: rectOf(control),
      });
    }
  }
  const shown = offenders.slice(0, MAX_REPORTED).map((offender) => `${offender.selector} (${offender.detail})`);
  return {
    pass: offenders.length === 0,
    actuals: { controls: controls.length, offenders: offenders.length },
    detail:
      offenders.length === 0
        ? `${controls.length} visible controls inside the viewport and their clipping ancestors`
        : `${offenders.length} offender(s): ${shown.join(', ')}`,
    offenders,
  };
}

function evaluateRowAlign(measured) {
  const rows = groupRows(measured.controls);
  let worst = null;
  const failures = [];
  for (const row of rows) {
    const heights = row.controls.map((control) => control.height);
    const centers = row.controls.map((control) => control.centerY);
    const heightDelta = round(Math.max(...heights) - Math.min(...heights));
    const centerDelta = round(Math.max(...centers) - Math.min(...centers));
    const pass = heightDelta <= ROW_ALIGN_TOLERANCE && centerDelta <= ROW_ALIGN_TOLERANCE;
    const record = {
      parent: row.parent,
      count: row.controls.length,
      heightDelta,
      centerDelta,
      pass,
      members: row.controls.slice(0, MAX_REPORTED).map(describe),
    };
    if (!worst || Math.max(heightDelta, centerDelta) > Math.max(worst.heightDelta, worst.centerDelta)) {
      worst = record;
    }
    if (!pass) {
      failures.push({
        parent: record.parent,
        count: record.count,
        heightDelta,
        centerDelta,
        members: record.members,
      });
    }
  }
  return {
    pass: failures.length === 0,
    actuals: {
      rows: rows.length,
      failingRows: failures.length,
      worstHeightDelta: worst?.heightDelta ?? null,
      worstCenterDelta: worst?.centerDelta ?? null,
    },
    detail:
      worst === null
        ? 'no same-row control group found'
        : `worst row ${worst.parent} (${worst.count} controls): heightDelta ${worst.heightDelta}, centerDelta ${worst.centerDelta}, floor ${ROW_ALIGN_TOLERANCE}`,
    worst,
    offenders: failures.slice(0, MAX_REPORTED),
  };
}

function evaluateRowOverlap(measured) {
  const rows = groupRows(measured.controls);
  const offenders = [];
  for (const row of rows) {
    for (let i = 0; i < row.controls.length; i += 1) {
      for (let j = i + 1; j < row.controls.length; j += 1) {
        const first = row.controls[i];
        const second = row.controls[j];
        if (isNestedPair(first, second)) continue;
        const overlapX = Math.min(first.right, second.right) - Math.max(first.left, second.left);
        const overlapY = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
        if (overlapX > ROW_OVERLAP_TOLERANCE && overlapY > ROW_OVERLAP_TOLERANCE) {
          offenders.push({
            selector: `${first.selector} / ${second.selector}`,
            detail: `overlap ${round(overlapX)}x${round(overlapY)} in ${row.parent}`,
            rect: rectOf(first),
          });
        }
      }
    }
  }
  return {
    pass: offenders.length === 0,
    actuals: { rows: rows.length, collisions: offenders.length, tolerance: ROW_OVERLAP_TOLERANCE },
    detail:
      offenders.length === 0
        ? `${rows.length} same-row group(s) with no collision`
        : `${offenders.length} collision(s): ${offenders.slice(0, MAX_REPORTED).map((entry) => entry.detail).join('; ')}`,
    offenders,
  };
}

function evaluateNavSingleLine(measured) {
  const nav = measured.nav;
  if (!nav || !nav.found) {
    return {
      pass: true,
      actuals: { found: false, labels: 0 },
      detail: `no bottom navigation (>= ${NAV_MIN_TABS} tabs in the bottom ${NAV_BOTTOM_BAND}px)`,
      offenders: [],
    };
  }
  const offenders = [];
  for (const label of nav.labels) {
    const widthOk = label.scrollWidth <= label.clientWidth + 1;
    const heightOk = label.clientHeight <= NAV_LINE_HEIGHT_FACTOR * label.lineHeight;
    if (!widthOk || !heightOk) {
      offenders.push({
        selector: label.selector,
        detail: `scrollWidth ${label.scrollWidth} vs clientWidth ${label.clientWidth}; clientHeight ${round(label.clientHeight)} vs ${round(NAV_LINE_HEIGHT_FACTOR * label.lineHeight)}`,
      });
    }
  }
  const worst = nav.labels
    .map((label) => Math.max(label.scrollWidth - label.clientWidth, label.clientHeight - label.lineHeight))
    .sort((a, b) => b - a)[0];
  return {
    pass: offenders.length === 0,
    actuals: {
      found: true,
      tabs: nav.tabs,
      labels: nav.labels.length,
      worstOverflow: worst === undefined ? null : round(worst),
    },
    detail:
      offenders.length === 0
        ? `${nav.tabs}-tab bottom nav, ${nav.labels.length} label(s) on one line`
        : `${offenders.length} clipped label(s): ${offenders.map((entry) => entry.selector).join(', ')}`,
    offenders,
  };
}

function evaluateSurfaceSeparation(measured, opts) {
  const surfaces = measured.surfaces ?? {};
  const cardVsBackground = contrastRatio(surfaces['--card'], surfaces['--background']);
  const borderVsCard = contrastRatio(surfaces['--border'], surfaces['--card']);
  const actuals = {
    cardVsBackground: cardVsBackground === null ? null : round(cardVsBackground, 3),
    borderVsCard: borderVsCard === null ? null : round(borderVsCard, 3),
    tokens: {
      '--card': surfaces['--card'] ?? null,
      '--background': surfaces['--background'] ?? null,
      '--border': surfaces['--border'] ?? null,
    },
  };
  const offenders = [];
  if (surfaces['--card'] === undefined || surfaces['--background'] === undefined) {
    offenders.push({ selector: 'html', detail: '--card/--background did not resolve' });
  }
  if (opts.lightMode) {
    if (cardVsBackground === null) {
      offenders.push({ selector: 'html', detail: '--card/--background unresolved' });
    } else if (cardVsBackground < LIGHT_CARD_SEPARATION_FLOOR) {
      offenders.push({
        selector: 'html',
        detail: `cardVsBackground ${actuals.cardVsBackground} < ${LIGHT_CARD_SEPARATION_FLOOR}`,
      });
    }
    const baseline = opts.baseline?.cardVsBackground;
    if (typeof baseline === 'number' && cardVsBackground !== null) {
      actuals.baselineCardVsBackground = baseline;
      if (cardVsBackground < baseline - CARD_SEPARATION_DROP_TOLERANCE) {
        offenders.push({
          selector: 'html',
          detail: `cardVsBackground ${actuals.cardVsBackground} dropped from baseline ${baseline} by more than ${CARD_SEPARATION_DROP_TOLERANCE}`,
        });
      }
    } else {
      actuals.baselineCardVsBackground = null;
    }
  }
  return {
    pass: offenders.length === 0,
    actuals,
    detail:
      offenders.length === 0
        ? `cardVsBackground ${actuals.cardVsBackground ?? '(unresolved)'}, borderVsCard ${actuals.borderVsCard ?? '(unresolved)'}${opts.lightMode ? ` (light floor ${LIGHT_CARD_SEPARATION_FLOOR})` : ''}`
        : offenders.map((entry) => entry.detail).join('; '),
    offenders,
  };
}

/**
 * v0.8.2 — app chrome must sit flush inside the viewport. A surface is measured
 * by its real rect: its left edge may not drift inward/outward by more than 1 px
 * and its right edge may not cross the viewport edge (+1 px slack). The header,
 * the bottom nav and the orders surface are the three anchors that break first
 * when an RTL WebView overflows sideways.
 */
export const SURFACE_BOUNDS_EPSILON = 1;

function evaluateSurfaceBounds(measured) {
  const { innerWidth, surfaceRects = [], requiredSurfaceNames = [] } = measured;
  const offenders = [];
  const actuals = { innerWidth, epsilon: SURFACE_BOUNDS_EPSILON, surfaces: {} };
  const presentNames = new Set();
  for (const surface of surfaceRects) {
    if (!surface || surface.present === false) continue;
    presentNames.add(surface.name);
    actuals.surfaces[surface.name] = { left: round(surface.left), right: round(surface.right) };
    const leftOk = Math.abs(surface.left) <= SURFACE_BOUNDS_EPSILON;
    // v0.8.2 review fix (qasec M3) — the contract is full-bleed 0..innerWidth ±1 on BOTH
    // edges. `right <= innerWidth + ε` alone let a surface that collapsed short of the
    // trailing edge (an RTL width bug) still pass; demand it reach the far edge too.
    const rightOk = Math.abs(surface.right - innerWidth) <= SURFACE_BOUNDS_EPSILON;
    if (!leftOk || !rightOk) {
      offenders.push({
        selector: surface.selector ?? surface.name,
        detail: `${surface.name} [${round(surface.left)},${round(surface.right)}] outside viewport ${innerWidth} (±${SURFACE_BOUNDS_EPSILON})`,
      });
    }
  }
  for (const name of requiredSurfaceNames) {
    if (!presentNames.has(name)) {
      offenders.push({ selector: name, detail: `${name} was not present for the required geometry probe` });
    }
  }
  return {
    pass: offenders.length === 0,
    actuals,
    detail:
      offenders.length === 0
        ? `${Object.keys(actuals.surfaces).length} anchored surface(s) inside the viewport`
        : offenders.map((entry) => entry.detail).join('; '),
    offenders,
  };
}

/**
 * Judges one measured page state.
 *
 * @param measured  browser payload: `{ innerWidth, docScrollWidth, bodyScrollWidth,
 *                  controls, nav, surfaces }`
 * @param opts      `{ lightMode: boolean, baseline?: { cardVsBackground } | null }`
 * @returns `{ pass, checks, failures, surfaces }` — `failures[].check` is already
 *          prefixed `geometry:` so it folds into the mode's own failure list.
 */
export function evaluateGeometry(measured, opts = {}) {
  const lightMode = opts.lightMode === true;
  const checks = {
    'page-overflow': evaluatePageOverflow(measured),
    'control-contained': evaluateControlContainment(measured),
    'row-align': evaluateRowAlign(measured),
    'row-overlap': evaluateRowOverlap(measured),
    'nav-single-line': evaluateNavSingleLine(measured),
    'surface-bounds': evaluateSurfaceBounds(measured),
    'surface-separation': evaluateSurfaceSeparation(measured, { ...opts, lightMode }),
  };

  const failures = [];
  for (const [name, check] of Object.entries(checks)) {
    for (const offender of check.offenders ?? []) {
      failures.push({
        check: `geometry:${name}`,
        selector: offender.selector ?? offender.parent ?? 'unknown',
        detail: offender.detail ?? JSON.stringify(offender),
        members: offender.members,
      });
    }
    if (!check.pass && (check.offenders ?? []).length === 0) {
      failures.push({ check: `geometry:${name}`, selector: 'unknown', detail: check.detail });
    }
  }

  return {
    pass: Object.values(checks).every((check) => check.pass),
    lightMode,
    checks,
    failures,
    surfaces: checks['surface-separation'].actuals,
  };
}
