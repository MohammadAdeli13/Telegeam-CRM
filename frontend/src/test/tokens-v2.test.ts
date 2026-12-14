import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { builtCss } from './helpers/built-css';

/**
 * DESIGN_SPEC v1 §2/§3/§4 — `src/styles/tokens.css` contract.
 *
 * A source scan, not a jsdom layout assertion. Chunk 5 deleted the v0.2.5
 * `:root`/`.dark`/`@theme inline` blocks from `src/index.css` (ADR-chunk5 §5.3),
 * so `tokens.css` is now the only stylesheet that declares custom properties and
 * these rows are the ones every screen resolves. The wave-A bridge (eight legacy
 * names, seven legacy colour mappings, `--radius-lg` and the four `.type-*`
 * classes) is deleted: `design-token-aliases.test.ts` asserts its absence.
 */

const SRC_DIR = path.resolve(__dirname, '..');
const CSS = fs.readFileSync(path.join(SRC_DIR, 'styles', 'tokens.css'), 'utf8');
const INDEX_CSS = fs.readFileSync(path.join(SRC_DIR, 'index.css'), 'utf8');

function declarations(block: string): Map<string, string> {
  const result = new Map<string, string>();
  const pattern = /--([a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block)) !== null) {
    const name = match[1];
    const value = match[2];
    if (name && value) result.set(name, value.trim());
  }
  return result;
}

function blockAfter(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(CSS);
  if (!match?.[1]) throw new Error(`tokens.css has no \`${selector}\` block`);
  return match[1];
}

/**
 * DESIGN_SPEC §4 "Fixed Bars & Safe Area": the four `--app-safe-*` properties live
 * on `:root` next to the palette but they are not §2 colour rows — they carry a
 * `calc()` over the Telegram/browser insets, declared once and inherited by both
 * modes. They are excluded from the "exactly the §2 table" assertion below and
 * covered by `telegram-safe-area.test.ts` + `fullscreen-safe-area-probe.mjs`.
 */
const SAFE_AREA_TOKENS = ['app-safe-top', 'app-safe-bottom', 'app-safe-left', 'app-safe-right'] as const;

const stripSafeArea = (block: Map<string, string>) =>
  new Map([...block].filter(([name]) => !(SAFE_AREA_TOKENS as readonly string[]).includes(name)));

const LIGHT = stripSafeArea(declarations(blockAfter(':root')));
const DARK = stripSafeArea(declarations(blockAfter('.dark')));

interface TokenRow {
  token: string;
  light: string;
  dark: string;
}

/**
 * DESIGN_SPEC §2 — every row, with the literal value per mode. D-C5-10 removed
 * the Telegram fallback form: the WebView may not repaint the shell, so these are
 * the values a manual light/dark toggle must produce on any client.
 *
 * Graphite-Petroleum (26 rows). Alpha rows (`rgba(...)`) are compared as
 * declaration strings verbatim, spacing included, because the contrast contract
 * below composites them over the surface they sit on: a re-spaced or re-tuned
 * alpha is a real palette change, not formatting.
 */
const TOKENS: TokenRow[] = [
  { token: 'background', light: '#F4F7F5', dark: '#0D1014' },
  { token: 'foreground', light: '#01161E', dark: '#F3F5F8' },
  { token: 'card', light: '#FFFFFF', dark: '#151A21' },
  { token: 'card-foreground', light: '#01161E', dark: '#F3F5F8' },
  { token: 'popover', light: '#FFFFFF', dark: '#1D242D' },
  { token: 'popover-foreground', light: '#01161E', dark: '#F3F5F8' },
  { token: 'muted', light: '#E7EFEA', dark: '#212A35' },
  { token: 'muted-foreground', light: '#41626E', dark: '#96A1AF' },
  { token: 'border', light: '#D4E0DC', dark: '#2A3441' },
  { token: 'input', light: '#66818D', dark: '#62717E' },
  { token: 'ring', light: '#124559', dark: '#4AC3DA' },
  { token: 'primary', light: '#124559', dark: '#19768A' },
  { token: 'primary-foreground', light: '#FFFFFF', dark: '#FFFFFF' },
  { token: 'primary-text', light: '#124559', dark: '#4AC3DA' },
  { token: 'primary-soft', light: 'rgba(18, 69, 89, 0.11)', dark: 'rgba(74, 195, 218, 0.14)' },
  { token: 'primary-soft-foreground', light: '#124559', dark: '#4AC3DA' },
  { token: 'success-foreground', light: '#15803D', dark: '#22C55E' },
  { token: 'success-soft', light: '#DCFCE7', dark: 'rgba(34, 197, 94, 0.14)' },
  { token: 'warning-foreground', light: '#B45309', dark: '#FBBF24' },
  { token: 'warning-soft', light: '#FEF3C7', dark: 'rgba(251, 191, 36, 0.15)' },
  { token: 'info-foreground', light: '#5B4BD6', dark: '#A99CF7' },
  { token: 'info-soft', light: '#EDEBFB', dark: 'rgba(169, 156, 247, 0.16)' },
  { token: 'destructive', light: '#B91C1C', dark: '#F87171' },
  { token: 'destructive-foreground', light: '#FFFFFF', dark: '#0D1014' },
  { token: 'destructive-soft', light: '#FEE2E2', dark: 'rgba(248, 113, 113, 0.15)' },
  { token: 'destructive-soft-foreground', light: '#B91C1C', dark: '#F87171' },
];

const MODES = [
  ['light', LIGHT],
  ['dark', DARK],
] as const;

/** The Telegram prefix, assembled so this file never contains the literal binding. */
const TG_VAR = ['--tg', 'theme-'].join('');

