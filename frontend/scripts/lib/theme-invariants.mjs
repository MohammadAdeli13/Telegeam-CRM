/**
 * theme-invariants — the WCAG/contrast/hue maths the audit uses to judge a
 * *resolved* palette (Wave 9). Dependency-free and DOM-free so it can be unit
 * tested in vitest and imported by `ui-visual-audit.mjs`.
 *
 * The audit reads the resolved custom properties off `html`, hands them to
 * `evaluateThemeTokens()`, and fails the mode when any invariant is violated:
 *
 *   - text pairs >= 4.5:1, control boundary >= 3:1 (WCAG AA);
 *   - solid fill vs its foreground >= 4.5:1;
 *   - adjacent surface levels (background -> card -> popover) are visibly
 *     separated, so an AMOLED client with one flat colour still gets a ramp;
 *   - every semantic role (success / info / warning / destructive) is at least
 *     40 degrees of hue away from the accent, so a status chip can never be
 *     mistaken for a theme-filled button.
 */

export const TEXT_FLOOR = 4.5;
export const CONTROL_FLOOR = 3;
export const SURFACE_FLOOR = 1.06;
export const POPOVER_FLOOR = 1.04;
export const HUE_FLOOR = 40;
/** P1-2 — an elevation level must climb: card lighter than the page canvas, popover never below card. */
export const ELEVATION_STEP = 0.002;
/** P1-2 — a light `--border` is decorative (DESIGN_SPEC D-1) but must still be visible on the card. */
export const BORDER_FLOOR = 1.15;
/** Canvas `adjust` policy — the engine may move lightness, never hue/saturation. */
export const CANVAS_HUE_TOLERANCE = 12;
export const CANVAS_SATURATION_TOLERANCE = 0.15;

const HEX_LENGTHS = { 3: 1, 4: 1, 6: 2, 8: 2 };

/** Parses `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`. */
export function parseColor(input) {
  if (typeof input !== 'string') return null;
  const value = input.trim().toLowerCase();
  if (!value) return null;

  if (value.startsWith('#')) {
    const hex = value.slice(1);
    if (!/^[0-9a-f]+$/.test(hex)) return null;
    const step = HEX_LENGTHS[hex.length];
    if (!step) return null;
    const channels = [];
    for (let index = 0; index < hex.length; index += step) {
      const part = hex.slice(index, index + step);
      channels.push(Number.parseInt(step === 1 ? part + part : part, 16));
    }
    const [r, g, b, a] = channels;
    return { r, g, b, a: a === undefined ? 1 : a / 255 };
  }

  const fn = /^rgba?\(([^)]+)\)$/.exec(value);
  if (!fn) return null;
  const parts = fn[1].split(/[,/\s]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const channel = (part) => {
    const number = Number.parseFloat(part);
    return Number.isFinite(number) ? Math.max(0, Math.min(255, number)) : null;
  };
  const r = channel(parts[0]);
  const g = channel(parts[1]);
  const b = channel(parts[2]);
  if (r === null || g === null || b === null) return null;
  const alpha = parts.length > 3 ? Number.parseFloat(parts[3]) : 1;
  return { r, g, b, a: Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1 };
}

/** Alpha-composites `top` over an opaque `bottom` (both parsed colours). */
export function compositeColor(top, bottom) {
  const a = top.a ?? 1;
  return {
    r: top.r * a + bottom.r * (1 - a),
    g: top.g * a + bottom.g * (1 - a),
    b: top.b * a + bottom.b * (1 - a),
    a: 1,
  };
}

function channelLuminance(channel) {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color) {
  return (
    0.2126 * channelLuminance(color.r) +
    0.7152 * channelLuminance(color.g) +
    0.0722 * channelLuminance(color.b)
  );
}

/** WCAG contrast, 1..21. Accepts parsed colours or parseable strings. */
export function contrastRatio(first, second) {
  const a = typeof first === 'string' ? parseColor(first) : first;
  const b = typeof second === 'string' ? parseColor(second) : second;
  if (!a || !b) return null;
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** HSL hue in degrees (0..360), or null when the colour is unparseable. */
/** HSL saturation, 0..1 — used by the canvas `adjust` policy. */
export function saturationOf(color) {
  const rgb = typeof color === 'string' ? parseColor(color) : color;
  if (!rgb) return null;
  const max = Math.max(rgb.r, rgb.g, rgb.b) / 255;
  const min = Math.min(rgb.r, rgb.g, rgb.b) / 255;
  const lightness = (max + min) / 2;
  if (max === min) return 0;
  return lightness > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min);
}

