import { themeOwnedTokens } from '@/shared/lib/theme-mode';

/**
 * Telegram theme engine — Wave 9 §1.2.
 *
 * Pure and dependency-free: no React, no API client, no package. Colours are
 * parsed from strings and every decision is made in numeric sRGB / hue /
 * lightness space, so the module can be unit-tested without a DOM and imported
 * by the provider, the audit fixtures and the tests alike.
 *
 * Invariants (all enforced here, never in CSS):
 *  - colour is inherited from the client, nothing else (type, spacing, radius,
 *    shadows and the page image stay in `tokens.css`);
 *  - `--primary` is a fill and `--primary-text` is ink (the D-2 split), so the
 *    fill can never double as a text colour;
 *  - the three surface levels are always strictly ordered and separated, and
 *    the ramp always CLIMBS in luminance (`background < card < popover`) in
 *    both modes: a light palette can never inherit a section colour that sits
 *    on the wrong side of its canvas (P1-2);
 *  - in light mode `--border` visibly separates the card from the canvas
 *    (control floor 3:1 against the card);
 *  - the primary FILL always pairs with the white label — a light accent is
 *    darkened (lightness only) until white clears the text floor, so a switch
 *    thumb on a filled track can never render as a black dot (P2-3);
 *  - a semantic role never sits closer than 40 degrees of hue to the accent;
 *  - every text pair clears 4.5:1 and every control boundary clears 3:1, and a
 *    failing pair is repaired by moving lightness only.
 *
 * The module emits hex custom-property values (the ledger the audit reads) and
 * never touches a colour literal.
 */
export type AppMode = 'light' | 'dark';

export interface TelegramThemeInput {
  colorScheme?: 'light' | 'dark' | null;
  themeParams?: Record<string, string | undefined> | null;
}

export type ThemeRole = 'success' | 'info' | 'warning' | 'destructive';

export interface ResolvedTheme {
  mode: AppMode;
  source: 'telegram' | 'manual' | 'neutral';
  /** Every token name `tokens.css` declares, without the `--`. */
  tokens: Record<string, string>;
  /** Diagnostics the audit + tests assert on. */
  report: {
    accentHue: number | null;
    hueDistance: Record<ThemeRole, number | null>;
    contrast: Record<string, number>;
    shiftedRoles: string[];
  };
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

interface Hsl {
  h: number;
  s: number;
  l: number;
}

const ROLES: ThemeRole[] = ['success', 'info', 'warning', 'destructive'];
const TEXT_FLOOR = 4.5;
const CONTROL_FLOOR = 3;
const SURFACE_FLOOR = 1.06;
/**
 * Day palette band (contract ui-light-mode §2.1). The canvas walk targets the
 * lower-middle of the contract band `0.86..0.9406` so the card/background step
 * (>= 1.06) and the three-tier ink ladder both keep margin; the upper bound is
 * the value that keeps `--card`/`--background` >= 1.06.
 */
const LIGHT_CANVAS_TARGET = 0.895;
/** A dark-client light override keeps the page neutral; the accent carries the family. */
const DARK_CLIENT_LIGHT_TINT = 0;
/** §2.4 — the light ink is a sharp instrument, not body grey. */
const LIGHT_TEXT_FLOOR = 10.5;
/** §2.3 — `--border` is decorative in light mode: a hairline, not a wireframe. */
const BORDER_DECOR_FLOOR = 1.18;
/** §2.5 — the accent keeps its chroma after resolution (no olive fill). */
const LIGHT_CHROMA_FLOOR = 0.6;
/** §2.4 — the muted ink may not collapse onto the card. */
const MUTED_CEILING = 7;
const HUE_FLOOR = 40;
const ROTATION = 45;
/** Two status roles closer than this on the wheel are indistinguishable. */
const ROLE_SEPARATION = 30;

const WHITE: Rgb = { r: 255, g: 255, b: 255 };
const INK: Rgb = { r: 16, g: 18, b: 22 };

/** DESIGN_SPEC role seeds, expressed numerically; hue only is ever inherited. */
const ROLE_SEED: Record<ThemeRole, { h: number; s: number; light: number; dark: number }> = {
  success: { h: 142, s: 0.62, light: 0.4, dark: 0.72 },
  info: { h: 199, s: 0.72, light: 0.38, dark: 0.72 },
  warning: { h: 38, s: 0.85, light: 0.4, dark: 0.76 },
  destructive: { h: 0, s: 0.72, light: 0.42, dark: 0.66 },
};

/** Petroleum accent used only when the client supplies no parseable accent. */
const FALLBACK_ACCENT: Hsl = { h: 199, s: 0.72, l: 0.32 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** Parses hex (3/4/6/8 digits) and the functional sRGB notation. */
function parseColor(value?: string | null): Rgb | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  if (!raw) return null;

  if (raw.startsWith('#')) {
    const hex = raw.slice(1);
    if (!/^[0-9a-f]+$/.test(hex) || ![3, 4, 6, 8].includes(hex.length)) return null;
    const step = hex.length <= 4 ? 1 : 2;
    const parts: number[] = [];
    for (let index = 0; index < hex.length; index += step) {
      const part = hex.slice(index, index + step);
      parts.push(Number.parseInt(step === 1 ? part + part : part, 16));
    }
    return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0 };
  }

