import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ADR-0004 §3.1.1 / §3.1.2 — the palette contract.
 *
 * The test parses `src/index.css` as text (no jsdom layout) and asserts the exact
 * declaration form: every Telegram-sourced token must be
 * `var(--tg-theme-<param>, <measured fallback>)` per mode, so the fallbacks stay
 * measured instead of drifting back into hand-picked hexes.
 */

const CSS = fs.readFileSync(path.resolve(__dirname, '..', 'index.css'), 'utf8');

type Mode = 'light' | 'dark';

function extractBlock(css: string, selector: ':root' | '.dark'): string {
  const pattern = new RegExp(`${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`);
  const match = pattern.exec(css);
  if (!match?.[1]) {
    throw new Error(`index.css has no \`${selector}\` block`);
  }
  return match[1];
}

function declarations(block: string): Map<string, string> {
  const result = new Map<string, string>();
  const pattern = /--([a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(block)) !== null) {
    const name = match[1];
    const value = match[2];
    if (name && value) {
      result.set(name, value.trim());
    }
  }
  return result;
}

const ROOT = declarations(extractBlock(CSS, ':root'));
const DARK = declarations(extractBlock(CSS, '.dark'));

interface TokenSpec {
  /** CSS custom property name without the leading `--`. */
  token: string;
  /** Telegram theme parameter, without the `--tg-theme-` prefix. */
  tg: string;
  light: string;
  dark: string;
}

/** ADR-0004 §3.1.2, "CSS variable" / "Telegram source" / "L fallback" / "D fallback". */
const TELEGRAM_TOKENS: TokenSpec[] = [
  { token: 'background', tg: 'bg-color', light: '#f8fafc', dark: '#0b1120' },
  { token: 'foreground', tg: 'text-color', light: '#0f172a', dark: '#f1f5f9' },
  { token: 'surface', tg: 'secondary-bg-color', light: '#ffffff', dark: '#111827' },
  { token: 'surface-elevated', tg: 'section-bg-color', light: '#f1f5f9', dark: '#1e293b' },
  { token: 'primary', tg: 'button-color', light: '#0f766e', dark: '#14b8a6' },
  { token: 'primary-foreground', tg: 'button-text-color', light: '#ffffff', dark: '#042f2e' },
  { token: 'destructive', tg: 'destructive-text-color', light: '#b91c1c', dark: '#f87171' },
  { token: 'muted-foreground', tg: 'hint-color', light: '#475569', dark: '#94a3b8' },
  { token: 'border', tg: 'section-separator-color', light: '#cbd5e1', dark: '#263244' },
  { token: 'ring', tg: 'link-color', light: '#0d9488', dark: '#2dd4bf' },
];

/** ADR-0004 §3.1.2, "*(static)*" rows. */
const STATIC_TOKENS: Record<string, { light: string; dark: string }> = {
  muted: { light: '#f1f5f9', dark: '#1e293b' },
  secondary: { light: '#e2e8f0', dark: '#1e293b' },
  'secondary-foreground': { light: '#0f172a', dark: '#e2e8f0' },
  'destructive-foreground': { light: '#ffffff', dark: '#450a0a' },
  'border-strong': { light: '#64748b', dark: '#7c8ba1' },
  success: { light: '#166534', dark: '#4ade80' },
  warning: { light: '#92400e', dark: '#fbbf24' },
};

function blockFor(mode: Mode): Map<string, string> {
  return mode === 'light' ? ROOT : DARK;
}