export function hueOf(color) {
  const parsed = typeof color === 'string' ? parseColor(color) : color;
  if (!parsed) return null;
  const r = parsed.r / 255;
  const g = parsed.g / 255;
  const b = parsed.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) return null; // achromatic: no meaningful hue
  let hue;
  if (max === r) {
    hue = ((g - b) / delta) % 6;
  } else if (max === g) {
    hue = (b - r) / delta + 2;
  } else {
    hue = (r - g) / delta + 4;
  }
  const degrees = hue * 60;
  return degrees < 0 ? degrees + 360 : degrees;
}

/** Shortest circular distance between two hues, 0..180. */
export function hueDistance(first, second) {
  if (first === null || second === null || first === undefined || second === undefined) {
    return null;
  }
  const raw = Math.abs(first - second) % 360;
  return raw > 180 ? 360 - raw : raw;
}

/** The pairs every resolved theme must satisfy, with their floors. */
const TEXT_PAIRS = [
  ['--foreground', '--background'],
  ['--foreground', '--card'],
  ['--muted-foreground', '--background'],
  ['--muted-foreground', '--card'],
  ['--primary-text', '--background'],
  ['--primary-text', '--card'],
];

/** Solid fills: the label on a filled control needs the text floor too. */
const FILL_PAIRS = [['--primary-foreground', '--primary'], ['--destructive-foreground', '--destructive']];

/** Control boundaries need >= 3:1 on every surface a control sits on. */
const CONTROL_PAIRS = [
  ['--input', '--background'],
  ['--input', '--card'],
  ['--input', '--popover'],
];

/** Semantic ink is measured on its own tint, composited over the card. */
const SEMANTIC_PAIRS = [
  ['--success-foreground', '--success-soft'],
  ['--info-foreground', '--info-soft'],
  ['--warning-foreground', '--warning-soft'],
  ['--destructive-soft-foreground', '--destructive-soft'],
];

const SEMANTIC_ROLES = ['success', 'info', 'warning', 'destructive'];

function pairCheck(name, foreground, background, floor, tokens) {
  const fg = parseColor(tokens[foreground]);
  const bgRaw = parseColor(tokens[background]);
  if (!fg || !bgRaw) {
    return { name, actual: null, floor, pass: false, detail: `${foreground} or ${background} unresolved` };
  }
  const bg = bgRaw.a < 1 ? compositeColor(bgRaw, parseColor(tokens['--card']) ?? { r: 255, g: 255, b: 255, a: 1 }) : bgRaw;
  const ink = fg.a < 1 ? compositeColor(fg, bg) : fg;
  const actual = Number(contrastRatio(ink, bg).toFixed(2));
  return { name, actual, floor, pass: actual >= floor, detail: `${foreground} on ${background}` };
}

/**
 * Judges one resolved token map (keys include the leading `--`).
 *
 * `opts.mode` decides the popover floor: in **dark** mode elevation is the only
 * cue, so card and popover must differ in luminance; in **light** mode a menu is
 * separated by its 1px border + shadow (DESIGN_SPEC §2), and forcing a luminance
 * step would only make the surface muddy. The background/card separation is
 * required in both modes.
 *
 * Returns `{ pass, checks, failures }` — `failures` is the failed check names.
 */