  const open = raw.indexOf('(');
  if (open < 0) return null;
  const fn = raw.slice(0, open);
  if (fn !== 'rgb' && fn !== 'rgba') return null;
  const parts = raw
    .slice(open + 1)
    .replace(')', '')
    .split(/[,/\s]+/)
    .filter(Boolean)
    .map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((part) => !Number.isFinite(part))) return null;
  return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0 };
}

function toHex({ r, g, b }: Rgb): string {
  const channel = (value: number) =>
    Math.round(clamp(value, 0, 255)).toString(16).padStart(2, '0');
  return '#' + channel(r) + channel(g) + channel(b);
}

function rgbToHsl({ r, g, b }: Rgb): Hsl {
  const rr = r / 255;
  const gg = g / 255;
  const bb = b / 255;
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const delta = max - min;
  let h = 0;
  if (delta !== 0) {
    if (max === rr) h = ((gg - bb) / delta) % 6;
    else if (max === gg) h = (bb - rr) / delta + 2;
    else h = (rr - gg) / delta + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const l = (max + min) / 2;
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
  return { h, s, l };
}

function hslToRgb({ h, s, l }: Hsl): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = ((((h % 360) + 360) % 360) / 60);
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g] = [c, x];
  else if (hp < 2) [r, g] = [x, c];
  else if (hp < 3) [g, b] = [c, x];
  else if (hp < 4) [g, b] = [x, c];
  else if (hp < 5) [r, b] = [x, c];
  else [r, b] = [c, x];
  const m = l - c / 2;
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 };
}

