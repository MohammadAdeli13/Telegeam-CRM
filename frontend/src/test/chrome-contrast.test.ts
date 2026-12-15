import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEME_MODES, type ThemeMode } from '@/shared/lib/theme-mode';

/**
 * ADR-0020 §2.1.4 / v0.4.1 §B — the Telegram chrome must be legible in both modes.
 *
 * `syncTelegramChromeColors` pushes two hex strings to the WebView: the header
 * (`setHeaderColor`) and the canvas (`setBackgroundColor`). Telegram paints its own
 * Back button and the ⋮ menu glyphs *on top of* the header and derives their colour
 * from it, so a header that equals the canvas — or that is white in light mode, where
 * Telegram expects a dark surface — makes the chrome disappear. v0.6.0 shipped
 * `--card` as the header, which is `#FFFFFF` in light mode: the white-on-white trap.
 *
 * This test pins the contract three ways:
 *
 *   1. the pre-paint fallback literals equal the tokens the stylesheet actually
 *      paints, per mode (no drift between `telegram.ts` and `tokens.css`);
 *   2. the header is never the canvas, it clears the WCAG 1.4.11 non-text floor
 *      between the bar and the canvas, and it carries its mode's `--primary-foreground`
 *      ink at the 4.5:1 text floor (the pair the design tokens promise);
 *   3. the light header is *not* white — the specific trap this change removes.
 *
 * v0.4.1 §B.2 retired the third mode, so the map lost its `contrast` entry: the app
 * can never again hand Telegram the `#56B4E9` / `#000000` chrome pair. The stylesheet
 * rows it read from stay parked and are still measured by `tokens-v2.test.ts`.
 */

const CSS = readFileSync(path.join(process.cwd(), 'src', 'styles', 'tokens.css'), 'utf8');

/**
 * The pre-paint literals live in `telegram.ts`, whose export surface is frozen by
 * `telegram-bridge.test.ts` (R2) — so they are read from the source here rather
 * than widening that surface with a test-only export.
 */
const TELEGRAM_SRC = readFileSync(
  path.join(process.cwd(), 'src', 'shared', 'lib', 'telegram.ts'),
  'utf8',
);

function pairFromSource(mode: ThemeMode): { header: string; background: string } {
  const match = new RegExp(
    `${mode}: \\{ header: '(#[0-9A-Fa-f]{6})', background: '(#[0-9A-Fa-f]{6})' \\}`,
  ).exec(TELEGRAM_SRC);
  if (!match) throw new Error(`telegram.ts declares no chrome fallback for ${mode}`);
  return { header: (match[1] as string).toUpperCase(), background: (match[2] as string).toUpperCase() };
}

const CHROME_FALLBACKS: Record<ThemeMode, { header: string; background: string }> = {
  light: pairFromSource('light'),
  dark: pairFromSource('dark'),
};

function block(selector: string): string {
  const start = CSS.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`tokens.css has no \`${selector}\` block`);
  const open = CSS.indexOf('{', start);
  const close = CSS.indexOf('}', open);
  return CSS.slice(open + 1, close);
}

function declared(selector: string, property: string): string {
  const match = new RegExp(`--${property}:\\s*([^;]+);`).exec(block(selector));
  if (!match) throw new Error(`\`${selector}\` does not declare --${property}`);
  return (match[1] ?? '').trim();
}

const LIGHT = ':root';
const DARK = '.dark';

/** The selector each mode's tokens live in. */
const SELECTOR: Record<ThemeMode, string> = {
  light: LIGHT,
  dark: DARK,
};

function rgb(value: string): [number, number, number] {
  const hexValue = value.replace('#', '').trim();
  const full =
    hexValue.length === 3
      ? hexValue
          .split('')
          .map((c) => c + c)
          .join('')
      : hexValue;
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`not a 6-digit hex colour: ${value}`);
  return [0, 2, 4].map((offset) => Number.parseInt(full.slice(offset, offset + 2), 16)) as [
    number,
    number,
    number,
  ];
}