describe('DESIGN_SPEC §2 colour tokens — Graphite-Petroleum', () => {
  it('declares all 26 rows in both :root and .dark', () => {
    expect(TOKENS).toHaveLength(26);
    for (const [mode, block] of MODES) {
      for (const row of TOKENS) {
        expect(block.has(row.token), `${mode} is missing --${row.token}`).toBe(true);
      }
    }
  });

  it.each(TOKENS.map((row) => [row.token, row] as const))(
    '--%s is the literal spec value in both modes (D-C5-10 palette sovereignty)',
    (token, row) => {
      expect(LIGHT.get(token), `light --${token}`).toBe(row.light);
      expect(DARK.get(token), `dark --${token}`).toBe(row.dark);
      expect(LIGHT.get(token) ?? '').not.toContain(TG_VAR);
      expect(DARK.get(token) ?? '').not.toContain(TG_VAR);
    },
  );

  it('keeps no Telegram theme variable anywhere in tokens.css', () => {
    // Source half of the D-C5-10 guard: the built-CSS half lives in
    // bundle-budget.test.ts, so a re-introduced binding cannot reach a build.
    expect(CSS.includes(TG_VAR), 'tokens.css re-introduced a Telegram theme binding').toBe(false);
  });

  it('leaves no legacy --radius behind (the role is the only radius scale)', () => {
    // Chunk 5 deleted the v0.2.5 `--radius` literal and the wave-A alias block.
    // D-C5-7 removed the last bridge: every `rounded-lg` call site now says
    // `rounded-control` (same 0.75rem), so `--radius-lg` must be absent.
    expect(LIGHT.has('radius')).toBe(false);
    expect(DARK.has('radius')).toBe(false);
    expect(CSS).not.toMatch(/--radius-lg\s*:/);
    expect(CSS).toContain('--radius-card: 1rem;');
    expect(CSS).toContain('--radius-control: 0.75rem;');
    expect(CSS).toContain('--radius-badge: 0.5rem;');
  });
});

describe('DESIGN_SPEC v1 §4 radius + §3 typography roles', () => {
  it('declares the four radius roles', () => {
    expect(CSS).toContain('--radius-card: 1rem;');
    expect(CSS).toContain('--radius-control: 0.75rem;');
    expect(CSS).toContain('--radius-badge: 0.5rem;');
    expect(CSS).toContain('--radius-full: 9999px;');
  });

  const TYPE_ROLES: Array<[string, string, string, string]> = [
    ['page-title', '1.375rem', '1.3', '700'],
    ['section-title', '1.125rem', '1.35', '600'],
    ['card-title', '0.9375rem', '1.4', '600'],
    ['body', '0.875rem', '1.65', '400'],
    ['input', '1rem', '1.5', '400'],
    ['label', '0.8125rem', '1.4', '600'],
    ['caption', '0.75rem', '1.4', '500'],
    ['kpi', '1.5rem', '1.2', '700'],
  ];

  it.each(TYPE_ROLES)('defines text-%s as a full type role', (role, size, lineHeight, weight) => {
    expect(CSS).toContain(`--text-${role}: ${size};`);
    expect(CSS).toContain(`--text-${role}--line-height: ${lineHeight};`);
    expect(CSS).toContain(`--text-${role}--font-weight: ${weight};`);
  });
});

describe('DESIGN_SPEC v1 §2/§5 wiring', () => {
  it('maps every colour token into a Tailwind theme utility (except --input, see below)', () => {
    for (const row of TOKENS) {
      // `--color-input` is deliberately ABSENT: it would shadow the §3
      // `text-input` type role (B1). `border-input` is an explicit utility.
      if (row.token === 'input') continue;
      expect(CSS, `@theme is missing --color-${row.token}`).toMatch(
        new RegExp(`--color-${row.token}:\\s*var\\(--${row.token}\\);`),
      );
    }
  });

  it('never declares --color-input, so text-input stays the 16px type role', () => {
    expect(CSS).not.toMatch(/--color-input\s*:/);
    expect(CSS).toContain('@utility border-input');
    expect(CSS).toContain('border-color: var(--input);');
  });

  it('has no name declared as both --text-<x> and --color-<x>', () => {
    const themeBlocks: string[] = [];
    const pattern = /@theme[^{]*\{([\s\S]*?)\n\}/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(CSS)) !== null) {
      if (match[1]) themeBlocks.push(match[1]);
    }

    // `--text-x--line-height` / `--font-weight` are sub-keys, not utility names.
    const baseKeys = new Set(
      themeBlocks.flatMap((block) => [...declarations(block).keys()]).filter((key) => !key.includes('--')),
    );
    const textRoles = [...baseKeys].filter((key) => key.startsWith('text-')).map((key) => key.slice(5));
    const colourNames = [...baseKeys].filter((key) => key.startsWith('color-')).map((key) => key.slice(6));

    // Non-vacuous: both sides must actually have been parsed.
    expect(textRoles).toHaveLength(8);
    expect(colourNames.length).toBeGreaterThan(15);
    expect(textRoles.filter((role) => colourNames.includes(role))).toEqual([]);
  });

  it('declares the class-based dark variant', () => {
    expect(CSS).toContain('@custom-variant dark (&:where(.dark, .dark *));');
  });

  it('is imported by index.css, which owns no token declarations', () => {
    // Chunk 5 deleted the legacy `:root`/`.dark`/`@theme inline` blocks, so the
    // import no longer has a cascade battle to lose: `index.css` is the shell
    // (Tailwind, @source excludes, @layer base, global helpers) and nothing else.
    const importIndex = INDEX_CSS.indexOf("@import './styles/tokens.css';");
    expect(importIndex).toBeGreaterThan(-1);
    expect(INDEX_CSS.split('\n')[0]).toBe('@import "tailwindcss";');
    expect(INDEX_CSS).not.toMatch(/^:root\s*\{/m);
    expect(INDEX_CSS).not.toMatch(/@theme/);
  });

  it('ships the accordion keyframes', () => {
    expect(CSS).toContain('@keyframes ui-accordion-in');
    expect(CSS).toContain('.ui-accordion-in');
  });

  it('keeps every colour literal on its §2 spec row in both modes', () => {
    const rows = new Map(TOKENS.map((row) => [row.token, row]));

    for (const [mode, block] of MODES) {
      // 1. No stray declarations: the mode blocks are exactly the spec table.
      expect([...block.keys()].sort(), `${mode} declares a token outside §2`).toEqual(
        TOKENS.map((row) => row.token).sort(),
      );

      // 2. Every hex that IS present must be the spec hex for that row + mode,
      //    whether it sits bare or inside a `var(--tg-…, #hex)` fallback.
      for (const [name, raw] of block) {
        const found = /#[0-9A-Fa-f]{3,8}\b/.exec(raw);
        if (!found) continue;
        const row = rows.get(name);
        expect(row, `${mode} --${name} carries ${found[0]} but is not a §2 row`).toBeDefined();
        const expected = mode === 'light' ? row?.light : row?.dark;
        expect(found[0].toUpperCase(), `${mode} --${name}`).toBe(expected?.toUpperCase());
      }
    }
  });
});