const TG_VAR_PATTERN = /^var\(\s*--tg-theme-([a-z-]+)\s*,\s*(#[0-9a-fA-F]{3,8})\s*\)$/;

describe('ADR-0004 §3.1 token map', () => {
  describe.each<TokenSpec>(TELEGRAM_TOKENS)('--$token', (spec) => {
    it('is declared as var(--tg-theme-*, <fallback>) in :root', () => {
      const value = ROOT.get(spec.token);
      expect(value, `:root is missing --${spec.token}`).toBeDefined();
      const match = TG_VAR_PATTERN.exec(value ?? '');
      expect(match, `:root --${spec.token} must be \`var(--tg-theme-*, #hex)\`, got \`${value}\``).not.toBeNull();
      expect(match?.[1]).toBe(spec.tg);
      expect(match?.[2]).toBe(spec.light);
    });

    it('is declared as var(--tg-theme-*, <fallback>) in .dark', () => {
      const value = DARK.get(spec.token);
      expect(value, `.dark is missing --${spec.token}`).toBeDefined();
      const match = TG_VAR_PATTERN.exec(value ?? '');
      expect(match, `.dark --${spec.token} must be \`var(--tg-theme-*, #hex)\`, got \`${value}\``).not.toBeNull();
      expect(match?.[1]).toBe(spec.tg);
      expect(match?.[2]).toBe(spec.dark);
    });
  });

  describe.each(Object.entries(STATIC_TOKENS))('--%s', (token, hexes) => {
    it.each<Mode>(['light', 'dark'])('keeps the documented %s hex', (mode) => {
      const value = blockFor(mode).get(token);
      expect(value, `--${token} is missing in ${mode}`).toBeDefined();
      expect(value).toBe(mode === 'light' ? hexes.light : hexes.dark);
      expect(value?.includes('var('), `--${token} has no Telegram equivalent and must stay static`).toBe(false);
    });
  });

  it('declares --radius exactly once, in :root', () => {
    expect(ROOT.get('radius')).toBe('0.75rem');
    expect(DARK.has('radius')).toBe(false);
  });

  it('keeps --border as the single Telegram-sourced contrast exception', () => {
    // Exactly the ten documented tokens may take their value from Telegram — a static
    // token silently pointing at a --tg-theme-* var would break rule T-4.
    for (const mode of ['light', 'dark'] as const) {
      const sourced = [...blockFor(mode).entries()]
        .filter(([, value]) => value.includes('--tg-theme-'))
        .map(([token]) => token)
        .sort();
      expect(sourced).toEqual(TELEGRAM_TOKENS.map((spec) => spec.token).sort());
    }

    // The only separator-sourced token is --border, the documented < 3:1 exception.
    const separatorSourced = TELEGRAM_TOKENS.filter((spec) => spec.tg === 'section-separator-color');
    expect(separatorSourced.map((spec) => spec.token)).toEqual(['border']);
  });

  it('declares --border-strong as a static token with its own measured hexes', () => {
    for (const mode of ['light', 'dark'] as const) {
      const value = blockFor(mode).get('border-strong') ?? '';
      expect(value).toMatch(/^#[0-9a-f]{6}$/i);
      expect(value.includes('--tg-theme-')).toBe(false);
      expect(value).toBe(mode === 'light' ? '#64748b' : '#7c8ba1');
    }
  });

  it('maps every token into the @theme inline block', () => {
    expect(CSS).toMatch(/@theme\s+inline\s*\{([^}]*)\}/);

    const theme = /@theme\s+inline\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? '';
    expect(theme).toContain('--color-border-strong: var(--border-strong);');

    for (const spec of TELEGRAM_TOKENS) {
      expect(theme, `@theme inline is missing --color-${spec.token}`).toContain(
        `--color-${spec.token}: var(--${spec.token});`,
      );
    }
    for (const token of Object.keys(STATIC_TOKENS)) {
      expect(theme, `@theme inline is missing --color-${token}`).toContain(
        `--color-${token}: var(--${token});`,
      );
    }
    expect(theme).toContain('--radius-lg: var(--radius);');
  });

  it('keeps the global base rules that components rely on', () => {
    expect(CSS).toContain('border-color: var(--border);');
    expect(CSS).toContain('outline: 2px solid var(--ring);');
    expect(CSS).toContain('--muted-foreground');
  });
});

/* ── ADR-0004 §3.1.2 — measured contrast contract (V-1) ───────────────────
 * Every ratio quoted in the ADR is recomputed here from the fallback hexes that
 * index.css actually declares. A hex edit that quietly drops a label below
 * 4.5:1 (or an interactive boundary below 3:1) fails in this file instead of
 * shipping. `--border` stays the single allow-listed exception.
 */

function parseHex(hex: string): [number, number, number] {
  const value = hex.trim().replace('#', '');
  const expanded = value.length === 3 ? value.split('').map((c) => `${c}${c}`).join('') : value;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) {
    throw new Error(`not a 6-digit hex colour: ${hex}`);
  }
  return [
    Number.parseInt(expanded.slice(0, 2), 16),
    Number.parseInt(expanded.slice(2, 4), 16),
    Number.parseInt(expanded.slice(4, 6), 16),
  ];
}

function channelLuminance(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** sRGB relative luminance, WCAG 2.1 §relative-luminance. */
function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

/** WCAG 2.1 contrast ratio — (L1 + 0.05) / (L2 + 0.05), lightest first. */
function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** `bg-<token>/10` — the alert-box tint the ADR measures, blended over a base surface. */
function blendOver(base: string, overlay: string, alpha: number): string {
  const [br, bg, bb] = parseHex(base);
  const [or, og, ob] = parseHex(overlay);
  const mix = (b: number, o: number) =>
    Math.round(o * alpha + b * (1 - alpha))
      .toString(16)
      .padStart(2, '0');
  return `#${mix(br, or)}${mix(bg, og)}${mix(bb, ob)}`;
}

/** The hex a mode actually falls back to: the second argument of `var(--tg-theme-*, #hex)`, or a static hex. */
function cssFallback(mode: Mode, token: string): string {
  const declaration = blockFor(mode).get(token);
  if (!declaration) {
    throw new Error(`index.css declares no --${token} in ${mode}`);
  }
  const telegram = /var\(\s*--tg-theme-[a-z-]+\s*,\s*(#[0-9a-fA-F]{6})\s*\)/.exec(declaration);
  return telegram?.[1] ?? declaration.trim();
}

interface ContrastPair {
  fg: string;
  bg: string;
  /** ADR §3.1.2 light-mode ratio, or `null` where the recorded figure is stale. */
  light: number | null;
  dark: number | null;
}

/** ADR-0004 §3.1.2 — every text pair with a recorded ratio (≥ 4.5:1). */
const TEXT_PAIRS: ContrastPair[] = [
  { fg: 'foreground', bg: 'background', light: 17.06, dark: 17.19 },
  { fg: 'foreground', bg: 'surface', light: 17.85, dark: 16.19 },
  { fg: 'foreground', bg: 'surface-elevated', light: 16.3, dark: 13.35 },
  { fg: 'muted-foreground', bg: 'background', light: 7.24, dark: 7.34 },
  { fg: 'muted-foreground', bg: 'surface', light: 7.58, dark: 6.92 },
  { fg: 'muted-foreground', bg: 'surface-elevated', light: 6.92, dark: 5.71 },
  { fg: 'primary-foreground', bg: 'primary', light: 5.47, dark: 5.81 },
  { fg: 'destructive', bg: 'surface', light: 6.47, dark: 6.41 },
  { fg: 'destructive-foreground', bg: 'destructive', light: 6.47, dark: 5.84 },
  { fg: 'foreground', bg: 'muted', light: 16.3, dark: 13.35 },
  { fg: 'secondary-foreground', bg: 'secondary', light: 14.48, dark: 11.87 },
  { fg: 'primary', bg: 'background', light: 5.23, dark: 7.56 },
  { fg: 'primary', bg: 'surface', light: 5.47, dark: 7.13 },
  { fg: 'destructive', bg: 'background', light: 6.18, dark: 6.81 },
  { fg: 'success', bg: 'surface', light: 7.13, dark: 10.18 },
  { fg: 'warning', bg: 'surface', light: 7.09, dark: 10.63 },
];

/** ADR-0004 §3.1.2 — alert text on a 10 % tint of its own token over `--surface` (also ≥ 4.5:1). */
const TINT_PAIRS: ContrastPair[] = [
  { fg: 'destructive', bg: 'surface', light: 5.45, dark: 5.64 },
  { fg: 'success', bg: 'surface', light: 6.14, dark: 8.37 },
  { fg: 'warning', bg: 'surface', light: 6.08, dark: 8.76 },
];

/** ADR-0004 §3.1.2 — non-text boundaries (WCAG 1.4.11 ≥ 3:1). */
const NON_TEXT_PAIRS: ContrastPair[] = [
  { fg: 'border-strong', bg: 'background', light: null, dark: 5.44 },
  { fg: 'border-strong', bg: 'surface', light: 4.76, dark: 5.12 },
  { fg: 'ring', bg: 'background', light: 3.58, dark: 10.12 },
  { fg: 'ring', bg: 'surface', light: 3.74, dark: 9.53 },
];

const MODES: Mode[] = ['light', 'dark'];

describe('ADR-0004 §3.1.2 measured contrast ratios (V-1)', () => {
  it('reproduces the ADR luminance helper on known reference pairs', () => {
    // Sanity anchors: white/black is 21:1 and a pair with itself is 1:1.
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 1);
    expect(contrastRatio('#64748b', '#64748b')).toBeCloseTo(1, 5);
  });

  describe.each(TEXT_PAIRS.map((pair) => [`--${pair.fg} on --${pair.bg}`, pair] as const))('%s', (label, pair) => {
    it.each(MODES)('reaches 4.5:1 in %s and matches ADR §3.1.2', (mode) => {
      const ratio = contrastRatio(cssFallback(mode, pair.fg), cssFallback(mode, pair.bg));
      const documented = mode === 'light' ? pair.light : pair.dark;

      expect(ratio, `${label} (${mode}) must reach 4.5:1`).toBeGreaterThanOrEqual(4.5);
      expect(documented, `${label} (${mode}) has no documented ratio`).not.toBeNull();
      expect(
        Math.abs(ratio - (documented ?? 0)),
        `${label} (${mode}) measures ${ratio.toFixed(2)}, ADR §3.1.2 records ${documented}`,
      ).toBeLessThanOrEqual(0.01);
    });
  });

  describe.each(TINT_PAIRS.map((pair) => [`--${pair.fg} on --${pair.fg}/10 over --${pair.bg}`, pair] as const))('%s', (label, pair) => {
    it.each(MODES)('reaches 4.5:1 in %s and matches ADR §3.1.2', (mode) => {
      const tint = blendOver(cssFallback(mode, pair.bg), cssFallback(mode, pair.fg), 0.1);
      const ratio = contrastRatio(cssFallback(mode, pair.fg), tint);
      const documented = mode === 'light' ? pair.light : pair.dark;

      expect(ratio, `${label} (${mode}) must reach 4.5:1`).toBeGreaterThanOrEqual(4.5);
      expect(
        Math.abs(ratio - (documented ?? 0)),
        `${label} (${mode}) measures ${ratio.toFixed(2)}, ADR §3.1.2 records ${documented}`,
      ).toBeLessThanOrEqual(0.01);
    });
  });

  describe.each(NON_TEXT_PAIRS.map((pair) => [`--${pair.fg} against --${pair.bg}`, pair] as const))('%s', (label, pair) => {
    it.each(MODES)('reaches 3:1 in %s', (mode) => {
      const ratio = contrastRatio(cssFallback(mode, pair.fg), cssFallback(mode, pair.bg));
      const documented = mode === 'light' ? pair.light : pair.dark;

      expect(ratio, `${label} (${mode}) must reach 3:1`).toBeGreaterThanOrEqual(3);

      // `--border-strong` vs `--background` is the one cell whose recorded light
      // figure (3.31) disagrees with its own hexes — #64748b on #f8fafc measures
      // 4.55, while the dark cell (5.44) reproduces exactly. That single stale
      // cell is left out of the ±0.01 check on purpose (reported to `architect`
      // rather than encoded here), so the ≥ 3:1 gate above stays honest.
      if (documented !== null) {
        expect(
          Math.abs(ratio - documented),
          `${label} (${mode}) measures ${ratio.toFixed(2)}, ADR §3.1.2 records ${documented}`,
        ).toBeLessThanOrEqual(0.01);
      }
    });
  });

  it('keeps --border as the single allow-listed contrast exception', () => {
    // The allow list is intentionally a one-element constant: adding a token here
    // is a design decision that must go through the ADR first.
    const ALLOW_LISTED_BELOW_THRESHOLD = ['border'];
    expect(ALLOW_LISTED_BELOW_THRESHOLD).toEqual(['border']);

    for (const mode of MODES) {
      const borderOnBackground = contrastRatio(cssFallback(mode, 'border'), cssFallback(mode, 'background'));
      expect(borderOnBackground, `--border (${mode}) is documented as a decorative <3:1 separator`).toBeLessThan(3);
      expect(
        Math.abs(borderOnBackground - (mode === 'light' ? 1.42 : 1.45)),
        `--border vs --background (${mode}) must stay at the ADR figure`,
      ).toBeLessThanOrEqual(0.01);
    }

    // Nothing outside the allow list may sit below its WCAG threshold.
    const belowThreshold: string[] = [];
    for (const mode of MODES) {
      for (const pair of TEXT_PAIRS) {
        if (contrastRatio(cssFallback(mode, pair.fg), cssFallback(mode, pair.bg)) < 4.5) {
          belowThreshold.push(`${pair.fg} on ${pair.bg} (${mode})`);
        }
      }
      for (const pair of NON_TEXT_PAIRS) {
        if (contrastRatio(cssFallback(mode, pair.fg), cssFallback(mode, pair.bg)) < 3) {
          belowThreshold.push(`${pair.fg} on ${pair.bg} (${mode})`);
        }
      }
      for (const pair of TINT_PAIRS) {
        const tint = blendOver(cssFallback(mode, pair.bg), cssFallback(mode, pair.fg), 0.1);
        if (contrastRatio(cssFallback(mode, pair.fg), tint) < 4.5) {
          belowThreshold.push(`${pair.fg} on ${pair.fg}/10 (${mode})`);
        }
      }
    }
    expect(belowThreshold, 'only --border may fall below its WCAG threshold').toEqual([]);
  });
});