export function evaluateThemeTokens(tokens, opts = {}) {
  const mode = opts.mode === 'light' ? 'light' : 'dark';
  const checks = [];

  for (const [fg, bg] of TEXT_PAIRS) {
    checks.push(pairCheck(`text:${fg}/${bg}`, fg, bg, TEXT_FLOOR, tokens));
  }
  for (const [fg, bg] of FILL_PAIRS) {
    checks.push(pairCheck(`fill:${fg}/${bg}`, fg, bg, TEXT_FLOOR, tokens));
  }
  for (const [fg, bg] of CONTROL_PAIRS) {
    checks.push(pairCheck(`control:${fg}/${bg}`, fg, bg, CONTROL_FLOOR, tokens));
  }
  for (const [fg, bg] of SEMANTIC_PAIRS) {
    checks.push(pairCheck(`semantic:${fg}/${bg}`, fg, bg, TEXT_FLOOR, tokens));
  }

  // P1-2 — the ladder is an ORDER, not just a ratio: a light theme whose card is darker than
  // the page (the owner's bug) still passes a symmetric `contrast >= 1` check, so assert the
  // direction explicitly on relative luminance, and never let the popover sink below the card.
  const luminanceOf = (name) => {
    const parsed = parseColor(tokens[name]);
    return parsed ? relativeLuminance(parsed) : null;
  };
  const backgroundLuminance = luminanceOf('--background');
  const cardLuminance = luminanceOf('--card');
  const popoverLuminance = luminanceOf('--popover');
  checks.push({
    name: 'elevation:background<card',
    actual:
      backgroundLuminance === null || cardLuminance === null
        ? null
        : Number((cardLuminance - backgroundLuminance).toFixed(4)),
    floor: ELEVATION_STEP,
    pass:
      backgroundLuminance !== null &&
      cardLuminance !== null &&
      cardLuminance - backgroundLuminance >= ELEVATION_STEP,
    detail: 'the card must be lighter than the page canvas in every mode',
  });
  checks.push({
    name: 'elevation:card<=popover',
    actual:
      cardLuminance === null || popoverLuminance === null
        ? null
        : Number((popoverLuminance - cardLuminance).toFixed(4)),
    floor: 0,
    pass:
      cardLuminance !== null && popoverLuminance !== null && popoverLuminance >= cardLuminance - 1e-6,
    detail: 'the popover must never sit below the card',
  });
  // D-1 — `--border` is a decorative separator (WCAG 1.4.11-exempt); `--input` carries the 3:1
  // control floor above. It must still be perceivable against the card it outlines.
  checks.push({
    name: 'border:--border/--card',
    actual: (() => {
      const ratio = contrastRatio(tokens['--border'], tokens['--card']);
      return ratio === null ? null : Number(ratio.toFixed(2));
    })(),
    floor: BORDER_FLOOR,
    pass: (() => {
      const ratio = contrastRatio(tokens['--border'], tokens['--card']);
      return ratio !== null && ratio >= BORDER_FLOOR;
    })(),
    detail: 'card borders must be visible on the card surface (decorative floor)',
  });

  const levels = ['--background', '--card', '--popover'];
  for (let index = 0; index < levels.length - 1; index += 1) {
    const lower = levels[index];
    const upper = levels[index + 1];
    const ratio = contrastRatio(tokens[lower], tokens[upper]);
    const floor = index === 0 ? SURFACE_FLOOR : mode === 'dark' ? POPOVER_FLOOR : 1;
    checks.push({
      name: `surface:${lower}/${upper}`,
      actual: ratio === null ? null : Number(ratio.toFixed(3)),
      floor,
      pass: ratio !== null && ratio >= floor,
      detail: 'adjacent elevation levels must be visibly separated',
    });
  }

  const accentHue = hueOf(tokens['--primary']);
  for (const role of SEMANTIC_ROLES) {
    const inkToken = role === 'destructive' ? '--destructive-soft-foreground' : `--${role}-foreground`;
    const roleHue = hueOf(tokens[inkToken]);
    const distance = hueDistance(accentHue, roleHue);
    checks.push({
      name: `hue:${role}`,
      actual: distance === null ? null : Number(distance.toFixed(1)),
      floor: HUE_FLOOR,
      pass: distance !== null && distance >= HUE_FLOOR,
      detail: 'status role must not collide with the accent hue',
    });
  }

  const failures = checks.filter((check) => !check.pass).map((check) => check.name);
  return { pass: failures.length === 0, checks, failures };
}

/** The token names a resolved theme is expected to carry. */
export const THEME_TOKEN_NAMES = [
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--muted',
  '--muted-foreground',
  '--border',
  '--input',
  '--ring',
  '--primary',
  '--primary-foreground',
  '--primary-text',
  '--primary-soft',
  '--primary-soft-foreground',
  '--success-foreground',
  '--success-soft',
  '--warning-foreground',
  '--warning-soft',
  '--info-foreground',
  '--info-soft',
  '--destructive',
  '--destructive-foreground',
  '--destructive-soft',
  '--destructive-soft-foreground',
];