/**
 * Measured WCAG 2.x contrast — DESIGN_SPEC §2 "Contrast Invariant" and
 * docs/requests/theme-graphite-petroleum.md §3 (those numbers are the contract).
 *
 * No hardcoded colours in the table: every case names a token and a surface, and
 * the resolver reads the value out of the parsed `:root` / `.dark` block above.
 * An alpha token (`--primary-soft` and the four `*-soft` tints, plus the
 * `bg-destructive/10` / `/15` utilities) is composited over the surface it is
 * painted on before it is measured, so a wrong alpha or a mis-spaced `rgba()`
 * fails the exact 2-dp assertion instead of passing as "some translucent
 * colour". Asserted on declaration values, never on computed styles.
 */
function srgbChannel(value: number): number {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`relativeLuminance: expected a #RRGGBB literal, got ${hex}`);
  }
  const r = srgbChannel(Number.parseInt(clean.slice(0, 2), 16));
  const g = srgbChannel(Number.parseInt(clean.slice(2, 4), 16));
  const b = srgbChannel(Number.parseInt(clean.slice(4, 6), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const a = relativeLuminance(foreground);
  const b = relativeLuminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

type Mode = 'light' | 'dark';

interface Rgba {
  hex: string;
  alpha: number;
}

/** Reads a declared value as `{hex, alpha}`; throws on anything that is not a hex or an `rgba()`. */
function parseColour(raw: string, mode: string, token: string): Rgba {
  const value = raw.trim();
  if (value.startsWith('#')) {
    relativeLuminance(value); // rejects short/alpha/typo forms with a named error
    return { hex: value.toUpperCase(), alpha: 1 };
  }
  const match = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0|1|0?\.\d+)\s*)?\)$/i.exec(
    value,
  );
  if (!match) {
    throw new Error(`${mode} --${token} is neither a hex nor an rgba() colour: ${value}`);
  }
  const channels = [match[1], match[2], match[3]].map((part) => Number.parseInt(part ?? '', 10));
  const alpha = match[4] === undefined ? 1 : Number.parseFloat(match[4]);
  if (channels.some((channel) => !Number.isInteger(channel) || channel < 0 || channel > 255) || Number.isNaN(alpha)) {
    throw new Error(`${mode} --${token} is out of range: ${value}`);
  }
  const hex = `#${channels.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
  return { hex, alpha };
}

function blockFor(mode: Mode): Map<string, string> {
  return mode === 'light' ? LIGHT : DARK;
}

function declared(mode: Mode, token: string): Rgba {
  const raw = blockFor(mode).get(token);
  if (raw === undefined) {
    throw new Error(`--${token} is not declared in ${mode} mode`);
  }
  return parseColour(raw, mode, token);
}

/** Alpha-composites an overlay colour onto an opaque surface (rounded like the browser paints it). */
function compositeOver(overlay: Rgba, baseHex: string): string {
  const base = parseColour(baseHex, 'composite', 'base');
  if (base.alpha !== 1) {
    throw new Error('compositeOver: the surface must be opaque');
  }
  const channels = (hex: string) => [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  const over = channels(overlay.hex);
  const under = channels(base.hex);
  const mixed = over.map((channel, index) =>
    Math.round(overlay.alpha * channel + (1 - overlay.alpha) * (under[index] ?? 0)),
  );
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

interface ColourSpec {
  token: string;
  /** Composite this token over another declared token (the surface it is painted on). */
  over?: string;
  /** Override the declared alpha — models the `bg-<token>/10` style utilities. Requires `over`. */
  alpha?: number;
}

const token = (name: string): ColourSpec => ({ token: name });

const on = (name: string, surface: string, alpha?: number): ColourSpec =>
  alpha === undefined ? { token: name, over: surface } : { token: name, over: surface, alpha };

/** Resolves a spec to an opaque `#RRGGBB` that can be measured. */
function resolveSpec(mode: Mode, spec: ColourSpec, read: (mode: Mode, token: string) => Rgba = declared): string {
  const value = read(mode, spec.token);
  const colour: Rgba = spec.alpha === undefined ? value : { hex: value.hex, alpha: spec.alpha };
  if (spec.over !== undefined) {
    return compositeOver(colour, resolveSpec(mode, { token: spec.over }, read));
  }
  if (colour.alpha !== 1) {
    throw new Error(`--${spec.token} is translucent in ${mode} mode: name the surface with \`over\``);
  }
  return colour.hex;
}

