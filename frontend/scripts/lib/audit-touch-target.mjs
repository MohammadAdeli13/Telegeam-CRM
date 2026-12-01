/**
 * audit-touch-target — the pure half of the 44x44 touch-target ruler.
 *
 * The harness (`scripts/ui-visual-audit.mjs`) measures each control inside the
 * browser (one `getBoundingClientRect()` plus the handful of computed style
 * values it needs) and then decides here, in Node, whether the control is
 * skipped or measured. Keeping the decision rule dependency-free and DOM-free
 * makes it unit-testable with plain objects — no jsdom, no browser.
 *
 * §4.4(b): a control is skipped only when it has NO PAINT BOX — nothing a
 * finger could land on. A `clip-path` is a *shape*, not a visibility flag: a
 * 100x100 button with `clip-path: circle()` is fully hit-testable and MUST be
 * measured. Only the sr-only clip (`inset(50%)` / a zero-area legacy `clip:
 * rect(…)`) counts as hidden.
 */

export const TOUCH_TARGET_MIN = 44;

/** Tailwind `sr-only` / visually-hidden clip-path idiom. */
const SR_ONLY_CLIP_PATH = /^inset\(\s*50%/i;

/** A legacy `clip: rect(0 0 0 0)` — every edge clipped to zero area. */
const ZERO_AREA_CLIP = /^rect\(\s*0(?:px)?[,\s]+0(?:px)?[,\s]+0(?:px)?[,\s]+0(?:px)?\s*\)$/i;

const TRANSPARENT_BACKGROUND = /^rgba?\(\s*0\s*,\s*0\s*,\s*0\s*(?:,\s*0\s*)?\)$/i;

function isTransparentColour(value) {
  if (!value) return true;
  return value.replace(/\s+/g, '') === 'transparent' || TRANSPARENT_BACKGROUND.test(value.replace(/\s+/g, ''));
}

/**
 * True only when the element cannot paint a hit area at all.
 *
 * @param {{ rect: { width: number, height: number, top: number, right: number, bottom: number, left: number },
 *           style: { display?: string, visibility?: string, position?: string, clip?: string, clipPath?: string },
 *           viewport: { width: number, height: number } }} input
 */
export function hasNoPaintBox({ rect, style, viewport }) {
  // 1. A <= 1x1 paint box is a skip link / screen-reader affordance, never a
  //    finger target (this also covers 0x0 boxes).
  if (rect.width <= 1 && rect.height <= 1) return true;

  // 2. Not rendered at all.
  if (style.display === 'none') return true;
  if (style.visibility === 'hidden' || style.visibility === 'collapse') return true;

  // 3. Clipped to nothing: sr-only `inset(50%)`, or a zero-area legacy `clip`.
  if (SR_ONLY_CLIP_PATH.test(style.clipPath ?? '')) return true;
  const clip = (style.clip ?? '').trim();
  if (clip !== '' && clip !== 'auto' && clip !== 'none' && ZERO_AREA_CLIP.test(clip)) return true;

  // 4. Positioned entirely outside the viewport.
  if (style.position === 'absolute' || style.position === 'fixed') {
    if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= viewport.width || rect.top >= viewport.height) {
      return true;
    }
  }

  return false;
}

/**
 * §4.4(b) exclusion — inline text links only: display:inline, no fill, no borders.
 *
 * @param {{ tagName: string, hasHref: boolean, style: Record<string, string> }} input
 */
export function isInlineTextLink({ tagName, hasHref, style }) {
  if (tagName !== 'a' || !hasHref) return false;
  if (style.display !== 'inline') return false;
  if (!isTransparentColour(style.backgroundColor ?? '')) return false;
  const borderWidths = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth];
  return borderWidths.every((width) => width === '0px' || width === '' || width === undefined);
}

/**
 * The single per-control verdict used by the harness.
 *
 * `verdict`:
 *   - 'skipped-no-paint-box' — nothing can be hit, not a finger target;
 *   - 'skipped-inline-link'  — inline prose link, excluded by §4.4(b);
 *   - 'pass'                 — measured and at least 44x44;
 *   - 'fail'                 — measured and below the minimum.
 *
 * @returns {{ verdict: 'skipped-no-paint-box' | 'skipped-inline-link' | 'pass' | 'fail',
 *             width?: number, height?: number }}
 */
export function evaluateTouchTarget({
  tagName,
  hasHref = false,
  rect,
  style,
  viewport,
  min = TOUCH_TARGET_MIN,
}) {
  if (hasNoPaintBox({ rect, style, viewport })) return { verdict: 'skipped-no-paint-box' };
  if (isInlineTextLink({ tagName, hasHref, style })) return { verdict: 'skipped-inline-link' };
  if (rect.width < min || rect.height < min) {
    return { verdict: 'fail', width: rect.width, height: rect.height };
  }
  return { verdict: 'pass', width: rect.width, height: rect.height };
}