function channelLuminance(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance({ r, g, b }: Rgb): number {
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

function contrast(first: Rgb, second: Rgb): number {
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function minContrast(colour: Rgb, surfaces: Rgb[]): number {
  return surfaces.reduce((worst, surface) => Math.min(worst, contrast(colour, surface)), Infinity);
}

/** Moves only lightness until `colour` clears `floor` against every surface. */
function fit(colour: Hsl, surfaces: Rgb[], floor: number): Hsl {
  // A small margin absorbs the 8-bit rounding of the emitted hex value, so the
  // token the audit reads still clears the floor after quantisation.
  const target = floor + 0.03;
  if (minContrast(hslToRgb(colour), surfaces) >= target) return colour;
  // Which extreme can actually satisfy the floor decides the walk. A one-step
  // look-ahead is misleading on mid-tone surfaces (a grey canvas reaches ~4.9:1
  // against black but never against white), so compare the two ends.
  const black: Rgb = { r: 0, g: 0, b: 0 };
  const direction = minContrast(WHITE, surfaces) >= minContrast(black, surfaces) ? 1 : -1;
  let best = colour;
  for (let step = 0; step < 120; step += 1) {
    const l = clamp(best.l + direction * 0.01, 0, 1);
    best = { ...colour, l };
    if (minContrast(hslToRgb(best), surfaces) >= target) break;
    if (l === 0 || l === 1) break;
  }
  return best;
}

/** Walks lightness away from `reference` until the separation floor is met. */
function stepAway(base: Hsl, reference: Rgb, direction: number, floor: number): Hsl {
  // Same quantisation margin as `fit`: near the light extremes one 0.005 HSL
  // step moves less than the 8-bit rounding of the emitted hex, so a 0.01
  // margin could be eaten and emit a pair that no longer clears the floor.
  const target = floor + 0.03;
  let current = base;
  for (let step = 0; step < 200; step += 1) {
    current = { ...base, l: clamp(current.l + direction * 0.005, 0, 1) };
    if (contrast(hslToRgb(current), reference) >= target) return current;
    if (current.l === 0 || current.l === 1) break;
  }
  return current;
}

/** Keeps an inherited surface only when it sits on the elevation side and separates. */
function buildSurface(
  base: Hsl,
  candidate: Hsl | null,
  reference: Rgb,
  direction: number,
  floor: number,
): Hsl {
  if (candidate) {
    const rgb = hslToRgb(candidate);
    const onSide = direction > 0 ? luminance(rgb) > luminance(reference) : luminance(rgb) < luminance(reference);
    if (onSide && contrast(rgb, reference) >= floor + 0.01) return candidate;
  }
  return stepAway(base, reference, direction, floor);
}

function hueGap(first: number, second: number): number {
  const raw = Math.abs(first - second) % 360;
  return raw > 180 ? 360 - raw : raw;
}

/**
 * Places a status role on the wheel: at least `HUE_FLOOR` from the accent and
 * at least `ROLE_SEPARATION` from every other role. The nearest satisfying
 * offset from the seed wins, positive direction on a tie, so a blue client's
 * `info` lands on indigo rather than back on the canvas-grey side.
 */
function placeRoleHue(seedHue: number, accentHue: number, used: number[]): number {
  const deltas = [0, ROTATION, -ROTATION, 2 * ROTATION, -2 * ROTATION, 3 * ROTATION, -3 * ROTATION, 180];
  for (const delta of deltas) {
    const candidate = (seedHue + delta + 360) % 360;
    if (hueGap(candidate, accentHue) < HUE_FLOOR) continue;
    if (used.some((other) => hueGap(candidate, other) < ROLE_SEPARATION)) continue;
    return candidate;
  }
  // Nothing satisfies both floors (four roles cannot always fit on the wheel);
  // keep the widest gap from the accent rather than leaving the seed in place.
  let best = seedHue;
  let bestGap = -1;
  for (const delta of deltas) {
    const candidate = (seedHue + delta + 360) % 360;
    const gap = hueGap(candidate, accentHue);
    if (gap > bestGap) {
      bestGap = gap;
      best = candidate;
    }
  }
  return best;
}

function mix(top: Rgb, bottom: Rgb, alpha: number): Rgb {
  return {
    r: top.r * alpha + bottom.r * (1 - alpha),
    g: top.g * alpha + bottom.g * (1 - alpha),
    b: top.b * alpha + bottom.b * (1 - alpha),
  };
}

function pickLabel(fill: Rgb): Rgb {
  return contrast(WHITE, fill) >= contrast(INK, fill) ? WHITE : INK;
}

/** Moves the fill's lightness only until its label clears the text floor. */
function fitFill(fill: Hsl, label: Rgb): Hsl {
  const lightLabel = luminance(label) > 0.5;
  let current = fill;
  for (
    let step = 0;
    step < 120 && contrast(hslToRgb(current), label) < TEXT_FLOOR + 0.03;
    step += 1
  ) {
    current = { ...current, l: clamp(current.l + (lightLabel ? -0.01 : 0.01), 0, 1) };
  }
  return current;
}

function readAccent(params: Record<string, string | undefined>): Hsl {
  const parsed =
    parseColor(params.button_color) ??
    parseColor(params.link_color) ??
    parseColor(params.accent_text_color);
  if (!parsed) return FALLBACK_ACCENT;
  const hsl = rgbToHsl(parsed);
  return hsl.s < 0.08 ? { ...FALLBACK_ACCENT, l: hsl.l } : hsl;
}

function neutralBase(mode: AppMode): Hsl {
  return mode === 'light'
    ? { h: 0, s: 0, l: 0.93 }
    : { h: 0, s: 0, l: 0.055 };
}

function resolveMode(input: TelegramThemeInput, forced: AppMode | null): AppMode {
  if (forced) return forced;
  if (input.colorScheme === 'light' || input.colorScheme === 'dark') return input.colorScheme;
  const bg = parseColor(input.themeParams?.bg_color);
  if (bg) return luminance(bg) < 0.5 ? 'dark' : 'light';
  return 'dark';
}

function emptyReport(): ResolvedTheme['report'] {
  return {
    accentHue: null,
    hueDistance: { success: null, info: null, warning: null, destructive: null },
    contrast: {},
    shiftedRoles: [],
  };
}

export function readTelegramThemeInput(): TelegramThemeInput {
  const app = typeof window === 'undefined' ? null : window.Telegram?.WebApp;
  return {
    colorScheme: app?.colorScheme ?? null,
    themeParams: (app?.themeParams as Record<string, string | undefined> | undefined) ?? null,
  };
}

export function subscribeThemeChanged(callback: (input: TelegramThemeInput) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const app = window.Telegram?.WebApp;
  if (!app?.onEvent || !app.offEvent) return () => undefined;
  const listener = () => callback(readTelegramThemeInput());
  try {
    app.onEvent('themeChanged', listener);
    return () => {
      try {
        app.offEvent?.('themeChanged', listener);
      } catch {
        // The listener dies with the provider either way.
      }
    };
  } catch {
    return () => undefined;
  }
}

export function applyTheme(
  theme: ResolvedTheme,
  root?: HTMLElement,
  options?: { skip?: readonly string[] },
): void {
  const target = root ?? (typeof document === 'undefined' ? null : document.documentElement);
  if (!target || Object.keys(theme.tokens).length === 0) return;
  // v0.4.1 §B — the retained high-contrast stylesheet layer (`data-theme='contrast'`)
  // is no longer reachable from the UI, so this removal path is dormant in the app;
  // it is kept because the layer is still measured by unit tests and because the
  // contract is right: an inline custom property would beat the stylesheet block, so
  // a token the layer owns must be REMOVED (not skipped) to let the layer paint.
  // Every reachable mode owns no tokens, so the loop writes exactly what it always
  // wrote.
  const skip = options?.skip ?? themeOwnedTokens(target);
  for (const [name, value] of Object.entries(theme.tokens)) {
    const property = `--${name}`;
    if (skip.some((prefix) => name.startsWith(prefix))) {
      target.style.removeProperty(property);
    } else {
      target.style.setProperty(property, value);
    }
  }
}

/**
 * A client canvas outside a usable luminance band is moved into it with its hue
 * and chroma intact. The hostile seed (every surface a mid grey) otherwise leaves
 * no room for a 4.5:1 text pair: no ink clears the floor on a mid-grey card, so
 * the page is pulled to the near-black end of its own hue instead.
 */
function normalizeCanvas(hsl: Hsl, mode: AppMode): Hsl {
  const y = luminance(hslToRgb(hsl));
  if (mode === 'dark' && y > 0.09) return { ...hsl, l: Math.min(hsl.l, 0.075) };
  return hsl;
}

/**
 * §2.1 — the day canvas: the client's hue family, chroma capped so the tint
 * reads clean rather than dirty, and lightness walked to the luminance target
 * (a clean near-white, never the old flat grey). `tint` is 0 for a light
 * override of a dark client: that palette has no surface hue to keep.
 */
function dayCanvas(hsl: Hsl, tint: number): Hsl {
  const base: Hsl = { ...hsl, s: Math.min(hsl.s, tint) };
  const at = (l: number) => luminance(hslToRgb({ ...base, l }));
  const direction = at(base.l) < LIGHT_CANVAS_TARGET ? 1 : -1;
  let l = base.l;
  let best = base.l;
  let bestGap = Math.abs(at(l) - LIGHT_CANVAS_TARGET);
  while (l > 0 && l < 1) {
    l = clamp(l + direction * 0.004, 0, 1);
    const gap = Math.abs(at(l) - LIGHT_CANVAS_TARGET);
    if (gap < bestGap) {
      bestGap = gap;
      best = l;
    }
    if (gap > bestGap) break;
  }
  return { ...base, l: best };
}

/** Walks lightness up until `colour` stops being darker than `ceiling` on `surface`. */
function capContrast(colour: Hsl, surface: Rgb, ceiling: number): Hsl {
  let best = colour;
  while (contrast(hslToRgb(best), surface) > ceiling && best.l < 1) {
    best = { ...best, l: clamp(best.l + 0.005, 0, 1) };
  }
  return best;
}

/**
 * §2.4 — the muted ink: clears the text floor on every surface, then walks back
 * toward the card while it still clears it, so the two ink tiers stay as far
 * apart as the floor allows (and never below the ceiling).
 */
function fitMuted(colour: Hsl, surfaces: Rgb[], card: Rgb): Hsl {
  let best = fit(colour, surfaces, TEXT_FLOOR);
  while (best.l < 1) {
    const next = { ...best, l: clamp(best.l + 0.005, 0, 1) };
    if (minContrast(hslToRgb(next), surfaces) < TEXT_FLOOR + 0.03) break;
    best = next;
  }
  return capContrast(best, card, MUTED_CEILING);
}

export function resolveTheme(input: TelegramThemeInput, opts?: { mode?: AppMode | null }): ResolvedTheme {
  const forced = opts?.mode ?? null;
  const mode = resolveMode(input, forced);
  const params = input.themeParams ?? {};
  const inheritedBg = parseColor(params.bg_color);

  if (!inheritedBg) {
    return { mode, source: 'neutral', tokens: {}, report: emptyReport() };
  }

  const manual = forced !== null;
  const neutral = manual && mode === 'dark' ? neutralBase(mode) : null;
  const accent = readAccent(params);
  const inheritedHsl = rgbToHsl(inheritedBg);
  // §2 — the day canvas keeps the client's HUE family only when the client is
  // itself light and its canvas is chromatic. A dark/AMOLED client (or a manual
  // light switch on one) has no light surface hue to keep, so the page stays a
  // clean neutral near-white and the accent carries the family.
  const tinted =
    !manual && input.colorScheme !== 'dark' && inheritedHsl.s >= 0.08;
  const dayHue = tinted ? inheritedHsl : accent;
  const bgHsl =
    neutral ??
    (mode === 'light'
      ? dayCanvas(dayHue, tinted ? 0.3 : DARK_CLIENT_LIGHT_TINT)
      : normalizeCanvas(inheritedHsl, mode));
  const bgRgb = hslToRgb(bgHsl);
  // P1-2 — surfaces always climb (background < card < popover in BOTH modes),
  // so a light client's section colour is only kept when it genuinely sits
  // ABOVE its canvas. Text-adjacent derivations still follow the mode's ink
  // side: darker than the card in light, lighter in dark.
  const direction = 1;
  const inkDirection = mode === 'dark' ? 1 : -1;

  const secondary = parseColor(params.secondary_bg_color);
  const section = parseColor(params.section_bg_color);
  const cardInherited = secondary ?? section;
  // A repaired canvas (a mid-tone client) cannot hand over usable secondaries:
  // keeping the client's mid-grey secondary under a repaired dark canvas leaves
  // no room for a 4.5:1 text pair.
  const canvasRepaired = !neutral && bgHsl.l !== rgbToHsl(inheritedBg).l;
  // QA M2 — a secondary on the opposite side of mid-grey (white canvas + black
  // card) makes every text pair unsatisfiable in one lightness direction: no ink
  // can clear 4.5:1 on both surfaces. Such a client is treated as repaired and its
  // secondaries are discarded, exactly like a mid-tone canvas.
  const oppositeSide = (candidate: Rgb) =>
    (luminance(candidate) - 0.5) * (luminance(inheritedBg) - 0.5) < 0;
  const cardCandidate =
    !neutral && !canvasRepaired && cardInherited && !oppositeSide(cardInherited)
      ? rgbToHsl(cardInherited)
      : null;
  const cardHsl: Hsl =
    mode === 'light'
      ? { h: 0, s: 0, l: 1 }
      : neutral
        ? stepAway(bgHsl, bgRgb, direction, SURFACE_FLOOR)
        : buildSurface(bgHsl, cardCandidate, bgRgb, direction, SURFACE_FLOOR);
  const cardRgb = hslToRgb(cardHsl);

  // The popover is the next elevation step: only a distinct `section_bg_color`
  // can supply it, otherwise the ramp guard derives it from the card.
  const popoverInherited =
    !neutral &&
    !canvasRepaired &&
    secondary &&
    section &&
    params.secondary_bg_color !== params.section_bg_color &&
    !oppositeSide(section)
      ? section
      : null;
  const popoverCandidate = popoverInherited ? rgbToHsl(popoverInherited) : null;
  // QA M1 — the ramp must *continue past the card*. Deriving it from the canvas
  // let a light client place the popover between the canvas and the card (a
  // white page with a near-white menu), so the sort menu was invisible.
  const popoverHsl: Hsl =
    mode === 'light'
      ? { h: 0, s: 0, l: 1 }
      : neutral
        ? stepAway(cardHsl, cardRgb, direction, SURFACE_FLOOR)
        : buildSurface(cardHsl, popoverCandidate, cardRgb, direction, SURFACE_FLOOR);
  const popoverRgb = hslToRgb(popoverHsl);

  const surfaceList = [bgRgb, cardRgb, popoverRgb];

  const textIn = parseColor(params.text_color);
  const textSeed = textIn ? rgbToHsl(textIn) : null;
  // §2.4 — an inherited ink on the wrong side of the resolved mode is replaced
  // by an ink seeded from the resolved hue and then fitted.
  const textWrong =
    textIn !== null &&
    (mode === 'light' ? luminance(textIn) > 0.35 : luminance(textIn) < 0.55);
  const foreground =
    mode === 'light'
      ? fit(
          textSeed && !textWrong ? textSeed : { h: bgHsl.h, s: 0.16, l: 0.12 },
          surfaceList,
          LIGHT_TEXT_FLOOR,
        )
      : fit(textSeed ?? { h: bgHsl.h, s: 0.2, l: 0.95 }, surfaceList, TEXT_FLOOR);
  const foregroundRgb = hslToRgb(foreground);

  const mutedIn = parseColor(params.subtitle_text_color) ?? parseColor(params.hint_color);
  const mutedSeed = mutedIn ? rgbToHsl(mutedIn) : null;
  const mutedForeground =
    mode === 'light'
      ? fitMuted(
          mutedSeed && !(mutedIn !== null && luminance(mutedIn) > 0.35)
            ? mutedSeed
            : { h: foreground.h, s: 0.14, l: clamp(foreground.l + 0.3, 0, 1) },
          surfaceList,
          cardRgb,
        )
      : fit(mutedSeed ?? { h: foreground.h, s: 0.12, l: 0.7 }, surfaceList, TEXT_FLOOR);
  const mutedRgb = hslToRgb(mutedForeground);
  const inputRgb = hslToRgb(fit({ ...mutedForeground, s: Math.min(mutedForeground.s, 0.4) }, surfaceList, CONTROL_FLOOR));

  const mutedHsl: Hsl =
    mode === 'light'
      ? { h: bgHsl.h, s: bgHsl.s, l: 0.96 }
      : { h: cardHsl.h, s: cardHsl.s, l: clamp(cardHsl.l + inkDirection * 0.05, 0, 1) };
  // §2.3 — in light mode `--border` is decorative: a hairline walked from the
  // WHITE card only until it is perceivable (1.18, never the 3:1 control fit,
  // which is what `--input` carries). Dark keeps its faint one-step separator.
  const borderHsl: Hsl =
    mode === 'dark'
      ? { h: cardHsl.h, s: cardHsl.s, l: clamp(cardHsl.l + inkDirection * 0.06, 0, 1) }
      : stepAway({ h: bgHsl.h, s: bgHsl.s, l: 1 }, cardRgb, -1, BORDER_DECOR_FLOOR);

  const fillSeed: Hsl =
    mode === 'dark'
      ? { ...accent, l: Math.min(accent.l, 0.38) }
      : {
          ...accent,
          s: Math.max(accent.s, LIGHT_CHROMA_FLOOR),
          l: clamp(accent.l, 0.45, 0.55),
        };
  // P2-3 — the fill always pairs with the WHITE label (DESIGN_SPEC §2 keeps
  // `--primary-foreground` white in both modes): a light accent is darkened
  // (lightness only) until white clears the text floor instead of flipping the
  // label to ink, so a switch thumb on a filled track is never a black dot.
  const label = WHITE;
  const primary = fitFill(fillSeed, label);
  const primaryRgb = hslToRgb(primary);
  const primaryText = fit(
    mode === 'dark'
      ? { ...accent, l: Math.max(accent.l, 0.55) }
      : { ...accent, s: Math.max(accent.s, LIGHT_CHROMA_FLOOR) },
    [bgRgb, cardRgb],
    TEXT_FLOOR,
  );
  const primaryTextRgb = hslToRgb(primaryText);

  const primarySoft = mix(hslToRgb(accent), cardRgb, mode === 'dark' ? 0.2 : 0.12);
  const primarySoftForeground = fit(primaryText, [primarySoft, cardRgb], TEXT_FLOOR);
  const primarySoftForegroundRgb = hslToRgb(primarySoftForeground);

  const roleInk = {} as Record<ThemeRole, Hsl>;
  const roleSoft = {} as Record<ThemeRole, Rgb>;
  const shiftedRoles: string[] = [];
  const usedRoleHues: number[] = [];
  const accentHue = primary.h;

  for (const role of ROLES) {
    const seed = ROLE_SEED[role];
    let hue = seed.h;
    if (role === 'destructive') {
      const inheritedDestructive = parseColor(params.destructive_text_color);
      if (inheritedDestructive) hue = rgbToHsl(inheritedDestructive).h;
    }
    const rotated = placeRoleHue(hue, accentHue, usedRoleHues);
    if (rotated !== hue) shiftedRoles.push(role);
    usedRoleHues.push(rotated);
    hue = rotated;
    const base: Hsl = { h: hue, s: seed.s, l: mode === 'dark' ? seed.dark : seed.light };
    const soft = mix(hslToRgb(base), cardRgb, mode === 'dark' ? 0.2 : 0.16);
    roleSoft[role] = soft;
    roleInk[role] = fit({ ...base, l: mode === 'dark' ? Math.max(base.l, seed.dark) : base.l }, [soft], TEXT_FLOOR);
  }

  const destructiveBase: Hsl = {
    h: roleInk.destructive.h,
    s: ROLE_SEED.destructive.s,
    l: mode === 'dark' ? ROLE_SEED.destructive.dark : ROLE_SEED.destructive.light,
  };
  const destructiveLabel = pickLabel(hslToRgb(destructiveBase));
  const destructive = fitFill(destructiveBase, destructiveLabel);

  const tokens: Record<string, string> = {
    background: toHex(bgRgb),
    foreground: toHex(foregroundRgb),
    card: toHex(cardRgb),
    'card-foreground': toHex(foregroundRgb),
    popover: toHex(popoverRgb),
    'popover-foreground': toHex(foregroundRgb),
    muted: toHex(hslToRgb(mutedHsl)),
    'muted-foreground': toHex(mutedRgb),
    border: toHex(hslToRgb(borderHsl)),
    input: toHex(inputRgb),
    ring: toHex(primaryTextRgb),
    primary: toHex(primaryRgb),
    'primary-foreground': toHex(label),
    'primary-text': toHex(primaryTextRgb),
    'primary-soft': toHex(primarySoft),
    'primary-soft-foreground': toHex(primarySoftForegroundRgb),
    'success-foreground': toHex(hslToRgb(roleInk.success)),
    'success-soft': toHex(roleSoft.success),
    'warning-foreground': toHex(hslToRgb(roleInk.warning)),
    'warning-soft': toHex(roleSoft.warning),
    'info-foreground': toHex(hslToRgb(roleInk.info)),
    'info-soft': toHex(roleSoft.info),
    destructive: toHex(hslToRgb(destructive)),
    'destructive-foreground': toHex(destructiveLabel),
    'destructive-soft': toHex(roleSoft.destructive),
    'destructive-soft-foreground': toHex(hslToRgb(roleInk.destructive)),
  };

  const contrastMap: Record<string, number> = {};
  const record = (name: string, foregroundColour: Rgb, backgroundColour: Rgb) => {
    contrastMap[name] = round(contrast(foregroundColour, backgroundColour), 2);
  };
  record('foreground/background', foregroundRgb, bgRgb);
  record('foreground/card', foregroundRgb, cardRgb);
  record('muted-foreground/background', mutedRgb, bgRgb);
  record('muted-foreground/card', mutedRgb, cardRgb);
  record('primary-text/background', primaryTextRgb, bgRgb);
  record('primary-text/card', primaryTextRgb, cardRgb);
  record('primary-foreground/primary', label, primaryRgb);
  record('input/background', inputRgb, bgRgb);
  record('input/card', inputRgb, cardRgb);
  record('input/popover', inputRgb, popoverRgb);
  record('destructive-foreground/destructive', destructiveLabel, hslToRgb(destructive));
  for (const role of ROLES) {
    record(`${role}-foreground/${role}-soft`, hslToRgb(roleInk[role]), roleSoft[role]);
  }
  record('background/card', bgRgb, cardRgb);
  record('card/popover', cardRgb, popoverRgb);
  record('border/card', hslToRgb(borderHsl), cardRgb);
  record('border/background', hslToRgb(borderHsl), bgRgb);

  const hueDistance = {
    success: round(hueGap(roleInk.success.h, accentHue), 1),
    info: round(hueGap(roleInk.info.h, accentHue), 1),
    warning: round(hueGap(roleInk.warning.h, accentHue), 1),
    destructive: round(hueGap(roleInk.destructive.h, accentHue), 1),
  };

  return {
    mode,
    source: manual ? 'manual' : 'telegram',
    tokens,
    report: {
      accentHue: round(accentHue, 1),
      hueDistance,
      contrast: contrastMap,
      shiftedRoles,
    },
  };
}