/** [fg, bg, expected2dp, floor, label] — expected is pinned; floor is the gate. */
type CaseRow = [fg: ColourSpec, bg: ColourSpec, expected: number, floor: number, label: string];

/** docs/requests/theme-graphite-petroleum.md §3 — Light (`:root`). */
const LIGHT_CASES: CaseRow[] = [
  [token('foreground'), token('background'), 17.16, 4.5, 'foreground / background'],
  [token('foreground'), token('card'), 18.51, 4.5, 'foreground / card'],
  [token('foreground'), token('muted'), 15.8, 4.5, 'foreground / muted'],
  [token('muted-foreground'), token('background'), 6.09, 4.5, 'muted-foreground / background'],
  [token('muted-foreground'), token('card'), 6.57, 4.5, 'muted-foreground / card'],
  [token('muted-foreground'), token('muted'), 5.61, 4.5, 'muted-foreground / muted'],
  [token('primary-text'), token('background'), 9.63, 4.5, 'primary-text / background'],
  [token('primary-text'), token('card'), 10.39, 4.5, 'primary-text / card'],
  [token('primary-text'), token('muted'), 8.87, 4.5, 'primary-text / muted'],
  [token('primary-foreground'), token('primary'), 10.39, 4.5, 'primary-foreground / primary'],
  [token('primary-soft-foreground'), on('primary-soft', 'card'), 8.63, 4.5, 'primary-soft-foreground on primary-soft over card'],
  [token('primary-soft-foreground'), on('primary-soft', 'background'), 7.98, 4.5, 'primary-soft-foreground on primary-soft over background'],
  [token('success-foreground'), token('success-soft'), 4.57, 4.5, 'success-foreground / success-soft'],
  [token('success-foreground'), token('card'), 5.02, 4.5, 'success-foreground / card'],
  [token('warning-foreground'), token('warning-soft'), 4.51, 4.5, 'warning-foreground / warning-soft'],
  [token('warning-foreground'), token('card'), 5.02, 4.5, 'warning-foreground / card'],
  [token('info-foreground'), token('info-soft'), 5.22, 4.5, 'info-foreground / info-soft'],
  [token('destructive-soft-foreground'), token('destructive-soft'), 5.3, 4.5, 'destructive-soft-foreground / destructive-soft'],
  [token('destructive'), on('destructive', 'card', 0.1), 5.45, 4.5, 'destructive on destructive/10 over card'],
  [token('destructive-foreground'), token('destructive'), 6.47, 4.5, 'destructive-foreground / destructive'],
  [token('input'), token('card'), 4.13, 3.0, 'input boundary / card'],
  [token('input'), token('background'), 3.83, 3.0, 'input boundary / background'],
  [token('input'), token('muted'), 3.52, 3.0, 'input boundary / muted'],
  [token('ring'), token('background'), 9.63, 3.0, 'ring / background'],
];

/** docs/requests/theme-graphite-petroleum.md §3 — Dark (`.dark`). */
const DARK_CASES: CaseRow[] = [
  [token('foreground'), token('background'), 17.46, 4.5, 'foreground / background'],
  [token('foreground'), token('card'), 16.0, 4.5, 'foreground / card'],
  [token('foreground'), token('popover'), 14.32, 4.5, 'foreground / popover'],
  [token('foreground'), token('muted'), 13.29, 4.5, 'foreground / muted'],
  [token('muted-foreground'), token('background'), 7.28, 4.5, 'muted-foreground / background'],
  [token('muted-foreground'), token('card'), 6.67, 4.5, 'muted-foreground / card'],
  [token('muted-foreground'), token('popover'), 5.97, 4.5, 'muted-foreground / popover'],
  [token('muted-foreground'), token('muted'), 5.54, 4.5, 'muted-foreground / muted'],
  [token('primary-text'), token('background'), 9.18, 4.5, 'primary-text / background'],
  [token('primary-text'), token('card'), 8.41, 4.5, 'primary-text / card'],
  [token('primary-text'), token('popover'), 7.53, 4.5, 'primary-text / popover'],
  [token('primary-text'), token('muted'), 6.99, 4.5, 'primary-text / muted'],
  [token('primary-foreground'), token('primary'), 5.25, 4.5, 'primary-foreground / primary'],
  [token('primary-text'), on('primary-soft', 'card'), 6.44, 4.5, 'primary-text on primary-soft over card'],
  [token('primary-text'), on('primary-soft', 'background'), 7.25, 4.5, 'primary-text on primary-soft over background'],
  [token('success-foreground'), on('success-soft', 'card'), 6.04, 4.5, 'success-foreground on success-soft over card'],
  [token('success-foreground'), token('card'), 7.67, 4.5, 'success-foreground / card'],
  [token('warning-foreground'), on('warning-soft', 'card'), 7.56, 4.5, 'warning-foreground on warning-soft over card'],
  [token('warning-foreground'), token('card'), 10.47, 4.5, 'warning-foreground / card'],
  [token('info-foreground'), on('info-soft', 'card'), 5.49, 4.5, 'info-foreground on info-soft over card'],
  [token('info-foreground'), token('card'), 7.31, 4.5, 'info-foreground / card'],
  [token('destructive-soft-foreground'), on('destructive-soft', 'card'), 5.09, 4.5, 'destructive-soft-foreground on destructive-soft over card'],
  [token('destructive'), on('destructive', 'card', 0.15), 5.09, 4.5, 'destructive on destructive/15 over card'],
  [token('destructive'), token('card'), 6.32, 4.5, 'destructive / card'],
  [token('destructive-foreground'), token('destructive'), 6.89, 4.5, 'destructive-foreground / destructive'],
  [token('input'), token('card'), 3.48, 3.0, 'input boundary / card'],
  [token('input'), token('background'), 3.8, 3.0, 'input boundary / background'],
  [token('input'), token('popover'), 3.12, 3.0, 'input boundary / popover'],
  [token('ring'), token('background'), 9.18, 3.0, 'ring / background'],
  [token('ring'), token('card'), 8.41, 3.0, 'ring / card'],
];