function luminance([r, g, b]: [number, number, number]): number {
  const channel = (value: number) => {
    const v = value / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function ratio(a: string, b: string): number {
  const [high, low] = [luminance(rgb(a)), luminance(rgb(b))].sort((x, y) => y - x) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

const WHITE = '#FFFFFF';

describe('ADR-0020 §2.1.4 — Telegram chrome legibility in all three modes', () => {
  it('declares a fallback pair for every mode (no missing key)', () => {
    expect(Object.keys(CHROME_FALLBACKS).sort()).toEqual([...THEME_MODES].sort());
  });

  it.each(THEME_MODES)('%s — the pre-paint fallback equals the painted token', (mode: ThemeMode) => {
    const selector = SELECTOR[mode];
    expect(CHROME_FALLBACKS[mode].header, `${mode} header fallback drifted`).toBe(
      declared(selector, 'primary').toUpperCase(),
    );
    expect(CHROME_FALLBACKS[mode].background, `${mode} canvas fallback drifted`).toBe(
      declared(selector, 'background').toUpperCase(),
    );
  });

  it.each(THEME_MODES)('%s — the header is never the canvas', (mode: ThemeMode) => {
    const { header, background } = CHROME_FALLBACKS[mode];
    expect(header.toLowerCase()).not.toBe(background.toLowerCase());
    // Measured pair (see the pins below): a bar that is visibly separate from the
    // canvas, i.e. the WCAG 1.4.11 non-text floor, not an arbitrary epsilon.
    expect(ratio(header, background), `${mode} header canvas`).toBeGreaterThanOrEqual(3);
  });

  it('pins the measured header/canvas pairs (2 dp, from tokens.css)', () => {
    // light #124559 on #F4F7F5, dark #19768A on #0D1014.
    const measured = Object.fromEntries(
      THEME_MODES.map((mode) => [
        mode,
        Number(ratio(CHROME_FALLBACKS[mode].header, CHROME_FALLBACKS[mode].background).toFixed(2)),
      ]),
    );
    expect(measured).toEqual({ light: 9.63, dark: 3.63 });
  });

  it.each(THEME_MODES)('%s — the header carries its designed label ink', (mode: ThemeMode) => {
    // The chrome glyph colour is Telegram's, but the app's own ink on that fill is
    // `--primary-foreground` from the same mode — the pair the tokens promise.
    const ink = declared(SELECTOR[mode], 'primary-foreground');
    const { header } = CHROME_FALLBACKS[mode];
    expect(ratio(ink, header), `${mode} label on header`).toBeGreaterThanOrEqual(4.5);
  });

  it('pins the measured label pairs (2 dp, from tokens.css)', () => {
    const measured = Object.fromEntries(
      THEME_MODES.map((mode) => [
        mode,
        Number(ratio(declared(SELECTOR[mode], 'primary-foreground'), CHROME_FALLBACKS[mode].header).toFixed(2)),
      ]),
    );
    expect(measured).toEqual({ light: 10.39, dark: 5.25 });
  });

  it('light mode: the header is not white (the white-on-white trap is gone)', () => {
    const { header, background } = CHROME_FALLBACKS.light;
    expect(luminance(rgb(header)), 'the light header is still a white surface').toBeLessThan(0.5);
    expect(header.toUpperCase()).not.toBe('#FFFFFF');
    // The old trap: a `--card` header equals the light card surface.
    expect(header.toUpperCase()).not.toBe(WHITE);
    expect(background.toUpperCase()).toBe('#F4F7F5');
  });

  it('no retired chrome pair survives in the map (§B.2)', () => {
    // The retired mode's accent/canvas literals are gone from `telegram.ts`, so the
    // app cannot push a high-contrast chrome to the WebView even by accident.
    expect(TELEGRAM_SRC).not.toContain('#56B4E9');
    expect(Object.keys(CHROME_FALLBACKS).sort()).toEqual(['dark', 'light']);
  });
});