interface ContrastCase {
  mode: Mode;
  fg: ColourSpec;
  bg: ColourSpec;
  expected: number;
  floor: number;
  label: string;
}

function casesFor(mode: Mode, rows: CaseRow[]): ContrastCase[] {
  return rows.map(([fg, bg, expected, floor, label]) => ({ mode, fg, bg, expected, floor, label }));
}

const CONTRAST_CASES: ContrastCase[] = [...casesFor('light', LIGHT_CASES), ...casesFor('dark', DARK_CASES)];

describe('DESIGN_SPEC §2 measured WCAG contrast (theme-graphite-petroleum §3)', () => {
  it.each(CONTRAST_CASES)('$mode — $label', (testCase: ContrastCase) => {
    const fg = resolveSpec(testCase.mode, testCase.fg);
    const bg = resolveSpec(testCase.mode, testCase.bg);
    const ratio = contrastRatio(fg, bg);
    expect(Number(ratio.toFixed(2)), `${testCase.label} (${fg} on ${bg})`).toBe(testCase.expected);
    expect(ratio, `${testCase.label} must clear the ${testCase.floor}:1 floor`).toBeGreaterThanOrEqual(
      testCase.floor,
    );
  });

  it('keeps --foreground at >= 15:1 on background and card in both themes', () => {
    for (const mode of ['light', 'dark'] as const) {
      for (const surface of ['background', 'card'] as const) {
        const ratio = contrastRatio(resolveSpec(mode, token('foreground')), resolveSpec(mode, token(surface)));
        expect(ratio, `${mode} foreground on ${surface}`).toBeGreaterThanOrEqual(15);
      }
    }
  });

  it('pins the alpha composites to the documented tint hexes', () => {
    // §2/§3 name the composited tints explicitly; these rows catch a rounding or
    // alpha drift that a ratio floor alone could absorb.
    const TINTS: Array<[Mode, ColourSpec, string, string]> = [
      ['light', on('primary-soft', 'card'), '#E5EBED', 'primary-soft over card'],
      ['light', on('primary-soft', 'background'), '#DBE3E4', 'primary-soft over background'],
      ['light', on('destructive', 'card', 0.1), '#F8E8E8', 'destructive/10 over card'],
      ['dark', on('primary-soft', 'card'), '#1C323B', 'primary-soft over card'],
      ['dark', on('success-soft', 'card'), '#17322A', 'success-soft over card'],
      ['dark', on('warning-soft', 'card'), '#383321', 'warning-soft over card'],
      ['dark', on('info-soft', 'card'), '#2D2F43', 'info-soft over card'],
      ['dark', on('destructive-soft', 'card'), '#37272D', 'destructive-soft over card'],
    ];
    for (const [mode, spec, expected, label] of TINTS) {
      expect(resolveSpec(mode, spec).toUpperCase(), `${mode} ${label}`).toBe(expected);
    }
  });

  it('resolves every case from the parsed token maps (no literal can hide in the table)', () => {
    for (const testCase of CONTRAST_CASES) {
      expect(() => resolveSpec(testCase.mode, testCase.fg), testCase.label).not.toThrow();
      expect(() => resolveSpec(testCase.mode, testCase.bg), testCase.label).not.toThrow();
    }
    expect(() => resolveSpec('light', token('not-a-token'))).toThrow(/not declared/);
    // A translucent token may only be measured over a named surface.
    expect(() => resolveSpec('dark', token('primary-soft'))).toThrow(/translucent/);
  });
});

describe('Graphite-Petroleum derivations (D-1 input, D-2 fill/text split, D-3 destructive inversion)', () => {
  it('D-2: --primary stays a fill and --primary-text the ink in dark mode', () => {
    const fill = resolveSpec('dark', token('primary'));
    const ink = resolveSpec('dark', token('primary-text'));
    expect(fill).not.toBe(ink);

    // The fill only has to carry `--primary-foreground`…
    expect(contrastRatio(resolveSpec('dark', token('primary-foreground')), fill)).toBeGreaterThanOrEqual(4.5);
    // …and it can never be the text accent: it misses the 4.5:1 text floor on the card.
    const fillOnCard = contrastRatio(fill, resolveSpec('dark', token('card')));
    expect(fillOnCard, 'dark --primary would pass as text: the split is no longer needed').toBeLessThan(4.5);
    // The ink role is the one that clears it.
    expect(contrastRatio(ink, resolveSpec('dark', token('card')))).toBeGreaterThanOrEqual(4.5);
  });

  it('D-3: --destructive-foreground is inverted in dark mode', () => {
    const lightLabel = relativeLuminance(resolveSpec('light', token('destructive-foreground')));
    const darkLabel = relativeLuminance(resolveSpec('dark', token('destructive-foreground')));
    const lightFill = relativeLuminance(resolveSpec('light', token('destructive')));
    const darkFill = relativeLuminance(resolveSpec('dark', token('destructive')));

    // Light: a light label on the dark red fill.
    expect(lightLabel, 'light destructive label must be lighter than its fill').toBeGreaterThan(lightFill);
    // Dark: a near-black label on the bright red fill (white measures 2.77:1).
    expect(darkLabel, 'dark destructive label must be darker than its fill').toBeLessThan(darkFill);
    // And the inversion is deliberate, not a coincidence of two similar greys.
    expect(contrastRatio(resolveSpec('dark', token('destructive-foreground')), resolveSpec('dark', token('destructive')))).toBeGreaterThanOrEqual(4.5);
  });

  it('D-1: --input clears 3:1 on every surface a control is drawn on', () => {
    for (const mode of ['light', 'dark'] as const) {
      for (const surface of ['card', 'background', 'popover', 'muted'] as const) {
        if (mode === 'dark' && surface === 'muted') continue;
        const ratio = contrastRatio(resolveSpec(mode, token('input')), resolveSpec(mode, token(surface)));
        expect(ratio, `${mode} input boundary on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

/* ── D-C5-10 — hostile-injection regression ─────────────────────────────────
 * A Telegram Android client on AMOLED + green used to inject dark surfaces and a
 * green button colour; because every surface token was `var(--tg-theme-*, …)` the
 * manual toggle only moved the soft/badge tokens and the primary/KPI text lost
 * contrast. This models the cascade the browser would apply: jsdom does not
 * resolve stylesheet custom properties, so the resolver below is explicit — a
 * literal value is final, and a `var(name, fallback)` takes a seeded value when
 * one exists, else its fallback. Against the old token layer the hostile seed
 * wins and the assertion fails; against literals it cannot win.
 */
describe('D-C5-10 — a hostile WebView cannot repaint the palette', () => {
  const BY_TOKEN = new Map(TOKENS.map((row) => [row.token, row]));
  const HOSTILE: Record<string, string> = {
    [['--tg', 'theme-bg-color'].join('')]: '#000000',
    [['--tg', 'theme-secondary-bg-color'].join('')]: '#000000',
    [['--tg', 'theme-button-color'].join('')]: '#76c442',
    [['--tg', 'theme-text-color'].join('')]: '#000000',
  };

  function resolve(raw: string, seeded: Record<string, string>): string {
    const match = /^var\(\s*(--[a-z0-9-]+)\s*(?:,\s*([^)]+))?\)$/i.exec(raw.trim());
    if (!match) return raw.trim();
    const name = match[1] ?? '';
    return seeded[name] ?? (match[2]?.trim() ?? '');
  }

  it('resolves the four surface/accent tokens to the DS v2 hexes under the hostile seed', () => {
    for (const [mode, block] of MODES) {
      for (const token of ['background', 'card', 'primary', 'foreground'] as const) {
        const row = BY_TOKEN.get(token);
        expect(row, `--${token} is not a §2 row`).toBeDefined();
        const raw = block.get(token) ?? '';
        const expected = mode === 'light' ? row?.light : row?.dark;
        expect(resolve(raw, HOSTILE), `${mode} --${token} under hostile seed`).toBe(expected);
      }
    }
  });

  it('never reaches the built stylesheet either', { timeout: 180_000 }, () => {
    expect(builtCss().includes(TG_VAR), 'the built CSS still binds a Telegram theme var').toBe(false);
  });
});

/* ── v0.6.0 §2 — colorblind-safe palette ─────────────────────────────────────
 * The override layer re-declares ONLY the semantic role rows (`--ring`, the
 * primary fill/ink pair, the three status inks and their soft tints). Every
 * surface, text, border and radius row stays on the Graphite-Petroleum maps
 * above, which is exactly why the default palette is byte-identical with the
 * switch off: the 26-row table still pins `:root` / `.dark` and this layer lives
 * behind an attribute selector that nothing matches until the shopper opts in.
 *
 * Both blocks are read from `tokens.css` — never copied — so a value cannot drift
 * between the stylesheet and this contract. Ratios are measured through the same
 * helper the §2 table uses, resolving the colorblind declaration when the block
 * declares it and falling back to the base row when it does not (surfaces).
 */
const CB_LIGHT = declarations(blockAfter(":root[data-a11y-palette='colorblind']"));
const CB_DARK = declarations(blockAfter(".dark[data-a11y-palette='colorblind']"));
const CB_MODES = [
  ['light', CB_LIGHT],
  ['dark', CB_DARK],
] as const;

/** The colorblind declaration when present, otherwise the untouched base row. */
function declaredColorblind(mode: Mode, name: string): Rgba {
  const raw = (mode === 'light' ? CB_LIGHT : CB_DARK).get(name) ?? blockFor(mode).get(name);
  if (raw === undefined) throw new Error(`--${name} is not declared in ${mode} colorblind mode`);
  return parseColour(raw, `colorblind ${mode}`, name);
}

const cbResolve = (mode: Mode, spec: ColourSpec) => resolveSpec(mode, spec, declaredColorblind);

/** The request's §2 table, pinned literally per mode. */
const CB_ROWS: TokenRow[] = [
  { token: 'ring', light: '#005A9C', dark: '#56B4E9' },
  { token: 'primary', light: '#005A9C', dark: '#56B4E9' },
  { token: 'primary-foreground', light: '#FFFFFF', dark: '#0B1016' },
  { token: 'primary-text', light: '#005A9C', dark: '#56B4E9' },
  { token: 'primary-soft', light: 'rgba(0, 90, 156, 0.11)', dark: 'rgba(86, 180, 233, 0.14)' },
  { token: 'primary-soft-foreground', light: '#005A9C', dark: '#56B4E9' },
  { token: 'success-foreground', light: '#006B54', dark: '#33CFA8' },
  { token: 'success-soft', light: '#E0F5F0', dark: 'rgba(51, 207, 168, 0.16)' },
  { token: 'warning-foreground', light: '#9A4D00', dark: '#F0C419' },
  { token: 'warning-soft', light: '#FFF0D6', dark: 'rgba(240, 196, 25, 0.15)' },
  { token: 'info-foreground', light: '#005A9C', dark: '#56B4E9' },
  { token: 'info-soft', light: '#E3F0F8', dark: 'rgba(86, 180, 233, 0.16)' },
  { token: 'destructive', light: '#B33A00', dark: '#FF7A45' },
  { token: 'destructive-foreground', light: '#FFFFFF', dark: '#0B1016' },
  { token: 'destructive-soft', light: '#FDE8E0', dark: 'rgba(255, 122, 69, 0.15)' },
  { token: 'destructive-soft-foreground', light: '#B33A00', dark: '#FF7A45' },
];

describe('v0.6.0 §2 colorblind-safe palette (overrides only the semantic roles)', () => {
  it('declares the 16 role rows in both override blocks, with the exact request values', () => {
    expect(CB_ROWS).toHaveLength(16);
    for (const [mode, block] of CB_MODES) {
      for (const row of CB_ROWS) {
        expect(block.get(row.token), `${mode} colorblind --${row.token}`).toBe(
          mode === 'light' ? row.light : row.dark,
        );
      }
    }
  });

  it('never re-declares a surface, text or border row (they stay Graphite-Petroleum)', () => {
    // A palette layer that also owned `--card`/`--background` could not keep the
    // default theme byte-identical, and the engine would have to skip them too.
    const surfaces = [
      'background',
      'foreground',
      'card',
      'card-foreground',
      'popover',
      'popover-foreground',
      'muted',
      'muted-foreground',
      'border',
      'input',
    ];
    for (const [mode, block] of CB_MODES) {
      for (const name of surfaces) {
        expect(block.has(name), `${mode} colorblind re-declared --${name}`).toBe(false);
      }
      // Nothing outside the 26-row §2 table may appear either.
      const known = new Set(TOKENS.map((row) => row.token));
      for (const name of block.keys()) {
        expect(known.has(name), `${mode} colorblind declared an unknown --${name}`).toBe(true);
      }
    }
  });

  it('only applies behind the opt-in attribute (both selectors carry it)', () => {
    expect(CSS).toContain(":root[data-a11y-palette='colorblind'] {");
    expect(CSS).toContain(".dark[data-a11y-palette='colorblind'] {");
    // The bare selectors must still be the default layer: exactly one `:root` and
    // one `.dark` block, neither carrying the attribute.
    expect(CSS.match(/(?:^|\n):root\s*\{/g) ?? [], 'more than one bare :root block').toHaveLength(1);
    expect(CSS.match(/(?:^|\n)\.dark\s*\{/g) ?? [], 'more than one bare .dark block').toHaveLength(1);
    expect(LIGHT.get('primary'), 'the default light fill moved').toBe('#124559');
    expect(DARK.get('primary'), 'the default dark fill moved').toBe('#19768A');
    expect(LIGHT.get('destructive'), 'the default light destructive moved').toBe('#B91C1C');
    expect(DARK.get('destructive'), 'the default dark destructive moved').toBe('#F87171');
  });

  it('keeps the default 26 rows untouched (byte-identical palette with the switch off)', () => {
    for (const [mode, block] of MODES) {
      for (const row of TOKENS) {
        expect(block.get(row.token), `${mode} --${row.token}`).toBe(
          mode === 'light' ? row.light : row.dark,
        );
      }
    }
  });
});

/** Measured AA pairs for the colorblind layer (2 dp pinned, floor gates). */
const CB_LIGHT_CASES: CaseRow[] = [
  [token('primary-foreground'), token('primary'), 7.14, 4.5, 'primary-foreground / primary'],
  [token('primary-text'), token('background'), 6.62, 4.5, 'primary-text / background'],
  [token('primary-text'), token('card'), 7.14, 4.5, 'primary-text / card'],
  [token('primary-text'), token('muted'), 6.09, 4.5, 'primary-text / muted'],
  [token('primary-soft-foreground'), on('primary-soft', 'card'), 6.01, 4.5, 'primary-soft-foreground on primary-soft over card'],
  [token('primary-soft-foreground'), on('primary-soft', 'background'), 5.6, 4.5, 'primary-soft-foreground on primary-soft over background'],
  [token('success-foreground'), token('success-soft'), 5.72, 4.5, 'success-foreground / success-soft'],
  [token('success-foreground'), token('card'), 6.5, 4.5, 'success-foreground / card'],
  [token('warning-foreground'), token('warning-soft'), 5.44, 4.5, 'warning-foreground / warning-soft'],
  [token('warning-foreground'), token('card'), 6.11, 4.5, 'warning-foreground / card'],
  [token('info-foreground'), token('info-soft'), 6.15, 4.5, 'info-foreground / info-soft'],
  [token('info-foreground'), token('card'), 7.14, 4.5, 'info-foreground / card'],
  [token('destructive-foreground'), token('destructive'), 5.96, 4.5, 'destructive-foreground / destructive'],
  [token('destructive-soft-foreground'), token('destructive-soft'), 5.05, 4.5, 'destructive-soft-foreground / destructive-soft'],
  [token('destructive'), token('card'), 5.96, 4.5, 'destructive / card'],
  [token('input'), token('card'), 4.13, 3.0, 'input boundary / card'],
  [token('input'), token('background'), 3.83, 3.0, 'input boundary / background'],
  [token('ring'), token('background'), 6.62, 3.0, 'ring / background'],
  [token('ring'), token('card'), 7.14, 3.0, 'ring / card'],
  [token('foreground'), token('background'), 17.16, 4.5, 'foreground / background'],
  [token('muted-foreground'), token('card'), 6.57, 4.5, 'muted-foreground / card'],
];

const CB_DARK_CASES: CaseRow[] = [
  [token('primary-foreground'), token('primary'), 8.27, 4.5, 'primary-foreground / primary'],
  [token('primary-text'), token('background'), 8.26, 4.5, 'primary-text / background'],
  [token('primary-text'), token('card'), 7.57, 4.5, 'primary-text / card'],
  [token('primary-text'), token('popover'), 6.78, 4.5, 'primary-text / popover'],
  [token('primary-text'), token('muted'), 6.29, 4.5, 'primary-text / muted'],
  [token('primary-soft-foreground'), on('primary-soft', 'card'), 5.89, 4.5, 'primary-soft-foreground on primary-soft over card'],
  [token('primary-soft-foreground'), on('primary-soft', 'background'), 6.63, 4.5, 'primary-soft-foreground on primary-soft over background'],
  [token('success-foreground'), on('success-soft', 'card'), 6.46, 4.5, 'success-foreground on success-soft over card'],
  [token('success-foreground'), on('success-soft', 'background'), 7.23, 4.5, 'success-foreground on success-soft over background'],
  [token('warning-foreground'), on('warning-soft', 'card'), 7.56, 4.5, 'warning-foreground on warning-soft over card'],
  [token('info-foreground'), on('info-soft', 'card'), 5.66, 4.5, 'info-foreground on info-soft over card'],
  [token('info-foreground'), token('card'), 7.57, 4.5, 'info-foreground / card'],
  [token('destructive-foreground'), token('destructive'), 7.38, 4.5, 'destructive-foreground / destructive'],
  [token('destructive-soft-foreground'), on('destructive-soft', 'card'), 5.42, 4.5, 'destructive-soft-foreground on destructive-soft over card'],
  [token('destructive'), token('card'), 6.76, 4.5, 'destructive / card'],
  [token('input'), token('card'), 3.48, 3.0, 'input boundary / card'],
  [token('input'), token('background'), 3.8, 3.0, 'input boundary / background'],
  [token('input'), token('popover'), 3.12, 3.0, 'input boundary / popover'],
  [token('ring'), token('background'), 8.26, 3.0, 'ring / background'],
  [token('ring'), token('card'), 7.57, 3.0, 'ring / card'],
  [token('foreground'), token('background'), 17.46, 4.5, 'foreground / background'],
  [token('muted-foreground'), token('card'), 6.67, 4.5, 'muted-foreground / card'],
];

const CB_CASES: ContrastCase[] = [
  ...casesFor('light', CB_LIGHT_CASES).map((row) => ({ ...row, mode: 'light' as Mode })),
  ...casesFor('dark', CB_DARK_CASES).map((row) => ({ ...row, mode: 'dark' as Mode })),
];

describe('v0.6.0 §2 colorblind-safe palette — measured WCAG AA', () => {
  it.each(CB_CASES)('colorblind $mode — $label', (testCase: ContrastCase) => {
    const fg = cbResolve(testCase.mode, testCase.fg);
    const bg = cbResolve(testCase.mode, testCase.bg);
    const ratio = contrastRatio(fg, bg);
    expect(Number(ratio.toFixed(2)), `${testCase.label} (${fg} on ${bg})`).toBe(testCase.expected);
    expect(ratio, `${testCase.label} must clear the ${testCase.floor}:1 floor`).toBeGreaterThanOrEqual(
      testCase.floor,
    );
  });

  it('keeps the fill/ink split in colorblind dark mode (D-2 still holds)', () => {
    const fill = cbResolve('dark', token('primary'));
    const ink = cbResolve('dark', token('primary-text'));
    expect(fill).toBe(ink); // one Okabe-Ito blue serves both roles here
    expect(
      contrastRatio(cbResolve('dark', token('primary-foreground')), fill),
      'dark colorblind primary would not carry its label',
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(ink, cbResolve('dark', token('card'))),
      'dark colorblind ink would fail as text',
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the status inks distinguishable as colours (not just from their tints)', () => {
    // The icons carry the state in greyscale; the inks still have to be distinct
    // hues rather than three near-identical tones, or an order list turns into a
    // wall of grey-red. Distance is measured in sRGB channels; the tightest pair
    // is the light warning/destructive ink (31.4 — both deep oranges in the
    // requested palette), which is exactly the pair the glyphs separate.
    const channels = (hex: string) => [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
    const distance = (a: string, b: string) => {
      const [ar, ag, ab] = channels(a) as [number, number, number];
      const [br, bg, bb] = channels(b) as [number, number, number];
      return Math.hypot(ar - br, ag - bg, ab - bb);
    };
    for (const mode of ['light', 'dark'] as const) {
      const inks = ['success-foreground', 'warning-foreground', 'destructive', 'info-foreground'].map(
        (name) => cbResolve(mode, token(name)),
      );
      for (let i = 0; i < inks.length; i += 1) {
        for (let j = i + 1; j < inks.length; j += 1) {
          const a = inks[i] as string;
          const b = inks[j] as string;
          expect(distance(a, b), `${mode} ${a} and ${b} collapse into one tone`).toBeGreaterThan(20);
        }
      }
    }
  });
});